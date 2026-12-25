package benchmark

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"

	"aporia/internal/storage"
)

// Archive is a snapshot of one completed fixed-suite report. Event payloads
// contain trace metadata only; the report does not contain the original blobs.
type Archive struct {
	Integrity string
	Runs      []ArchiveRun
	Artifacts []ArchiveArtifact
}

type ArchiveRun struct {
	RunID      string          `json:"run_id"`
	ScenarioID string          `json:"scenario_id"`
	Epoch      uint64          `json:"epoch"`
	Passed     bool            `json:"passed"`
	LatencyMS  int64           `json:"latency_ms"`
	Ledger     Ledger          `json:"ledger"`
	Events     []storage.Event `json:"-"`
}

type ArchiveReference struct {
	RunID    string `json:"run_id"`
	EventID  string `json:"event_id"`
	Sequence int64  `json:"sequence"`
}

type ArchiveArtifact struct {
	storage.Artifact
	References []ArchiveReference `json:"references"`
}

func readMember(root *os.Root, name string, limit int64) ([]byte, error) {
	info, err := root.Stat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, fmt.Errorf("%s: expected a regular file of at most %d bytes", name, limit)
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err == nil && int64(len(data)) > limit {
		return nil, fmt.Errorf("%s: size limit exceeded", name)
	}
	return data, err
}

// LoadArchive reads only the summary and known trace names. The fixture manifest
// is taken from the local distribution, independently of the selected directory.
func LoadArchive(dir string) (*Archive, error) {
	specs, err := loadCases()
	if err != nil {
		return nil, err
	}
	return loadArchive(dir, specs)
}

func loadArchive(dir string, specs []scenario) (*Archive, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	data, err := readMember(root, "summary.json", 1<<20)
	if err != nil {
		return nil, err
	}
	var summary Summary
	if err = requireFields(data,
		"schema_version", "scenarios", "scenario_total", "scenario_passed", "scenario_failed", "scenario_skipped",
		"event_count", "duplicate_event_count", "event_conflict_count", "artifact_reference_count", "tool_denied_count",
		"terminal_counts", "usage", "verified_count", "gate_bypass_count", "network_access_count", "tool_execution_count",
	); err != nil {
		return nil, err
	}
	if err = decode(data, &summary); err != nil {
		return nil, fmt.Errorf("summary.json: %w", err)
	}
	var manifest struct {
		Algorithm json.RawMessage   `json:"trace_digest_algorithm"`
		Cases     []json.RawMessage `json:"scenarios"`
	}
	if err = json.Unmarshal(data, &manifest); err != nil {
		return nil, err
	}
	if summary.Schema != "aporia.benchmark.v0.1.summary" || summary.Total != len(specs) || summary.Skipped != 0 || len(summary.Cases) != len(specs) {
		return nil, errors.New("expected a complete v0.1 synthetic benchmark report")
	}
	archive := &Archive{Integrity: "legacy", Runs: make([]ArchiveRun, 0, len(specs)), Artifacts: []ArchiveArtifact{}}
	if manifest.Algorithm != nil {
		if summary.TraceDigestAlgorithm != "sha256" {
			return nil, errors.New("unknown trace digest algorithm")
		}
		archive.Integrity = "sha256"
	}
	total := Ledger{Terminals: map[string]int{}}
	indices := map[string]int{}
	passed := 0
	for i, spec := range specs {
		if err := requireFields(manifest.Cases[i], "scenario_id", "passed", "latency_ms"); err != nil {
			return nil, fmt.Errorf("%s: %w", spec.ID, err)
		}
		result := summary.Cases[i]
		if result.ID != spec.ID || result.Latency < 0 {
			return nil, fmt.Errorf("invalid case entry for %s", spec.ID)
		}
		data, err := readMember(root, "traces/"+spec.ID+".jsonl", 16<<20)
		if err != nil {
			return nil, err
		}
		if archive.Integrity == "sha256" {
			if fmt.Sprintf("%x", sha256.Sum256(data)) != result.TraceSHA256 {
				return nil, fmt.Errorf("%s: trace digest mismatch", spec.ID)
			}
		} else if result.TraceSHA256 != "" {
			return nil, fmt.Errorf("%s: missing digest algorithm", spec.ID)
		}
		run := ArchiveRun{RunID: spec.Run, ScenarioID: spec.ID, Epoch: spec.Epoch, Passed: result.Passed, LatencyMS: result.Latency, Events: []storage.Event{}}
		run.Ledger, err = replay(bytes.NewReader(data), func(row TraceEvent) error {
			if row.RunID != spec.Run || row.Epoch != spec.Epoch {
				return errors.New("trace context differs from fixture")
			}
			event, err := archive.event(row, indices)
			if err != nil {
				return err
			}
			run.Events = append(run.Events, event)
			return nil
		})
		if err != nil {
			return nil, fmt.Errorf("%s: %w", spec.ID, err)
		}
		if result.Passed {
			passed++
			if spec.Terminal != "" && run.Ledger.Terminals[spec.Terminal] != 1 {
				return nil, fmt.Errorf("%s: unexpected terminal outcome", spec.ID)
			}
			if spec.Persisted != nil && run.Ledger.Events != *spec.Persisted || spec.Persisted == nil && run.Ledger.Events == 0 {
				return nil, fmt.Errorf("%s: missing or unexpected persisted events", spec.ID)
			}
		}
		if err = total.merge(run.Ledger); err != nil {
			return nil, err
		}
		archive.Runs = append(archive.Runs, run)
	}
	if passed != summary.Passed || len(specs)-passed != summary.Failed || !reflect.DeepEqual(total, summary.Ledger) {
		return nil, errors.New("recorded outcomes or trace ledger differ from summary.json")
	}
	return archive, nil
}

func (a *Archive) event(row TraceEvent, indices map[string]int) (storage.Event, error) {
	metadata := struct {
		Actor    string `json:"actor"`
		Digest   string `json:"payload_sha256"`
		Size     int64  `json:"payload_bytes"`
		Terminal string `json:"terminal_status,omitempty"`
		Usage    *Usage `json:"usage,omitempty"`
	}{row.Actor, row.Digest, row.Size, row.Terminal, row.Usage}
	payload, err := json.Marshal(metadata)
	if err != nil {
		return storage.Event{}, err
	}
	event := storage.Event{
		Sequence: row.Seq, EventID: row.EventID, RunID: row.RunID, EventType: row.Type,
		Epoch: row.Epoch, CreatedAt: row.Created, Payload: payload,
	}
	for _, ref := range row.Refs {
		i, ok := indices[ref.ArtifactHash]
		if !ok {
			i = len(a.Artifacts)
			indices[ref.ArtifactHash] = i
			a.Artifacts = append(a.Artifacts, ArchiveArtifact{Artifact: storage.Artifact{ArtifactHash: ref.ArtifactHash, ByteSize: ref.ByteSize}})
		}
		item := &a.Artifacts[i]
		if item.ByteSize != ref.ByteSize {
			return storage.Event{}, errors.New("inconsistent artifact byte size")
		}
		item.References = append(item.References, ArchiveReference{row.RunID, row.EventID, row.Seq})
		event.Artifacts = append(event.Artifacts, storage.ArtifactRef{ArtifactHash: ref.ArtifactHash, ByteSize: ref.ByteSize, RedactionState: "redacted"})
	}
	return event, nil
}
