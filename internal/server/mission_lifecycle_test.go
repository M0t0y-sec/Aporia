package server

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"aporia/internal/host"
	"aporia/internal/kernel"
	"aporia/internal/storage"
)

// Holds a live session open until cancellation, without calling any tools.
type waitingBridge struct{}

func (waitingBridge) Ready() bool { return true }
func (waitingBridge) ProbeProvider(context.Context, storage.ProviderRuntime) (int64, error) {
	return 0, nil
}
func (waitingBridge) RunWorker(ctx context.Context, _ kernel.WorkerRequest) (kernel.WorkerResponse, error) {
	<-ctx.Done()
	return kernel.WorkerResponse{}, ctx.Err()
}

func TestDeleteMissionStatusGuard(t *testing.T) {
	ctx := context.Background()
	store, _, srv := openTestEnv(t, nil, "", t.TempDir())
	controller, err := kernel.NewController(store)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		status string
		want   int
	}{
		{"awaiting_approval", http.StatusConflict},
		{"completed", http.StatusOK},
		{"failed", http.StatusOK},
	} {
		t.Run(tc.status, func(t *testing.T) {
			id, run := "mission-"+tc.status, "run-"+tc.status
			_, err := controller.Commit(ctx, kernel.Transition{
				RunID: run, EventID: "create-" + run, EventType: "mission.created",
				Payload: map[string]string{"mission_id": id, "status": tc.status},
			})
			if err != nil {
				t.Fatal(err)
			}
			url := srv.URL + apiPrefix + "/missions/" + id
			res := doJSON(t, http.MethodDelete, url, nil, nil)
			if res.StatusCode != tc.want {
				t.Fatalf("delete %s = %d, want %d", tc.status, res.StatusCode, tc.want)
			}
			if tc.want == http.StatusConflict {
				if res := doJSON(t, http.MethodGet, url, nil, nil); res.StatusCode != http.StatusOK {
					t.Errorf("mission missing after refused delete: %d", res.StatusCode)
				}
				return
			}
			// A delayed producer may still have an event in flight at deletion.
			_, err = controller.Commit(ctx, kernel.Transition{
				RunID: run, EventID: "late-" + run, EventType: "session.created",
				Payload: map[string]any{"session": storage.Session{SessionID: "s-" + run, MissionID: id}},
			})
			if err != nil {
				t.Fatal(err)
			}
			sessions, err := store.ListMissionSessions(ctx, id)
			if err != nil || len(sessions) != 0 {
				t.Fatalf("late event recreated sessions: %+v, %v", sessions, err)
			}
			if res := doJSON(t, http.MethodDelete, url, nil, nil); res.StatusCode != http.StatusNotFound {
				t.Errorf("delete removed mission = %d", res.StatusCode)
			}
		})
	}
}

func TestDeletePausedLiveMission(t *testing.T) {
	root := t.TempDir()
	_, _, srv := openTestEnv(t, waitingBridge{}, "", root)
	base := srv.URL + apiPrefix
	var m storage.Mission
	res := doJSON(t, http.MethodPost, base+"/missions", map[string]string{
		"name": "Pause and remove", "goal": "Test cancellation", "target": "http://localhost",
	}, &m)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}
	res = doJSON(t, http.MethodPost, base+"/runs/"+m.RunID+"/pause", nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("pause = %d", res.StatusCode)
	}
	workspace := filepath.Join(root, "workspaces", m.MissionID)
	if err := os.MkdirAll(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspace, "transcript"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	neighbor := filepath.Join(root, "workspaces", "neighbor")
	if err := os.Mkdir(neighbor, 0700); err != nil {
		t.Fatal(err)
	}
	res = doJSON(t, http.MethodDelete, base+"/missions/"+m.MissionID, nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("delete = %d", res.StatusCode)
	}
	if _, err := os.Stat(workspace); !os.IsNotExist(err) {
		t.Fatalf("workspace stat = %v", err)
	}
	if _, err := os.Stat(neighbor); err != nil {
		t.Fatalf("unrelated workspace stat = %v", err)
	}
}

