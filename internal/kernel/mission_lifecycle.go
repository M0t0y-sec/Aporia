package kernel

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"aporia/internal/storage"
)

// ContinueMissionInput configures resuming a paused, failed, aborted, or completed run in a new epoch.
type ContinueMissionInput struct {
	Guidance        string `json:"guidance,omitempty"`
	AdditionalSteps int    `json:"additional_steps,omitempty"`
	DeadlineMinutes int    `json:"deadline_minutes,omitempty"`
	ModelProfileID  string `json:"model_profile_id,omitempty"`
}

// RetryMissionInput configures cloning a mission's configuration into a brand-new run.
type RetryMissionInput struct {
	Name                 string   `json:"name,omitempty"`
	Kind                 string   `json:"kind,omitempty"`
	Goal                 string   `json:"goal,omitempty"`
	Target               string   `json:"target,omitempty"`
	BudgetUSD            *float64 `json:"budget_usd,omitempty"`
	DeadlineMinutes      int      `json:"deadline_minutes,omitempty"`
	MaxConcurrency       int      `json:"max_concurrency,omitempty"`
	ModelProfileID       string   `json:"model_profile_id,omitempty"`
	RequireApprovalTools []string `json:"require_approval_tools,omitempty"`
	MaxSteps             int      `json:"max_steps,omitempty"`
}

const restartReason = "control plane restarted; ready to continue"
const operatorAbortReason = "任务已被操作者中止"

func (r *MissionRunner) activeRun(runID string) *activeRun {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.active[runID]
}

func (r *MissionRunner) finishMission(ctx context.Context, m storage.Mission, sessionID, status, reason string, operatorAbort bool) error {
	reason = redactStreamSecrets(reason)
	var stepErr error
	if (status == "failed" || status == "aborted") && sessionID != "" {
		stepErr = r.emitSessionStep(ctx, m.RunID, m.MissionID, sessionID, m.Epoch, storage.SessionStep{
			ID: storage.TerminationStepID(m.RunID, m.Epoch), Kind: "intercept", Actor: "system",
			Title: "任务终止", Content: reason,
		})
	}
	err := r.commitStatus(ctx, m.RunID, m.Epoch, status, reason)
	if err != nil || !operatorAbort {
		return errors.Join(stepErr, err)
	}
	_, err = r.cfg.Controller.Commit(ctx, Transition{
		RunID: m.RunID, Epoch: m.Epoch, EventID: "evt-" + shortID(), EventType: "controller.emergency_kill",
		Payload: map[string]any{"actor": "operator", "fail_closed": true},
	})
	return errors.Join(stepErr, err)
}

// RecoverInterrupted runs before the live server accepts requests.
func (r *MissionRunner) RecoverInterrupted(ctx context.Context) error {
	missions, err := r.cfg.Store.MissionsForRecovery(ctx)
	if err != nil {
		return err
	}
	for _, m := range missions {
		if r.activeRun(m.RunID) != nil {
			continue
		}
		if m.Status == "deleting" {
			if err := r.removeMissionWorkspace(ctx, m); err != nil {
				// The durable deletion remains pending so DELETE can retry cleanup.
				if r.cfg.Stderr != nil {
					fmt.Fprintf(r.cfg.Stderr, "pending workspace cleanup %s: %v\n", m.MissionID, err)
				}
			}
			continue
		}
		if err := r.commitStatus(ctx, m.RunID, m.Epoch, "paused", restartReason); err != nil {
			return fmt.Errorf("pause interrupted mission %s: %w", m.MissionID, err)
		}
	}
	return ctx.Err()
}

