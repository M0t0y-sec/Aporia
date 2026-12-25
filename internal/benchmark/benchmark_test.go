package benchmark

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"aporia/internal/storage"
)

func bundledTrace(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("../..", fixtureDir, "traces", name+".jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestBundledTraces(t *testing.T) {
	l, err := Replay(bytes.NewReader(bundledTrace(t, "worker-tool-denied")))
	if err != nil || l.Events != 7 || l.Denied != 1 || l.Terminals["failed"] != 1 || l.Usage != (Usage{Input: 24, Uncached: 24, Output: 7}) {
		t.Fatalf("denied trace: %+v, %v", l, err)
	}
	l, err = Replay(bytes.NewReader(bundledTrace(t, "idempotent-replay")))
	if err != nil || l.Events != 2 || l.Duplicates != 1 || l.Conflicts != 1 {
		t.Fatalf("replay trace: %+v, %v", l, err)
	}
}

func TestRejectChangedTrace(t *testing.T) {
	trace := bundledTrace(t, "worker-tool-denied")
	lines := strings.Split(strings.TrimSpace(string(trace)), "\n")
	check := func(name string, index int, change func(map[string]any)) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			copied := append([]string(nil), lines...)
			var e map[string]any
			if err := json.Unmarshal([]byte(copied[index]), &e); err != nil {
				t.Fatal(err)
			}
			change(e)
			raw, err := json.Marshal(e)
			if err != nil {
				t.Fatal(err)
			}
			copied[index] = string(raw)
			if _, err = Replay(strings.NewReader(strings.Join(copied, "\n"))); err == nil {
				t.Fatal("accepted changed trace")
			}
		})
	}
	check("cross run", 1, func(e map[string]any) { e["run_id"] = "another-run" })
	check("cross epoch", 1, func(e map[string]any) { e["epoch"] = 1 })
	check("order", 1, func(e map[string]any) { e["seq"] = 1 })
	check("missing epoch", 0, func(e map[string]any) { delete(e, "epoch") })
	check("bad hash", 0, func(e map[string]any) { e["payload_sha256"] = "synthetic" })
	check("raw content", 0, func(e map[string]any) { e["prompt"] = rawMarker })
	check("missing ref size", 0, func(e map[string]any) {
		e["artifact_refs"] = []any{map[string]any{"artifact_hash": strings.Repeat("a", 64), "preview": ""}}
	})
	check("terminal disagrees", 5, func(e map[string]any) { e["terminal_status"] = "completed" })
	check("usage does not balance", 6, func(e map[string]any) { e["usage"].(map[string]any)["uncached_input_tokens"] = 9 })
	check("false duplicate", 1, func(e map[string]any) { e["event_id"] = "denied-1"; e["seq"] = 1; e["replay_outcome"] = "duplicate" })
	check("forbidden promotion", 1, func(e map[string]any) { e["event_type"] = "gate.verified" })
	if _, err := Replay(strings.NewReader(strings.Join(lines[:len(lines)-1], "\n"))); err == nil {
		t.Fatal("accepted truncated exchange")
	}
}

func TestGateRequiresEvidenceAndReview(t *testing.T) {
	store, err := storage.NewArtifactStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../contracts/fixtures/evidence-finding.json")
	if err != nil {
		t.Fatal(err)
	}
	var f finding
	if err = json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	test := func(want gateDecision) {
		t.Helper()
		got, err := evaluate(context.Background(), f, store)
		if err != nil || len(got) == 0 || got[len(got)-1] != want {
			t.Fatalf("decisions=%v err=%v want last=%v", got, err, want)
		}
	}
	test(gateDecision{"needs_human", "incomplete_fixture"})
	f.Spec.Mode = "stateful_mutating"
	test(gateDecision{"needs_human", "cleanup_missing"})
	f.State = "verified"
	test(gateDecision{"proposed", "worker_promotion_denied"})
}
