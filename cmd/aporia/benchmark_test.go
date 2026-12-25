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
	t.Run("saved protocol regressions", func(t *testing.T) {
		fixtures, err := filepath.Glob(filepath.Join("benchmarks", "regressions", "regression-*", "fixture.json"))
		if err != nil {
			t.Fatal(err)
		}
		report := filepath.Dir(filepath.Dir(traces[0]))
		for _, path := range fixtures {
			t.Run(filepath.Base(filepath.Dir(path)), func(t *testing.T) {
				var result bytes.Buffer
				if err := run([]string{"replay", "-fixture", path, "-report", report}, &result, &stderr); err != nil {
					t.Fatalf("%v: %s", err, result.Bytes())
				}
			})
		}
	})
	t.Run("archive integrity and legacy reports", func(t *testing.T) {
		node, err := exec.LookPath("node")
		if err != nil {
			t.Skip("Node is required for the contract checker")
		}
		trace := traces[0]
		reportDir := filepath.Dir(filepath.Dir(trace))
		verify := func(wantError string) {
			t.Helper()
			output, err := exec.Command(node, "contracts/test-contracts.mjs", reportDir).CombinedOutput()
			if wantError == "" {
				if err != nil {
					t.Fatalf("archive validation: %v: %s", err, output)
				}
			} else if err == nil || !bytes.Contains(output, []byte(wantError)) {
				t.Fatalf("expected %q, got %v: %s", wantError, err, output)
			}
		}
		verify("")
		original, err := os.ReadFile(trace)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(trace, append(original, '\n'), 0600); err != nil {
			t.Fatal(err)
		}
		verify("trace_sha256 mismatch")
		if err = os.WriteFile(trace, original, 0600); err != nil {
			t.Fatal(err)
		}
		summary.TraceDigestAlgorithm = ""
		for i := range summary.Cases {
			summary.Cases[i].TraceSHA256 = ""
		}
		legacy, err := json.Marshal(summary)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(reportDir, "summary.json"), legacy, 0600); err != nil {
			t.Fatal(err)
		}
		verify("")
		if err = os.WriteFile(trace, nil, 0600); err != nil {
			t.Fatal(err)
		}
		verify("missing recorded events")
	})
}