// ContinueMission increments the mission epoch while preserving its cognitive graph and sessions,
// commits controller.mission_continued + mission.status_changed(running), and relaunches the worker loop.
func (r *MissionRunner) ContinueMission(ctx context.Context, runID string, input ContinueMissionInput) (storage.Mission, error) {
	if input.AdditionalSteps < 0 || input.AdditionalSteps > 128 {
		return storage.Mission{}, fmt.Errorf("%w: additional_steps must be between 1 and 128", ErrInvalidInput)
	}
	if input.DeadlineMinutes < 0 || input.DeadlineMinutes > 1440 {
		return storage.Mission{}, fmt.Errorf("%w: deadline_minutes must be between 1 and 1440", ErrInvalidInput)
	}
	guidance := strings.TrimSpace(input.Guidance)
	if len(guidance) > 4096 {
		return storage.Mission{}, fmt.Errorf("%w: guidance exceeds 4096 bytes", ErrInvalidInput)
	}

	mission, err := r.cfg.Store.GetMissionByRunID(ctx, runID)
	if err != nil {
		return storage.Mission{}, err
	}
	switch mission.Status {
	case "failed", "aborted", "completed", "paused":
	default:
		return storage.Mission{}, fmt.Errorf("%w: mission is currently %s", storage.ErrMissionConflict, mission.Status)
	}

	effectiveProfile := defaultStr(strings.TrimSpace(input.ModelProfileID), mission.ModelProfileID)
	resolvedProv, err := r.resolveProvider(ctx, effectiveProfile)
	if err != nil {
		return storage.Mission{}, err
	}

	if ar := r.activeRun(runID); ar != nil {
		ar.mu.Lock()
		if !ar.finished && !ar.paused {
			ar.mu.Unlock()
			return storage.Mission{}, fmt.Errorf("%w: mission is already running", storage.ErrMissionConflict)
		}
		if !ar.finished && ar.paused {
			ar.stopStatus = "continuing"
			ar.cancel()
		}
		ar.mu.Unlock()
		select {
		case <-ar.done:
		case <-ctx.Done():
			return storage.Mission{}, ctx.Err()
		}
	}

	nextEpoch := mission.Epoch + 1
	addSteps := input.AdditionalSteps
	if addSteps <= 0 {
		addSteps = r.cfg.Store.GetMissionOriginalMaxSteps(ctx, runID)
	}
	if addSteps <= 0 {
		addSteps = r.cfg.MaxSteps
	}
	deadlineMin := input.DeadlineMinutes
	if deadlineMin <= 0 {
		deadlineMin = mission.RoE.DeadlineMinutes
	}
	if deadlineMin <= 0 {
		deadlineMin = defaultDeadlineMinutes
	}

	baseCtx := context.WithoutCancel(ctx)
	if _, err := r.cfg.Controller.Commit(baseCtx, Transition{
		RunID:     runID,
		Epoch:     nextEpoch,
		EventID:   "evt-" + shortID(),
		EventType: "controller.mission_continued",
		Payload: map[string]any{
			"mission_id":       mission.MissionID,
			"previous_status":  mission.Status,
			"additional_steps": addSteps,
			"deadline_minutes": deadlineMin,
			"model_profile_id": effectiveProfile,
			"guidance":         guidance,
		},
	}); err != nil {
		return storage.Mission{}, err
	}
	if err := r.commitStatus(baseCtx, runID, nextEpoch, "running", ""); err != nil {
		return storage.Mission{}, err
	}

	modelLabel := "mock"
	if resolvedProv != nil {
		modelLabel = resolvedProv.Protocol + "/" + resolvedProv.Model
	}
	existingSessions, _ := r.cfg.Store.ListMissionSessions(baseCtx, mission.MissionID)
	var plannerSessionID, workerSessionID, verifierSessionID string
	for _, s := range existingSessions {
		switch s.Role {
		case "planner":
			if plannerSessionID == "" {
				plannerSessionID = s.SessionID
			}
		case "worker":
			if workerSessionID == "" {
				workerSessionID = s.SessionID
			}
		case "verifier":
			if verifierSessionID == "" {
				verifierSessionID = s.SessionID
			}
		}
	}
	ensureSession := func(id, role, name, subtitle, status, model string) string {
		if id != "" {
			return id
		}
		prefix := "sess-" + role + "-"
		id = prefix + shortID()
		_, _ = r.cfg.Controller.Commit(baseCtx, Transition{
			RunID:     runID,
			Epoch:     nextEpoch,
			EventID:   "evt-" + shortID(),
			EventType: "session.created",
			Payload: map[string]any{
				"session": storage.Session{
					SessionID:   id,
					MissionID:   mission.MissionID,
					RunID:       runID,
					Role:        role,
					Name:        name,
					Subtitle:    subtitle,
					Status:      status,
					Model:       model,
					TargetAsset: mission.Target,
				},
			},
		})
		return id
	}
	plannerSessionID = ensureSession(plannerSessionID, "planner", "Planner 规划", "目标拆解与路线规划", "running", "deterministic/planner")
	workerSessionID = ensureSession(workerSessionID, "worker", "Worker 执行", modelLabel, "running", modelLabel)
	verifierSessionID = ensureSession(verifierSessionID, "verifier", "Verifier 验证", "L1-L3 确定性验证门", "pending", "deterministic/verifier")

	if strings.TrimSpace(input.ModelProfileID) != "" {
		_, _ = r.cfg.Controller.Commit(baseCtx, Transition{
			RunID:     runID,
			Epoch:     nextEpoch,
			EventID:   "evt-" + shortID(),
			EventType: "session.updated",
			Payload: map[string]any{
				"session": storage.Session{
					SessionID:   workerSessionID,
					MissionID:   mission.MissionID,
					RunID:       runID,
					Role:        "worker",
					Name:        "Worker 执行",
					Subtitle:    modelLabel,
					Status:      "running",
					Model:       modelLabel,
					TargetAsset: mission.Target,
				},
			},
		})
		_, _ = r.cfg.Controller.Commit(baseCtx, Transition{
			RunID:     runID,
			Epoch:     nextEpoch,
			EventID:   "evt-" + shortID(),
			EventType: "worker.updated",
			Payload: map[string]any{
				"worker": storage.WorkerNode{
					WorkerID:       "worker-1",
					ContainerName:  "sandbox/" + r.cfg.DockerImage,
					MissionID:      mission.MissionID,
					Role:           "worker",
					Status:         "active",
					IntentSummary:  "断点续跑中",
					Model:          modelLabel,
					SandboxNetwork: "mitm_recorded",
				},
			},
		})
	}
	if guidance != "" {
		_, _ = r.cfg.Controller.Commit(baseCtx, Transition{
			RunID:     runID,
			Epoch:     nextEpoch,
			EventID:   "evt-" + shortID(),
			EventType: "session.steered",
			Payload:   map[string]any{"session_id": workerSessionID, "text": guidance},
		})
	}

	updated, err := r.cfg.Store.GetMission(baseCtx, mission.MissionID)
	if err != nil {
		return storage.Mission{}, err
	}
	policy := policyFromMission(updated)
	gate := r.buildGateFromMission(updated)

	runCtx, cancel := context.WithTimeout(context.Background(), time.Duration(deadlineMin)*time.Minute)
	newAR := &activeRun{
		missionID:         updated.MissionID,
		runID:             runID,
		epoch:             nextEpoch,
		plannerSessionID:  plannerSessionID,
		sessionID:         workerSessionID,
		verifierSessionID: verifierSessionID,
		model:             modelLabel,
		baseCtx:           runCtx,
		cancel:            cancel,
		gate:              gate,
		done:              make(chan struct{}),
	}
	if guidance != "" {
		newAR.steerQueue = []string{guidance}
	}
	r.mu.Lock()
	r.active[runID] = newAR
	r.mu.Unlock()

	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		defer close(newAR.done)
		if err := r.runLoop(newAR, updated, policy, addSteps); err != nil && r.cfg.Stderr != nil {
			fmt.Fprintf(r.cfg.Stderr, "finalize continued mission %s: %v\n", updated.MissionID, err)
		}
	}()
	return updated, nil
}

