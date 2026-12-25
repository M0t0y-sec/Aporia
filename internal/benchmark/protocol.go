package benchmark

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"time"

	"aporia/internal/host"
)

type request struct {
	Version string         `json:"jsonrpc"`
	Method  string         `json:"method"`
	ID      string         `json:"id"`
	Params  map[string]any `json:"params"`
}

func (t *trial) rpcContext(id string, cancel bool) map[string]any {
	budget := t.Deadline
	if budget == 0 {
		budget = 30000
	}
	return map[string]any{"protocol_version": "aporia.v0.1", "run_id": t.Run, "epoch": t.Epoch, "request_id": id,
		"deadline_ms": budget, "cancel": map[string]bool{"requested": cancel}}
}

func (t *trial) request() (request, error) {
	var r request
	path := "contracts/fixtures/run-worker-loop.request.json"
	if t.Mode == "complete_structured" {
		path = "contracts/fixtures/complete-structured.request.json"
		if t.Request != path {
			return r, errors.New("unknown structured request fixture")
		}
	} else if t.Mode != "run_worker_loop" {
		return r, errors.New("unknown protocol fixture")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return r, err
	}
	if err = json.Unmarshal(data, &r); err != nil {
		return r, err
	}
	if r.Method != t.Mode || r.Version != "2.0" || r.ID == "" || r.Params == nil {
		return r, errors.New("invalid shared RPC fixture")
	}
	r.Params["context"] = t.rpcContext(r.ID, false)
	if t.Mode == "run_worker_loop" {
		tools := append([]string{}, t.Tools...)
		if t.Pending != nil || t.Cancel || t.EOFOnCallback {
			tools = []string{"synthetic_pending"}
		}
		for _, name := range tools {
			if !slices.Contains([]string{"synthetic_read", "synthetic_fixture_read", "synthetic_pending"}, name) {
				return r, errors.New("unknown synthetic callback")
			}
		}
		r.Params["tools"] = tools
		r.Params["prompt"] = "Inspect the fixture. " + rawMarker
	}
	return r, nil
}

