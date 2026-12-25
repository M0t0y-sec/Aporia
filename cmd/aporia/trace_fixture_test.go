package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"aporia/internal/benchmark"
)

// Make an internally consistent synthetic report of two faults: a terminal
// notification arrives before usage, and an expected storage conflict is absent.
func failedArchiveCopy(t *testing.T, source string, summary benchmark.Summary, marker string) string {
	t.Helper()
	dir := t.TempDir()
	summary.Cases = slices.Clone(summary.Cases)
	if err := os.CopyFS(dir, os.DirFS(source)); err != nil {
		t.Fatal(err)
	}
	for i, c := range summary.Cases {
		if c.ID != "worker_no_tool" && c.ID != "event_conflict" {
			continue
		}
		path := filepath.Join(dir, "traces", c.ID+".jsonl")
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var rows []benchmark.TraceEvent
		for _, line := range bytes.Split(bytes.TrimSpace(b), []byte("\n")) {
			var row benchmark.TraceEvent
			if err := json.Unmarshal(line, &row); err != nil {
				t.Fatal(err)
			}
			rows = append(rows, row)
		}
		switch c.ID {
		case "worker_no_tool":
			if len(rows) != 4 || rows[1].Type != "bridge.usage" || rows[2].Type != "bridge.terminal" {
				t.Fatal("unexpected source trace")
			}
			rows[1], rows[2] = rows[2], rows[1]
			rows[1].Seq, rows[2].Seq = rows[2].Seq, rows[1].Seq
			rows[0].Summary = marker
			rows[0].EventID = marker + "-id"
			rows[0].Digest = strings.Repeat("f", 64)
		case "event_conflict":
			if len(rows) != 2 || rows[1].Outcome != "conflict" {
				t.Fatal("unexpected conflict trace")
			}
			rows = rows[:1]
			summary.Conflicts--
		}
		var data bytes.Buffer
		for _, row := range rows {
			if err := json.NewEncoder(&data).Encode(row); err != nil {
				t.Fatal(err)
			}
		}
		if err = os.WriteFile(path, data.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		summary.Cases[i].Passed = false
		summary.Cases[i].Error = marker + " diagnostic"
		summary.Cases[i].TraceSHA256 = fmt.Sprintf("%x", sha256.Sum256(data.Bytes()))
		summary.Passed--
		summary.Failed++
	}
	summary.GoldenMatch = false
	data, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "summary.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestTrace2FixtureRoundTrip(t *testing.T) {
	if _, err := exec.LookPath("bun"); err != nil {
		t.Skip("Bun is required to create an archive")
	}
	t.Chdir("../..")
	state := filepath.Join(t.TempDir(), "state")
	t.Setenv("APORIA_HOME", state)
	good, summary, err := benchmark.Run(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	failed := failedArchiveCopy(t, good, summary, "private-regression-canary")
	out := filepath.Join(t.TempDir(), "fixtures")
	invoke := func(args ...string) (string, error) {
		var stdout, stderr bytes.Buffer
		err := run(args, &stdout, &stderr)
		return strings.TrimSpace(stdout.String()), err
	}
	if p, err := invoke("trace2fixture", "-report", good, "-out", out); err != nil || p != "" {
		t.Fatalf("all-passing batch: %q %v", p, err)
	}
	if _, err = os.Stat(out); !os.IsNotExist(err) {
		t.Fatal("created an empty fixture directory")
	}
	if _, err = invoke("trace2fixture", "-report", good, "-run", "bench-worker-no-tool-001", "-out", out); err == nil {
		t.Fatal("accepted a positive control as a failure")
	}
	if _, err = invoke("trace2fixture", "-report", good, "-run", "missing", "-out", out); err == nil {
		t.Fatal("accepted an unknown run")
	}
	args := []string{"trace2fixture", "-report", failed, "-out", out}
	fixture, err := invoke(args...)
	if err != nil {
		t.Fatal(err)
	}
	repeated, err := invoke(args...)
	if err != nil || repeated != fixture {
		t.Fatalf("non-idempotent export: %s %v", repeated, err)
	}
	variant := failedArchiveCopy(t, good, summary, "different-private-data")
	same, err := invoke("trace2fixture", "-report", variant, "-out", out)
	if err != nil || same != fixture {
		t.Fatalf("excluded source data changed the export: %s %v", same, err)
	}
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{"private-regression-canary", "bench-worker-no-tool-001", strings.Repeat("f", 64), "latency_ms", "payload", "artifact_hash", "created_at"} {
		if bytes.Contains(raw, []byte(private)) {
			t.Fatalf("unexpected fixture field or value: %s", private)
		}
	}

	check := func(report string, wantPass bool) benchmark.RegressionCheck {
		t.Helper()
		data, err := invoke("replay", "-fixture", fixture, "-report", report)
		var result benchmark.RegressionCheck
		if (err == nil) != wantPass || json.Unmarshal([]byte(data), &result) != nil || result.Passed != wantPass || len(result.Cases) != 2 {
			t.Fatalf("regression check: %q %v", data, err)
		}
		return result
	}
	before := check(failed, false)
	after := check(good, true)
	if before.Cases[0].ScenarioID != "worker_no_tool" || before.Cases[1].ScenarioID != "event_conflict" || before.Cases[0].CheckpointsChanged {
		t.Fatal(before)
	}
	for _, c := range before.Cases {
		if c.Reason != "recorded_contract_failed" || c.Passed {
			t.Fatal(c)
		}
	}
	if !after.Cases[0].CheckpointsChanged || !after.Cases[0].Passed || !after.Cases[1].Passed {
		t.Fatal(after)
	}

	pinned, err := invoke("trace2fixture", "-report", good, "-out", out, "-run", "bench-worker-denied-001", "-require-digests")
	if err != nil {
		t.Fatal(err)
	}
	pinnedBytes, err := os.ReadFile(pinned)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Cases []struct {
			SourcePassed bool   `json:"source_passed"`
			Observed     string `json:"observed_terminal"`
		} `json:"cases"`
	}
	if err = json.Unmarshal(pinnedBytes, &doc); err != nil || len(doc.Cases) != 1 || !doc.Cases[0].SourcePassed || doc.Cases[0].Observed != "failed" {
		t.Fatal("expected denial classified incorrectly")
	}
	if _, err = invoke("replay", "-fixture", pinned, "-report", good); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"bench-deadline-001", "bench-cancel-001"} {
		p, err := invoke("trace2fixture", "-report", good, "-out", out, "-run", id)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = invoke("replay", "-fixture", p, "-report", good); err != nil {
			t.Fatal(err)
		}
	}
	legacy := t.TempDir()
	if err = os.CopyFS(legacy, os.DirFS(good)); err != nil {
		t.Fatal(err)
	}
	summary.TraceDigestAlgorithm = ""
	for i := range summary.Cases {
		summary.Cases[i].TraceSHA256 = ""
	}
	data, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(legacy, "summary.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	check(legacy, true)
	for _, command := range [][]string{
		{"replay", "-fixture", pinned, "-report", legacy},
		{"replay", "-fixture", fixture, "-report", legacy, "-require-digests"},
		{"trace2fixture", "-report", legacy, "-out", out, "-run", "bench-worker-denied-001", "-require-digests"},
		{"replay", "-trace", "unused", "-fixture", fixture, "-report", good},
	} {
		if _, err = invoke(command...); err == nil {
			t.Fatalf("unexpected success: %v", command)
		}
	}
	// Some runtime assertions (for example process cleanup) have no trace event.
	for i, c := range summary.Cases {
		if c.ID == "worker_no_tool" {
			summary.Cases[i].Passed = false
			break
		}
	}
	summary.Passed--
	summary.Failed++
	summary.GoldenMatch = false
	data, err = json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(legacy, "summary.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	if verdict := check(legacy, false).Cases[0]; verdict.Reason != "benchmark_assertion_failed" {
		t.Fatal(verdict)
	}
	trace := filepath.Join(good, "traces", "worker_tool_denied.jsonl")
	if err = os.WriteFile(trace, []byte(" "), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = invoke("trace2fixture", "-report", good, "-out", out, "-run", "bench-worker-denied-001"); err == nil || !strings.Contains(err.Error(), "digest mismatch") {
		t.Fatalf("accepted damaged input: %v", err)
	}
	if err = os.WriteFile(fixture, []byte("local edits"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = invoke(args...); err == nil {
		t.Fatal("overwrote a different fixture")
	}
	unchanged, err := os.ReadFile(fixture)
	if err != nil || !slices.Equal(unchanged, []byte("local edits")) {
		t.Fatal("lost existing fixture contents")
	}
	if _, err = os.Stat(state); !os.IsNotExist(err) {
		t.Fatal("opened the normal state directory")
	}
}
