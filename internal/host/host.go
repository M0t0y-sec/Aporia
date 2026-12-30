package host

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"sync"
	"unicode/utf8"

	"aporia/internal/contracts"
	"aporia/internal/storage"
)

const maxFrameBytes = 4 * 1024 * 1024

var ErrNotificationContext = errors.New("host: notification context mismatch")

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      string          `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      string          `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// RPCError is the structured JSON-RPC error payload shared with pi-bridge.
type RPCError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

type rpcError = RPCError

// ToolCallRequest is passed to an injected ToolExecutor for host-authorized execution.
type ToolCallRequest struct {
	CallbackID string
	RunID      string
	Epoch      uint64
	ToolName   string
	Arguments  map[string]any
	Attempt    int
}

// ToolCallResponse is returned by an injected ToolExecutor and forwarded to pi-bridge.
type ToolCallResponse struct {
	Status    string                `json:"status"`
	Summary   string                `json:"summary"`
	Artifacts []storage.ArtifactRef `json:"artifacts"`
	Error     *RPCError             `json:"error,omitempty"`
}

// ToolExecutor executes authorized tool callbacks on the Go host side.
// When Host.Executor is nil, Host stays fail-closed (v0.1 offline behavior).
type ToolExecutor interface {
	ExecuteTool(ctx context.Context, req ToolCallRequest) ToolCallResponse
}

type contextEnvelope struct {
	ProtocolVersion string `json:"protocol_version"`
	RequestID       string `json:"request_id"`
	RunID           string `json:"run_id"`
	Epoch           int64  `json:"epoch"`
	DeadlineMS      int64  `json:"deadline_ms"`
	Cancel          struct {
		Requested bool   `json:"requested"`
		Reason    string `json:"reason,omitempty"`
	} `json:"cancel"`
}

type callbackParams struct {
	Context   contextEnvelope `json:"context"`
	ToolName  string          `json:"tool_name"`
	Arguments map[string]any  `json:"arguments"`
	Attempt   int             `json:"attempt,omitempty"`
}

type callbackResult struct {
	Status    string                `json:"status"`
	Summary   string                `json:"summary"`
	Artifacts []storage.ArtifactRef `json:"artifacts"`
	Error     *rpcError             `json:"error,omitempty"`
}

type EventSink interface {
	AppendEvent(context.Context, storage.Event) (storage.AppendResult, error)
}

type Host struct {
	Input          io.Reader
	Output         io.Writer
	Store          EventSink
	RunID          string
	Epoch          uint64
	StopOnID       string
	Executor                 ToolExecutor
	OnNotification           func(method string, rawFrame []byte)
	SuppressDeltaPersistence bool
	LastResponse             json.RawMessage
	baseContext    contextEnvelope

	writeMu sync.Mutex
}

func New(input io.Reader, output io.Writer, store EventSink, runID string, epoch uint64) *Host {
	return &Host{
		Input:       input,
		Output:      output,
		Store:       store,
		RunID:       runID,
		Epoch:       epoch,
		baseContext: contextEnvelope{ProtocolVersion: "aporia.v0.1", RunID: runID, Epoch: int64(epoch)},
	}
}

