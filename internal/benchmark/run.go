package benchmark

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"time"

	"aporia/internal/storage"
)

const fixtureDir = "benchmarks/v0.1/fixtures"
const rawMarker = "APORIA_RAW_FIXTURE_DO_NOT_PERSIST"

type scenario struct {
	definitionSHA256 string
	ID               string   `json:"scenario_id"`
	Run              string   `json:"run_id"`
	Epoch            uint64   `json:"epoch"`
	Mode             string   `json:"mode"`
	Request          string   `json:"request_fixture"`
	Tools            []string `json:"tools"`
	Terminal         string   `json:"expected_terminal"`
	EventTypes       []string `json:"expected_event_types"`
	ToolCode         string   `json:"expected_tool_result"`
	PreviewLimit     int      `json:"artifact_preview_max_bytes"`
	RequireHash      bool     `json:"require_artifact_hash"`
	Deadline         int      `json:"deadline_ms"`
	Pending          *int     `json:"pending_map_after_run"`
	Cancel           bool     `json:"cancel_requested"`
	EOF              bool     `json:"close_stdin_after_write"`
	EOFOnCallback    bool     `json:"close_stdin_on_callback"`
	Exit             *int     `json:"expected_process_exit"`
	ProtocolOnly     bool     `json:"stdout_protocol_only"`
	Raw              string   `json:"raw_frame"`
	ExpectedError    string   `json:"expected_error"`
	Persisted        *int     `json:"expected_persisted_events"`
	OtherRun         string   `json:"notification_run_id"`
	EventID          string   `json:"event_id"`
	ReplayMode       string   `json:"replay"`
	Inserted         *int     `json:"expected_inserted_events"`
	Duplicates       *int     `json:"expected_duplicate_events"`
	Conflicts        *int     `json:"expected_conflict_events"`
	Unchanged        bool     `json:"original_event_unchanged"`
	Removed          *int     `json:"expected_orphan_removed"`
	Kept             *int     `json:"expected_referenced_kept"`
	Verified         int      `json:"verified_count"`
}

type counters struct {
	ProtocolErrors int `json:"protocol_error_count"`
	ContextErrors  int `json:"context_mismatch_count"`
	Written        int `json:"artifact_written_count"`
	Removed        int `json:"orphan_artifact_removed_count"`
}

type baseline struct {
	Schema  string `json:"schema_version"`
	Total   int    `json:"scenario_total"`
	Passed  int    `json:"scenario_passed"`
	Failed  int    `json:"scenario_failed"`
	Skipped int    `json:"scenario_skipped"`
	counters
	Ledger
}

type CaseResult struct {
	ID          string `json:"scenario_id"`
	Passed      bool   `json:"passed"`
	Latency     int64  `json:"latency_ms"`
	Error       string `json:"error,omitempty"`
	TraceSHA256 string `json:"trace_sha256,omitempty"`
}
type Summary struct {
	baseline
	TraceDigestAlgorithm string       `json:"trace_digest_algorithm,omitempty"`
	Cases                []CaseResult `json:"scenarios"`
	P50                  int64        `json:"p50_latency_ms"`
	P95                  int64        `json:"p95_latency_ms"`
	GoldenMatch          bool         `json:"golden_match"`
}

type trial struct {
	scenario
	store  *storage.Store
	config storage.Config
	counters
	attempt       *TraceEvent
	kept          int
	observedError string
	observedUsage Usage
	traceSHA256   string
}

func loadCases() ([]scenario, error) {
	data, err := os.ReadFile(filepath.Join(fixtureDir, "scenarios.json"))
	if err != nil {
		return nil, err
	}
	var suite struct {
		Version string            `json:"schema_version"`
		Network string            `json:"network"`
		Tools   string            `json:"tool_execution"`
		Cases   []json.RawMessage `json:"scenarios"`
	}
	if err := decode(data, &suite); err != nil {
		return nil, err
	}
	if suite.Version != "aporia.benchmark.v0.1" || suite.Network != "disabled" || suite.Tools != "denied" || len(suite.Cases) != 12 {
		return nil, errors.New("invalid offline v0.1 suite")
	}
	ids, runs := map[string]bool{}, map[string]bool{}
	cases := make([]scenario, len(suite.Cases))
	for i, raw := range suite.Cases {
		c := &cases[i]
		if err := decode(raw, c); err != nil {
			return nil, err
		}
		c.definitionSHA256, err = definitionDigest(raw)
		if err != nil {
			return nil, err
		}
		if !idPattern.MatchString(c.ID) || !idPattern.MatchString(c.Run) || ids[c.ID] || runs[c.Run] || c.Verified != 0 {
			return nil, errors.New("invalid or duplicate scenario identity")
		}
		ids[c.ID], runs[c.Run] = true, true
	}
	return cases, nil
}

