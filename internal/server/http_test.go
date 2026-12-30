package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"aporia/internal/kernel"
	"aporia/internal/storage"
)

func openTestEnv(t *testing.T, bridge kernel.BridgeClient, webDir, dir string) (*storage.Store, *kernel.MissionRunner, *httptest.Server) {
	t.Helper()
	store, err := storage.Open(context.Background(), storage.Config{
		DatabasePath: filepath.Join(dir, "state.db"),
		ArtifactDir:  filepath.Join(dir, "artifacts"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctrl, err := kernel.NewController(store)
	if err != nil {
		t.Fatal(err)
	}
	runner, err := kernel.NewMissionRunner(kernel.RunnerConfig{
		Store:         store,
		Controller:    ctrl,
		Bridge:        bridge,
		WorkDirRoot:   filepath.Join(dir, "workspaces"),
		AllowLabLocal: true,
		AllowMock:     true,
		MaxSteps:      4,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { runner.Close() })
	srv := httptest.NewServer(Handler(Dependencies{Store: store, Runner: runner, WebDir: webDir}))
	t.Cleanup(srv.Close)
	return store, runner, srv
}

func doJSON(t *testing.T, method, url string, body any, out any) *http.Response {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if out != nil && res.StatusCode != http.StatusNoContent {
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, out); err != nil {
			t.Fatalf("decode %s %s (status %d): %v body=%s", method, url, res.StatusCode, err, data)
		}
	} else {
		_ = res.Body.Close()
	}
	return res
}

func TestLiveControlPlaneCRUDScopeAndSPA(t *testing.T) {
	webDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<html><body>Aporia SPA</body></html>"), 0o600)
	_ = os.MkdirAll(filepath.Join(webDir, "assets"), 0o700)
	_ = os.WriteFile(filepath.Join(webDir, "assets", "app.js"), []byte("console.log('ok');"), 0o600)

	dir := t.TempDir()
	store, _, srv := openTestEnv(t, waitingBridge{}, webDir, dir)

	var health map[string]any
	res := doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/health", nil, &health)
	if res.StatusCode != http.StatusOK || health["mode"] != "live" || health["sqlite_wal"] != "healthy" || health["docker_sandbox"] != "lab_local" {
		t.Fatalf("unexpected health (expected docker_sandbox=lab_local): %d %+v", res.StatusCode, health)
	}

	// SPA hosting + fallback + isolated API 404.
	spaResp, err := http.Get(srv.URL + "/missions/demo")
	if err != nil {
		t.Fatal(err)
	}
	spaBody, _ := io.ReadAll(spaResp.Body)
	_ = spaResp.Body.Close()
	if spaResp.StatusCode != http.StatusOK || !strings.Contains(string(spaBody), "Aporia SPA") {
		t.Fatalf("expected SPA fallback, got %d %s", spaResp.StatusCode, spaBody)
	}
	assetResp, err := http.Get(srv.URL + "/assets/app.js")
	if err != nil {
		t.Fatal(err)
	}
	assetBody, _ := io.ReadAll(assetResp.Body)
	_ = assetResp.Body.Close()
	if assetResp.StatusCode != http.StatusOK || !strings.Contains(string(assetBody), "console.log") {
		t.Fatalf("expected static asset, got %d %s", assetResp.StatusCode, assetBody)
	}
	api404 := doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/flags", nil, nil)
	if api404.StatusCode != http.StatusNotFound {
		t.Fatalf("expected removed /flags to return 404 JSON, got %d", api404.StatusCode)
	}

	// Provider full CRUD (never leaks plaintext key).
	const secret = "sk-live-secret-marker"
	var p1, p2 storage.Provider
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/providers", map[string]any{
		"name": "P1", "protocol": "openai", "base_url": "http://127.0.0.1:18081/v1", "model": "m1", "raw_api_key": secret,
	}, &p1)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create p1 status = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/providers", map[string]any{
		"name": "P2", "protocol": "anthropic", "base_url": "http://127.0.0.1:18082", "model": "m2",
	}, &p2)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create p2 status = %d", res.StatusCode)
	}
	var patched storage.Provider
	res = doJSON(t, http.MethodPatch, srv.URL+apiPrefix+"/providers/"+p1.ID, map[string]any{
		"name": "P1 Updated", "timeout_sec": 95,
	}, &patched)
	if res.StatusCode != http.StatusOK || patched.Name != "P1 Updated" || patched.TimeoutSec != 95 {
		t.Fatalf("patch provider failed: %d %+v", res.StatusCode, patched)
	}
	rawPatched, _ := json.Marshal(patched)
	if strings.Contains(string(rawPatched), secret) {
		t.Fatalf("patch leaked secret: %s", rawPatched)
	}
	var defProv storage.Provider
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/providers/"+p2.ID+"/default", nil, &defProv)
	if res.StatusCode != http.StatusOK || !defProv.IsDefault {
		t.Fatalf("set default failed: %d %+v", res.StatusCode, defProv)
	}
	var delOut map[string]any
	res = doJSON(t, http.MethodDelete, srv.URL+apiPrefix+"/providers/"+p2.ID, nil, &delOut)
	if res.StatusCode != http.StatusOK || delOut["ok"] != true {
		t.Fatalf("delete provider failed: %d %+v", res.StatusCode, delOut)
	}

	// Create mission & test dynamic scope rules + controls + artifact content.
	var mission storage.Mission
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/missions", map[string]any{
		"name": "Unit Mission", "kind": "web_blackbox", "goal": "Test controls", "target": "http://127.0.0.1:18080",
	}, &mission)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create mission status = %d", res.StatusCode)
	}
	var conflict map[string]string
	missionURL := srv.URL + apiPrefix + "/missions/" + mission.MissionID
	res = doJSON(t, http.MethodDelete, missionURL, nil, &conflict)
	if res.StatusCode != http.StatusConflict || !strings.Contains(conflict["error"], "abort") {
		t.Fatalf("delete running mission = %d, %v", res.StatusCode, conflict)
	}

	var addedRule storage.ScopeRule
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/missions/"+mission.MissionID+"/scope-rules", map[string]any{
		"effect": "deny", "kind": "url_prefix", "pattern": "http://127.0.0.1:18080/admin", "note": "no admin",
	}, &addedRule)
	if res.StatusCode != http.StatusCreated || addedRule.ID == "" {
		t.Fatalf("add scope rule failed: %d %+v", res.StatusCode, addedRule)
	}
	var delRule map[string]any
	res = doJSON(t, http.MethodDelete, srv.URL+apiPrefix+"/missions/"+mission.MissionID+"/scope-rules/"+addedRule.ID, nil, &delRule)
	if res.StatusCode != http.StatusOK || delRule["ok"] != true {
		t.Fatalf("delete scope rule failed: %d %+v", res.StatusCode, delRule)
	}

	for _, action := range []string{"pause", "resume", "abort"} {
		var out map[string]any
		res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/runs/"+mission.RunID+"/"+action, nil, &out)
		if res.StatusCode != http.StatusOK || out["ok"] != true {
			t.Fatalf("%s failed: %d %+v", action, res.StatusCode, out)
		}
	}
	var steerOut map[string]any
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/runs/"+mission.RunID+"/sessions/sess-1/steer", map[string]any{
		"text": "focus /api/v1/export",
	}, &steerOut)
	if res.StatusCode != http.StatusOK || steerOut["ok"] != true {
		t.Fatalf("steer failed: %d %+v", res.StatusCode, steerOut)
	}

	art, err := store.PutArtifact(context.Background(), strings.NewReader("0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	var artContent storage.ArtifactContent
	res = doJSON(t, http.MethodGet, fmt.Sprintf("%s%s/artifacts/%s/content?offset=4&limit=6", srv.URL, apiPrefix, art.ArtifactHash), nil, &artContent)
	if res.StatusCode != http.StatusOK || artContent.Content != "456789" || !artContent.Truncated {
		t.Fatalf("artifact content = %d %+v", res.StatusCode, artContent)
	}

	req, _ := http.NewRequest(http.MethodGet, srv.URL+apiPrefix+"/runs/"+mission.RunID+"/events/stream", nil)
	req.Header.Set("Last-Event-ID", "bad")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid Last-Event-ID, got %d", res.StatusCode)
	}

	var list []storage.Mission
	res = doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/missions", nil, &list)
	if res.StatusCode != http.StatusOK || len(list) != 1 || list[0].Status != "aborted" || list[0].StatusReason == "" {
		t.Fatalf("aborted mission summary = %d %+v", res.StatusCode, list)
	}
	for _, worker := range list[0].Workers {
		if worker.Status != "terminated" {
			t.Errorf("%s worker status = %s", worker.Role, worker.Status)
		}
	}
	var sessions []storage.Session
	doJSON(t, http.MethodGet, missionURL+"/sessions", nil, &sessions)
	for _, s := range sessions {
		if s.Role != "worker" {
			continue
		}
		if s.Status != "blocked" || len(s.Steps) == 0 {
			t.Fatalf("aborted worker = %+v", s)
		}
		tail := s.Steps[len(s.Steps)-1]
		if tail.Kind != "intercept" || tail.Title != "任务终止" || tail.Content != list[0].StatusReason {
			t.Fatalf("abort tail = %+v", tail)
		}
	}
	var deleted struct {
		OK bool   `json:"ok"`
		ID string `json:"mission_id"`
	}
	res = doJSON(t, http.MethodDelete, missionURL, nil, &deleted)
	if res.StatusCode != http.StatusOK || !deleted.OK || deleted.ID != mission.MissionID {
		t.Fatalf("delete aborted mission = %d %+v", res.StatusCode, deleted)
	}
	if _, err := os.Stat(filepath.Join(dir, "workspaces", mission.MissionID)); !os.IsNotExist(err) {
		t.Fatalf("deleted workspace stat = %v", err)
	}
	if err := store.RebuildProjections(context.Background()); err != nil {
		t.Fatal(err)
	}
	if res := doJSON(t, http.MethodGet, missionURL, nil, nil); res.StatusCode != http.StatusNotFound {
		t.Fatalf("deleted mission after replay = %d", res.StatusCode)
	}
	remaining, err := store.ListMissionSessions(context.Background(), mission.MissionID)
	if err != nil || len(remaining) != 0 {
		t.Fatalf("deleted sessions survived replay: %+v, %v", remaining, err)
	}
}

