package executor

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"aporia/internal/host"
	"aporia/internal/scope"
	"aporia/internal/storage"
)

func openTestStore(t *testing.T) *storage.Store {
	t.Helper()
	dir := t.TempDir()
	store, err := storage.Open(context.Background(), storage.Config{
		DatabasePath: filepath.Join(dir, "state.db"),
		ArtifactDir:  filepath.Join(dir, "artifacts"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func TestSandboxExecutorAllCoreTools(t *testing.T) {
	largeBody := strings.Repeat("A", 4096) + "flag{exec-smoke-ok}"
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/large":
			w.Header().Set("Set-Cookie", "session=secret-cookie-value")
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte(largeBody))
		case "/redir":
			http.Redirect(w, r, "http://198.51.100.10/evil", http.StatusFound)
		case "/login":
			http.SetCookie(w, &http.Cookie{Name: "session_id", Value: "jar-secret-cookie-999", Path: "/"})
			w.Header().Set("Location", "/me")
			w.Header().Set("X-Auth-Flow", "cookie-login")
			w.WriteHeader(http.StatusFound)
		case "/me":
			c, err := r.Cookie("session_id")
			if err != nil || c.Value != "jar-secret-cookie-999" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Server", "AporiaLab/1.0")
			w.Header().Set("X-User-Role", "admin")
			_, _ = w.Write([]byte(`{"authenticated":true,"role":"admin"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer target.Close()

	store := openTestStore(t)
	policy := scope.BuildPolicyFromTarget(target.URL, scope.ModeStrict, 2, []string{"exec_cmd"})
	gate := scope.NewGate(policy, nil)

	var recordedTraffic []storage.TrafficExchange
	var recordedFacts []FactSubmission
	var recordedHyps []HypothesisSubmission
	var recordedFindings []storage.Finding
	var recordedSubs []TaskSubmission
	approved := true

	exec, err := NewSandboxExecutor(Config{
		Store:       store,
		Gate:        gate,
		Runner:      &LabOnlyLocalRunner{AllowLabOnlyLocal: true},
		WorkDir:     t.TempDir(),
		MissionID:   "msn-1",
		MissionName: "Lab",
		RunID:       "run-1",
		ApprovalHandler: func(_ context.Context, _ ApprovalPrompt) (bool, string, error) {
			return approved, "operator decision", nil
		},
		OnTraffic: func(_ context.Context, flow storage.TrafficExchange, _ storage.ArtifactRef) error {
			recordedTraffic = append(recordedTraffic, flow)
			return nil
		},
		OnRecordFact: func(_ context.Context, sub FactSubmission) (storage.Fact, error) {
			recordedFacts = append(recordedFacts, sub)
			return storage.Fact{ID: "f-rec-1", Kind: sub.Kind, Title: sub.Title, State: "active"}, nil
		},
		OnRecordHypothesis: func(_ context.Context, sub HypothesisSubmission) (storage.Hypothesis, error) {
			recordedHyps = append(recordedHyps, sub)
			return storage.Hypothesis{ID: "h-rec-1", Statement: sub.Statement, State: sub.State}, nil
		},
		OnFinding: func(_ context.Context, sub FindingSubmission) (storage.Finding, error) {
			f := storage.Finding{
				FindingID:    "find-1",
				Title:        sub.Title,
				Summary:      sub.Summary,
				ImpactProof:  sub.ImpactProof,
				EvidenceRefs: sub.EvidenceRefs,
				State:        "proposed",
			}
			recordedFindings = append(recordedFindings, f)
			return f, nil
		},
		OnTaskSubmit: func(_ context.Context, sub TaskSubmission) error {
			recordedSubs = append(recordedSubs, sub)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()

	// 1. http_request spills large output, redacts headers, and wraps untrusted data.
	httpResp := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName: "http_request",
		Arguments: map[string]any{
			"method":  "GET",
			"url":     target.URL + "/large",
			"headers": map[string]any{"Authorization": "Bearer super-secret-token"},
		},
	})
	if httpResp.Status != "ok" || len(httpResp.Artifacts) != 1 {
		t.Fatalf("http_request failed: %+v", httpResp)
	}
	if !strings.Contains(httpResp.Summary, "<untrusted_data") {
		t.Fatalf("expected untrusted wrapper in summary: %s", httpResp.Summary)
	}
	if len(recordedTraffic) != 1 {
		t.Fatalf("expected 1 traffic flow, got %d", len(recordedTraffic))
	}
	if strings.Contains(recordedTraffic[0].RequestRaw, "super-secret-token") || strings.Contains(recordedTraffic[0].ResponseRaw, "secret-cookie-value") {
		t.Fatalf("sensitive headers were not redacted: req=%s resp=%s", recordedTraffic[0].RequestRaw, recordedTraffic[0].ResponseRaw)
	}

	// Out-of-scope redirect must fail closed when follow_redirects=true.
	redirResp := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "http_request",
		Arguments: map[string]any{"url": target.URL + "/redir"},
	})
	if redirResp.Status != "error" || !strings.Contains(redirResp.Error.Message, "redirect out of scope") {
		t.Fatalf("expected out-of-scope redirect denial, got %+v", redirResp)
	}

	// follow_redirects=false + session_name cookie jar persists login state without leaking cookie values.
	loginResp := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName: "http_request",
		Arguments: map[string]any{
			"method":           "POST",
			"url":              target.URL + "/login",
			"follow_redirects": false,
			"session_name":     "user_a",
		},
	})
	if loginResp.Status != "ok" || !strings.Contains(loginResp.Summary, "HTTP 302") || !strings.Contains(loginResp.Summary, "Location: /me") || !strings.Contains(loginResp.Summary, "X-Auth-Flow: cookie-login") {
		t.Fatalf("expected raw 302 + headers in summary, got %+v", loginResp)
	}
	if strings.Contains(loginResp.Summary, "jar-secret-cookie-999") {
		t.Fatalf("summary leaked cookie value: %s", loginResp.Summary)
	}
	meResp := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName: "http_request",
		Arguments: map[string]any{
			"method":       "GET",
			"url":          target.URL + "/me",
			"session_name": "user_a",
		},
	})
	if meResp.Status != "ok" || !strings.Contains(meResp.Summary, `"authenticated":true`) || !strings.Contains(meResp.Summary, "Server: AporiaLab/1.0") || !strings.Contains(meResp.Summary, "X-User-Role: admin") {
		t.Fatalf("expected cookie-jar authenticated /me + headers, got %+v", meResp)
	}
	for _, flow := range recordedTraffic {
		if strings.Contains(flow.RequestRaw, "jar-secret-cookie-999") || strings.Contains(flow.ResponseRaw, "jar-secret-cookie-999") {
			t.Fatalf("traffic flow leaked cookie secret: %+v", flow)
		}
	}

	// 2. read_artifact reads the flag from the tail of the spilled artifact.
	artHash := httpResp.Artifacts[0].ArtifactHash
	readArt := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName: "read_artifact",
		Arguments: map[string]any{
			"artifact_hash": artHash,
			"offset":        int(httpResp.Artifacts[0].ByteSize) - 40,
			"limit":         64,
		},
	})
	if readArt.Status != "ok" || !strings.Contains(readArt.Summary, "flag{exec-smoke-ok}") {
		t.Fatalf("read_artifact missed flag: %+v", readArt)
	}

	// 3. file_write / file_read + path traversal blocking.
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "file_write",
		Arguments: map[string]any{"path": "sub/note.txt", "content": "hello workspace"},
	}); r.Status != "ok" {
		t.Fatalf("file_write failed: %+v", r)
	}
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "file_read",
		Arguments: map[string]any{"path": "sub/note.txt"},
	}); r.Status != "ok" || !strings.Contains(r.Summary, "hello workspace") {
		t.Fatalf("file_read failed: %+v", r)
	}
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "file_read",
		Arguments: map[string]any{"path": "../escape.txt"},
	}); r.Status != "error" {
		t.Fatalf("expected path traversal rejection, got %+v", r)
	}

	// 4. exec_cmd requires approval (denied when operator denies, allowed when approved).
	approved = false
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "exec_cmd",
		Arguments: map[string]any{"command": "echo", "args": []any{"hi"}},
	}); r.Status != "error" {
		t.Fatalf("expected denial when approval rejected, got %+v", r)
	}
	approved = true
	var cmdArgs map[string]any
	if runtime.GOOS == "windows" {
		cmdArgs = map[string]any{"command": "cmd", "args": []any{"/c", "echo", "sandbox-ok"}}
	} else {
		cmdArgs = map[string]any{"command": "sh", "args": []any{"-c", "echo sandbox-ok"}}
	}
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{ToolName: "exec_cmd", Arguments: cmdArgs}); r.Status != "ok" || !strings.Contains(r.Summary, "sandbox-ok") {
		t.Fatalf("exec_cmd failed: %+v", r)
	}
	// shell=false with whitespace returns actionable guidance.
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{ToolName: "exec_cmd", Arguments: map[string]any{"command": "echo hi"}}); r.Status != "error" || !strings.Contains(r.Error.Message, "shell=true") {
		t.Fatalf("expected shell=true hint, got %+v", r)
	}
	// shell=true runs piped command inside sandbox.
	shellCmd := "echo piped-ok | cat"
	if runtime.GOOS == "windows" {
		shellCmd = "echo piped-ok"
	}
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{ToolName: "exec_cmd", Arguments: map[string]any{"command": shellCmd, "shell": true}}); r.Status != "ok" || !strings.Contains(r.Summary, "piped-ok") {
		t.Fatalf("exec_cmd shell=true failed: %+v", r)
	}
	// record_fact & record_hypothesis tools.
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "record_fact",
		Arguments: map[string]any{"kind": "endpoint", "title": "/login endpoint", "artifact_hash": artHash, "invalidate_fact_id": "f-old"},
	}); r.Status != "ok" || len(recordedFacts) != 1 || recordedFacts[0].InvalidateFactID != "f-old" {
		t.Fatalf("record_fact failed: %+v", r)
	}
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName:  "record_hypothesis",
		Arguments: map[string]any{"statement": "Cookie auth lacks CSRF", "criteria": "POST succeeds without token", "state": "open"},
	}); r.Status != "ok" || len(recordedHyps) != 1 {
		t.Fatalf("record_hypothesis failed: %+v", r)
	}

	// 5. submit_finding & task_result_submit.
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName: "submit_finding",
		Arguments: map[string]any{
			"title":         "Sensitive Data Exposure",
			"summary":       "Unauthenticated /large leaks token",
			"severity":      "high",
			"impact_proof":  "Retrieved marker from /large",
			"artifact_hash": artHash,
		},
	}); r.Status != "ok" || len(recordedFindings) != 1 {
		t.Fatalf("submit_finding failed: %+v", r)
	}
	if r := exec.ExecuteTool(ctx, host.ToolCallRequest{
		ToolName: "task_result_submit",
		Arguments: map[string]any{
			"summary": "done",
			"facts":   []any{map[string]any{"title": "large endpoint"}},
		},
	}); r.Status != "ok" || len(recordedSubs) != 1 {
		t.Fatalf("task_result_submit failed: %+v", r)
	}
}

func TestManagedCommandKillsProcessTreeOnTimeout(t *testing.T) {
	runner := &LabOnlyLocalRunner{AllowLabOnlyLocal: true}
	ctx := context.Background()
	var spec CommandSpec
	if runtime.GOOS == "windows" {
		spec = CommandSpec{
			Command: "cmd",
			Args:    []string{"/c", "cmd /c ping -n 20 127.0.0.1 >nul"},
			Dir:     t.TempDir(),
			Timeout: 250 * time.Millisecond,
		}
	} else {
		spec = CommandSpec{
			Command: "sh",
			Args:    []string{"-c", "(sleep 20) & wait"},
			Dir:     t.TempDir(),
			Timeout: 250 * time.Millisecond,
		}
	}
	start := time.Now()
	out, err := runner.Run(ctx, spec)
	elapsed := time.Since(start)
	if err == nil || !out.TimedOut {
		t.Fatalf("expected timeout error, got out=%+v err=%v", out, err)
	}
	if elapsed > 4*time.Second {
		t.Fatalf("process tree took too long to terminate: %s", elapsed)
	}
}

func TestDockerRunnerBuildArgsAddsHostGatewayAndNetwork(t *testing.T) {
	dr := &DockerRunner{Image: "aporia-sandbox:v1.0", WorkDir: t.TempDir(), NetworkMode: "bridge"}
	args, err := dr.buildDockerArgs(CommandSpec{Command: "curl", Args: []string{"-s", "http://host.docker.internal:8080"}}, "cid-1")
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "--network bridge") || !strings.Contains(joined, "--add-host=host.docker.internal:host-gateway") {
		t.Fatalf("unexpected docker args: %s", joined)
	}
	drHost := &DockerRunner{Image: "aporia-sandbox:v1.0", WorkDir: t.TempDir(), NetworkMode: "host"}
	argsHost, err := drHost.buildDockerArgs(CommandSpec{Command: "id"}, "cid-2")
	if err != nil {
		t.Fatal(err)
	}
	joinedHost := strings.Join(argsHost, " ")
	if !strings.Contains(joinedHost, "--network host") || strings.Contains(joinedHost, "--add-host=") {
		t.Fatalf("unexpected host-network docker args: %s", joinedHost)
	}
}