// RetryMission clones an existing mission configuration (applying optional overrides) into a new clean mission and starts it.
func (r *MissionRunner) RetryMission(ctx context.Context, missionID string, input RetryMissionInput) (storage.Mission, error) {
	orig, err := r.cfg.Store.GetMission(ctx, missionID)
	if err != nil {
		return storage.Mission{}, err
	}
	createInput := CreateMissionInput{
		Name:                 defaultStr(strings.TrimSpace(input.Name), orig.Name),
		Kind:                 defaultStr(strings.TrimSpace(input.Kind), orig.Kind),
		Goal:                 defaultStr(strings.TrimSpace(input.Goal), orig.Goal),
		Target:               defaultStr(strings.TrimSpace(input.Target), orig.Target),
		BudgetUSD:            orig.RoE.MaxBudgetUSD,
		DeadlineMinutes:      orig.RoE.DeadlineMinutes,
		MaxConcurrency:       orig.RoE.MaxConcurrencyPerTarget,
		ModelProfileID:       defaultStr(strings.TrimSpace(input.ModelProfileID), orig.ModelProfileID),
		RequireApprovalTools: input.RequireApprovalTools,
		MaxSteps:             r.cfg.Store.GetMissionOriginalMaxSteps(ctx, orig.RunID),
	}
	if input.BudgetUSD != nil {
		createInput.BudgetUSD = *input.BudgetUSD
	}
	if input.DeadlineMinutes > 0 {
		createInput.DeadlineMinutes = input.DeadlineMinutes
	}
	if input.MaxConcurrency > 0 {
		createInput.MaxConcurrency = input.MaxConcurrency
	}
	if input.MaxSteps > 0 {
		createInput.MaxSteps = input.MaxSteps
	}
	if strings.TrimSpace(input.Target) == "" && len(orig.RoE.Rules) > 0 {
		createInput.InitialRules = orig.RoE.Rules
	}
	return r.CreateAndStart(ctx, createInput)
}

