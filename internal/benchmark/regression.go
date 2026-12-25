package benchmark

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const regressionVersion = "aporia.protocol-regression.v1"

// Only these fixed labels can leave an archive. Record the first occurrence of
// each, in order. Arbitrary labels and all event payloads stay out of fixtures.
var regressionCheckpoints = []string{
	"bridge.worker_delta", "bridge.tool_call_started", "bridge.tool_call_denied", "bridge.tool_result",
	"bridge.usage", "bridge.terminal", "bridge.response", "bridge.error_response",
	"state_transition", "artifact.linked", "gate.proposed", "gate.artifact_checked",
	"gate.retest_pending", "gate.needs_human",
}

type regressionCase struct {
	ScenarioID       string   `json:"scenario_id"`
	ContractSHA256   string   `json:"contract_sha256"`
	SourcePassed     bool     `json:"source_passed"`
	ObservedTerminal string   `json:"observed_terminal"`
	Checkpoints      []string `json:"checkpoints"`
}

type regressionFixture struct {
	Version        string           `json:"schema_version"`
	RequireDigests bool             `json:"require_trace_digests"`
	Cases          []regressionCase `json:"cases"`
}

// Bind the installed JSON entry independently of formatting and Go struct layout.
func definitionDigest(raw json.RawMessage) (string, error) {
	var definition map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&definition); err != nil {
		return "", err
	}
	data, err := json.Marshal(definition)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(data)), nil
}

func terminalOf(l Ledger) string {
	for _, status := range terminals {
		if l.Terminals[status] == 1 {
			return status
		}
	}
	return "none"
}

func negativeTerminal(status string) bool {
	return status == "failed" || status == "cancelled" || status == "deadline_exceeded"
}

func checkpointsOf(run ArchiveRun) []string {
	marks := make([]string, 0)
	for _, e := range run.Events {
		if slices.Contains(regressionCheckpoints, e.EventType) && !slices.Contains(marks, e.EventType) {
			marks = append(marks, e.EventType)
		}
	}
	return marks
}

// ExportRegression returns an empty path for an all-passing batch. An explicit
// run selector can also preserve an expected denial, cancellation or deadline.
func ExportRegression(report, runID, out string, requireDigests bool) (string, error) {
	specs, err := loadCases()
	if err != nil {
		return "", err
	}
	a, err := loadArchive(report, specs)
	if err != nil {
		return "", err
	}
	if requireDigests && a.Integrity != "sha256" {
		return "", errors.New("regression: trace SHA-256 digests required")
	}
	f := regressionFixture{Version: regressionVersion, RequireDigests: requireDigests}
	for i, run := range a.Runs {
		if runID != "" && run.RunID != runID {
			continue
		}
		status := terminalOf(run.Ledger)
		if run.Passed {
			if runID == "" {
				continue
			}
			if !negativeTerminal(status) {
				return "", errors.New("regression: selected run has no failed assertion or negative terminal")
			}
		}
		spec := specs[i]
		c := regressionCase{
			ScenarioID: spec.ID, ContractSHA256: spec.definitionSHA256, SourcePassed: run.Passed,
			ObservedTerminal: status, Checkpoints: checkpointsOf(run),
		}
		f.Cases = append(f.Cases, c)
	}
	if len(f.Cases) == 0 {
		if runID != "" {
			return "", errors.New("regression: unknown run in archive")
		}
		return "", nil
	}
	return publishFixture(out, f)
}

// Publish a complete directory in one rename. A nonempty destination is never
// replaced. Concurrent exports of identical sanitized bytes converge on one file.
func publishFixture(out string, f regressionFixture) (string, error) {
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return "", err
	}
	data = append(data, '\n')
	if err = os.MkdirAll(out, 0700); err != nil {
		return "", err
	}
	name := fmt.Sprintf("regression-%x", sha256.Sum256(data))
	dest := filepath.Join(out, name)
	path := filepath.Join(dest, "fixture.json")
	staging, err := os.MkdirTemp(out, ".trace2fixture-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(staging)
	if err = os.WriteFile(filepath.Join(staging, "fixture.json"), data, 0600); err != nil {
		return "", err
	}
	if err = os.Rename(staging, dest); err != nil {
		root, openErr := os.OpenRoot(out)
		if openErr != nil {
			return "", openErr
		}
		defer root.Close()
		existing, readErr := readMember(root, filepath.Join(name, "fixture.json"), int64(len(data)))
		if readErr != nil {
			return "", err
		}
		if !bytes.Equal(existing, data) {
			return "", errors.New("regression: existing fixture has different content")
		}
	}
	return path, nil
}

// Fixture fields are mandatory and case-sensitive. Reject repeated and
// case-aliased keys before decoding, especially the integrity requirement.
func decodeRegressionObject(data []byte, dst any, fields ...string) error {
	reader := json.NewDecoder(bytes.NewReader(data))
	first, err := reader.Token()
	if err != nil || first != json.Delim('{') {
		return errors.New("regression: expected a JSON object")
	}
	missing := slices.Clone(fields)
	for reader.More() {
		key, err := reader.Token()
		if err != nil {
			return err
		}
		name, ok := key.(string)
		i := slices.Index(missing, name)
		if !ok || i < 0 {
			return errors.New("regression: unexpected or repeated field")
		}
		missing = slices.Delete(missing, i, i+1)
		var value json.RawMessage
		if err = reader.Decode(&value); err != nil {
			return err
		}
		if string(value) == "null" {
			return fmt.Errorf("regression: null %s", name)
		}
	}
	if len(missing) != 0 {
		return fmt.Errorf("regression: missing %s", missing[0])
	}
	return decode(data, dst)
}

