package host

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"aporia/internal/storage"
)

type memorySink struct{ events []storage.Event }

func (sink *memorySink) AppendEvent(_ context.Context, event storage.Event) (storage.AppendResult, error) {
	sink.events = append(sink.events, event)
	return storage.AppendResult{Sequence: int64(len(sink.events)), Inserted: true}, nil
}

func TestHostPersistsEventsAndDeniesToolCalls(t *testing.T) {
	first := `{"jsonrpc":"2.0","method":"worker_delta","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-1","run_id":"run-1","epoch":1,"deadline_ms":1000,"cancel":{"requested":false}},"delta":"hello"}}`
	second := `{"jsonrpc":"2.0","id":"tool-1","method":"tool_call","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"tool-1","run_id":"run-1","epoch":1,"deadline_ms":1000,"cancel":{"requested":false}},"tool_name":"http_request","arguments":{"url":"https://fixture.invalid"}}}`
	sink := &memorySink{}
	var output bytes.Buffer
	protocolHost := New(strings.NewReader(first+"\n"+second+"\n"), &output, sink, "run-1", 1)
	protocolHost.StopOnID = "rpc-1"
	if err := protocolHost.Serve(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(sink.events) != 2 {
		t.Fatalf("persisted %d events, want 2", len(sink.events))
	}
	if sink.events[0].EventType != "bridge.worker_delta" || sink.events[1].EventType != "bridge.tool_call_denied" {
		t.Fatalf("unexpected event types: %#v", sink.events)
	}
	var response rpcResponse
	if err := json.Unmarshal(bytes.TrimSpace(output.Bytes()), &response); err != nil {
		t.Fatal(err)
	}
	var result callbackResult
	if err := json.Unmarshal(response.Result, &result); err != nil {
		t.Fatal(err)
	}
	if result.Status != "error" || result.Error == nil || result.Error.Code != "tool_error" {
		t.Fatalf("tool callback was not denied: %#v", result)
	}
	for _, event := range sink.events {
		if strings.Contains(string(event.Payload), "fixture.invalid") || strings.Contains(string(event.Payload), "hello") {
			t.Fatalf("raw callback content was persisted: %s", event.Payload)
		}
	}
}

func TestHostRejectsMalformedFrames(t *testing.T) {
	sink := &memorySink{}
	var output bytes.Buffer
	protocolHost := New(strings.NewReader("not-json\n"), &output, sink, "run-1", 0)
	if err := protocolHost.Serve(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(sink.events) != 0 {
		t.Fatalf("malformed frame persisted: %#v", sink.events)
	}
	if !strings.Contains(output.String(), "protocol_error") {
		t.Fatalf("missing protocol error: %s", output.String())
	}
}

func TestHostRejectsInvalidResponsesAndUnexpectedRequests(t *testing.T) {
	tests := []struct{ name, frame, wantError string }{
		{"missing response outcome", `{"jsonrpc":"2.0","id":"rpc-1"}`, "host: response has neither result nor error"},
		{"wrong response id", `{"jsonrpc":"2.0","id":"other","result":{}}`, "host: response id mismatch"},
		{"unknown request", `{"jsonrpc":"2.0","id":"rpc-1","method":"unknown","params":{}}`, "host: unexpected request from bridge"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			sink := &memorySink{}
			var output bytes.Buffer
			h := New(strings.NewReader(tc.frame), &output, sink, "run-1", 1)
			h.StopOnID = "rpc-1"
			if err := h.Serve(context.Background()); err == nil || err.Error() != tc.wantError {
				t.Fatalf("Serve returned %v, want %q", err, tc.wantError)
			}
			if len(sink.events) != 0 || output.Len() != 0 {
				t.Fatal("rejected frame produced an event or a callback response")
			}
		})
	}
}

type stubExecutor struct {
	called bool
	req    ToolCallRequest
	resp   ToolCallResponse
}

func (s *stubExecutor) ExecuteTool(_ context.Context, req ToolCallRequest) ToolCallResponse {
	s.called = true
	s.req = req
	return s.resp
}

func TestHostInvokesInjectedToolExecutorAndAttachesArtifactRefs(t *testing.T) {
	frame := `{"jsonrpc":"2.0","id":"tool-exec-1","method":"tool_call","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"tool-exec-1","run_id":"run-1","epoch":1,"deadline_ms":1000,"cancel":{"requested":false}},"tool_name":"http_request","arguments":{"url":"http://127.0.0.1:18080/ok"}}}`
	sink := &memorySink{}
	var output bytes.Buffer
	ref := storage.ArtifactRef{
		ArtifactHash:   strings.Repeat("a", 64),
		ByteSize:       1024,
		Preview:        "ok",
		MediaType:      "text/plain",
		RedactionState: "redacted",
	}
	exec := &stubExecutor{resp: ToolCallResponse{
		Status:    "ok",
		Summary:   "captured response",
		Artifacts: []storage.ArtifactRef{ref},
	}}
	h := New(strings.NewReader(frame+"\n"), &output, sink, "run-1", 1)
	h.StopOnID = "rpc-parent"
	h.Executor = exec
	if err := h.Serve(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !exec.called || exec.req.ToolName != "http_request" {
		t.Fatalf("expected executor call, got %+v", exec)
	}
	if len(sink.events) != 2 {
		t.Fatalf("expected 2 events, got %d", len(sink.events))
	}
	if sink.events[0].EventType != "bridge.tool_call_requested" || sink.events[1].EventType != "bridge.tool_call_completed" {
		t.Fatalf("unexpected events: %#v", sink.events)
	}
	if len(sink.events[1].Artifacts) != 1 || sink.events[1].Artifacts[0].ArtifactHash != ref.ArtifactHash {
		t.Fatalf("expected artifact ref attached to completed event: %#v", sink.events[1].Artifacts)
	}
	var resp rpcResponse
	if err := json.Unmarshal(bytes.TrimSpace(output.Bytes()), &resp); err != nil {
		t.Fatal(err)
	}
	var result callbackResult
	if err := json.Unmarshal(resp.Result, &result); err != nil {
		t.Fatal(err)
	}
	if result.Status != "ok" || len(result.Artifacts) != 1 {
		t.Fatalf("unexpected callback result: %#v", result)
	}
}

func TestHostSuppressDeltaPersistenceSkipsDeltaWriteButCallsOnNotification(t *testing.T) {
	deltaFrame := `{"jsonrpc":"2.0","method":"worker_delta","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-1","run_id":"run-1","epoch":1,"deadline_ms":1000,"cancel":{"requested":false}},"delta":"hello","channel":"content"}}`
	usageFrame := `{"jsonrpc":"2.0","method":"usage","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-1","run_id":"run-1","epoch":1,"deadline_ms":1000,"cancel":{"requested":false}},"usage":{"input_tokens":10,"cached_input_tokens":2,"uncached_input_tokens":8,"output_tokens":4}}}`
	sink := &memorySink{}
	var output bytes.Buffer
	var notified []string
	var rawNotified []string
	h := New(strings.NewReader(deltaFrame+"\n"+usageFrame+"\n"), &output, sink, "run-1", 1)
	h.StopOnID = "rpc-1"
	h.SuppressDeltaPersistence = true
	h.OnNotification = func(method string, rawFrame []byte) {
		notified = append(notified, method)
		rawNotified = append(rawNotified, string(rawFrame))
	}
	if err := h.Serve(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(sink.events) != 1 || sink.events[0].EventType != "bridge.usage" {
		t.Fatalf("expected only bridge.usage persisted, got %#v", sink.events)
	}
	if len(notified) != 2 || notified[0] != "worker_delta" || notified[1] != "usage" {
		t.Fatalf("expected both notifications delivered, got %v", notified)
	}
	if !strings.Contains(rawNotified[0], `"hello"`) {
		t.Fatalf("expected raw delta frame passed to OnNotification, got %s", rawNotified[0])
	}

	// Context mismatches must still fail closed even when SuppressDeltaPersistence is enabled.
	badFrame := `{"jsonrpc":"2.0","method":"worker_delta","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"wrong-req","run_id":"run-1","epoch":1,"deadline_ms":1000,"cancel":{"requested":false}},"delta":"bad"}}`
	badHost := New(strings.NewReader(badFrame+"\n"), &bytes.Buffer{}, &memorySink{}, "run-1", 1)
	badHost.StopOnID = "rpc-1"
	badHost.SuppressDeltaPersistence = true
	if err := badHost.Serve(context.Background()); err != ErrNotificationContext {
		t.Fatalf("expected ErrNotificationContext, got %v", err)
	}
}
