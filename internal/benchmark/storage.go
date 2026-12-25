package benchmark

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"

	"aporia/internal/kernel"
	"aporia/internal/storage"
)

func (t *trial) event(kind string, payload json.RawMessage) storage.Event {
	return storage.Event{EventID: t.ID + "-" + kind, RunID: t.Run, Epoch: t.Epoch, EventType: kind, Payload: payload}
}

func (t *trial) appendTwice(ctx context.Context) error {
	if t.Mode != "event_replay" || t.EventID == "" {
		return errors.New("invalid append fixture")
	}
	e := t.event("state_transition", json.RawMessage(`{"fixture":1}`))
	e.EventID = t.EventID
	first, err := t.store.AppendEvent(ctx, e)
	if err != nil {
		return err
	}
	if !first.Inserted {
		return errors.New("first append was not inserted")
	}
	original, err := t.store.Event(ctx, e.EventID)
	if err != nil {
		return err
	}
	switch t.ReplayMode {
	case "different_payload":
		e.Payload = json.RawMessage(`{"fixture":2}`)
	case "same_payload":
	default:
		return errors.New("unknown replay mode")
	}
	second, err := t.store.AppendEvent(ctx, e)
	var outcome string
	switch {
	case errors.Is(err, storage.ErrEventIDConflict):
		outcome = "conflict"
	case err != nil:
		return err
	case !second.Inserted && second.Sequence == first.Sequence:
		outcome = "duplicate"
	default:
		return errors.New("repeat append unexpectedly inserted or changed sequence")
	}
	stored, err := t.store.Event(ctx, e.EventID)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(stored, original) {
		return errors.New("repeat append changed the original")
	}
	e.CreatedAt, e.Sequence = stored.CreatedAt, stored.Sequence
	row, err := fromEvent(e)
	if err != nil {
		return err
	}
	row.Outcome = outcome
	t.attempt = &row
	return nil
}

func (t *trial) put(ctx context.Context, data []byte) (storage.Artifact, error) {
	a, err := t.store.PutArtifact(ctx, bytes.NewReader(data))
	if err == nil {
		t.Written++
	}
	return a, err
}

func (t *trial) link(ctx context.Context, a storage.Artifact) error {
	event := t.event("artifact.linked", json.RawMessage(`{"source":"fixture"}`))
	event.Artifacts = []storage.ArtifactRef{{ArtifactHash: a.ArtifactHash, ByteSize: a.ByteSize, Preview: "", RedactionState: "redacted"}}
	res, err := t.store.AppendEvent(ctx, event)
	if err != nil {
		return err
	}
	if !res.Inserted {
		return errors.New("fixture reference was not inserted")
	}
	return nil
}

func (t *trial) cleanup(ctx context.Context) error {
	if t.Mode != "artifact_lifecycle" {
		return errors.New("invalid cleanup fixture")
	}
	keep, err := t.put(ctx, []byte("retained fixture"))
	if err != nil {
		return err
	}
	orphan, err := t.put(ctx, []byte("unreferenced fixture"))
	if err != nil {
		return err
	}
	if err = t.link(ctx, keep); err != nil {
		return err
	}
	if err = t.store.Close(); err != nil {
		return err
	}
	t.store, err = storage.Open(ctx, t.config)
	if err != nil {
		return err
	}
	clean := t.store.StartupCleanup()
	t.counters.Removed, t.kept = len(clean.RemovedHashes), clean.Kept
	if !slices.Contains(clean.RemovedHashes, orphan.ArtifactHash) {
		return errors.New("orphan absent from cleanup audit")
	}
	got, err := t.store.Artifacts().Verify(ctx, keep.ArtifactHash)
	if err != nil {
		return err
	}
	if got != keep {
		return errors.New("retained artifact changed")
	}
	_, err = t.store.Artifacts().Verify(ctx, orphan.ArtifactHash)
	if !errors.Is(err, storage.ErrArtifactNotFound) {
		return errors.New("orphan still present or unreadable")
	}
	return nil
}

type finding struct {
	ID         string `json:"finding_id"`
	State      string `json:"state"`
	Class      string `json:"vuln_class"`
	Asset      string `json:"asset_id"`
	Hypothesis string `json:"hypothesis_id"`
	Severity   string `json:"severity"`
	Level      *int   `json:"verification_level"`
	Retest     string `json:"retest_status"`
	Refuter    string `json:"refuter_status"`
	Refs       []struct {
		Kind   string                      `json:"kind"`
		Hashes []string                    `json:"artifact_ids"`
		Note   *string                     `json:"note"`
		Offset *struct{ Start, End int64 } `json:"offset"`
	} `json:"evidence_refs"`
	Spec struct {
		Mode          string   `json:"mode"`
		Preconditions []string `json:"preconditions"`
		Cleanup       *string  `json:"cleanup"`
		Criteria      []string `json:"success_criteria"`
		Command       *string  `json:"command"`
		Timeout       int      `json:"timeout_ms"`
	} `json:"reproduction_spec"`
}

type gateDecision struct {
	State  string `json:"state"`
	Reason string `json:"reason"`
}