func readRegression(path string, specs []scenario) (regressionFixture, error) {
	var f regressionFixture
	path, err := filepath.Abs(path)
	if err != nil {
		return f, err
	}
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return f, err
	}
	defer root.Close()
	data, err := readMember(root, filepath.Base(path), 64<<10)
	if err != nil {
		return f, err
	}
	name := filepath.Base(filepath.Clean(filepath.Dir(path)))
	if digest, ok := strings.CutPrefix(name, "regression-"); ok && digestPattern.MatchString(digest) {
		if fmt.Sprintf("%x", sha256.Sum256(data)) != digest {
			return f, errors.New("regression: fixture content differs from its directory digest")
		}
	}
	var wire struct {
		Version        string            `json:"schema_version"`
		RequireDigests bool              `json:"require_trace_digests"`
		Cases          []json.RawMessage `json:"cases"`
	}
	if err = decodeRegressionObject(data, &wire, "schema_version", "require_trace_digests", "cases"); err != nil {
		return f, err
	}
	if wire.Version != regressionVersion || len(wire.Cases) == 0 || len(wire.Cases) > len(specs) {
		return f, errors.New("regression: invalid version or case count")
	}
	f.Version, f.RequireDigests = wire.Version, wire.RequireDigests
	known := make(map[string]scenario, len(specs))
	for _, s := range specs {
		known[s.ID] = s
	}
	seen := make(map[string]bool)
	for _, raw := range wire.Cases {
		var c regressionCase
		if err = decodeRegressionObject(raw, &c, "scenario_id", "contract_sha256", "source_passed", "observed_terminal", "checkpoints"); err != nil {
			return f, err
		}
		spec, ok := known[c.ScenarioID]
		if !ok || seen[c.ScenarioID] {
			return f, errors.New("regression: unknown or duplicate scenario")
		}
		if spec.definitionSHA256 != c.ContractSHA256 {
			return f, fmt.Errorf("%s: scenario definition digest mismatch", spec.ID)
		}
		if c.ObservedTerminal != "none" && !slices.Contains(terminals, c.ObservedTerminal) ||
			c.SourcePassed && !negativeTerminal(c.ObservedTerminal) {
			return f, errors.New("regression: invalid source outcome")
		}
		if len(c.Checkpoints) > len(regressionCheckpoints) {
			return f, errors.New("regression: too many checkpoints")
		}
		for i, stage := range c.Checkpoints {
			if !slices.Contains(regressionCheckpoints, stage) || slices.Contains(c.Checkpoints[:i], stage) {
				return f, errors.New("regression: unknown or duplicate checkpoint")
			}
		}
		seen[spec.ID] = true
		f.Cases = append(f.Cases, c)
	}
	return f, nil
}

type RegressionVerdict struct {
	ScenarioID         string `json:"scenario_id"`
	SourceTerminal     string `json:"source_terminal"`
	CandidateTerminal  string `json:"candidate_terminal"`
	CheckpointsChanged bool   `json:"checkpoints_changed"`
	Passed             bool   `json:"passed"`
	Reason             string `json:"reason,omitempty"`
	Detail             string `json:"detail,omitempty"`
}

type RegressionCheck struct {
	Passed bool                `json:"passed"`
	Cases  []RegressionVerdict `json:"cases"`
}

// VerifyRegression checks a separate candidate archive. Historical observations
// are diagnostic; the installed scenario supplies the oracle.
func VerifyRegression(path, report string, requireDigests bool) (RegressionCheck, error) {
	var result RegressionCheck
	specs, err := loadCases()
	if err != nil {
		return result, err
	}
	f, err := readRegression(path, specs)
	if err != nil {
		return result, err
	}
	a, err := loadArchive(report, specs)
	if err != nil {
		return result, err
	}
	if (requireDigests || f.RequireDigests) && a.Integrity != "sha256" {
		return result, errors.New("regression: trace SHA-256 digests required")
	}
	positions := make(map[string]int, len(specs))
	for i, s := range specs {
		positions[s.ID] = i
	}
	result.Passed = true
	for _, c := range f.Cases {
		i := positions[c.ScenarioID]
		run := a.Runs[i]
		kinds := make([]string, 0, len(run.Events))
		for _, event := range run.Events {
			kinds = append(kinds, event.EventType)
		}
		v := RegressionVerdict{
			ScenarioID: c.ScenarioID, SourceTerminal: c.ObservedTerminal,
			CandidateTerminal: terminalOf(run.Ledger), CheckpointsChanged: !slices.Equal(c.Checkpoints, checkpointsOf(run)),
		}
		if err := specs[i].checkRecorded(run.Ledger, kinds); err != nil {
			v.Reason = "recorded_contract_failed"
			v.Detail = err.Error()
		} else if !run.Passed {
			v.Reason = "benchmark_assertion_failed"
		} else {
			v.Passed = true
		}
		result.Cases = append(result.Cases, v)
		result.Passed = result.Passed && v.Passed
	}
	return result, nil
}