func TestServePausesInterruptedMissionsBeforeServing(t *testing.T) {
	root := t.TempDir()
	t.Setenv("APORIA_HOME", root)
	ctx := context.Background()
	store, err := storage.Open(ctx, storage.Config{
		DatabasePath: filepath.Join(root, "state.db"), ArtifactDir: filepath.Join(root, "artifacts"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	controller, err := kernel.NewController(store)
	if err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"running", "awaiting_approval", "completed", "paused"} {
		id, run := "mission-"+status, "run-"+status
		commit := func(suffix, kind string, payload any) {
			t.Helper()
			_, err := controller.Commit(ctx, kernel.Transition{
				RunID: run, Epoch: 3, EventID: id + "-" + suffix, EventType: kind, Payload: payload,
			})
			if err != nil {
				t.Fatal(err)
			}
		}
		commit("created", "mission.created", map[string]string{"mission_id": id, "status": status})
		if status != "completed" && status != "paused" {
			for _, state := range []string{"running", "pending", "backoff_429", "done", "blocked"} {
				commit(state, "session.created", map[string]any{"session": storage.Session{
					MissionID: id, SessionID: id + "-" + state, Role: "worker", Status: state, Name: state,
				}})
			}
			commit("worker", "worker.updated", map[string]any{"worker": storage.WorkerNode{WorkerID: id, Status: "active"}})
		}
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	serveCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	reader, writer := io.Pipe()
	done := make(chan error, 1)
	go func() {
		err := Command(serveCtx, []string{"-listen", "127.0.0.1:0"}, writer)
		_ = writer.CloseWithError(err)
		done <- err
	}()
	defer func() {
		http.DefaultClient.CloseIdleConnections()
		cancel()
		_ = reader.Close()
		if err := <-done; err != nil {
			t.Errorf("serve: %v", err)
		}
	}()
	line, err := bufio.NewReader(reader).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	_, base, found := strings.Cut(strings.TrimSpace(line), " at ")
	if !found {
		t.Fatalf("unexpected startup address: %s", line)
	}
	var missions []storage.Mission
	res := doJSON(t, http.MethodGet, base+"/missions", nil, &missions)
	if res.StatusCode != http.StatusOK || len(missions) != 4 {
		t.Fatalf("missions = %d, %d rows", res.StatusCode, len(missions))
	}
	for _, m := range missions {
		oldStatus := strings.TrimPrefix(m.MissionID, "mission-")
		if oldStatus == "paused" || oldStatus == "completed" {
			if m.Status != oldStatus || m.StatusReason != "" {
				t.Errorf("changed stopped mission: %+v", m)
			}
			continue
		}
		if m.Status != "paused" || m.StatusReason != "control plane restarted; ready to continue" || m.Epoch != 3 {
			t.Errorf("restart state for %s = %s, %q, epoch %d", oldStatus, m.Status, m.StatusReason, m.Epoch)
		}
		if len(m.Workers) != 1 || m.Workers[0].Status != "idle" {
			t.Errorf("workers after restart = %+v", m.Workers)
		}
		var history []storage.Event
		doJSON(t, http.MethodGet, base+"/runs/"+m.RunID+"/events", nil, &history)
		if len(history) == 0 {
			t.Fatal("missing recovery event")
		}
		last := history[len(history)-1]
		if last.EventType != "mission.status_changed" || last.Epoch != m.Epoch || last.Sequence != m.CurrentSeq {
			t.Errorf("last event after recovery = %+v", last)
		}
		var sessions []storage.Session
		doJSON(t, http.MethodGet, fmt.Sprintf("%s/missions/%s/sessions", base, m.MissionID), nil, &sessions)
		if len(sessions) != 5 {
			t.Fatalf("sessions = %d", len(sessions))
		}
		for _, s := range sessions {
			want := "paused"
			if s.Name == "done" || s.Name == "blocked" {
				want = s.Name
			}
			if s.Status != want {
				t.Errorf("session %s = %s, want %s", s.SessionID, s.Status, want)
			}
		}
		res := doJSON(t, http.MethodPost, base+"/runs/"+m.RunID+"/resume", nil, nil)
		if res.StatusCode != http.StatusConflict {
			t.Errorf("resume without a live worker = %d", res.StatusCode)
		}
	}
}

type scriptedBridge struct {
	mu sync.Mutex
	fn func(ctx context.Context, req kernel.WorkerRequest) (kernel.WorkerResponse, error)
}

func (b *scriptedBridge) Ready() bool { return true }
func (b *scriptedBridge) ProbeProvider(context.Context, storage.ProviderRuntime) (int64, error) {
	return 1, nil
}
func (b *scriptedBridge) RunWorker(ctx context.Context, req kernel.WorkerRequest) (kernel.WorkerResponse, error) {
	return b.fn(ctx, req)
}

func waitForMissionStatus(t *testing.T, base, missionID string, wantStatuses ...string) storage.Mission {
	t.Helper()
	want := make(map[string]bool, len(wantStatuses))
	for _, s := range wantStatuses {
		want[s] = true
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var m storage.Mission
		res := doJSON(t, http.MethodGet, base+"/missions/"+missionID, nil, &m)
		if res.StatusCode == http.StatusOK && want[m.Status] {
			return m
		}
		time.Sleep(25 * time.Millisecond)
	}
	var last storage.Mission
	_ = doJSON(t, http.MethodGet, base+"/missions/"+missionID, nil, &last)
	t.Fatalf("mission %s stayed in status %q (want %v)", missionID, last.Status, wantStatuses)
	return last
}

func TestContinueFailedMissionPreservesFactsAndIncrementsEpoch(t *testing.T) {
	var seenMu sync.Mutex
	var epoch1Prompt string
	var epoch1Epoch uint64

	bridge := &scriptedBridge{fn: func(ctx context.Context, req kernel.WorkerRequest) (kernel.WorkerResponse, error) {
		if req.Epoch == 0 {
			resp := req.Executor.ExecuteTool(ctx, host.ToolCallRequest{
				ToolName: "record_fact",
				Arguments: map[string]any{
					"id":            "fact-preserved",
					"canonical_key": "endpoint:/admin",
					"kind":          "endpoint",
					"title":         "Discovered /admin login page",
					"description":   "Preserved across continue epochs",
				},
			})
			if resp.Status != "ok" {
				return kernel.WorkerResponse{}, fmt.Errorf("record_fact failed: %s", resp.Summary)
			}
			return kernel.WorkerResponse{}, errors.New("simulated upstream disconnect")
		}
		seenMu.Lock()
		epoch1Prompt = req.Prompt
		epoch1Epoch = req.Epoch
		seenMu.Unlock()
		resp := req.Executor.ExecuteTool(ctx, host.ToolCallRequest{
			ToolName: "task_result_submit",
			Arguments: map[string]any{
				"summary": "Continued and completed after guidance.",
				"facts": []any{map[string]any{
					"id":            "fact-epoch1",
					"canonical_key": "note:continued",
					"kind":          "note",
					"title":         "Completed in epoch 1",
					"description":   "Added after continuation",
				}},
			},
		})
		if resp.Status != "ok" {
			return kernel.WorkerResponse{}, fmt.Errorf("task_result_submit failed: %s", resp.Summary)
		}
		return kernel.WorkerResponse{TerminalStatus: "completed", Summary: "done in epoch 1"}, nil
	}}

	store, _, srv := openTestEnv(t, bridge, "", t.TempDir())
	base := srv.URL + apiPrefix

	var created storage.Mission
	res := doJSON(t, http.MethodPost, base+"/missions", map[string]any{
		"name": "Continue Test", "kind": "web_blackbox", "goal": "Test continue lifecycle", "target": "http://127.0.0.1:18080", "max_steps": 2,
	}, &created)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}

	failed := waitForMissionStatus(t, base, created.MissionID, "failed")
	if failed.Epoch != 0 || !strings.Contains(failed.StatusReason, "simulated upstream disconnect") {
		t.Fatalf("unexpected failed mission: %+v", failed)
	}
	for _, w := range failed.Workers {
		if w.Status != "terminated" {
			t.Errorf("failed worker %s = %s, want terminated", w.Role, w.Status)
		}
	}
	var sessionsBefore []storage.Session
	doJSON(t, http.MethodGet, base+"/missions/"+created.MissionID+"/sessions", nil, &sessionsBefore)
	for _, s := range sessionsBefore {
		if s.Status != "blocked" {
			t.Errorf("failed session %s = %s, want blocked", s.Role, s.Status)
		}
	}

	// Continue the failed mission with guidance and overrides.
	const guidance = "Follow up on the /admin login fact"
	var continued storage.Mission
	res = doJSON(t, http.MethodPost, base+"/runs/"+created.RunID+"/continue", map[string]any{
		"guidance":         guidance,
		"additional_steps": 2,
		"deadline_minutes": 15,
	}, &continued)
	if res.StatusCode != http.StatusOK || continued.Epoch != 1 || continued.Status != "running" || continued.StatusReason != "" || continued.RoE.DeadlineMinutes != 15 {
		t.Fatalf("continue response = %d, epoch=%d status=%s reason=%q deadline=%d",
			res.StatusCode, continued.Epoch, continued.Status, continued.StatusReason, continued.RoE.DeadlineMinutes)
	}

	done := waitForMissionStatus(t, base, created.MissionID, "completed")
	if done.Epoch != 1 {
		t.Fatalf("completed epoch = %d, want 1", done.Epoch)
	}
	seenMu.Lock()
	gotPrompt, gotEpoch := epoch1Prompt, epoch1Epoch
	seenMu.Unlock()
	if gotEpoch != 1 || !strings.Contains(gotPrompt, "Discovered /admin login page") || !strings.Contains(gotPrompt, guidance) {
		t.Fatalf("epoch 1 worker prompt missing preserved context or guidance: epoch=%d prompt=%s", gotEpoch, gotPrompt)
	}

	checkFinal := func() {
		t.Helper()
		var m storage.Mission
		doJSON(t, http.MethodGet, base+"/missions/"+created.MissionID, nil, &m)
		if m.Status != "completed" || m.Epoch != 1 {
			t.Fatalf("mission = status:%s epoch:%d", m.Status, m.Epoch)
		}
		factIDs := map[string]bool{}
		for _, f := range m.Facts {
			factIDs[f.ID] = true
		}
		if !factIDs["fact-preserved"] || !factIDs["fact-epoch1"] {
			t.Fatalf("expected both preserved and epoch-1 facts, got %+v", factIDs)
		}
		for _, w := range m.Workers {
			if w.Status != "terminated" {
				t.Errorf("completed worker %s = %s, want terminated", w.Role, w.Status)
			}
		}
		var ss []storage.Session
		doJSON(t, http.MethodGet, base+"/missions/"+created.MissionID+"/sessions", nil, &ss)
		for _, s := range ss {
			if s.Status != "done" {
				t.Errorf("completed session %s = %s, want done", s.Role, s.Status)
			}
		}
	}
	checkFinal()
	if err := store.RebuildProjections(context.Background()); err != nil {
		t.Fatal(err)
	}
	checkFinal()
}

func TestContinueConflictsAndPausedRecovery(t *testing.T) {
	ctx := context.Background()
	started := make(chan struct{}, 4)
	bridge := &scriptedBridge{fn: func(ctx context.Context, req kernel.WorkerRequest) (kernel.WorkerResponse, error) {
		started <- struct{}{}
		if req.Epoch == 0 {
			<-ctx.Done()
			return kernel.WorkerResponse{}, ctx.Err()
		}
		_ = req.Executor.ExecuteTool(ctx, host.ToolCallRequest{
			ToolName:  "task_result_submit",
			Arguments: map[string]any{"summary": "recovered ok"},
		})
		return kernel.WorkerResponse{TerminalStatus: "completed"}, nil
	}}

	store, runner, srv := openTestEnv(t, bridge, "", t.TempDir())
	base := srv.URL + apiPrefix

	// Unknown run -> 404.
	if res := doJSON(t, http.MethodPost, base+"/runs/run-missing/continue", nil, nil); res.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown run continue = %d, want 404", res.StatusCode)
	}

	// Running mission -> 409.
	var live storage.Mission
	res := doJSON(t, http.MethodPost, base+"/missions", map[string]any{
		"name": "Active Mission", "goal": "block", "target": "http://127.0.0.1:18080",
	}, &live)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}
	<-started
	if res := doJSON(t, http.MethodPost, base+"/runs/"+live.RunID+"/continue", nil, nil); res.StatusCode != http.StatusConflict {
		t.Fatalf("continue running mission = %d, want 409", res.StatusCode)
	}

	// Live-paused mission -> 200 and completes in epoch 1.
	res = doJSON(t, http.MethodPost, base+"/runs/"+live.RunID+"/pause", nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("pause = %d", res.StatusCode)
	}
	var cont storage.Mission
	res = doJSON(t, http.MethodPost, base+"/runs/"+live.RunID+"/continue", map[string]any{"additional_steps": 1}, &cont)
	if res.StatusCode != http.StatusOK || cont.Epoch != 1 {
		t.Fatalf("continue live-paused = %d epoch=%d", res.StatusCode, cont.Epoch)
	}
	waitForMissionStatus(t, base, live.MissionID, "completed")

	// Restart-recovered paused mission -> 200 and completes in epoch 1.
	ctrl, err := kernel.NewController(store)
	if err != nil {
		t.Fatal(err)
	}
	const recID, recRun = "msn-stale-rec", "run-stale-rec"
	if _, err := ctrl.Commit(ctx, kernel.Transition{
		RunID: recRun, Epoch: 0, EventID: "evt-rec-create", EventType: "mission.created",
		Payload: map[string]any{
			"mission_id": recID, "run_id": recRun, "name": "Stale", "kind": "web_blackbox",
			"goal": "recover", "target": "http://127.0.0.1:18080", "status": "running",
			"roe": map[string]any{"mode": "STRICT", "fail_closed": true, "max_concurrency_per_target": 2, "deadline_minutes": 10, "rules": []any{}},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := runner.RecoverInterrupted(ctx); err != nil {
		t.Fatal(err)
	}
	var recCont storage.Mission
	res = doJSON(t, http.MethodPost, base+"/runs/"+recRun+"/continue", map[string]any{"additional_steps": 1}, &recCont)
	if res.StatusCode != http.StatusOK || recCont.Epoch != 1 {
		t.Fatalf("continue recovered mission = %d epoch=%d", res.StatusCode, recCont.Epoch)
	}
	waitForMissionStatus(t, base, recID, "completed")
}

func TestRetryMissionClonesConfigAndRules(t *testing.T) {
	bridge := &scriptedBridge{fn: func(ctx context.Context, req kernel.WorkerRequest) (kernel.WorkerResponse, error) {
		_ = req.Executor.ExecuteTool(ctx, host.ToolCallRequest{
			ToolName:  "task_result_submit",
			Arguments: map[string]any{"summary": "done"},
		})
		return kernel.WorkerResponse{TerminalStatus: "completed"}, nil
	}}
	_, _, srv := openTestEnv(t, bridge, "", t.TempDir())
	base := srv.URL + apiPrefix

	if res := doJSON(t, http.MethodPost, base+"/missions/msn-unknown/retry", nil, nil); res.StatusCode != http.StatusNotFound {
		t.Fatalf("retry unknown = %d, want 404", res.StatusCode)
	}

	var orig storage.Mission
	res := doJSON(t, http.MethodPost, base+"/missions", map[string]any{
		"name": "Original Mission", "kind": "web_blackbox", "goal": "Original goal",
		"target": "http://127.0.0.1:18080", "deadline_minutes": 12, "max_steps": 3,
	}, &orig)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}
	waitForMissionStatus(t, base, orig.MissionID, "completed")

	var customRule storage.ScopeRule
	res = doJSON(t, http.MethodPost, base+"/missions/"+orig.MissionID+"/scope-rules", map[string]any{
		"effect": "deny", "kind": "url_prefix", "pattern": "http://127.0.0.1:18080/danger", "note": "keep on retry",
	}, &customRule)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("add scope rule = %d", res.StatusCode)
	}

	// Empty-body retry preserves config and custom scope rule.
	var clone1 storage.Mission
	res = doJSON(t, http.MethodPost, base+"/missions/"+orig.MissionID+"/retry", nil, &clone1)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("retry empty body = %d", res.StatusCode)
	}
	if clone1.MissionID == orig.MissionID || clone1.RunID == orig.RunID || clone1.Epoch != 0 ||
		clone1.Name != orig.Name || clone1.Goal != orig.Goal || clone1.Target != orig.Target || clone1.RoE.DeadlineMinutes != 12 {
		t.Fatalf("clone1 mismatch: orig=%+v clone1=%+v", orig.MissionID, clone1)
	}
	foundRule := false
	for _, r := range clone1.RoE.Rules {
		if r.Pattern == "http://127.0.0.1:18080/danger" && r.Effect == "deny" {
			foundRule = true
		}
	}
	if !foundRule {
		t.Fatalf("clone1 missing custom scope rule: %+v", clone1.RoE.Rules)
	}
	waitForMissionStatus(t, base, clone1.MissionID, "completed")

	// Partial override retry applies overrides cleanly.
	var clone2 storage.Mission
	res = doJSON(t, http.MethodPost, base+"/missions/"+orig.MissionID+"/retry", map[string]any{
		"name": "Overridden Retry", "goal": "New goal", "deadline_minutes": 25,
	}, &clone2)
	if res.StatusCode != http.StatusCreated || clone2.Name != "Overridden Retry" || clone2.Goal != "New goal" || clone2.RoE.DeadlineMinutes != 25 || clone2.Target != orig.Target {
		t.Fatalf("clone2 mismatch: %d %+v", res.StatusCode, clone2)
	}
	waitForMissionStatus(t, base, clone2.MissionID, "completed")
}