func writeOpenAISSEStream(w http.ResponseWriter, text string, toolCalls []map[string]any, finishReason string, promptTokens, cachedTokens, outputTokens int) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	emit := func(payload any) {
		b, _ := json.Marshal(payload)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
	}
	if text != "" {
		emit(map[string]any{
			"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"content": text}}},
		})
	}
	for i, tc := range toolCalls {
		argsBytes, _ := json.Marshal(tc["arguments"])
		emit(map[string]any{
			"choices": []any{map[string]any{
				"index": 0,
				"delta": map[string]any{
					"tool_calls": []any{map[string]any{
						"index": i,
						"id":    tc["id"],
						"type":  "function",
						"function": map[string]any{
							"name":      tc["name"],
							"arguments": string(argsBytes),
						},
					}},
				},
			}},
		})
	}
	emit(map[string]any{
		"choices": []any{map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": finishReason}},
		"usage": map[string]any{
			"prompt_tokens":         promptTokens,
			"completion_tokens":     outputTokens,
			"prompt_tokens_details": map[string]any{"cached_tokens": cachedTokens},
		},
	})
	_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
}

func TestLiveControlPlaneEndToEndPentestLoop(t *testing.T) {
	if _, err := exec.LookPath("bun"); err != nil {
		t.Skip("bun not installed in PATH")
	}
	scriptPath, err := filepath.Abs(filepath.Join("..", "..", "runtime", "pi-bridge", "src", "main.ts"))
	if err != nil {
		t.Fatal(err)
	}

	const proofMarker = "LEAKED_TENANT_RECORD=acme-internal"
	largeBody := strings.Repeat("RESPONSE_PAD_", 300) + proofMarker
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/export" {
			w.Header().Set("Content-Type", "text/plain")
			w.Header().Set("Set-Cookie", "sid=e2e-secret-cookie")
			_, _ = w.Write([]byte(largeBody))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer target.Close()

	hashRe := regexp.MustCompile(`[a-f0-9]{64}`)
	var llmMu sync.Mutex
	workerCalls := 0

	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		var req struct {
			Messages []map[string]any `json:"messages"`
		}
		_ = json.Unmarshal(bodyBytes, &req)
		if strings.Contains(string(bodyBytes), "Reply OK.") {
			writeOpenAISSEStream(w, "OK", nil, "stop", 5, 0, 1)
			return
		}

		llmMu.Lock()
		workerCalls++
		step := workerCalls
		llmMu.Unlock()

		var foundHash string
		for i := len(req.Messages) - 1; i >= 0; i-- {
			if req.Messages[i]["role"] == "tool" {
				if content, ok := req.Messages[i]["content"].(string); ok {
					if m := hashRe.FindString(content); m != "" {
						foundHash = m
						break
					}
				}
			}
		}

		switch step {
		case 1:
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			emitChunk := func(payload any) {
				b, _ := json.Marshal(payload)
				_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			}
			emitChunk(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"reasoning_content": "Inspecting /export endpoint for auth bypass.\n\n"}}}})
			emitChunk(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"content": "Probing /export endpoint."}}}})
			argsBytes, _ := json.Marshal(map[string]any{
				"method":  "GET",
				"url":     target.URL + "/export",
				"headers": map[string]any{"Authorization": "Bearer e2e-secret-bearer"},
			})
			emitChunk(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "call_http_1", "type": "function", "function": map[string]any{"name": "http_request", "arguments": string(argsBytes)}}}}}}})
			emitChunk(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": "tool_calls"}}, "usage": map[string]any{"prompt_tokens": 40, "completion_tokens": 15, "prompt_tokens_details": map[string]any{"cached_tokens": 10}}})
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		case 2:
			writeOpenAISSEStream(w, "Submitting finding and task summary.", []map[string]any{
				{
					"id":   "call_finding_1",
					"name": "submit_finding",
					"arguments": map[string]any{
						"finding_id":    "find-e2e-1",
						"title":         "Unauthenticated Tenant Export Exposure",
						"summary":       "GET /export leaks internal tenant records without authentication.",
						"cwe":           "CWE-200",
						"severity":      "high",
						"impact_proof":  "Retrieved " + proofMarker + " without auth.",
						"artifact_hash": foundHash,
						"quote":         proofMarker,
						"reproduction_spec": map[string]any{
							"mode":             "read_only",
							"command":          "GET " + target.URL + "/export",
							"success_criteria": "status=200 " + proofMarker,
							"timeout_ms":       5000,
						},
					},
				},
				{
					"id":   "call_submit_1",
					"name": "task_result_submit",
					"arguments": map[string]any{
						"summary": "Identified unauthenticated tenant export vulnerability.",
						"facts": []any{map[string]any{
							"id":            "fact-export",
							"canonical_key": "http:/export",
							"kind":          "service",
							"title":         "Unauthenticated /export endpoint",
							"description":   "Returns tenant records directly",
						}},
					},
				},
			}, "tool_calls", 80, 40, 30)
		default:
			writeOpenAISSEStream(w, "Completed assessment.", nil, "stop", 90, 60, 10)
		}
	}))
	defer llm.Close()

	dir := t.TempDir()
	store, err := storage.Open(context.Background(), storage.Config{
		DatabasePath: filepath.Join(dir, "state.db"),
		ArtifactDir:  filepath.Join(dir, "artifacts"),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctrl, err := kernel.NewController(store)
	if err != nil {
		t.Fatal(err)
	}
	bridge := &kernel.SubprocessBridge{Executable: "bun", ScriptPath: scriptPath, Store: store}
	runner, err := kernel.NewMissionRunner(kernel.RunnerConfig{
		Store:         store,
		Controller:    ctrl,
		Bridge:        bridge,
		WorkDirRoot:   filepath.Join(dir, "workspaces"),
		AllowLabLocal: true,
		MaxSteps:      3,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer runner.Close()
	srv := httptest.NewServer(Handler(Dependencies{Store: store, Runner: runner}))
	defer srv.Close()

	// Register provider & probe via pi-bridge.
	var prov storage.Provider
	doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/providers", map[string]any{
		"name": "Local Mock OpenAI", "protocol": "openai", "base_url": llm.URL + "/v1",
		"model": "local-e2e-model", "raw_api_key": "sk-e2e-secret", "set_default": true,
	}, &prov)
	var probe kernel.ProbeResult
	doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/providers/"+prov.ID+"/test", nil, &probe)
	if !probe.OK {
		t.Fatalf("provider probe failed: %+v", probe)
	}

	// Create mission & stream SSE until end.
	var mission storage.Mission
	res := doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/missions", map[string]any{
		"name": "Sprint A E2E Pentest", "kind": "web_blackbox",
		"goal":   "Assess /export endpoint for unauthorized data exposure.",
		"target": target.URL, "model_profile_id": prov.ID, "max_steps": 2,
	}, &mission)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create mission status = %d", res.StatusCode)
	}

	sseCtx, sseCancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer sseCancel()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+apiPrefix+"/runs/"+mission.RunID+"/events/stream", nil)
	sseRes, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatal(err)
	}
	defer sseRes.Body.Close()

	var seenTypes = make(map[string]bool)
	var lastSeq int64
	gotEnd := false
	scanner := bufio.NewScanner(sseRes.Body)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	var curEvent string
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "event: ") {
			curEvent = strings.TrimPrefix(line, "event: ")
		} else if strings.HasPrefix(line, "id: ") {
			_, _ = fmt.Sscanf(strings.TrimPrefix(line, "id: "), "%d", &lastSeq)
		} else if strings.HasPrefix(line, "data: ") {
			if curEvent == "end" {
				gotEnd = true
				break
			}
			if curEvent == "storage_event" {
				var ev storage.Event
				if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev) == nil {
					seenTypes[ev.EventType] = true
				}
			}
		}
	}
	if !gotEnd || !seenTypes["session.step"] || !seenTypes["traffic.captured"] || !seenTypes["verifier.finding_promoted"] || !seenTypes["task.created"] || !seenTypes["task.updated"] || !seenTypes["worker.updated"] {
		t.Fatalf("SSE missing expected events: gotEnd=%v types=%+v", gotEnd, seenTypes)
	}

	// Verify 3-role sessions projection (planner, worker, verifier) and thinking step.
	var sessions []storage.Session
	doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/missions/"+mission.MissionID+"/sessions", nil, &sessions)
	if len(sessions) != 3 {
		t.Fatalf("expected 3 role sessions, got %+v", sessions)
	}
	foundThinking := false
	roles := map[string]bool{}
	for _, s := range sessions {
		roles[s.Role] = true
		for _, st := range s.Steps {
			if st.Kind == "thinking" && strings.Contains(st.Content, "Inspecting /export endpoint") {
				foundThinking = true
			}
		}
	}
	if !roles["planner"] || !roles["worker"] || !roles["verifier"] || !foundThinking {
		t.Fatalf("expected all 3 roles and thinking step, roles=%+v foundThinking=%v", roles, foundThinking)
	}

	// Verify mission.workers (3 roles) and mission.tasks (live route) are non-empty.
	var fetchedMission storage.Mission
	doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/missions/"+mission.MissionID, nil, &fetchedMission)
	if len(fetchedMission.Workers) != 3 || len(fetchedMission.Tasks) == 0 {
		t.Fatalf("expected 3 role workers and tasks, got workers=%d tasks=%d", len(fetchedMission.Workers), len(fetchedMission.Tasks))
	}

	// Verify L1/L2 auto-promotion happened during submit_finding.
	var findings []storage.Finding
	doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/missions/"+mission.MissionID+"/findings", nil, &findings)
	if len(findings) != 1 || findings[0].VerificationLevel != 2 || findings[0].State != "observed" || findings[0].Provenance != "tool_verified" {
		t.Fatalf("expected L2 observed finding after auto-gate, got %+v", findings)
	}

	// Trigger L3 isolated read_only retest via POST /findings/{id}/verify -> verified.
	var verified storage.Finding
	res = doJSON(t, http.MethodPost, srv.URL+apiPrefix+"/findings/"+findings[0].FindingID+"/verify", nil, &verified)
	if res.StatusCode != http.StatusOK || verified.VerificationLevel != 3 || verified.State != "verified" || verified.RetestStatus != "passed" {
		t.Fatalf("expected L3 verified finding, got %d %+v", res.StatusCode, verified)
	}

	// Export Markdown & JSON penetration test reports.
	mdResp, err := http.Get(srv.URL + apiPrefix + "/missions/" + mission.MissionID + "/report?format=markdown")
	if err != nil {
		t.Fatal(err)
	}
	mdBytes, _ := io.ReadAll(mdResp.Body)
	_ = mdResp.Body.Close()
	if mdResp.StatusCode != http.StatusOK || !strings.Contains(string(mdBytes), "Unauthenticated Tenant Export Exposure") || !strings.Contains(string(mdBytes), "verified") {
		t.Fatalf("unexpected markdown report: %d %s", mdResp.StatusCode, mdBytes)
	}

	var jsonReport MissionReport
	res = doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/missions/"+mission.MissionID+"/report?format=json", nil, &jsonReport)
	if res.StatusCode != http.StatusOK || jsonReport.Summary.VerifiedCount != 1 || jsonReport.Summary.TrafficCount != 1 {
		t.Fatalf("unexpected json report: %d %+v", res.StatusCode, jsonReport)
	}

	// Verify Last-Event-ID 204 after terminal state (fetch fresh cursor since verify added an event).
	var allEvents []storage.Event
	doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/runs/"+mission.RunID+"/events", nil, &allEvents)
	for _, ev := range allEvents {
		if ev.EventType == "bridge.worker_delta" {
			t.Fatalf("unexpected persisted bridge.worker_delta event in live run: %+v", ev)
		}
	}
	latestSeq := allEvents[len(allEvents)-1].Sequence
	if latestSeq < lastSeq {
		t.Fatalf("unexpected sequence regression: %d < %d", latestSeq, lastSeq)
	}
	resumeReq, _ := http.NewRequest(http.MethodGet, srv.URL+apiPrefix+"/runs/"+mission.RunID+"/events/stream", nil)
	resumeReq.Header.Set("Last-Event-ID", fmt.Sprintf("%d", latestSeq))
	resumeRes, err := http.DefaultClient.Do(resumeReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = resumeRes.Body.Close()
	if resumeRes.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 on caught-up Last-Event-ID, got %d", resumeRes.StatusCode)
	}

	// Verify deterministic EventLog rebuild parity.
	if err := store.RebuildProjections(context.Background()); err != nil {
		t.Fatal(err)
	}
	rebuiltFindings, err := store.ListFindings(context.Background(), mission.MissionID)
	if err != nil || len(rebuiltFindings) != 1 || rebuiltFindings[0].State != "verified" || rebuiltFindings[0].VerificationLevel != 3 {
		t.Fatalf("rebuilt finding mismatch: %+v err=%v", rebuiltFindings, err)
	}
}