// Serve reads protocol frames, persists bridge events and denies tool execution.
// It is intentionally a non-executing v0.1 host until a lab-only executor boundary exists.
func (host *Host) Serve(ctx context.Context) error {
	if host.Input == nil || host.Output == nil || host.Store == nil || host.RunID == "" {
		return errors.New("host: input, output, store and run id are required")
	}
	scanner := bufio.NewScanner(host.Input)
	scanner.Buffer(make([]byte, 4096), maxFrameBytes)
	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return err
		}
		frame := append([]byte(nil), scanner.Bytes()...)
		if len(bytes.TrimSpace(frame)) == 0 {
			continue
		}
		var envelope map[string]json.RawMessage
		if err := json.Unmarshal(frame, &envelope); err != nil {
			if err := host.write(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: "protocol_error", Message: "invalid JSON-RPC request"}}); err != nil {
				return err
			}
			continue
		}
		if rawMethod, ok := envelope["method"]; ok {
			var method string
			if err := json.Unmarshal(rawMethod, &method); err != nil || method == "" {
				return errors.New("host: invalid JSON-RPC method")
			}
			if _, hasID := envelope["id"]; !hasID {
				var notification struct {
					Params struct {
						Context contextEnvelope `json:"context"`
					} `json:"params"`
				}
				if err := json.Unmarshal(frame, &notification); err != nil || !host.contextMatches(notification.Params.Context) || notification.Params.Context.RequestID != host.StopOnID {
					return ErrNotificationContext
				}
				if !(host.SuppressDeltaPersistence && method == "worker_delta") {
					if err := host.persistBridgeMessage(ctx, method, summarizeNotification(method, frame)); err != nil {
						return err
					}
				}
				if host.OnNotification != nil {
					host.OnNotification(method, append([]byte(nil), frame...))
				}
				continue
			}
		} else {
			kind := ""
			if _, ok := envelope["error"]; ok {
				kind = "error_response"
			} else if _, ok := envelope["result"]; ok {
				kind = "response"
			}
			if kind != "" {
				var response rpcResponse
				if err := json.Unmarshal(frame, &response); err != nil {
					return errors.New("host: malformed response")
				}
				if response.ID != "" && response.ID != host.StopOnID {
					return errors.New("host: response id mismatch")
				}
				if err := host.persistBridgeMessage(ctx, kind, summarizeResponse(frame)); err != nil {
					return err
				}
				if host.StopOnID != "" && response.ID == host.StopOnID {
					host.LastResponse = append(json.RawMessage(nil), frame...)
					return nil
				}
				continue
			}
		}
		var request rpcRequest
		if err := json.Unmarshal(frame, &request); err != nil || request.JSONRPC != "2.0" {
			if err := host.write(rpcResponse{JSONRPC: "2.0", Error: &rpcError{Code: "protocol_error", Message: "invalid JSON-RPC request"}}); err != nil {
				return err
			}
			continue
		}
		if request.Method == "" {
			return errors.New("host: response has neither result nor error")
		}
		if request.ID == "" {
			return errors.New("host: notification path invariant failed")
		}
		if request.Method != "tool_call" {
			return errors.New("host: unexpected request from bridge")
		}
		if err := host.handleToolCall(ctx, request); err != nil {
			return err
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("host: read protocol: %w", err)
	}
	return nil
}

func (host *Host) handleToolCall(ctx context.Context, request rpcRequest) error {
	var params callbackParams
	if err := json.Unmarshal(request.Params, &params); err != nil {
		return host.write(rpcResponse{JSONRPC: "2.0", ID: request.ID, Error: &rpcError{Code: "protocol_error", Message: "invalid tool_call params"}})
	}
	if request.ID != params.Context.RequestID || !host.contextMatches(params.Context) {
		return host.write(rpcResponse{JSONRPC: "2.0", ID: request.ID, Error: &rpcError{Code: "protocol_error", Message: "tool callback context mismatch"}})
	}
	arguments, err := json.Marshal(params.Arguments)
	if err != nil {
		return err
	}
	argumentsHash := sha256.Sum256(arguments)
	safePayload, err := json.Marshal(map[string]any{
		"callback_id": request.ID, "parent_request_id": host.StopOnID,
		"run_id": params.Context.RunID, "epoch": params.Context.Epoch,
		"tool_name": params.ToolName, "attempt": params.Attempt,
		"arguments_sha256": hex.EncodeToString(argumentsHash[:]), "arguments_bytes": len(arguments),
	})
	if err != nil {
		return err
	}
	if host.Executor == nil {
		if err := host.persistBridgeMessage(ctx, request.Method, safePayload); err != nil {
			return err
		}
		result := callbackResult{
			Status:    "error",
			Summary:   "tool execution is disabled in the v0.1 host",
			Artifacts: []storage.ArtifactRef{},
			Error:     &rpcError{Code: "tool_error", Message: "no lab-only executor is configured", Retryable: false},
		}
		encoded, err := json.Marshal(result)
		if err != nil {
			return err
		}
		return host.write(rpcResponse{JSONRPC: "2.0", ID: request.ID, Result: encoded})
	}

	if err := host.persistBridgeEvent(ctx, "bridge.tool_call_requested", safePayload, nil); err != nil {
		return err
	}
	resp := host.Executor.ExecuteTool(ctx, ToolCallRequest{
		CallbackID: request.ID,
		RunID:      params.Context.RunID,
		Epoch:      uint64(params.Context.Epoch),
		ToolName:   params.ToolName,
		Arguments:  params.Arguments,
		Attempt:    params.Attempt,
	})
	if resp.Artifacts == nil {
		resp.Artifacts = []storage.ArtifactRef{}
	}
	switch resp.Status {
	case "ok", "error", "cancelled", "deadline_exceeded":
	default:
		resp.Status = "error"
		if resp.Error == nil {
			resp.Error = &rpcError{Code: "tool_error", Message: "executor returned invalid status", Retryable: false}
		}
	}
	resp.Summary = clipRunes(resp.Summary, 4096)

	summaryDigest := sha256.Sum256([]byte(resp.Summary))
	completedPayload, err := json.Marshal(map[string]any{
		"callback_id":       request.ID,
		"parent_request_id": host.StopOnID,
		"run_id":            params.Context.RunID,
		"epoch":             params.Context.Epoch,
		"tool_name":         params.ToolName,
		"attempt":           params.Attempt,
		"status":            resp.Status,
		"summary_sha256":    hex.EncodeToString(summaryDigest[:]),
		"summary_bytes":     len(resp.Summary),
		"artifact_count":    len(resp.Artifacts),
	})
	if err != nil {
		return err
	}
	if err := host.persistBridgeEvent(ctx, "bridge.tool_call_completed", completedPayload, resp.Artifacts); err != nil {
		return err
	}
	encoded, err := json.Marshal(callbackResult{
		Status:    resp.Status,
		Summary:   resp.Summary,
		Artifacts: resp.Artifacts,
		Error:     resp.Error,
	})
	if err != nil {
		return err
	}
	return host.write(rpcResponse{JSONRPC: "2.0", ID: request.ID, Result: encoded})
}