func (r *MissionRunner) DeleteMission(ctx context.Context, id string) error {
	m, err := r.cfg.Store.GetMissionState(ctx, id)
	if err != nil {
		return err
	}
	if !validWorkspaceName(id) {
		return fmt.Errorf("invalid mission workspace name %q", id)
	}
	ar := r.activeRun(m.RunID)
	if err := r.beginMissionDeletion(ctx, m, ar); err != nil {
		return err
	}
	if ar != nil {
		select {
		case <-ar.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return r.removeMissionWorkspace(ctx, m)
}

func (r *MissionRunner) beginMissionDeletion(ctx context.Context, m storage.MissionState, ar *activeRun) error {
	if ar != nil {
		ar.mu.Lock()
		defer ar.mu.Unlock()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.Status != "deleting" {
		// Serialize the durable decision with pause/resume and cancel the loop
		// before releasing its lock, even if the HTTP client disconnects.
		_, err := r.cfg.Controller.Commit(context.WithoutCancel(ctx), Transition{
			RunID: m.RunID, Epoch: m.Epoch, EventID: "evt-" + shortID(), EventType: "controller.mission_deleted",
			Payload: map[string]string{"mission_id": m.MissionID},
		})
		if err != nil {
			return err
		}
	}
	if ar != nil {
		ar.stopStatus = "deleting"
		ar.cancel()
	}
	return nil
}

func validWorkspaceName(id string) bool {
	return filepath.IsLocal(id) && id != "." && filepath.Base(id) == id
}

func (r *MissionRunner) removeMissionWorkspace(ctx context.Context, m storage.MissionState) error {
	id := m.MissionID
	if !validWorkspaceName(id) {
		return fmt.Errorf("invalid mission workspace name %q", id)
	}
	root, err := os.OpenRoot(r.cfg.WorkDirRoot)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if root != nil {
		defer root.Close()
		if err := root.RemoveAll(id); err != nil {
			return fmt.Errorf("remove workspace %s: %w", id, err)
		}
	}
	_, err = r.cfg.Controller.Commit(ctx, Transition{
		RunID: m.RunID, Epoch: m.Epoch, EventID: "evt-" + shortID(), EventType: "controller.mission_workspace_removed",
		Payload: map[string]string{"mission_id": id},
	})
	return err
}
