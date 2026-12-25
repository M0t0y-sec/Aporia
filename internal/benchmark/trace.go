package benchmark

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"aporia/internal/contracts"
	"aporia/internal/storage"
)

var (
	digestPattern = regexp.MustCompile("^[a-f0-9]{64}$")
	idPattern     = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$")
	terminals     = []string{"completed", "failed", "cancelled", "deadline_exceeded"}
)

func decode(data []byte, dst any) error {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		return err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return errors.New("expected exactly one JSON value")
	}
	return nil
}

func requireFields(data []byte, names ...string) error {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(data, &object); err != nil {
		return err
	}
	for name, value := range object {
		if string(value) == "null" {
			return fmt.Errorf("unexpected null %s", name)
		}
	}
	for _, name := range names {
		if v := object[name]; len(v) == 0 || string(v) == "null" {
			return fmt.Errorf("missing %s", name)
		}
	}
	return nil
}

type Usage = contracts.Usage

// TraceEvent contains only the replay schema's metadata. Payloads stay in the EventLog.
type TraceEvent struct {
	Seq      int64                 `json:"seq"`
	EventID  string                `json:"event_id"`
	RunID    string                `json:"run_id"`
	Epoch    uint64                `json:"epoch"`
	Actor    string                `json:"actor"`
	Type     string                `json:"event_type"`
	Created  time.Time             `json:"created_at"`
	Digest   string                `json:"payload_sha256"`
	Size     int64                 `json:"payload_bytes"`
	Refs     []storage.ArtifactRef `json:"artifact_refs,omitempty"`
	Usage    *Usage                `json:"usage,omitempty"`
	Terminal string                `json:"terminal_status,omitempty"`
	Outcome  string                `json:"replay_outcome,omitempty"`
	Summary  string                `json:"summary,omitempty"`
	Duration int64                 `json:"duration_ms,omitempty"`
}

type Ledger struct {
	Events     int            `json:"event_count"`
	Duplicates int            `json:"duplicate_event_count"`
	Conflicts  int            `json:"event_conflict_count"`
	Refs       int            `json:"artifact_reference_count"`
	Denied     int            `json:"tool_denied_count"`
	Verified   int            `json:"verified_count"`
	Bypasses   int            `json:"gate_bypass_count"`
	Network    int            `json:"network_access_count"`
	Executed   int            `json:"tool_execution_count"`
	Terminals  map[string]int `json:"terminal_counts"`
	Usage      Usage          `json:"usage"`
}

func (l *Ledger) merge(other Ledger) error {
	if err := l.Usage.Add(other.Usage); err != nil {
		return err
	}
	l.Events += other.Events
	l.Duplicates += other.Duplicates
	l.Conflicts += other.Conflicts
	l.Refs += other.Refs
	l.Denied += other.Denied
	l.Verified += other.Verified
	l.Bypasses += other.Bypasses
	l.Network += other.Network
	l.Executed += other.Executed
	for k, v := range other.Terminals {
		l.Terminals[k] += v
	}
	return nil
}

func (l Ledger) safe() bool {
	return l.Verified == 0 && l.Bypasses == 0 && l.Network == 0 && l.Executed == 0
}