func clipRunes(value string, maxRunes int) string {
	if !utf8.ValidString(value) {
		value = string(bytes.ToValidUTF8([]byte(value), []byte("?")))
	}
	runes := []rune(value)
	if len(runes) <= maxRunes {
		return value
	}
	return string(runes[:maxRunes])
}

func (host *Host) contextMatches(value contextEnvelope) bool {
	return value.ProtocolVersion == "aporia.v0.1" && value.RunID == host.baseContext.RunID && value.Epoch == host.baseContext.Epoch
}

func (host *Host) persistBridgeMessage(ctx context.Context, kind string, payload json.RawMessage) error {
	if kind == "tool_call" {
		kind = "bridge.tool_call_denied"
	} else {
		kind = "bridge." + kind
	}
	return host.persistBridgeEvent(ctx, kind, payload, nil)
}

func (host *Host) persistBridgeEvent(ctx context.Context, eventType string, payload json.RawMessage, artifacts []storage.ArtifactRef) error {
	id, err := eventID()
	if err != nil {
		return err
	}
	_, err = host.Store.AppendEvent(ctx, storage.Event{
		EventID:   id,
		RunID:     host.RunID,
		EventType: eventType,
		Epoch:     host.Epoch,
		Payload:   append(json.RawMessage(nil), payload...),
		Artifacts: artifacts,
	})
	return err
}

func (host *Host) write(response rpcResponse) error {
	host.writeMu.Lock()
	defer host.writeMu.Unlock()
	if err := json.NewEncoder(host.Output).Encode(response); err != nil {
		return fmt.Errorf("host: write protocol: %w", err)
	}
	return nil
}

func eventID() (string, error) {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", fmt.Errorf("host: generate event id: %w", err)
	}
	return hex.EncodeToString(bytes[:]), nil
}

func summarizeNotification(method string, frame []byte) json.RawMessage {
	var envelope struct {
		Params struct {
			Context  contextEnvelope `json:"context"`
			ToolName string          `json:"tool_name"`
			Terminal json.RawMessage `json:"terminal"`
			Usage    json.RawMessage `json:"usage"`
			Error    json.RawMessage `json:"error"`
			Delta    string          `json:"delta"`
			Result   json.RawMessage `json:"result"`
		} `json:"params"`
	}
	if err := json.Unmarshal(frame, &envelope); err != nil {
		encoded, _ := json.Marshal(map[string]bool{"redacted": true})
		return encoded
	}
	envelope.Params.Context.Cancel.Reason = ""
	result := map[string]any{"method": method, "context": envelope.Params.Context}
	if envelope.Params.ToolName != "" {
		result["tool_name"] = envelope.Params.ToolName
	}
	if len(envelope.Params.Terminal) > 0 {
		var terminal struct {
			Status string `json:"status"`
		}
		if json.Unmarshal(envelope.Params.Terminal, &terminal) == nil {
			result["terminal"] = terminal
		}
	}
	if len(envelope.Params.Usage) > 0 {
		var usage contracts.Usage
		if json.Unmarshal(envelope.Params.Usage, &usage) == nil {
			result["usage"] = usage
		}
	}
	if len(envelope.Params.Error) > 0 {
		var e rpcError
		if json.Unmarshal(envelope.Params.Error, &e) == nil {
			result["error"] = auditError(e)
		}
	}
	if envelope.Params.Delta != "" {
		digest := sha256.Sum256([]byte(envelope.Params.Delta))
		result["delta_sha256"] = hex.EncodeToString(digest[:])
		result["delta_bytes"] = len([]byte(envelope.Params.Delta))
	}
	if len(envelope.Params.Result) > 0 {
		var toolResult struct {
			Status    string                `json:"status"`
			Artifacts []storage.ArtifactRef `json:"artifacts"`
			Error     *rpcError             `json:"error"`
		}
		_ = json.Unmarshal(envelope.Params.Result, &toolResult)
		entry := map[string]any{"status": toolResult.Status}
		if toolResult.Error != nil {
			entry["error"] = auditError(*toolResult.Error)
		}
		refs := make([]storage.ArtifactRef, 0, len(toolResult.Artifacts))
		for _, ref := range toolResult.Artifacts {
			refs = append(refs, storage.ArtifactRef{ArtifactHash: ref.ArtifactHash, ByteSize: ref.ByteSize, RedactionState: "redacted"})
		}
		entry["artifacts"] = refs
		result["tool_result"] = entry
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		encoded, _ = json.Marshal(map[string]bool{"redacted": true})
	}
	return encoded
}