func TestEventsTailExcludeAndLiveSSECatchup(t *testing.T) {
	ctx := context.Background()
	store, _, srv := openTestEnv(t, nil, "", t.TempDir())
	ctrl, err := kernel.NewController(store)
	if err != nil {
		t.Fatal(err)
	}
	const missionID, runID = "msn-flood", "run-flood"
	if _, err := ctrl.Commit(ctx, kernel.Transition{
		RunID: runID, Epoch: 0, EventID: "evt-flood-create", EventType: "mission.created",
		Payload: map[string]any{
			"mission_id": missionID, "run_id": runID, "name": "Flooded Legacy Run",
			"kind": "web_blackbox", "goal": "verify tail and exclude", "target": "http://127.0.0.1:18080", "status": "running",
		},
	}); err != nil {
		t.Fatal(err)
	}
	// Seed 1500 bridge.worker_delta + 248 session.step + final mission.status_changed (250 non-delta total).
	for i := 0; i < 1500; i++ {
		if _, err := store.AppendEvent(ctx, storage.Event{
			EventID:   fmt.Sprintf("evt-delta-%04d", i),
			RunID:     runID,
			EventType: "bridge.worker_delta",
			Epoch:     0,
			Payload:   json.RawMessage(`{"method":"worker_delta"}`),
		}); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 248; i++ {
		if _, err := store.AppendEvent(ctx, storage.Event{
			EventID:   fmt.Sprintf("evt-biz-%04d", i),
			RunID:     runID,
			EventType: "session.step",
			Epoch:     0,
			Payload:   json.RawMessage(fmt.Sprintf(`{"step":{"id":"s-%d","kind":"message","actor":"worker","content":"msg-%d"}}`, i, i)),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ctrl.Commit(ctx, kernel.Transition{
		RunID: runID, Epoch: 0, EventID: "evt-flood-done", EventType: "mission.status_changed",
		Payload: map[string]any{"status": "completed", "reason": "ok"},
	}); err != nil {
		t.Fatal(err)
	}
	mission, err := store.GetMissionByRunID(ctx, runID)
	if err != nil {
		t.Fatal(err)
	}

	// Exclude bridge.worker_delta returns all 250 business events.
	var excluded []storage.Event
	res := doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/runs/"+runID+"/events?exclude=bridge.worker_delta", nil, &excluded)
	if res.StatusCode != http.StatusOK || len(excluded) != 250 {
		t.Fatalf("exclude events = status:%d len:%d, want 250", res.StatusCode, len(excluded))
	}
	for _, ev := range excluded {
		if ev.EventType == "bridge.worker_delta" {
			t.Fatalf("delta leaked through exclude filter: %+v", ev)
		}
	}

	// tail + exclude returns latest 50 business events in ascending order.
	var tailed []storage.Event
	res = doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/runs/"+runID+"/events?tail=50&exclude=bridge.worker_delta", nil, &tailed)
	if res.StatusCode != http.StatusOK || len(tailed) != 50 {
		t.Fatalf("tail events = status:%d len:%d, want 50", res.StatusCode, len(tailed))
	}
	if tailed[49].Sequence != mission.CurrentSeq || tailed[0].Sequence != excluded[200].Sequence {
		t.Fatalf("tail window mismatch: first=%d (want %d) last=%d (want %d)",
			tailed[0].Sequence, excluded[200].Sequence, tailed[49].Sequence, mission.CurrentSeq)
	}
	for i := 1; i < len(tailed); i++ {
		if tailed[i].Sequence <= tailed[i-1].Sequence {
			t.Fatalf("tail not ascending at %d", i)
		}
	}

	// Negative tail -> 400.
	if res := doJSON(t, http.MethodGet, srv.URL+apiPrefix+"/runs/"+runID+"/events?tail=-1", nil, nil); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("negative tail = %d, want 400", res.StatusCode)
	}

	// SSE without Last-Event-ID sends latest 200 non-delta events and end.last_sequence == mission.CurrentSeq.
	sseResp, err := http.Get(srv.URL + apiPrefix + "/runs/" + runID + "/events/stream")
	if err != nil {
		t.Fatal(err)
	}
	defer sseResp.Body.Close()
	scanner := bufio.NewScanner(sseResp.Body)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	var curEvent string
	var sseEvents []storage.Event
	var endLastSeq int64
	gotEnd := false
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "event: ") {
			curEvent = strings.TrimPrefix(line, "event: ")
		} else if strings.HasPrefix(line, "data: ") {
			data := strings.TrimPrefix(line, "data: ")
			if curEvent == "storage_event" {
				var ev storage.Event
				if err := json.Unmarshal([]byte(data), &ev); err != nil {
					t.Fatal(err)
				}
				if ev.EventType == "bridge.worker_delta" {
					t.Fatalf("SSE leaked bridge.worker_delta")
				}
				sseEvents = append(sseEvents, ev)
			} else if curEvent == "end" {
				var endPayload struct {
					LastSequence int64 `json:"last_sequence"`
				}
				if err := json.Unmarshal([]byte(data), &endPayload); err != nil {
					t.Fatal(err)
				}
				endLastSeq = endPayload.LastSequence
				gotEnd = true
				break
			}
		}
	}
	if !gotEnd || len(sseEvents) != sseCatchupTail {
		t.Fatalf("SSE catchup: gotEnd=%v len=%d (want %d)", gotEnd, len(sseEvents), sseCatchupTail)
	}
	if endLastSeq != mission.CurrentSeq {
		t.Fatalf("SSE end last_sequence = %d, want %d", endLastSeq, mission.CurrentSeq)
	}
	if sseEvents[0].Sequence != excluded[50].Sequence || sseEvents[len(sseEvents)-1].Sequence != mission.CurrentSeq {
		t.Fatalf("SSE window mismatch: first=%d (want %d) last=%d (want %d)",
			sseEvents[0].Sequence, excluded[50].Sequence, sseEvents[len(sseEvents)-1].Sequence, mission.CurrentSeq)
	}

	// Caught-up Last-Event-ID returns 204 No Content.
	resumeReq, _ := http.NewRequest(http.MethodGet, srv.URL+apiPrefix+"/runs/"+runID+"/events/stream", nil)
	resumeReq.Header.Set("Last-Event-ID", fmt.Sprintf("%d", mission.CurrentSeq))
	resumeRes, err := http.DefaultClient.Do(resumeReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = resumeRes.Body.Close()
	if resumeRes.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 on caught-up Last-Event-ID, got %d", resumeRes.StatusCode)
	}
}