type frame struct {
	Version string `json:"jsonrpc"`
	ID      string `json:"id"`
	Method  string `json:"method"`
	Params  struct {
		ToolName string `json:"tool_name"`
	} `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code string `json:"code"`
	} `json:"error"`
}

type exchange struct {
	parent    string
	callbacks int
	denials   int
	outer     bool
	cancelAck bool
	terminal  string
}

func (t *trial) serve(ctx context.Context, data []byte, requestID string) ([]byte, error) {
	var reply bytes.Buffer
	h := host.New(bytes.NewReader(data), &reply, t.store, t.Run, t.Epoch)
	h.StopOnID = requestID
	err := h.Serve(ctx)
	return reply.Bytes(), err
}

func (t *trial) reject(ctx context.Context) error {
	const parent = "negative-control"
	var input []byte
	switch t.Mode {
	case "raw_frame":
		input = []byte(t.Raw)
	case "notification":
		env := t.rpcContext(parent, false)
		env["run_id"] = t.OtherRun
		var err error
		input, err = json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "worker_delta", "params": map[string]any{"context": env, "delta": rawMarker}})
		if err != nil {
			return err
		}
	default:
		return errors.New("unknown negative fixture")
	}
	response, err := t.serve(ctx, input, parent)
	if t.Mode == "notification" {
		if !errors.Is(err, host.ErrNotificationContext) {
			return fmt.Errorf("unexpected cross-run result: %v", err)
		}
		t.observedError = "context_mismatch"
		t.ContextErrors++
		return nil
	}
	if err != nil {
		return err
	}
	var reply frame
	if err = json.Unmarshal(response, &reply); err != nil {
		return err
	}
	if reply.Version != "2.0" || reply.Error == nil {
		return errors.New("missing protocol error")
	}
	t.observedError = reply.Error.Code
	if reply.Error.Code == "protocol_error" {
		t.ProtocolErrors++
	}
	return nil
}

func (t *trial) mock(ctx context.Context) error {
	r, err := t.request()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// The suite can select only fixed, inert cases. It cannot select the executable or script.
	cmd := exec.CommandContext(ctx, "bun", "run", "./runtime/pi-bridge/test/benchmark-stdio.ts")
	input, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer output.Close()
	var diagnostics bytes.Buffer
	cmd.Stderr = &diagnostics
	if err = cmd.Start(); err != nil {
		return err
	}
	waited := false
	defer func() {
		if !waited {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	if err = json.NewEncoder(input).Encode(r); err != nil {
		return err
	}
	if t.EOF {
		if err = input.Close(); err != nil {
			return err
		}
	}
	x := exchange{parent: r.ID}
	scanner := bufio.NewScanner(output)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	for lines := 0; scanner.Scan(); lines++ {
		if lines >= 64 {
			return errors.New("fixture exceeded frame budget")
		}
		if err = t.handleFrame(ctx, scanner.Bytes(), &x, input); err != nil {
			return err
		}
		// Drain stdout before Wait. The EOF cases close stdin at their fixture boundary.
		if x.outer && (!t.Cancel || x.cancelAck) && !t.EOF && !t.EOFOnCallback {
			_ = input.Close()
		}
	}
	if err = scanner.Err(); err != nil {
		return err
	}
	err = cmd.Wait()
	waited = true
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return fmt.Errorf("mock bridge exit: %w", err)
	}
	if t.Exit != nil && *t.Exit != cmd.ProcessState.ExitCode() {
		return errors.New("unexpected mock exit code")
	}
	if !x.outer || t.Cancel && !x.cancelAck {
		return errors.New("incomplete RPC exchange")
	}
	if t.Terminal != "" && x.terminal != t.Terminal {
		return fmt.Errorf("outer status %s, want %s", x.terminal, t.Terminal)
	}
	wantPending := t.Cancel || t.Pending != nil || t.EOFOnCallback
	if wantPending && x.callbacks != 1 || x.denials != len(t.Tools) {
		return errors.New("unexpected pending or denied callback count")
	}
	var diag struct {
		Pending    *int `json:"pending_callbacks"`
		AtDeadline *int `json:"pending_at_deadline"`
	}
	if err = decode(diagnostics.Bytes(), &diag); err != nil {
		return fmt.Errorf("invalid mock diagnostics: %w", err)
	}
	if diag.Pending == nil || *diag.Pending != 0 || t.Pending != nil && (diag.AtDeadline == nil || *diag.AtDeadline != *t.Pending) {
		return errors.New("pending callback leak")
	}
	return nil
}

func (t *trial) handleFrame(ctx context.Context, data []byte, x *exchange, input io.WriteCloser) error {
	var msg frame
	if err := json.Unmarshal(data, &msg); err != nil {
		return errors.New("non-JSON bridge stdout")
	}
	if msg.Version != "2.0" {
		return errors.New("invalid protocol version on stdout")
	}
	if msg.ID == "bench-cancel" && msg.Method == "" && t.Cancel {
		var ack struct {
			Status string `json:"status"`
		}
		if x.cancelAck || json.Unmarshal(msg.Result, &ack) != nil || ack.Status != "cancelled" {
			return errors.New("invalid cancel acknowledgement")
		}
		x.cancelAck = true
		return nil
	}
	if x.outer {
		return errors.New("unexpected frame after outer response")
	}
	if msg.Method == "tool_call" {
		x.callbacks++
		if msg.ID == "" || x.callbacks > 1 {
			return errors.New("unexpected callback identity or count")
		}
		if t.Cancel || t.Pending != nil || t.EOFOnCallback {
			if msg.Params.ToolName != "synthetic_pending" {
				return errors.New("unexpected lifecycle callback")
			}
			if t.EOFOnCallback {
				return input.Close()
			}
			// Hold the reply so the mock exercises its real cancellation/deadline paths.
			if t.Cancel {
				return json.NewEncoder(input).Encode(request{Version: "2.0", ID: "bench-cancel", Method: "cancel", Params: map[string]any{"context": t.rpcContext(x.parent, true)}})
			}
			return nil
		}
		if !slices.Contains(t.Tools, msg.Params.ToolName) {
			return errors.New("unexpected mock tool")
		}
	}
	if !slices.Contains([]string{"", "tool_call", "tool_call_started", "tool_result", "worker_delta", "usage", "terminal", "bridge_error"}, msg.Method) {
		return errors.New("unexpected RPC method")
	}
	reply, err := t.serve(ctx, data, x.parent)
	if err != nil {
		return err
	}
	if msg.Method == "tool_call" {
		var denied struct {
			ID     string `json:"id"`
			Result struct {
				Status string `json:"status"`
				Error  struct {
					Code string `json:"code"`
				} `json:"error"`
			} `json:"result"`
		}
		if json.Unmarshal(reply, &denied) != nil || denied.ID != msg.ID || denied.Result.Status != "error" || denied.Result.Error.Code != "tool_error" {
			return errors.New("host did not deny fixture callback")
		}
		if t.ToolCode != "" && denied.Result.Error.Code != t.ToolCode {
			return errors.New("unexpected denial code")
		}
		x.denials++
		_, err = input.Write(reply)
		return err
	}
	if msg.Method != "" {
		return nil
	}
	if msg.ID != x.parent || (msg.Error == nil) == (len(msg.Result) == 0) {
		return errors.New("invalid outer RPC response")
	}
	x.outer = true
	if msg.Error != nil {
		x.terminal = msg.Error.Code
		return nil
	}
	var result struct {
		Terminal struct {
			Status string `json:"status"`
		} `json:"terminal"`
		Usage *Usage `json:"usage"`
		Data  struct {
			Commands []json.RawMessage `json:"commands"`
		} `json:"data"`
	}
	if err = json.Unmarshal(msg.Result, &result); err != nil {
		return err
	}
	if !slices.Contains(terminals, result.Terminal.Status) || result.Usage == nil {
		return errors.New("missing terminal or usage")
	}
	if t.Mode == "complete_structured" && result.Data.Commands == nil {
		return errors.New("structured result does not satisfy fixture schema")
	}
	x.terminal = result.Terminal.Status
	t.observedUsage = *result.Usage
	return nil
}