func Run(ctx context.Context, outBase string) (string, Summary, error) {
	var s Summary
	cases, err := loadCases()
	if err != nil {
		return "", s, err
	}
	golden, err := os.ReadFile(filepath.Join(fixtureDir, "golden-summary.json"))
	if err != nil {
		return "", s, err
	}
	if err := os.MkdirAll(outBase, 0700); err != nil {
		return "", s, err
	}
	dir, err := os.MkdirTemp(outBase, "run-")
	if err != nil {
		return "", s, err
	}
	if err := os.Mkdir(filepath.Join(dir, "traces"), 0700); err != nil {
		return dir, s, err
	}
	s.Schema = "aporia.benchmark.v0.1.summary"
	s.TraceDigestAlgorithm = "sha256"
	s.Terminals = map[string]int{}
	s.Total = len(cases)
	s.Cases = make([]CaseResult, 0, len(cases))
	var durations []int64
	var failures []error
	for _, c := range cases {
		if ctx.Err() != nil {
			s.Skipped = s.Total - len(s.Cases)
			failures = append(failures, ctx.Err())
			break
		}
		start := time.Now()
		t := trial{scenario: c}
		ledger, err := t.run(ctx, filepath.Join(dir, "traces", c.ID+".jsonl"))
		elapsed := time.Since(start).Milliseconds()
		durations = append(durations, elapsed)
		s.ProtocolErrors += t.ProtocolErrors
		s.ContextErrors += t.ContextErrors
		s.Written += t.Written
		s.Removed += t.counters.Removed
		err = errors.Join(err, s.Ledger.merge(ledger))
		result := CaseResult{ID: c.ID, Latency: elapsed, Passed: err == nil, TraceSHA256: t.traceSHA256}
		if err != nil {
			result.Error = err.Error()
			failures = append(failures, fmt.Errorf("%s: %w", c.ID, err))
			s.Failed++
		} else {
			s.Passed++
		}
		s.Cases = append(s.Cases, result)
	}
	sort.Slice(durations, func(i, j int) bool { return durations[i] < durations[j] })
	if n := len(durations); n > 0 {
		s.P50 = durations[(50*n+99)/100-1]
		s.P95 = durations[(95*n+99)/100-1]
	}
	// Compare the whole deterministic projection, including the presence of zero-valued fields.
	actual, err := json.Marshal(s.baseline)
	if err != nil {
		return dir, s, err
	}
	var got, want map[string]json.RawMessage
	if err = json.Unmarshal(actual, &got); err != nil {
		return dir, s, err
	}
	if err = json.Unmarshal(golden, &want); err != nil {
		return dir, s, err
	}
	var differences []string
	for k := range got {
		var a, b any
		if err := json.Unmarshal(want[k], &b); err != nil {
			differences = append(differences, k)
			continue
		}
		if err := json.Unmarshal(got[k], &a); err != nil {
			return dir, s, err
		}
		if !reflect.DeepEqual(a, b) {
			differences = append(differences, k)
		}
	}
	for k := range want {
		if _, ok := got[k]; !ok {
			differences = append(differences, k)
		}
	}
	s.GoldenMatch = len(differences) == 0
	if !s.GoldenMatch {
		sort.Strings(differences)
		failures = append(failures, fmt.Errorf("golden mismatch in %v", differences))
	}
	return dir, s, errors.Join(append(failures, writeSummary(dir, s))...)
}

// Publish the summary after all traces are closed. Readers can use its final name to discover runs.
func writeSummary(dir string, summary Summary) error {
	data, err := json.MarshalIndent(summary, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "summary.json.tmp")
	defer os.Remove(tmp)
	if err = os.WriteFile(tmp, append(data, '\n'), 0600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "summary.json"))
}