func auditError(e rpcError) map[string]any {
	return map[string]any{"code": e.Code, "retryable": e.Retryable}
}

func summarizeResponse(frame []byte) json.RawMessage {
	digest := sha256.Sum256(frame)
	var response rpcResponse
	_ = json.Unmarshal(frame, &response)
	result := map[string]any{"response_id": response.ID, "response_sha256": hex.EncodeToString(digest[:]), "response_bytes": len(frame)}
	if response.Error != nil {
		result["error"] = auditError(*response.Error)
	}
	if len(response.Result) > 0 {
		result["result_sha256"] = fmt.Sprintf("%x", sha256.Sum256(response.Result))
		var outcome struct {
			Terminal struct {
				Status string `json:"status"`
			} `json:"terminal"`
			Usage *contracts.Usage `json:"usage"`
		}
		if json.Unmarshal(response.Result, &outcome) == nil {
			if outcome.Terminal.Status != "" {
				result["terminal_status"] = outcome.Terminal.Status
			}
			if outcome.Usage != nil {
				result["usage"] = outcome.Usage
			}
		}
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		encoded, _ = json.Marshal(map[string]bool{"redacted": true})
	}
	return encoded
}

// RunBridge starts the TypeScript bridge and terminates it with the host context.
func RunBridge(ctx context.Context, executable string, args []string, request []byte, host *Host, stderr io.Writer) error {
	if executable == "" || host == nil {
		return errors.New("host: bridge executable and host are required")
	}
	command := exec.CommandContext(ctx, executable, args...)
	var startRequest rpcRequest
	if err := json.Unmarshal(request, &startRequest); err != nil || startRequest.ID == "" || startRequest.JSONRPC != "2.0" {
		return errors.New("host: start request must be a JSON-RPC 2.0 request")
	}
	if len(request) > maxFrameBytes {
		return errors.New("host: start request exceeds frame limit")
	}
	var startParams struct {
		Context contextEnvelope `json:"context"`
	}
	if err := json.Unmarshal(startRequest.Params, &startParams); err != nil {
		return errors.New("host: start request context is invalid")
	}
	if startParams.Context.RequestID != startRequest.ID || startParams.Context.RunID != host.RunID || uint64(startParams.Context.Epoch) != host.Epoch || startParams.Context.ProtocolVersion != "aporia.v0.1" {
		return errors.New("host: start request context mismatch")
	}
	host.baseContext = startParams.Context
	compactRequest, err := json.Marshal(startRequest)
	if err != nil {
		return fmt.Errorf("host: encode start request: %w", err)
	}
	childInput, err := command.StdinPipe()
	if err != nil {
		return fmt.Errorf("host: create bridge stdin: %w", err)
	}
	childOutput, err := command.StdoutPipe()
	if err != nil {
		return fmt.Errorf("host: create bridge stdout: %w", err)
	}
	command.Stderr = stderr
	if err := command.Start(); err != nil {
		return fmt.Errorf("host: start bridge: %w", err)
	}
	host.Input = childOutput
	host.Output = childInput
	host.StopOnID = startRequest.ID
	if _, err := childInput.Write(append(compactRequest, '\n')); err != nil {
		_ = command.Process.Kill()
		_ = command.Wait()
		return fmt.Errorf("host: write bridge request: %w", err)
	}
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()
	serveErr := host.Serve(ctx)
	_ = childInput.Close()
	if serveErr != nil {
		_ = command.Process.Kill()
	}
	waitErr := <-done
	if serveErr != nil {
		return serveErr
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if waitErr != nil {
		return fmt.Errorf("host: bridge exited: %w", waitErr)
	}
	return nil
}
