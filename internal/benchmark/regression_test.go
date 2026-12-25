package benchmark

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"aporia/internal/storage"
)

func exampleRegression(t *testing.T) (regressionFixture, []scenario) {
	t.Helper()
	t.Chdir("../..")
	specs, err := loadCases()
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range specs {
		if s.ID != "worker_tool_denied" {
			continue
		}
		return regressionFixture{Version: regressionVersion, Cases: []regressionCase{{
			ScenarioID: s.ID, ContractSHA256: s.definitionSHA256, SourcePassed: true, ObservedTerminal: "failed",
			Checkpoints: []string{"bridge.tool_call_denied", "bridge.response"},
		}}}, specs
	}
	t.Fatal("missing fixed case")
	return regressionFixture{}, nil
}

func TestCheckpointsHaveNoFreeTextOrRepeatedLabels(t *testing.T) {
	run := ArchiveRun{Events: []storage.Event{
		{EventType: "unregistered private text", Payload: json.RawMessage(`{"private":"contents"}`)},
		{EventType: "bridge.tool_call_denied", EventID: "private-id"},
		{EventType: "bridge.tool_call_denied"},
		{EventType: "bridge.response"},
	}}
	if got := checkpointsOf(run); !slices.Equal(got, []string{"bridge.tool_call_denied", "bridge.response"}) {
		t.Fatal(got)
	}
}

func TestRegressionFixtureValidation(t *testing.T) {
	f, specs := exampleRegression(t)
	data, err := json.Marshal(f)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"require_trace_digests", "REQUIRE_TRACE_DIGESTS"} {
		p := filepath.Join(t.TempDir(), "ambiguous.json")
		body := strings.Replace(string(data), `"require_trace_digests":false`, `"require_trace_digests":true,"`+key+`":false`, 1)
		if err := os.WriteFile(p, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := readRegression(p, specs); err == nil {
			t.Fatal("accepted ambiguous integrity requirement")
		}
	}
	tests := []struct {
		name   string
		change func(map[string]any, map[string]any)
	}{
		{"unregistered case", func(_, c map[string]any) { c["scenario_id"] = "unregistered" }},
		{"different definition", func(_, c map[string]any) { c["contract_sha256"] = strings.Repeat("0", 64) }},
		{"unregistered checkpoint", func(_, c map[string]any) { c["checkpoints"] = []string{"unregistered"} }},
		{"duplicate checkpoint", func(_, c map[string]any) { c["checkpoints"] = []string{"bridge.terminal", "bridge.terminal"} }},
		{"missing outcome", func(_, c map[string]any) { delete(c, "source_passed") }},
		{"unknown option", func(doc, _ map[string]any) { doc["ignore_checks"] = true }},
		{"duplicate case", func(doc, c map[string]any) { doc["cases"] = []any{c, c} }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var doc map[string]any
			if err := json.Unmarshal(data, &doc); err != nil {
				t.Fatal(err)
			}
			tc.change(doc, doc["cases"].([]any)[0].(map[string]any))
			b, err := json.Marshal(doc)
			if err != nil {
				t.Fatal(err)
			}
			p := filepath.Join(t.TempDir(), "fixture.json")
			if err = os.WriteFile(p, b, 0600); err != nil {
				t.Fatal(err)
			}
			if _, err = readRegression(p, specs); err == nil {
				t.Fatal("accepted invalid fixture")
			}
		})
	}
}

func TestConcurrentFixturePublication(t *testing.T) {
	f, specs := exampleRegression(t)
	out := t.TempDir()
	type written struct {
		path string
		err  error
	}
	const n = 6
	results := make(chan written, n)
	for range n {
		go func() { p, err := publishFixture(out, f); results <- written{p, err} }()
	}
	var path string
	for range n {
		r := <-results
		if r.err != nil || path != "" && path != r.path {
			t.Fatalf("%s %v", r.path, r.err)
		}
		path = r.path
	}
	entries, err := os.ReadDir(out)
	if err != nil || len(entries) != 1 {
		t.Fatalf("unexpected publication: %v %v", entries, err)
	}
	if _, err = readRegression(path, specs); err != nil {
		t.Fatal(err)
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.WriteString("\n"); err != nil {
		t.Fatal(err)
	}
	if err = file.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = readRegression(path, specs); err == nil {
		t.Fatal("accepted changed content in a content-addressed fixture")
	}
}