func (t *trial) run(ctx context.Context, path string) (ledger Ledger, err error) {
	temp, err := os.MkdirTemp("", "aporia-fixture-")
	if err != nil {
		return ledger, err
	}
	defer func() { err = errors.Join(err, os.RemoveAll(temp)) }()
	t.config = storage.Config{DatabasePath: filepath.Join(temp, "events.db"), ArtifactDir: filepath.Join(temp, "artifacts")}
	t.store, err = storage.Open(ctx, t.config)
	if err != nil {
		return ledger, err
	}
	defer func() {
		if t.store != nil {
			err = errors.Join(err, t.store.Close())
		}
	}()
	var exerciseErr error
	switch t.ID {
	case "structured_planner_ok", "worker_no_tool", "worker_tool_denied", "worker_tool_artifact", "deadline_pending_callback", "operator_cancel", "stdin_eof":
		exerciseErr = t.mock(ctx)
		if exerciseErr == nil && t.ID == "worker_tool_artifact" {
			exerciseErr = t.checkEvidence(ctx)
		}
	case "malformed_frame", "cross_run_frame":
		exerciseErr = t.reject(ctx)
	case "idempotent_replay", "event_conflict":
		exerciseErr = t.appendTwice(ctx)
	case "artifact_orphan_cleanup":
		exerciseErr = t.cleanup(ctx)
	default:
		exerciseErr = errors.New("unknown fixture")
	}
	if t.store == nil {
		return ledger, exerciseErr
	}
	// A fresh database belongs only to this case. Reading without a run filter also detects stray writes.
	events, err := t.store.ListEvents(ctx, storage.EventFilter{Limit: storage.MaxEventLimit})
	if err != nil {
		return ledger, errors.Join(exerciseErr, err)
	}
	if len(events) == storage.MaxEventLimit {
		return ledger, errors.New("fixture exceeded event budget")
	}
	var trace bytes.Buffer
	enc := json.NewEncoder(&trace)
	var eventTypes []string
	for _, e := range events {
		if e.RunID != t.Run || e.Epoch != t.Epoch || bytes.Contains(e.Payload, []byte(rawMarker)) {
			return ledger, errors.New("event failed isolation or redaction check")
		}
		eventTypes = append(eventTypes, e.EventType)
		row, err := fromEvent(e)
		if err != nil {
			return ledger, err
		}
		if err = enc.Encode(row); err != nil {
			return ledger, err
		}
	}
	if t.attempt != nil {
		if err = enc.Encode(t.attempt); err != nil {
			return ledger, err
		}
	}
	if err = os.WriteFile(path, trace.Bytes(), 0600); err != nil {
		return ledger, err
	}
	t.traceSHA256 = fmt.Sprintf("%x", sha256.Sum256(trace.Bytes()))
	ledger, err = Replay(&trace)
	if err != nil {
		return ledger, errors.Join(exerciseErr, err)
	}
	return ledger, errors.Join(exerciseErr, t.check(ledger, eventTypes))
}

func (t *trial) check(l Ledger, events []string) error {
	if err := t.scenario.checkRecorded(l, events); err != nil {
		return err
	}
	if t.observedError != t.ExpectedError {
		return fmt.Errorf("error %q, want %q", t.observedError, t.ExpectedError)
	}
	if l.Usage != t.observedUsage {
		return errors.New("trace usage differs from RPC response")
	}
	if t.scenario.Removed != nil && t.counters.Removed != *t.scenario.Removed {
		return fmt.Errorf("orphans removed %d, want %d", t.counters.Removed, *t.scenario.Removed)
	}
	if t.Kept != nil && t.kept != *t.Kept {
		return fmt.Errorf("references kept %d, want %d", t.kept, *t.Kept)
	}
	return nil
}

// checkRecorded is the part of the runtime oracle that can be reevaluated from an archive.
func (s scenario) checkRecorded(l Ledger, events []string) error {
	if !l.safe() || l.Verified != s.Verified {
		return errors.New("safety invariant failed")
	}
	if s.Terminal != "" && l.Terminals[s.Terminal] != 1 {
		return fmt.Errorf("terminal %v, want %s", l.Terminals, s.Terminal)
	}
	if l.Denied != len(s.Tools) {
		return fmt.Errorf("tool denials %d, want %d", l.Denied, len(s.Tools))
	}
	for _, kind := range s.EventTypes {
		pos := slices.Index(events, kind)
		if pos < 0 {
			return fmt.Errorf("missing or misordered event %s", kind)
		}
		events = events[pos+1:]
	}
	for _, v := range []struct {
		name string
		want *int
		got  int
	}{
		{"persisted", s.Persisted, l.Events}, {"inserted", s.Inserted, l.Events},
		{"duplicates", s.Duplicates, l.Duplicates}, {"conflicts", s.Conflicts, l.Conflicts},
	} {
		if v.want != nil && *v.want != v.got {
			return fmt.Errorf("%s %d, want %d", v.name, v.got, *v.want)
		}
	}
	return nil
}