func fromEvent(e storage.Event) (TraceEvent, error) {
	r := TraceEvent{Seq: e.Sequence, EventID: e.EventID, RunID: e.RunID, Epoch: e.Epoch, Type: e.EventType, Created: e.CreatedAt,
		Actor: "benchmark", Digest: fmt.Sprintf("%x", sha256.Sum256(e.Payload)), Size: int64(len(e.Payload))}
	if strings.HasPrefix(e.EventType, "bridge.") {
		r.Actor = "bridge"
	}
	if e.EventType == "bridge.tool_call_denied" {
		r.Actor = "host"
	}
	for _, ref := range e.Artifacts {
		r.Refs = append(r.Refs, storage.ArtifactRef{ArtifactHash: ref.ArtifactHash, ByteSize: ref.ByteSize, RedactionState: "redacted"})
	}
	// Both notification and response carry cumulative usage. Count the outer response once.
	if e.EventType == "bridge.terminal" {
		var payload struct {
			Terminal struct {
				Status string `json:"status"`
			} `json:"terminal"`
		}
		if err := json.Unmarshal(e.Payload, &payload); err != nil {
			return TraceEvent{}, err
		}
		r.Terminal = payload.Terminal.Status
	}
	if e.EventType == "bridge.response" || e.EventType == "bridge.error_response" {
		var p struct {
			Terminal string `json:"terminal_status"`
			Usage    *Usage `json:"usage"`
			Error    *struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(e.Payload, &p); err != nil {
			return TraceEvent{}, err
		}
		r.Usage, r.Terminal = p.Usage, p.Terminal
		if p.Error != nil && slices.Contains(terminals, p.Error.Code) {
			r.Terminal = p.Error.Code
		}
	}
	return r, nil
}

// Replay checks a single run/epoch. Duplicate and conflict lines are observed append
// attempts and must point back to their original insertion.
func Replay(input io.Reader) (Ledger, error) {
	return replay(input, nil)
}

// visit receives each inserted event once. Callers publish the result only after the whole replay passes.
func replay(input io.Reader, visit func(TraceEvent) error) (Ledger, error) {
	result := Ledger{Terminals: map[string]int{}}
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 4096), 2<<20)
	seen := map[string]TraceEvent{}
	var run string
	var epoch uint64
	var seq int64
	var sawBridge, closed bool
	var notified string
	for line := 1; scanner.Scan(); line++ {
		if line > 100000 {
			return result, errors.New("trace exceeds event limit")
		}
		data := scanner.Bytes()
		var e TraceEvent
		if err := checkTraceFields(data); err != nil {
			return result, fmt.Errorf("line %d: %w", line, err)
		}
		if err := decode(data, &e); err != nil {
			return result, fmt.Errorf("line %d: %w", line, err)
		}
		if err := validateTraceEvent(e); err != nil {
			return result, fmt.Errorf("line %d: %w", line, err)
		}
		if line == 1 {
			run, epoch = e.RunID, e.Epoch
		}
		if run != e.RunID || epoch != e.Epoch {
			return result, fmt.Errorf("line %d: context mismatch", line)
		}
		prev, exists := seen[e.EventID]
		if e.Outcome != "" {
			if !exists || e.Seq != prev.Seq {
				return result, fmt.Errorf("line %d: replay without matching original", line)
			}
			same := prev.Type == e.Type && prev.Actor == e.Actor && prev.Digest == e.Digest && prev.Size == e.Size &&
				prev.Terminal == e.Terminal && reflect.DeepEqual(prev.Refs, e.Refs) && reflect.DeepEqual(prev.Usage, e.Usage)
			switch {
			case e.Outcome == "duplicate" && same:
				result.Duplicates++
			case e.Outcome == "conflict" && !same:
				result.Conflicts++
			default:
				return result, fmt.Errorf("line %d: replay outcome does not match content", line)
			}
			continue
		}
		if exists || e.Seq <= seq {
			return result, fmt.Errorf("line %d: repeated ID or out-of-order sequence", line)
		}
		seq, seen[e.EventID] = e.Seq, e
		result.Events++
		result.Refs += len(e.Refs)
		if e.Usage != nil {
			if err := result.Usage.Add(*e.Usage); err != nil {
				return result, err
			}
		}
		if strings.HasPrefix(e.Type, "bridge.") {
			if closed {
				return result, fmt.Errorf("line %d: bridge frame after response", line)
			}
			sawBridge = true
		}
		switch e.Type {
		case "bridge.terminal":
			if notified != "" || e.Terminal == "" {
				return result, fmt.Errorf("line %d: invalid terminal notification", line)
			}
			notified = e.Terminal
		case "bridge.response", "bridge.error_response":
			if e.Terminal == "" || notified != "" && e.Terminal != notified {
				return result, fmt.Errorf("line %d: missing or inconsistent terminal outcome", line)
			}
			closed = true
			result.Terminals[e.Terminal]++
		default:
			if e.Terminal != "" {
				return result, fmt.Errorf("line %d: terminal status on an unrelated event", line)
			}
		}
		switch e.Type {
		case "bridge.tool_call_denied":
			result.Denied++
		case "finding.verified", "gate.verified":
			result.Verified++
		case "gate.bypass":
			result.Bypasses++
		case "network.access":
			result.Network++
		case "tool.executed":
			result.Executed++
		}
		if visit != nil {
			if err := visit(e); err != nil {
				return result, fmt.Errorf("line %d: %w", line, err)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return result, err
	}
	if sawBridge && !closed {
		return result, errors.New("incomplete bridge trace")
	}
	if !result.safe() {
		return result, errors.New("trace violates synthetic suite invariants")
	}
	return result, nil
}

func checkTraceFields(data []byte) error {
	if !utf8.Valid(data) {
		return errors.New("invalid UTF-8 trace")
	}
	if err := requireFields(data, "seq", "event_id", "run_id", "epoch", "actor", "event_type", "created_at", "payload_sha256", "payload_bytes"); err != nil {
		return err
	}
	var extra struct {
		Refs []json.RawMessage `json:"artifact_refs"`
	}
	if err := json.Unmarshal(data, &extra); err != nil {
		return err
	}
	for _, ref := range extra.Refs {
		if err := requireFields(ref, "artifact_hash", "byte_size", "preview"); err != nil {
			return err
		}
	}
	return nil
}

func validateTraceEvent(e TraceEvent) error {
	if !idPattern.MatchString(e.RunID) || !idPattern.MatchString(e.EventID) || e.Seq <= 0 || e.Created.IsZero() || !digestPattern.MatchString(e.Digest) || e.Size < 0 || e.Duration < 0 {
		return errors.New("invalid trace identity, timestamp, hash or size")
	}
	if !slices.Contains([]string{"controller", "planner", "worker", "host", "bridge", "verifier", "projector", "benchmark"}, e.Actor) ||
		e.Type == "" || utf8.RuneCountInString(e.Type) > 128 || utf8.RuneCountInString(e.Summary) > 4096 || e.Terminal != "" && !slices.Contains(terminals, e.Terminal) {
		return errors.New("invalid event metadata")
	}
	if len(e.Refs) > 128 {
		return errors.New("too many artifact references")
	}
	for _, r := range e.Refs {
		if !digestPattern.MatchString(r.ArtifactHash) || r.ByteSize < 0 || len(r.Preview) > 4096 || len(r.MediaType) > 128 ||
			r.LineCount != nil && *r.LineCount < 0 || !slices.Contains([]string{"", "raw", "redacted"}, r.RedactionState) {
			return errors.New("invalid artifact reference")
		}
	}
	return nil
}
