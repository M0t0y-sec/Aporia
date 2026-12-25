package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"aporia/internal/benchmark"
)

func TestOfflineBenchmarkCLI(t *testing.T) {
	if _, err := exec.LookPath("bun"); err != nil {
		t.Skip("the CLI protocol fixtures require Bun")
	}
	t.Chdir("../..")
	dir := t.TempDir()
	state := filepath.Join(dir, "normal-state")
	t.Setenv("APORIA_HOME", state)
	var stdout, stderr bytes.Buffer
	if err := run([]string{"benchmark", "-out", dir}, &stdout, &stderr); err != nil {
		t.Fatalf("%v: %s", err, stdout.Bytes())
	}
	var summary benchmark.Summary
	if err := json.Unmarshal(stdout.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if summary.Passed != 12 || !summary.GoldenMatch || len(summary.Cases) != 12 {
		t.Fatalf("incomplete report: %s", stdout.Bytes())
	}
	traces, err := filepath.Glob(filepath.Join(dir, "run-*", "traces", "worker_tool_denied.jsonl"))
	if err != nil || len(traces) != 1 {
		t.Fatalf("missing trace: %v", err)
	}
	stdout.Reset()
	if err := run([]string{"replay", "-trace", traces[0]}, &stdout, &stderr); err != nil {
		t.Fatal(err)
	}
	var replay benchmark.Ledger
	if err := json.Unmarshal(stdout.Bytes(), &replay); err != nil {
		t.Fatal(err)
	}
	if replay.Denied != 1 || replay.Events != 7 || replay.Terminals["failed"] != 1 {
		t.Fatalf("wrong ledger: %s", stdout.Bytes())
	}
	if _, err = os.Stat(state); !os.IsNotExist(err) {
		t.Fatal("offline commands opened the normal state directory")
	}
}
