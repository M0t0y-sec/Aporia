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
