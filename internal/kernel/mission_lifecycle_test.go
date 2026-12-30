package kernel

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"aporia/internal/storage"
)

func TestFinalSessionReflectsWorkerOutcome(t *testing.T) {
	longReason := strings.Repeat("upstream detail\n", 1100) + "final line"
	for _, tc := range []struct {
		name, missionStatus, workerStatus, reason string
		response                                  WorkerResponse
		err                                       error
	}{
		{"bridge error", "failed", "blocked", longReason, WorkerResponse{}, errors.New(longReason)},
		{"step timeout", "failed", "blocked", "upstream deadline detail", WorkerResponse{TerminalStatus: "deadline_exceeded", TerminalReason: "upstream deadline detail"}, nil},
		{"cancelled", "aborted", "blocked", "cancelled upstream", WorkerResponse{TerminalStatus: "cancelled", TerminalReason: "cancelled upstream"}, nil},
		{"completed", "completed", "done", "", WorkerResponse{TerminalStatus: "completed"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			bridge := &fakeBridge{fn: func(context.Context, WorkerRequest, int) (WorkerResponse, error) {
				return tc.response, tc.err
			}}
			store, runner := newTestRunner(t, bridge, time.Second)
			m, err := runner.RunMissionSync(ctx, CreateMissionInput{Name: tc.name, Goal: "Exercise finalization", Target: "http://localhost", MaxSteps: 1})
			if err != nil {
				t.Fatal(err)
			}
			if m.Status != tc.missionStatus || !strings.Contains(m.StatusReason, tc.reason) {
				t.Fatalf("unexpected mission status %s or incomplete reason (%d bytes)", m.Status, len(m.StatusReason))
			}
			if len(m.Workers) != 3 {
				t.Fatalf("workers = %d", len(m.Workers))
			}
			for _, w := range m.Workers {
				if w.Status != "terminated" {
					t.Errorf("%s worker status = %s", w.Role, w.Status)
				}
			}
			if tc.workerStatus == "blocked" {
				events, err := store.ListEvents(ctx, storage.EventFilter{RunID: m.RunID})
				if err != nil || len(events) < 2 {
					t.Fatalf("terminal events: len=%d, err=%v", len(events), err)
				}
				stop, final := events[len(events)-2], events[len(events)-1]
				if stop.EventType != "session.step" || final.EventType != "mission.status_changed" {
					t.Errorf("expected a transcript step before the terminal SSE event, got %s, %s", stop.EventType, final.EventType)
				}
			}
			checkSessions := func() {
				t.Helper()
				ss, err := store.ListMissionSessions(ctx, m.MissionID)
				if err != nil || len(ss) != 3 {
					t.Fatalf("sessions = %d, err = %v", len(ss), err)
				}
				for _, s := range ss {
					if s.Status != tc.workerStatus {
						t.Errorf("%s session = %s, want %s", s.Role, s.Status, tc.workerStatus)
					}
					if s.Role != "worker" {
						continue
					}
					count := 0
					for _, step := range s.Steps {
						if step.Title == "任务终止" {
							count++
						}
					}
					if tc.workerStatus == "done" {
						if count != 0 {
							t.Errorf("completed session has %d failure steps", count)
						}
						continue
					}
					if count != 1 {
						t.Fatalf("failure steps = %d", count)
					}
					tail := s.Steps[len(s.Steps)-1]
					if tail.Kind != "intercept" || tail.Title != "任务终止" || tail.Content != m.StatusReason {
						t.Errorf("incorrect terminal step %s, %q, %d bytes", tail.Kind, tail.Title, len(tail.Content))
					}
				}
			}
			checkSessions()
			if err := store.RebuildProjections(ctx); err != nil {
				t.Fatal(err)
			}
			checkSessions()
		})
	}
}

func TestRecoveryFinishesPendingWorkspaceDeletion(t *testing.T) {
	ctx := context.Background()
	store, runner := newTestRunner(t, nil, time.Second)
	m, err := runner.RunMissionSync(ctx, CreateMissionInput{Name: "offline", Goal: "record failure", Target: "http://localhost"})
	if err != nil || m.Status != "failed" {
		t.Fatalf("create failed mission: status=%s err=%v", m.Status, err)
	}
	// A file at the workspaces root makes directory cleanup fail after the
	// committed delete. Retrying recovery must complete that pending work.
	if err := os.WriteFile(runner.cfg.WorkDirRoot, []byte("busy"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := runner.DeleteMission(ctx, m.MissionID); err == nil {
		t.Fatal("deletion reported success while workspace cleanup failed")
	}
	if _, err := store.GetMission(ctx, m.MissionID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("deleted mission remained visible: %v", err)
	}
	if err := os.Remove(runner.cfg.WorkDirRoot); err != nil {
		t.Fatal(err)
	}
	workspace := filepath.Join(runner.cfg.WorkDirRoot, m.MissionID)
	if err := os.MkdirAll(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	if err := runner.RecoverInterrupted(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(workspace); !os.IsNotExist(err) {
		t.Fatalf("workspace stat after recovery: %v", err)
	}
	pending, err := store.MissionsForRecovery(ctx)
	if err != nil || len(pending) != 0 {
		t.Fatalf("pending after recovery = %+v, %v", pending, err)
	}
}