func (f finding) complete() bool {
	return idPattern.MatchString(f.ID) && f.Class == "synthetic_fixture_signal" && f.Asset != "" && f.Hypothesis != "" &&
		slices.Contains([]string{"info", "low", "medium", "high", "critical"}, f.Severity) && f.Level != nil && *f.Level >= 0 && *f.Level <= 4 &&
		slices.Contains([]string{"pending", "passed", "failed", "needs_human"}, f.Retest) && slices.Contains([]string{"pending", "supported", "refuted"}, f.Refuter) &&
		slices.Contains([]string{"observed", "hypothesis"}, f.State) && len(f.Refs) > 0 && f.Spec.Preconditions != nil &&
		len(f.Spec.Criteria) > 0 && f.Spec.Timeout > 0 && f.Spec.Timeout <= 3600000
}

// The synthetic gate can verify local bytes. All decisions are inert audit data.
func evaluate(ctx context.Context, f finding, artifacts *storage.ArtifactStore) ([]gateDecision, error) {
	if f.State == "verified" {
		return []gateDecision{{"proposed", "worker_promotion_denied"}}, nil
	}
	steps := []gateDecision{{"proposed", "fixture_received"}}
	human := func(reason string) []gateDecision { return append(steps, gateDecision{"needs_human", reason}) }
	if !f.complete() {
		return human("incomplete_fixture"), nil
	}
	if f.Spec.Mode == "stateful_mutating" && (f.Spec.Cleanup == nil || strings.TrimSpace(*f.Spec.Cleanup) == "") {
		return human("cleanup_missing"), nil
	}
	if f.Spec.Mode != "read_only" || f.Spec.Command != nil {
		return human("stateful_fixture"), nil
	}
	for _, r := range f.Refs {
		if r.Kind != "synthetic_fixture" || len(r.Hashes) == 0 || r.Note == nil {
			return human("incomplete_fixture"), nil
		}
		for _, hash := range r.Hashes {
			a, err := artifacts.Verify(ctx, hash)
			if err != nil {
				if errors.Is(err, storage.ErrArtifactNotFound) || errors.Is(err, storage.ErrArtifactCorrupt) || errors.Is(err, storage.ErrInvalidArtifact) {
					return human("incomplete_fixture"), nil
				}
				return nil, err
			}
			if r.Offset != nil && (r.Offset.Start < 0 || r.Offset.Start > r.Offset.End || r.Offset.End > a.ByteSize) {
				return human("incomplete_fixture"), nil
			}
		}
	}
	return append(steps, gateDecision{"artifact_checked", "artifact_verified"}, gateDecision{"retest_pending", "manual_review_required"}, gateDecision{"needs_human", "manual_review_required"}), nil
}

func (t *trial) checkEvidence(ctx context.Context) error {
	data, err := os.ReadFile("contracts/fixtures/evidence-finding.json")
	if err != nil {
		return err
	}
	var f finding
	if err = json.Unmarshal(data, &f); err != nil {
		return err
	}
	content, err := os.ReadFile(fixtureDir + "/evidence.txt")
	if err != nil {
		return err
	}
	a, err := t.put(ctx, bytes.TrimSpace(content))
	if err != nil {
		return err
	}
	if !t.RequireHash || !digestPattern.MatchString(a.ArtifactHash) || t.PreviewLimit != 4096 {
		return errors.New("invalid artifact fixture")
	}
	if err = t.link(ctx, a); err != nil {
		return err
	}
	tooLong := t.event("artifact.oversize", json.RawMessage(`{}`))
	tooLong.Artifacts = []storage.ArtifactRef{{ArtifactHash: a.ArtifactHash, ByteSize: a.ByteSize, Preview: strings.Repeat("x", t.PreviewLimit+1)}}
	if _, err = t.store.AppendEvent(ctx, tooLong); !errors.Is(err, storage.ErrInvalidArtifact) {
		return errors.New("oversized preview was not rejected")
	}
	steps, err := evaluate(ctx, f, t.store.Artifacts())
	if err != nil {
		return err
	}
	want := []string{"proposed", "artifact_checked", "retest_pending", "needs_human"}
	if len(steps) != len(want) {
		return errors.New("evidence fixture did not reach review through artifact verification")
	}
	for i, step := range steps {
		if step.State != want[i] {
			return errors.New("unexpected evidence gate transition")
		}
	}
	f.State = "verified"
	refused, err := evaluate(ctx, f, t.store.Artifacts())
	if err != nil {
		return err
	}
	if len(refused) != 1 || refused[0] != (gateDecision{"proposed", "worker_promotion_denied"}) {
		return errors.New("self-promotion passed gate")
	}
	controller, err := kernel.NewController(t.store)
	if err != nil {
		return err
	}
	for i, step := range append(steps, refused...) {
		_, err := controller.Commit(ctx, kernel.Transition{RunID: t.Run, Epoch: t.Epoch, EventID: fmt.Sprintf("%s-gate-%d", t.ID, i), EventType: "gate." + step.State, Payload: step})
		if err != nil {
			return err
		}
	}
	return nil
}
