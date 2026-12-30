package kernel

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"aporia/internal/contracts"
	"aporia/internal/executor"
	"aporia/internal/host"
	"aporia/internal/scope"
	"aporia/internal/storage"
	"aporia/internal/verifier"
)

const (
	defaultMaxSteps              = 16
	defaultMaxNoProgressSteps    = 4
	defaultStepTimeout           = 90 * time.Second
	defaultMaxConsecutiveTimeout = 2
	defaultApprovalTimeout       = 60 * time.Second
	defaultDeadlineMinutes       = 10
	maxRecentToolDigests         = 12
	streamFlushInterval          = 600 * time.Millisecond
)

var (
	secretBearerRe = regexp.MustCompile(`(?i)Bearer\s+[A-Za-z0-9._\-+=]+`)
	secretSKRe     = regexp.MustCompile(`(?i)sk-[A-Za-z0-9_\-]{8,}`)
)

func redactStreamSecrets(s string) string {
	s = secretBearerRe.ReplaceAllString(s, "Bearer [REDACTED]")
	s = secretSKRe.ReplaceAllString(s, "sk-[REDACTED]")
	return s
}

func subtractUsage(total, emitted contracts.Usage) contracts.Usage {
	input := total.Input - emitted.Input
	if input < 0 {
		input = 0
	}
	cached := total.Cached - emitted.Cached
	if cached < 0 {
		cached = 0
	}
	if cached > input {
		cached = input
	}
	output := total.Output - emitted.Output
	if output < 0 {
		output = 0
	}
	return contracts.Usage{
		Input:    input,
		Cached:   cached,
		Uncached: input - cached,
		Output:   output,
	}
}

// CreateMissionInput describes a new live mission request.
type CreateMissionInput struct {
	Name                 string   `json:"name"`
	Kind                 string   `json:"kind"`
	Goal                 string   `json:"goal"`
	Target               string   `json:"target"`
	BudgetUSD            float64  `json:"budget_usd,omitempty"`
	DeadlineMinutes      int      `json:"deadline_minutes,omitempty"`
	MaxConcurrency       int      `json:"max_concurrency,omitempty"`
	ModelProfileID       string   `json:"model_profile_id,omitempty"`
	RequireApprovalTools []string `json:"require_approval_tools,omitempty"`
	MaxSteps             int                 `json:"max_steps,omitempty"`
	InitialRules         []storage.ScopeRule `json:"-"`
}

// ErrInvalidInput marks caller-provided validation or provider configuration errors.
var ErrInvalidInput = errors.New("kernel: invalid input")

// ProbeResult reports the outcome of a provider connectivity test executed via pi-bridge.
type ProbeResult struct {
	OK        bool   `json:"ok"`
	Health    string `json:"health"`
	LatencyMS int64  `json:"latency_ms,omitempty"`
	Error     string `json:"error,omitempty"`
}

// WorkerRequest is sent from MissionRunner to BridgeClient for one worker step.
type WorkerRequest struct {
	RunID          string
	Epoch          uint64
	SessionID      string
	SystemPrompt   string
	Prompt         string
	Tools          []string
	DeadlineMS     int64
	Provider       *storage.ProviderRuntime
	Executor       host.ToolExecutor
	OnNotification func(method string, rawFrame []byte)
	Stderr         io.Writer
}

// WorkerResponse is returned by BridgeClient after one worker step finishes.
type WorkerResponse struct {
	TerminalStatus string
	TerminalReason string
	Summary        string
	Artifacts      []storage.ArtifactRef
	Usage          contracts.Usage
}

// BridgeClient abstracts invocation of the TypeScript runtime/pi-bridge.
type BridgeClient interface {
	RunWorker(ctx context.Context, req WorkerRequest) (WorkerResponse, error)
	ProbeProvider(ctx context.Context, prov storage.ProviderRuntime) (int64, error)
	Ready() bool
}

// SubprocessBridge runs runtime/pi-bridge as an isolated child process over JSON-RPC 2.0 stdio.
type SubprocessBridge struct {
	Executable string
	ScriptPath string
	Store      host.EventSink
}

func (b *SubprocessBridge) Ready() bool {
	if strings.TrimSpace(b.Executable) == "" || strings.TrimSpace(b.ScriptPath) == "" {
		return false
	}
	if _, err := os.Stat(b.ScriptPath); err != nil {
		return false
	}
	if _, err := exec.LookPath(b.Executable); err != nil {
		return false
	}
	return true
}

func bridgeProviderConfig(rt *storage.ProviderRuntime, maxTokens int, timeoutMS int) (map[string]any, error) {
	if rt == nil {
		return nil, nil
	}
	protocol := rt.Protocol
	if protocol != "openai" && protocol != "anthropic" {
		return nil, fmt.Errorf("kernel: pi-bridge does not support provider protocol %q (use openai or anthropic)", protocol)
	}
	if maxTokens <= 0 {
		maxTokens = rt.MaxOutputTokens
	}
	if maxTokens <= 0 {
		maxTokens = 4096
	}
	if timeoutMS <= 0 {
		timeoutMS = rt.TimeoutSec * 1000
	}
	if timeoutMS <= 0 {
		timeoutMS = 60000
	}
	cfg := map[string]any{
		"protocol":             protocol,
		"base_url":             rt.BaseURL,
		"model":                rt.Model,
		"max_tokens":           maxTokens,
		"timeout_ms":           timeoutMS,
		"prefix_cache_enabled": rt.PrefixCacheEnabled,
		"retry_base_ms":        150,
		"max_retries":          3,
	}
	if rt.MaxTokensField == "max_completion_tokens" {
		cfg["max_tokens_field"] = rt.MaxTokensField
	}
	if len(rt.APIKeys) > 0 {
		cfg["api_keys"] = rt.APIKeys
	}
	return cfg, nil
}

func (b *SubprocessBridge) RunWorker(ctx context.Context, req WorkerRequest) (WorkerResponse, error) {
	if !b.Ready() {
		return WorkerResponse{}, errors.New("kernel: pi-bridge executable or script not available")
	}
	sink := b.Store
	if sink == nil {
		sink = noopEventSink{}
	}
	requestID := "rpc-" + shortID()
	deadlineMS := req.DeadlineMS
	if deadlineMS <= 0 {
		deadlineMS = 120000
	}
	params := map[string]any{
		"context": map[string]any{
			"protocol_version": "aporia.v0.1",
			"request_id":       requestID,
			"run_id":           req.RunID,
			"epoch":            req.Epoch,
			"deadline_ms":      deadlineMS,
			"cancel":           map[string]any{"requested": false},
		},
		"prompt":        req.Prompt,
		"system_prompt": req.SystemPrompt,
		"tools":         req.Tools,
		"session_id":    req.SessionID,
	}
	if req.Provider != nil {
		pCfg, err := bridgeProviderConfig(req.Provider, req.Provider.MaxOutputTokens, int(deadlineMS))
		if err != nil {
			return WorkerResponse{}, err
		}
		params["provider"] = pCfg
	}
	frame, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      requestID,
		"method":  "run_worker_loop",
		"params":  params,
	})
	if err != nil {
		return WorkerResponse{}, err
	}
	stderr := req.Stderr
	if stderr == nil {
		stderr = &bytes.Buffer{}
	}
	bridgeHost := host.New(nil, nil, sink, req.RunID, req.Epoch)
	bridgeHost.Executor = req.Executor
	bridgeHost.OnNotification = req.OnNotification
	bridgeHost.SuppressDeltaPersistence = true
	runErr := host.RunBridge(ctx, b.Executable, []string{"run", b.ScriptPath}, frame, bridgeHost, stderr)
	if runErr != nil {
		return WorkerResponse{}, runErr
	}
	return parseWorkerResponse(bridgeHost.LastResponse)
}

func (b *SubprocessBridge) ProbeProvider(ctx context.Context, prov storage.ProviderRuntime) (int64, error) {
	if !b.Ready() {
		return 0, errors.New("kernel: pi-bridge executable or script not available")
	}
	probeCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	requestID := "probe-" + shortID()
	pCfg, err := bridgeProviderConfig(&prov, 16, 10000)
	if err != nil {
		return 0, err
	}
	pCfg["max_retries"] = 1
	frame, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      requestID,
		"method":  "run_worker_loop",
		"params": map[string]any{
			"context": map[string]any{
				"protocol_version": "aporia.v0.1",
				"request_id":       requestID,
				"run_id":           "run-provider-probe",
				"epoch":            0,
				"deadline_ms":      12000,
				"cancel":           map[string]any{"requested": false},
			},
			"prompt":   "Reply OK.",
			"tools":    []string{},
			"provider": pCfg,
		},
	})
	if err != nil {
		return 0, err
	}
	bridgeHost := host.New(nil, nil, noopEventSink{}, "run-provider-probe", 0)
	start := time.Now()
	if err := host.RunBridge(probeCtx, b.Executable, []string{"run", b.ScriptPath}, frame, bridgeHost, io.Discard); err != nil {
		return time.Since(start).Milliseconds(), err
	}
	latency := time.Since(start).Milliseconds()
	resp, err := parseWorkerResponse(bridgeHost.LastResponse)
	if err != nil {
		return latency, err
	}
	if resp.TerminalStatus == "failed" || resp.TerminalStatus == "cancelled" || resp.TerminalStatus == "deadline_exceeded" {
		reason := resp.TerminalReason
		if reason == "" {
			reason = resp.TerminalStatus
		}
		return latency, errors.New(reason)
	}
	return latency, nil
}

func parseWorkerResponse(raw json.RawMessage) (WorkerResponse, error) {
	if len(raw) == 0 {
		return WorkerResponse{}, errors.New("kernel: bridge returned no final response")
	}
	var env struct {
		Result *struct {
			Terminal struct {
				Status string `json:"status"`
				Reason string `json:"reason"`
			} `json:"terminal"`
			Summary   string                `json:"summary"`
			Artifacts []storage.ArtifactRef `json:"artifacts"`
			Usage     contracts.Usage       `json:"usage"`
		} `json:"result"`
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return WorkerResponse{}, fmt.Errorf("kernel: decode bridge response: %w", err)
	}
	if env.Error != nil {
		return WorkerResponse{}, fmt.Errorf("bridge %s: %s", env.Error.Code, env.Error.Message)
	}
	if env.Result == nil {
		return WorkerResponse{}, errors.New("kernel: bridge response missing result")
	}
	return WorkerResponse{
		TerminalStatus: env.Result.Terminal.Status,
		TerminalReason: env.Result.Terminal.Reason,
		Summary:        env.Result.Summary,
		Artifacts:      env.Result.Artifacts,
		Usage:          env.Result.Usage,
	}, nil
}

type noopEventSink struct{}

func (noopEventSink) AppendEvent(_ context.Context, _ storage.Event) (storage.AppendResult, error) {
	return storage.AppendResult{Sequence: 1, Inserted: true}, nil
}

// RunnerConfig configures MissionRunner.
type RunnerConfig struct {
	Store                  *storage.Store
	Controller             *Controller
	Bridge                 BridgeClient
	WorkDirRoot            string
	AllowLabLocal          bool
	AllowMock              bool
	DockerImage            string
	DockerNetwork          string
	MaxSteps               int
	MaxNoProgressSteps     int
	StepTimeout            time.Duration
	MaxConsecutiveTimeouts int
	ApprovalTimeout        time.Duration
	AutoApprove            bool
	HTTPClient             *http.Client
	Stderr                 io.Writer
}

type activeRun struct {
	missionID         string
	runID             string
	epoch             uint64
	plannerSessionID  string
	sessionID         string
	verifierSessionID string
	model             string
	baseCtx           context.Context
	cancel            context.CancelFunc
	gate              *scope.Gate

	mu         sync.Mutex
	paused     bool
	stopStatus string // requested on cancellation: paused on shutdown, aborted on operator abort
	finished   bool
	finalErr   error
	pauseCh    chan struct{}
	steerQueue []string
	done       chan struct{}
}

type pendingApproval struct {
	runID string
	ch    chan approvalDecisionMsg
}

type approvalDecisionMsg struct {
	approved bool
	status   string
	note     string
}

// MissionRunner orchestrates single-worker autonomous loops over the deterministic
// Controller, ScopeGate, SandboxExecutor, Verifier (L1-L3), and TypeScript pi-bridge.
type MissionRunner struct {
	cfg      RunnerConfig
	verifier *verifier.Verifier

	mu        sync.Mutex
	active    map[string]*activeRun
	approvals map[string]*pendingApproval
	wg        sync.WaitGroup
}

// NewMissionRunner initializes a MissionRunner with safe defaults.
func NewMissionRunner(cfg RunnerConfig) (*MissionRunner, error) {
	if cfg.Store == nil || cfg.Controller == nil {
		return nil, errors.New("kernel: store and controller are required")
	}
	if cfg.MaxSteps <= 0 {
		cfg.MaxSteps = defaultMaxSteps
	}
	if cfg.MaxNoProgressSteps <= 0 {
		cfg.MaxNoProgressSteps = defaultMaxNoProgressSteps
	}
	if cfg.StepTimeout <= 0 {
		cfg.StepTimeout = defaultStepTimeout
	}
	if cfg.MaxConsecutiveTimeouts <= 0 {
		cfg.MaxConsecutiveTimeouts = defaultMaxConsecutiveTimeout
	}
	if cfg.ApprovalTimeout <= 0 {
		cfg.ApprovalTimeout = defaultApprovalTimeout
	}
	if strings.TrimSpace(cfg.WorkDirRoot) == "" {
		cfg.WorkDirRoot = filepath.Join(os.TempDir(), "aporia-missions")
	}
	if strings.TrimSpace(cfg.DockerImage) == "" {
		cfg.DockerImage = "aporia-sandbox:v1.0"
	}
	if strings.TrimSpace(cfg.DockerNetwork) == "" {
		cfg.DockerNetwork = "bridge"
	}
	v := &verifier.Verifier{
		Store:      cfg.Store,
		HTTPClient: cfg.HTTPClient,
	}
	return &MissionRunner{
		cfg:       cfg,
		verifier:  v,
		active:    make(map[string]*activeRun),
		approvals: make(map[string]*pendingApproval),
	}, nil
}

// BridgeStatus reports "ready" when a bridge client is available and usable.
func (r *MissionRunner) BridgeStatus() string {
	if r.cfg.Bridge == nil {
		return "offline"
	}
	if r.cfg.Bridge.Ready() {
		return "ready"
	}
	return "offline"
}

// SandboxStatus reports exact command execution readiness:
// "active" (Docker daemon + image ready), "lab_local" (-lab-local enabled), or "offline".
func (r *MissionRunner) SandboxStatus(ctx context.Context) string {
	dr := &executor.DockerRunner{Image: r.cfg.DockerImage}
	if dr.Available(ctx) && dr.ImageReady(ctx) {
		return "active"
	}
	if r.cfg.AllowLabLocal {
		return "lab_local"
	}
	return "offline"
}

// Close cancels all active mission goroutines and waits for them to exit.
func (r *MissionRunner) Close() {
	r.mu.Lock()
	runs := make([]*activeRun, 0, len(r.active))
	for _, ar := range r.active {
		runs = append(runs, ar)
	}
	r.mu.Unlock()
	for _, ar := range runs {
		ar.mu.Lock()
		if ar.stopStatus == "" {
			ar.stopStatus = "paused"
		}
		ar.cancel()
		ar.mu.Unlock()
	}
	r.wg.Wait()
}

// CreateAndStart persists the mission/session events synchronously and launches the worker loop asynchronously.
func (r *MissionRunner) CreateAndStart(ctx context.Context, input CreateMissionInput) (storage.Mission, error) {
	mission, ar, policy, err := r.prepareMission(ctx, input)
	if err != nil {
		return storage.Mission{}, err
	}
	maxSteps := input.MaxSteps
	if maxSteps <= 0 {
		maxSteps = r.cfg.MaxSteps
	}
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		defer close(ar.done)
		if err := r.runLoop(ar, mission, policy, maxSteps); err != nil && r.cfg.Stderr != nil {
			fmt.Fprintf(r.cfg.Stderr, "finalize mission %s: %v\n", mission.MissionID, err)
		}
	}()
	return mission, nil
}

// RunMissionSync runs a mission to completion in the calling goroutine (used by CLI & E2E).
func (r *MissionRunner) RunMissionSync(ctx context.Context, input CreateMissionInput) (storage.Mission, error) {
	mission, ar, policy, err := r.prepareMission(ctx, input)
	if err != nil {
		return storage.Mission{}, err
	}
	defer close(ar.done)
	doneCtx := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			ar.cancel()
		case <-doneCtx:
		}
	}()
	maxSteps := input.MaxSteps
	if maxSteps <= 0 {
		maxSteps = r.cfg.MaxSteps
	}
	err = r.runLoop(ar, mission, policy, maxSteps)
	close(doneCtx)
	if err != nil {
		return storage.Mission{}, err
	}
	return r.cfg.Store.GetMission(context.Background(), mission.MissionID)
}

func (r *MissionRunner) resolveProvider(ctx context.Context, modelProfileID string) (*storage.ProviderRuntime, error) {
	if prov, err := r.cfg.Store.GetProviderRuntime(ctx, modelProfileID); err == nil {
		if len(prov.APIKeys) == 0 && prov.Protocol != "ollama" && !r.cfg.AllowMock {
			return nil, fmt.Errorf("%w: provider %q (%s) has no API key configured; set raw_api_key or env var, or pass -allow-mock for offline testing", ErrInvalidInput, prov.Name, prov.ID)
		}
		return &prov, nil
	} else if modelProfileID != "" {
		return nil, fmt.Errorf("%w: provider %q not found: %w", ErrInvalidInput, modelProfileID, err)
	} else if !r.cfg.AllowMock {
		return nil, fmt.Errorf("%w: no LLM provider configured (refusing silent mock fallback); register a provider via POST /api/v1/providers or pass -allow-mock explicitly", ErrInvalidInput)
	}
	return nil, nil
}

func (r *MissionRunner) prepareMission(ctx context.Context, input CreateMissionInput) (storage.Mission, *activeRun, scope.Policy, error) {
	name := strings.TrimSpace(input.Name)
	goal := strings.TrimSpace(input.Goal)
	target := strings.TrimSpace(input.Target)
	kind := strings.TrimSpace(input.Kind)
	if name == "" || goal == "" || target == "" {
		return storage.Mission{}, nil, scope.Policy{}, fmt.Errorf("%w: name, goal and target are required", ErrInvalidInput)
	}
	switch kind {
	case "web_blackbox", "whitebox_audit", "binary_analysis":
	case "":
		kind = "web_blackbox"
	default:
		return storage.Mission{}, nil, scope.Policy{}, fmt.Errorf("%w: unsupported mission kind %q", ErrInvalidInput, kind)
	}
	deadlineMin := input.DeadlineMinutes
	if deadlineMin <= 0 {
		deadlineMin = defaultDeadlineMinutes
	}
	maxConc := input.MaxConcurrency
	if maxConc <= 0 {
		maxConc = 2
	}
	budget := input.BudgetUSD
	if budget < 0 {
		budget = 0
	}
	maxSteps := input.MaxSteps
	if maxSteps <= 0 {
		maxSteps = r.cfg.MaxSteps
	}

	// Refuse silent mock fallback in live mode unless explicitly opted in.
	resolvedProv, err := r.resolveProvider(ctx, input.ModelProfileID)
	if err != nil {
		return storage.Mission{}, nil, scope.Policy{}, err
	}

	missionID := "msn-" + shortID()
	runID := "run-" + shortID()
	plannerSessionID := "sess-plan-" + shortID()
	sessionID := "sess-work-" + shortID()
	verifierSessionID := "sess-ver-" + shortID()
	var policy scope.Policy
	if len(input.InitialRules) > 0 {
		rules := make([]scope.Rule, 0, len(input.InitialRules))
		for _, rr := range input.InitialRules {
			rules = append(rules, scope.Rule{
				ID:      rr.ID,
				Effect:  scope.RuleEffect(rr.Effect),
				Pattern: rr.Pattern,
				Kind:    scope.RuleKind(rr.Kind),
				Note:    rr.Note,
			})
		}
		policy = scope.Policy{
			Mode:                    scope.ModeStrict,
			FailClosed:              true,
			AllowedTools:            scope.DefaultCoreTools(),
			RequireApprovalTools:    append([]string(nil), input.RequireApprovalTools...),
			Rules:                   rules,
			MaxConcurrencyPerTarget: maxConc,
			RespectRetryAfter429:    true,
		}
	} else {
		policy = scope.BuildPolicyFromTarget(target, scope.ModeStrict, maxConc, input.RequireApprovalTools)
	}

	roeRules := make([]storage.ScopeRule, 0, len(policy.Rules))
	for _, rule := range policy.Rules {
		roeRules = append(roeRules, storage.ScopeRule{
			ID:      rule.ID,
			Effect:  string(rule.Effect),
			Pattern: rule.Pattern,
			Kind:    string(rule.Kind),
			Note:    rule.Note,
		})
	}
	assetKind := "web_app"
	if kind == "whitebox_audit" {
		assetKind = "repo"
	} else if kind == "binary_analysis" {
		assetKind = "binary"
	}
	roe := storage.MissionRoE{
		Mode:                    string(policy.Mode),
		FailClosed:              true,
		MaxConcurrencyPerTarget: policy.MaxConcurrencyPerTarget,
		RespectRetryAfter429:    policy.RespectRetryAfter429,
		MaxBudgetUSD:            budget,
		DeadlineMinutes:         deadlineMin,
		HeaderProfile:           map[string]string{"User-Agent": "Aporia-Authorized-Research/1.0"},
		Rules:                   roeRules,
	}
	asset := storage.Asset{
		AssetID:        "ast-" + shortID(),
		Label:          target,
		Kind:           assetKind,
		Address:        target,
		Anchors:        []string{},
		TotalEndpoints: 1,
	}

	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     0,
		EventID:   "evt-" + shortID(),
		EventType: "mission.created",
		Payload: map[string]any{
			"mission_id":       missionID,
			"run_id":           runID,
			"name":             name,
			"kind":             kind,
			"goal":             goal,
			"target":           target,
			"model_profile_id": input.ModelProfileID,
			"max_steps":        maxSteps,
			"status":           "running",
			"usage":            contracts.Usage{},
			"roe":              roe,
			"assets":           []storage.Asset{asset},
		},
	}); err != nil {
		return storage.Mission{}, nil, scope.Policy{}, err
	}

	modelLabel := "mock"
	if resolvedProv != nil {
		modelLabel = resolvedProv.Protocol + "/" + resolvedProv.Model
	}
	sandboxNet := "egress_proxy_strict"
	// Initialize 3 distinct role sessions: planner, worker, verifier.
	for _, s := range []storage.Session{
		{
			SessionID:   plannerSessionID,
			MissionID:   missionID,
			RunID:       runID,
			Role:        "planner",
			Name:        "Planner 规划",
			Subtitle:    "目标拆解与路线规划",
			Status:      "running",
			Model:       "deterministic/planner",
			TargetAsset: target,
		},
		{
			SessionID:   sessionID,
			MissionID:   missionID,
			RunID:       runID,
			Role:        "worker",
			Name:        "Worker 执行",
			Subtitle:    modelLabel,
			Status:      "running",
			Model:       modelLabel,
			TargetAsset: target,
		},
		{
			SessionID:   verifierSessionID,
			MissionID:   missionID,
			RunID:       runID,
			Role:        "verifier",
			Name:        "Verifier 验证",
			Subtitle:    "L1-L3 确定性验证门",
			Status:      "pending",
			Model:       "deterministic/verifier",
			TargetAsset: target,
		},
	} {
		_, _ = r.cfg.Controller.Commit(ctx, Transition{
			RunID:     runID,
			Epoch:     0,
			EventID:   "evt-" + shortID(),
			EventType: "session.created",
			Payload:   map[string]any{"session": s},
		})
	}
	// Initialize 3 distinct role worker nodes for mission.workers projection.
	for _, wn := range []storage.WorkerNode{
		{
			WorkerID:       "wk-planner",
			ContainerName:  "control-plane/planner",
			MissionID:      missionID,
			Role:           "planner",
			Status:         "active",
			IntentSummary:  "制定首轮侦察与验证路线",
			Model:          "deterministic/planner",
			SandboxNetwork: sandboxNet,
		},
		{
			WorkerID:       "worker-1",
			ContainerName:  "sandbox/" + r.cfg.DockerImage,
			MissionID:      missionID,
			Role:           "worker",
			Status:         "active",
			IntentSummary:  "等待规划意图下发",
			Model:          modelLabel,
			SandboxNetwork: "mitm_recorded",
		},
		{
			WorkerID:       "wk-verifier",
			ContainerName:  "control-plane/verifier",
			MissionID:      missionID,
			Role:           "verifier",
			Status:         "idle",
			IntentSummary:  "待命执行 L1-L3 证据校验",
			Model:          "deterministic/verifier",
			SandboxNetwork: sandboxNet,
		},
	} {
		_, _ = r.cfg.Controller.Commit(ctx, Transition{
			RunID:     runID,
			Epoch:     0,
			EventID:   "evt-" + shortID(),
			EventType: "worker.updated",
			Payload:   map[string]any{"worker": wn},
		})
	}

	mission, err := r.cfg.Store.GetMission(ctx, missionID)
	if err != nil {
		return storage.Mission{}, nil, scope.Policy{}, err
	}

	gate := scope.NewGate(policy, func(ctx context.Context, eventType string, payload any) error {
		_, err := r.cfg.Controller.Commit(ctx, Transition{
			RunID:     runID,
			Epoch:     0,
			EventID:   "evt-" + shortID(),
			EventType: eventType,
			Payload:   payload,
		})
		return err
	})

	runCtx, cancel := context.WithTimeout(context.Background(), time.Duration(deadlineMin)*time.Minute)
	ar := &activeRun{
		missionID:         missionID,
		runID:             runID,
		epoch:             0,
		plannerSessionID:  plannerSessionID,
		sessionID:         sessionID,
		verifierSessionID: verifierSessionID,
		model:             modelLabel,
		baseCtx:           runCtx,
		cancel:            cancel,
		gate:              gate,
		done:              make(chan struct{}),
	}
	r.mu.Lock()
	r.active[runID] = ar
	r.mu.Unlock()
	return mission, ar, policy, nil
}

type streamStepFlusher struct {
	mu             sync.Mutex
	runner         *MissionRunner
	runID          string
	missionID      string
	sessionID      string
	epoch          uint64
	channel        string
	stepID         string
	buf            strings.Builder
	lastFlushedLen int
	lastFlush      time.Time
	streamedUsage  contracts.Usage
	seenContent    bool
}

func newStreamStepFlusher(runner *MissionRunner, runID, missionID, sessionID string, epoch uint64) *streamStepFlusher {
	return &streamStepFlusher{
		runner:    runner,
		runID:     runID,
		missionID: missionID,
		sessionID: sessionID,
		epoch:     epoch,
		lastFlush: time.Now(),
	}
}

func (f *streamStepFlusher) onNotification(method string, rawFrame []byte) {
	switch method {
	case "worker_delta":
		var frame struct {
			Params struct {
				Delta   string `json:"delta"`
				Channel string `json:"channel"`
			} `json:"params"`
		}
		if json.Unmarshal(rawFrame, &frame) != nil || frame.Params.Delta == "" {
			return
		}
		ch := frame.Params.Channel
		if ch != "thinking" {
			ch = "content"
		}
		f.mu.Lock()
		if f.channel != "" && f.channel != ch {
			f.flushLocked(true)
		}
		f.channel = ch
		if f.stepID == "" {
			f.stepID = "step-" + shortID()
			f.lastFlush = time.Now()
		}
		f.buf.WriteString(frame.Params.Delta)
		if ch == "content" {
			f.seenContent = true
		}
		shouldFlush := time.Since(f.lastFlush) >= streamFlushInterval ||
			strings.Contains(frame.Params.Delta, "\n\n") ||
			(f.buf.Len()-f.lastFlushedLen) >= 240
		if shouldFlush {
			f.flushLocked(false)
		}
		f.mu.Unlock()
	case "usage":
		var frame struct {
			Params struct {
				Usage contracts.Usage `json:"usage"`
			} `json:"params"`
		}
		if json.Unmarshal(rawFrame, &frame) == nil {
			f.mu.Lock()
			_ = f.streamedUsage.Add(frame.Params.Usage)
			f.mu.Unlock()
		}
	}
}

func (f *streamStepFlusher) flush(rotate bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.flushLocked(rotate)
}

func (f *streamStepFlusher) flushLocked(rotate bool) {
	if f.buf.Len() > f.lastFlushedLen && f.stepID != "" {
		text := strings.TrimSpace(redactStreamSecrets(f.buf.String()))
		if text != "" {
			kind := "message"
			title := "模型回复"
			if f.channel == "thinking" {
				kind = "thinking"
				title = "模型思考过程"
			}
			f.runner.emitSessionStep(context.Background(), f.runID, f.missionID, f.sessionID, f.epoch, storage.SessionStep{
				ID:      f.stepID,
				Kind:    kind,
				Actor:   "worker",
				Title:   title,
				Content: clipRunes(text, 8192),
			})
		}
		f.lastFlushedLen = f.buf.Len()
		f.lastFlush = time.Now()
	}
	if rotate {
		f.stepID = ""
		f.buf.Reset()
		f.lastFlushedLen = 0
		f.channel = ""
		f.lastFlush = time.Now()
	}
}

func (f *streamStepFlusher) streamed() (contracts.Usage, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.streamedUsage, f.seenContent
}

type stepRecordingExecutor struct {
	inner     host.ToolExecutor
	runner    *MissionRunner
	runID     string
	missionID string
	sessionID string
	epoch     uint64
	flusher   *streamStepFlusher
	mu        sync.Mutex
	curStep   int
	recent    []ToolExecutionDigest
}

func (s *stepRecordingExecutor) setStep(step int) {
	s.mu.Lock()
	s.curStep = step
	s.mu.Unlock()
}

func (s *stepRecordingExecutor) recentDigests() []ToolExecutionDigest {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]ToolExecutionDigest, len(s.recent))
	copy(out, s.recent)
	return out
}

func (s *stepRecordingExecutor) ExecuteTool(ctx context.Context, req host.ToolCallRequest) host.ToolCallResponse {
	if s.flusher != nil {
		s.flusher.flush(true)
	}
	stepID := "step-tool-" + shortID()
	cmdDesc := summarizeToolCommand(req.ToolName, req.Arguments)
	// Immediately emit running state so the live timeline shows active command in real time.
	s.runner.emitSessionStep(context.Background(), s.runID, s.missionID, s.sessionID, s.epoch, storage.SessionStep{
		ID:          stepID,
		Kind:        "tool_call",
		Actor:       "worker",
		Title:       req.ToolName,
		ToolName:    req.ToolName,
		ToolCommand: cmdDesc,
		ToolStatus:  "running",
	})

	start := time.Now()
	resp := s.inner.ExecuteTool(ctx, req)
	dur := time.Since(start).Milliseconds()

	toolStatus := "ok"
	switch resp.Status {
	case "ok":
		toolStatus = "ok"
	case "cancelled", "deadline_exceeded":
		toolStatus = "denied"
	default:
		if resp.Error != nil && (strings.Contains(strings.ToLower(resp.Error.Message), "denied") || strings.Contains(strings.ToLower(resp.Error.Message), "unavailable")) {
			toolStatus = "denied"
		} else {
			toolStatus = "error"
		}
	}
	var firstRef *storage.ArtifactRef
	artHash := ""
	if len(resp.Artifacts) > 0 {
		cp := resp.Artifacts[0]
		firstRef = &cp
		artHash = cp.ArtifactHash
	}
	s.mu.Lock()
	stepNum := s.curStep
	s.recent = append(s.recent, ToolExecutionDigest{
		Step:         stepNum,
		ToolName:     req.ToolName,
		Command:      clipRunes(cmdDesc, 160),
		Status:       toolStatus,
		ArtifactHash: artHash,
	})
	if len(s.recent) > maxRecentToolDigests {
		s.recent = append([]ToolExecutionDigest(nil), s.recent[len(s.recent)-maxRecentToolDigests:]...)
	}
	s.mu.Unlock()

	s.runner.emitSessionStep(context.Background(), s.runID, s.missionID, s.sessionID, s.epoch, storage.SessionStep{
		ID:           stepID,
		Kind:         "tool_call",
		Actor:        "worker",
		Title:        req.ToolName,
		ToolName:     req.ToolName,
		ToolCommand:  cmdDesc,
		ToolStatus:   toolStatus,
		ToolOutput:   clipRunes(resp.Summary, 4096),
		DurationMS:   dur,
		ArtifactRef:  firstRef,
		ArtifactRefs: resp.Artifacts,
	})
	return resp
}

func summarizeToolCommand(toolName string, args map[string]any) string {
	switch toolName {
	case "http_request":
		m := defaultStr(strings.ToUpper(asString(args["method"])), "GET")
		return clipRunes(m+" "+asString(args["url"]), 512)
	case "exec_cmd":
		return clipRunes(asString(args["command"]), 512)
	case "file_read", "file_write":
		return clipRunes(asString(args["path"]), 512)
	case "read_artifact":
		return clipRunes(fmt.Sprintf("%s (offset=%v limit=%v)", asString(args["artifact_hash"]), args["offset"], args["limit"]), 512)
	case "record_fact":
		return clipRunes(asString(args["kind"])+": "+asString(args["title"]), 512)
	case "record_hypothesis":
		return clipRunes(asString(args["state"])+": "+asString(args["statement"]), 512)
	case "submit_finding":
		return clipRunes(asString(args["title"]), 512)
	default:
		b, _ := json.Marshal(args)
		return clipRunes(string(b), 512)
	}
}

func (r *MissionRunner) runLoop(ar *activeRun, mission storage.Mission, policy scope.Policy, maxSteps int) error {
	defer func() {
		ar.cancel()
		r.mu.Lock()
		delete(r.active, ar.runID)
		r.mu.Unlock()
	}()

	status, reason := r.executeMission(ar, mission, policy, maxSteps)
	ar.mu.Lock()
	defer ar.mu.Unlock()
	ar.finished = true
	if ar.stopStatus == "deleting" || ar.stopStatus == "continuing" {
		return nil
	}
	if ar.baseCtx.Err() != nil {
		switch {
		case ar.stopStatus == "aborted":
			status, reason = "aborted", operatorAbortReason
		case errors.Is(ar.baseCtx.Err(), context.DeadlineExceeded):
			status, reason = "failed", "任务总时限已用尽 (mission deadline exceeded)"
		case ar.stopStatus == "paused":
			status, reason = "paused", restartReason
		default:
			status, reason = "aborted", "任务已取消"
		}
	}
	ar.finalErr = r.finishMission(context.Background(), mission, ar.sessionID, status, reason, ar.stopStatus == "aborted")
	return ar.finalErr
}

func (r *MissionRunner) executeMission(ar *activeRun, mission storage.Mission, policy scope.Policy, maxSteps int) (string, string) {
	runCtx := ar.baseCtx
	if r.cfg.Bridge == nil || !r.cfg.Bridge.Ready() {
		return "failed", "pi-bridge is not available"
	}

	var providerRT *storage.ProviderRuntime
	if prov, err := r.cfg.Store.GetProviderRuntime(runCtx, mission.ModelProfileID); err == nil {
		providerRT = &prov
	}

	workDir := filepath.Join(r.cfg.WorkDirRoot, mission.MissionID)
	_ = os.MkdirAll(workDir, 0o700)

	var cmdRunner executor.CommandRunner
	sandboxMode := "offline"
	dr := &executor.DockerRunner{Image: r.cfg.DockerImage, WorkDir: workDir, NetworkMode: r.cfg.DockerNetwork}
	if dr.Available(runCtx) && dr.ImageReady(runCtx) {
		cmdRunner = dr
		sandboxMode = "active"
	} else if r.cfg.AllowLabLocal {
		cmdRunner = &executor.LabOnlyLocalRunner{AllowLabOnlyLocal: true}
		sandboxMode = "lab_local"
	}
	execCmdAvailable := cmdRunner != nil

	var stepProgress atomic.Bool
	var taskSubmitted atomic.Bool

	sbxExec, err := executor.NewSandboxExecutor(executor.Config{
		Store:         r.cfg.Store,
		Gate:          ar.gate,
		Runner:        cmdRunner,
		HTTPClient:    r.cfg.HTTPClient,
		WorkDir:       workDir,
		MissionID:     mission.MissionID,
		MissionName:   mission.Name,
		RunID:         ar.runID,
		Epoch:         mission.Epoch,
		WorkerID:      "worker-1",
		HeaderProfile: mission.RoE.HeaderProfile,
		ApprovalHandler: func(ctx context.Context, prompt executor.ApprovalPrompt) (bool, string, error) {
			return r.requestApproval(ctx, ar, mission, prompt)
		},
		OnTraffic: func(ctx context.Context, flow storage.TrafficExchange, ref storage.ArtifactRef) error {
			stepProgress.Store(true)
			_, err := r.cfg.Controller.Commit(ctx, Transition{
				RunID:     ar.runID,
				Epoch:     mission.Epoch,
				EventID:   "evt-" + shortID(),
				EventType: "traffic.captured",
				Payload:   map[string]any{"flow": flow},
				Artifacts: []storage.ArtifactRef{ref},
			})
			return err
		},
		OnRecordFact: func(ctx context.Context, sub executor.FactSubmission) (storage.Fact, error) {
			stepProgress.Store(true)
			if sub.InvalidateFactID != "" {
				_, _ = r.cfg.Controller.Commit(ctx, Transition{
					RunID:     ar.runID,
					Epoch:     mission.Epoch,
					EventID:   "evt-" + shortID(),
					EventType: "fact.invalidated",
					Payload:   map[string]any{"fact_id": sub.InvalidateFactID},
				})
			}
			evRefs := append([]string(nil), sub.EvidenceRefs...)
			if len(sub.ArtifactHash) == 64 {
				evRefs = append(evRefs, strings.ToLower(sub.ArtifactHash))
			}
			fact := storage.Fact{
				ID:           defaultStr(sub.ID, "fact-"+shortID()),
				CanonicalKey: defaultStr(sub.CanonicalKey, sub.Kind+":"+strings.ToLower(strings.ReplaceAll(sub.Title, " ", "_"))),
				Kind:         sub.Kind,
				Title:        sub.Title,
				Description:  sub.Description,
				Data:         map[string]any{},
				EvidenceRefs: evRefs,
				Confidence:   sub.Confidence,
				Source:       "tool_output",
				State:        "active",
			}
			if _, err := r.cfg.Controller.Commit(ctx, Transition{
				RunID:     ar.runID,
				Epoch:     mission.Epoch,
				EventID:   "evt-" + shortID(),
				EventType: "fact.recorded",
				Payload:   map[string]any{"mission_id": mission.MissionID, "fact": fact},
			}); err != nil {
				return storage.Fact{}, err
			}
			return fact, nil
		},
		OnRecordHypothesis: func(ctx context.Context, sub executor.HypothesisSubmission) (storage.Hypothesis, error) {
			stepProgress.Store(true)
			hyp := storage.Hypothesis{
				ID:           defaultStr(sub.ID, "hyp-"+shortID()),
				Statement:    sub.Statement,
				Criteria:     sub.Criteria,
				Supporting:   sub.Supporting,
				Against:      sub.Against,
				State:        defaultStr(sub.State, "open"),
				ParkedReason: sub.ParkedReason,
			}
			evType := "hypothesis.created"
			if sub.ID != "" {
				evType = "hypothesis.updated"
			}
			if _, err := r.cfg.Controller.Commit(ctx, Transition{
				RunID:     ar.runID,
				Epoch:     mission.Epoch,
				EventID:   "evt-" + shortID(),
				EventType: evType,
				Payload:   map[string]any{"hypothesis": hyp},
			}); err != nil {
				return storage.Hypothesis{}, err
			}
			return hyp, nil
		},
		OnFinding: func(ctx context.Context, sub executor.FindingSubmission) (storage.Finding, error) {
			stepProgress.Store(true)
			return r.submitFindingAndVerify(ctx, mission, ar.runID, ar.verifierSessionID, ar.gate, sub)
		},
		OnTaskSubmit: func(ctx context.Context, sub executor.TaskSubmission) error {
			stepProgress.Store(true)
			taskSubmitted.Store(true)
			return r.recordTaskSubmission(ctx, mission, ar.runID, ar.verifierSessionID, ar.gate, sub)
		},
	})
	if err != nil {
		return "failed", err.Error()
	}
	flusher := newStreamStepFlusher(r, ar.runID, mission.MissionID, ar.sessionID, mission.Epoch)
	wrappedExec := &stepRecordingExecutor{
		inner:     sbxExec,
		runner:    r,
		runID:     ar.runID,
		missionID: mission.MissionID,
		sessionID: ar.sessionID,
		epoch:     mission.Epoch,
		flusher:   flusher,
	}

	builder := MessageBuilder{
		MissionName:      mission.Name,
		MissionKind:      mission.Kind,
		Goal:             mission.Goal,
		Target:           mission.Target,
		Tools:            policy.AllowedTools,
		ExecCmdAvailable: execCmdAvailable,
		SandboxMode:      sandboxMode,
	}
	systemPrefix := builder.SystemPrefix()
	startTime := time.Now()
	noProgress := 0
	consecutiveTimeouts := 0
	lastSummary := ""
	var lastArtifacts []storage.ArtifactRef
	_, bridgePersistsUsage := r.cfg.Bridge.(*SubprocessBridge)

	for step := 1; step <= maxSteps; step++ {
		if err := r.waitIfPaused(runCtx, ar); err != nil || runCtx.Err() != nil {
			return "aborted", "任务已取消"
		}

		stepProgress.Store(false)
		taskSubmitted.Store(false)
		flusher.flush(true)
		wrappedExec.setStep(step)

		graph, _ := r.cfg.Store.GetGraph(runCtx, ar.runID)
		steer := r.drainSteer(ar)
		intentSummary, linkedHypID := buildPlannerIntent(step, mission.Target, graph, steer, execCmdAvailable)
		runSuffix := ar.runID
		if len(runSuffix) >= 6 {
			runSuffix = runSuffix[len(runSuffix)-6:]
		}
		taskID := fmt.Sprintf("task-%s-s%d", runSuffix, step)
		if mission.Epoch > 0 {
			taskID = fmt.Sprintf("task-%s-e%d-s%d", runSuffix, mission.Epoch, step)
		}
		leaseOwner := "worker-1"
		_, _ = r.cfg.Controller.Commit(context.Background(), Transition{
			RunID:     ar.runID,
			Epoch:     mission.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: "task.created",
			Payload: map[string]any{
				"task": storage.Task{
					ID:           taskID,
					HypothesisID: linkedHypID,
					Title:        intentSummary,
					AttemptCount: 1,
					MaxAttempts:  1,
					LeaseOwner:   &leaseOwner,
					Status:       "leased",
				},
			},
		})
		r.emitSessionStep(context.Background(), ar.runID, mission.MissionID, ar.plannerSessionID, mission.Epoch, storage.SessionStep{
			Kind:    "message",
			Actor:   "planner",
			Title:   fmt.Sprintf("Step %d 探索规划", step),
			Content: intentSummary,
		})
		r.emitWorkerUpdate(context.Background(), ar.runID, storage.WorkerNode{
			WorkerID:       "worker-1",
			ContainerName:  "sandbox/" + r.cfg.DockerImage,
			MissionID:      mission.MissionID,
			Role:           "worker",
			Status:         "active",
			IntentID:       &taskID,
			IntentSummary:  intentSummary,
			Model:          ar.model,
			SandboxNetwork: "mitm_recorded",
		})
		r.emitSessionStep(context.Background(), ar.runID, mission.MissionID, ar.sessionID, mission.Epoch, storage.SessionStep{
			Kind:    "round",
			Actor:   "system",
			Content: fmt.Sprintf("Step %d/%d started · target=%s · sandbox=%s", step, maxSteps, mission.Target, sandboxMode),
		})

		tail := builder.BuildTailPrompt(TailStateInput{
			Step:            step,
			MaxSteps:        maxSteps,
			ElapsedSeconds:  int(time.Since(startTime).Seconds()),
			DeadlineMinutes: mission.RoE.DeadlineMinutes,
			PlannedIntent:   intentSummary,
			Facts:           graph.Facts,
			Hypotheses:      graph.Hypotheses,
			Findings:        graph.Findings,
			RecentTools:     wrappedExec.recentDigests(),
			HumanSteer:      steer,
			LastSummary:     lastSummary,
			LastArtifacts:   lastArtifacts,
		})

		stepTimeout := r.cfg.StepTimeout
		remaining := stepTimeout.Milliseconds()
		if dl, ok := runCtx.Deadline(); ok {
			rem := time.Until(dl)
			if rem <= 0 {
				return "failed", "任务总时限已用尽 (mission deadline exceeded)"
			}
			if rem < stepTimeout {
				stepTimeout = rem
				remaining = rem.Milliseconds()
			}
		}
		if remaining < 1000 {
			remaining = 1000
		}

		usageBefore, _ := flusher.streamed()
		stepCtx, stepCancel := context.WithTimeout(runCtx, stepTimeout)
		resp, err := r.cfg.Bridge.RunWorker(stepCtx, WorkerRequest{
			RunID:          ar.runID,
			Epoch:          mission.Epoch,
			SessionID:      ar.sessionID,
			SystemPrompt:   systemPrefix,
			Prompt:         tail,
			Tools:          policy.AllowedTools,
			DeadlineMS:     remaining,
			Provider:       providerRT,
			Executor:       wrappedExec,
			OnNotification: flusher.onNotification,
			Stderr:         r.cfg.Stderr,
		})
		stepCancel()
		flusher.flush(true)

		// Commit any usage not already recorded via live bridge.usage notifications.
		usageAfter, sawContent := flusher.streamed()
		deltaStreamed := subtractUsage(usageAfter, usageBefore)
		usageToCommit := resp.Usage
		if bridgePersistsUsage {
			usageToCommit = subtractUsage(resp.Usage, deltaStreamed)
		}
		if usageToCommit.Input > 0 || usageToCommit.Output > 0 {
			_, _ = r.cfg.Controller.Commit(context.Background(), Transition{
				RunID:     ar.runID,
				Epoch:     mission.Epoch,
				EventID:   "evt-" + shortID(),
				EventType: "usage",
				Payload: map[string]any{
					"session_id": ar.sessionID,
					"worker_id":  "worker-1",
					"usage":      usageToCommit,
				},
			})
		}

		markTask := func(status string) {
			_, _ = r.cfg.Controller.Commit(context.Background(), Transition{
				RunID:     ar.runID,
				Epoch:     mission.Epoch,
				EventID:   "evt-" + shortID(),
				EventType: "task.updated",
				Payload: map[string]any{
					"task": storage.Task{
						ID:           taskID,
						HypothesisID: linkedHypID,
						Title:        intentSummary,
						AttemptCount: 1,
						MaxAttempts:  1,
						LeaseOwner:   &leaseOwner,
						Status:       status,
					},
				},
			})
		}

		stepTimedOut := (err != nil && (errors.Is(err, context.DeadlineExceeded) || errors.Is(stepCtx.Err(), context.DeadlineExceeded))) ||
			resp.TerminalStatus == "deadline_exceeded"

		if stepTimedOut && runCtx.Err() == nil {
			consecutiveTimeouts++
			markTask("dead_end")
			r.emitSessionStep(context.Background(), ar.runID, mission.MissionID, ar.sessionID, mission.Epoch, storage.SessionStep{
				Kind:    "intercept",
				Actor:   "system",
				Title:   fmt.Sprintf("Step %d 超时 (连续 %d/%d)", step, consecutiveTimeouts, r.cfg.MaxConsecutiveTimeouts),
				Content: "单步执行超时，已刷盘已产生思考/输出与 Token 用量；若总预算充足将继续下一步。",
			})
			lastSummary = fmt.Sprintf("Step %d timed out after %s; continue from already recorded facts and tool digests.", step, stepTimeout.Round(time.Second))
			if consecutiveTimeouts >= r.cfg.MaxConsecutiveTimeouts || step == maxSteps {
				reason := fmt.Sprintf("连续 %d 步单步超时 (step timeout exceeded)", consecutiveTimeouts)
				if resp.TerminalReason != "" {
					reason += ": " + resp.TerminalReason
				}
				if err != nil && err.Error() != resp.TerminalReason {
					reason += ": " + err.Error()
				}
				return "failed", reason
			}
			continue
		}

		if err != nil {
			markTask("failed")
			return "failed", "执行器或模型调用失败: " + err.Error()
		}

		consecutiveTimeouts = 0
		if len(resp.Artifacts) > 0 {
			stepProgress.Store(true)
			lastArtifacts = resp.Artifacts
		}
		if resp.Summary != "" {
			lastSummary = resp.Summary
			if !sawContent {
				r.emitSessionStep(context.Background(), ar.runID, mission.MissionID, ar.sessionID, mission.Epoch, storage.SessionStep{
					Kind:    "message",
					Actor:   "worker",
					Title:   "模型回复",
					Content: clipRunes(redactStreamSecrets(resp.Summary), 4096),
				})
			}
		}

		if resp.TerminalStatus == "cancelled" {
			markTask("cancelled")
			return "aborted", "任务已取消: " + resp.TerminalReason
		}
		if resp.TerminalStatus == "failed" {
			markTask("failed")
			return "failed", "模型执行失败: " + resp.TerminalReason
		}
		if taskSubmitted.Load() {
			markTask("completed")
			return "completed", "任务已提交结果并完成"
		}
		if stepProgress.Load() {
			markTask("completed")
			noProgress = 0
		} else {
			markTask("dead_end")
			noProgress++
			if noProgress >= r.cfg.MaxNoProgressSteps {
				return "completed", "连续无新进展，触发自动止损"
			}
		}
	}
	return "completed", "已达到最大执行步数上限"
}

func buildPlannerIntent(step int, target string, graph storage.Graph, steer []string, execAvailable bool) (string, *string) {
	var hypID *string
	openHyp := ""
	for _, h := range graph.Hypotheses {
		if h.State == "open" {
			id := h.ID
			hypID = &id
			openHyp = h.Statement
			break
		}
	}
	if len(steer) > 0 {
		return fmt.Sprintf("响应操作者指引：%s", clipRunes(steer[len(steer)-1], 120)), hypID
	}
	if openHyp != "" {
		return fmt.Sprintf("验证开放假设：%s", clipRunes(openHyp, 120)), hypID
	}
	if step == 1 {
		mode := "仅 HTTP/文件分析"
		if execAvailable {
			mode = "HTTP + 沙箱命令/脚本"
		}
		return fmt.Sprintf("首轮侦察目标 %s（响应头/源码/目录，%s）", target, mode), nil
	}
	return fmt.Sprintf("基于已有 %d 条事实深化探索并验证潜在漏洞", len(graph.Facts)), nil
}

func (r *MissionRunner) emitWorkerUpdate(ctx context.Context, runID string, wn storage.WorkerNode) {
	var epoch uint64
	if ar := r.activeRun(runID); ar != nil {
		epoch = ar.epoch
	}
	_, _ = r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     epoch,
		EventID:   "evt-" + shortID(),
		EventType: "worker.updated",
		Payload:   map[string]any{"worker": wn},
	})
}

func (r *MissionRunner) emitSessionStep(ctx context.Context, runID, missionID, sessionID string, epoch uint64, step storage.SessionStep) error {
	if step.ID == "" {
		step.ID = "step-" + shortID()
	}
	if step.Timestamp == "" {
		step.Timestamp = time.Now().UTC().Format(time.RFC3339Nano)
	}
	_, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     epoch,
		EventID:   "evt-" + shortID(),
		EventType: "session.step",
		Payload: map[string]any{
			"session_id": sessionID,
			"mission_id": missionID,
			"step":       step,
		},
	})
	return err
}

func (r *MissionRunner) updateSessionStatus(ctx context.Context, ar *activeRun, status string) {
	_, _ = r.cfg.Controller.Commit(ctx, Transition{
		RunID:     ar.runID,
		Epoch:     ar.epoch,
		EventID:   "evt-" + shortID(),
		EventType: "session.updated",
		Payload: map[string]any{
			"session": storage.Session{
				SessionID: ar.sessionID,
				MissionID: ar.missionID,
				RunID:     ar.runID,
				Role:      "worker",
				Name:      "Worker 执行",
				Status:    status,
				Model:     ar.model,
			},
		},
	})
	workerStatus := "active"
	if status == "done" {
		workerStatus = "terminated"
	} else if status == "paused" {
		workerStatus = "idle"
	}
	r.emitWorkerUpdate(ctx, ar.runID, storage.WorkerNode{
		WorkerID:       "worker-1",
		ContainerName:  "sandbox/" + r.cfg.DockerImage,
		MissionID:      ar.missionID,
		Role:           "worker",
		Status:         workerStatus,
		Model:          ar.model,
		SandboxNetwork: "mitm_recorded",
	})
}

func (r *MissionRunner) submitFindingAndVerify(
	ctx context.Context,
	mission storage.Mission,
	runID, sessionID string,
	gate *scope.Gate,
	sub executor.FindingSubmission,
) (storage.Finding, error) {
	assetID := ""
	if len(mission.Assets) > 0 {
		assetID = mission.Assets[0].AssetID
	}
	evRefs := make([]string, 0, len(sub.EvidenceRefs)+1)
	seen := make(map[string]struct{})
	addRef := func(h string) {
		h = strings.ToLower(strings.TrimSpace(h))
		if len(h) != 64 {
			return
		}
		if _, ok := seen[h]; !ok {
			seen[h] = struct{}{}
			evRefs = append(evRefs, h)
		}
	}
	addRef(sub.ArtifactHash)
	for _, h := range sub.EvidenceRefs {
		addRef(h)
	}

	receipts := make([]storage.EvidenceReceipt, 0, len(evRefs))
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, h := range evRefs {
		var byteSize int64
		if info, err := r.cfg.Store.Artifacts().Verify(ctx, h); err == nil {
			byteSize = info.ByteSize
		}
		rcpt := storage.EvidenceReceipt{
			ReceiptID: "rcpt-" + shortID(),
			Kind:      "http_pair",
			ArtifactRef: storage.ArtifactRef{
				ArtifactHash: h,
				ByteSize:     byteSize,
				Preview:      "referenced artifact",
			},
			Title:          sub.Title,
			SHA256Verified: false,
			CapturedAt:     now,
		}
		if strings.TrimSpace(sub.Quote) != "" {
			rcpt.QuoteOffset = storage.QuoteOffset{Quote: sub.Quote}
		}
		receipts = append(receipts, rcpt)
	}

	spec := parseReproductionSpec(sub.ReproductionSpec, sub.Summary)
	severity := normalizeSeverity(sub.Severity)

	// Always commit initially as L0 model proposed; promotion happens strictly through deterministic Verifier.
	finding := storage.Finding{
		FindingID:         defaultStr(sub.FindingID, "find-"+shortID()),
		MissionID:         mission.MissionID,
		AssetID:           assetID,
		HypothesisID:      sub.HypothesisID,
		Title:             sub.Title,
		Summary:           sub.Summary,
		CWE:               sub.CWE,
		Severity:          severity,
		Provenance:        "model",
		VerificationLevel: 0,
		RetestStatus:      "pending",
		RefuterStatus:     "pending",
		State:             "proposed",
		Receipts:          receipts,
		ReproductionSpec:  spec,
		RefuterChecks:     []any{},
		EvidenceRefs:      evRefs,
		ImpactProof:       sub.ImpactProof,
		UpdatedAt:         now,
	}
	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     mission.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "finding.created",
		Payload:   map[string]any{"session_id": sessionID, "finding": finding},
	}); err != nil {
		return storage.Finding{}, err
	}

	// Automatically run deterministic L1-L2 verification gates.
	if r.verifier != nil {
		r.emitWorkerUpdate(ctx, runID, storage.WorkerNode{
			WorkerID:       "wk-verifier",
			ContainerName:  "control-plane/verifier",
			MissionID:      mission.MissionID,
			Role:           "verifier",
			Status:         "active",
			IntentSummary:  "执行 L1-L2 证据核验：" + clipRunes(finding.Title, 80),
			Model:          "deterministic/verifier",
			SandboxNetwork: "egress_proxy_strict",
		})
		vRes, err := r.verifier.Verify(ctx, finding, gate, verifier.VerifyOptions{AllowL3: false})
		if err == nil && (vRes.Finding.VerificationLevel > finding.VerificationLevel || vRes.Finding.State != finding.State) {
			finding = vRes.Finding
			_, _ = r.cfg.Controller.Commit(ctx, Transition{
				RunID:     runID,
				Epoch:     mission.Epoch,
				EventID:   "evt-" + shortID(),
				EventType: "verifier.finding_promoted",
				Payload:   map[string]any{"session_id": sessionID, "finding": finding},
				Artifacts: vRes.Artifacts,
			})
		}
		r.emitWorkerUpdate(ctx, runID, storage.WorkerNode{
			WorkerID:       "wk-verifier",
			ContainerName:  "control-plane/verifier",
			MissionID:      mission.MissionID,
			Role:           "verifier",
			Status:         "idle",
			IntentSummary:  fmt.Sprintf("最近校验完成：%s -> L%d %s", clipRunes(finding.Title, 60), finding.VerificationLevel, finding.State),
			Model:          "deterministic/verifier",
			SandboxNetwork: "egress_proxy_strict",
		})
	}
	return finding, nil
}

func (r *MissionRunner) requestApproval(ctx context.Context, ar *activeRun, mission storage.Mission, prompt executor.ApprovalPrompt) (bool, string, error) {
	if r.cfg.AutoApprove {
		return true, "auto-approved by cli flag", nil
	}
	approvalID := "apr-" + shortID()
	timeoutSec := int(r.cfg.ApprovalTimeout.Seconds())
	if timeoutSec <= 0 {
		timeoutSec = 1
	}
	approval := storage.Approval{
		ApprovalID:       approvalID,
		MissionID:        mission.MissionID,
		MissionName:      mission.Name,
		WorkerID:         "worker-1",
		ToolName:         prompt.ToolName,
		ActionSummary:    prompt.ActionSummary,
		ProposedCommand:  prompt.ProposedCommand,
		Arguments:        prompt.Arguments,
		ScopeCheck:       prompt.ScopeCheck,
		Risk:             prompt.Risk,
		TimeoutSeconds:   timeoutSec,
		RemainingSeconds: timeoutSec,
		CreatedAt:        time.Now().UTC().Format(time.RFC3339Nano),
		Status:           "pending",
	}
	ch := make(chan approvalDecisionMsg, 1)
	r.mu.Lock()
	r.approvals[approvalID] = &pendingApproval{runID: ar.runID, ch: ch}
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.approvals, approvalID)
		r.mu.Unlock()
	}()

	_, _ = r.cfg.Controller.Commit(ctx, Transition{
		RunID:     ar.runID,
		Epoch:     mission.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "guard.approval_requested",
		Payload:   map[string]any{"approval": approval},
	})
	r.commitStatus(ctx, ar.runID, mission.Epoch, "awaiting_approval", "waiting for human approval "+approvalID)

	timer := time.NewTimer(r.cfg.ApprovalTimeout)
	defer timer.Stop()
	select {
	case msg := <-ch:
		auditHash := sha256Hex(approvalID + "|" + msg.status + "|" + msg.note)
		_, _ = r.cfg.Controller.Commit(context.Background(), Transition{
			RunID:     ar.runID,
			Epoch:     mission.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: "guard.approval_decided",
			Payload: map[string]any{
				"approval_id":   approvalID,
				"status":        msg.status,
				"decision_note": msg.note,
				"audit_hash":    auditHash,
			},
		})
		r.commitStatus(context.Background(), ar.runID, mission.Epoch, "running", "approval resolved: "+msg.status)
		return msg.approved, msg.note, nil
	case <-timer.C:
		auditHash := sha256Hex(approvalID + "|timed_out|fail_closed")
		_, _ = r.cfg.Controller.Commit(context.Background(), Transition{
			RunID:     ar.runID,
			Epoch:     mission.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: "guard.approval_decided",
			Payload: map[string]any{
				"approval_id":   approvalID,
				"status":        "timed_out",
				"decision_note": "approval timed out (fail-closed)",
				"audit_hash":    auditHash,
			},
		})
		r.commitStatus(context.Background(), ar.runID, mission.Epoch, "running", "approval timed out (fail-closed)")
		return false, "approval timed out (fail-closed)", nil
	case <-ctx.Done():
		auditHash := sha256Hex(approvalID + "|denied|cancelled")
		_, _ = r.cfg.Controller.Commit(context.Background(), Transition{
			RunID:     ar.runID,
			Epoch:     mission.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: "guard.approval_decided",
			Payload: map[string]any{
				"approval_id":   approvalID,
				"status":        "denied",
				"decision_note": "run cancelled",
				"audit_hash":    auditHash,
			},
		})
		return false, "run cancelled", ctx.Err()
	}
}

func (r *MissionRunner) recordTaskSubmission(ctx context.Context, mission storage.Mission, runID, sessionID string, gate *scope.Gate, sub executor.TaskSubmission) error {
	for _, rawFact := range sub.Facts {
		title := asString(rawFact["title"])
		if title == "" {
			continue
		}
		fact := storage.Fact{
			ID:           defaultStr(asString(rawFact["id"]), "fact-"+shortID()),
			CanonicalKey: defaultStr(asString(rawFact["canonical_key"]), "fact:"+strings.ToLower(strings.ReplaceAll(title, " ", "_"))),
			Kind:         defaultStr(asString(rawFact["kind"]), "note"),
			Title:        title,
			Description:  asString(rawFact["description"]),
			Data:         map[string]any{},
			EvidenceRefs: asStringSlice(rawFact["evidence_refs"]),
			Confidence:   0.7,
			Source:       "tool_output",
			State:        "active",
		}
		if _, err := r.cfg.Controller.Commit(ctx, Transition{
			RunID:     runID,
			Epoch:     mission.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: "fact.recorded",
			Payload:   map[string]any{"mission_id": mission.MissionID, "fact": fact},
		}); err != nil {
			return err
		}
	}
	for _, rawHyp := range sub.Hypotheses {
		stmt := asString(rawHyp["statement"])
		if stmt == "" {
			continue
		}
		hyp := storage.Hypothesis{
			ID:         defaultStr(asString(rawHyp["id"]), "hyp-"+shortID()),
			Statement:  stmt,
			Criteria:   asString(rawHyp["criteria"]),
			Supporting: asStringSlice(rawHyp["supporting"]),
			Against:    asStringSlice(rawHyp["against"]),
			State:      "open",
		}
		if _, err := r.cfg.Controller.Commit(ctx, Transition{
			RunID:     runID,
			Epoch:     mission.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: "hypothesis.created",
			Payload:   map[string]any{"hypothesis": hyp},
		}); err != nil {
			return err
		}
	}
	for _, rawFind := range sub.Findings {
		title := asString(rawFind["title"])
		if title == "" {
			continue
		}
		var repro map[string]any
		if m, ok := rawFind["reproduction_spec"].(map[string]any); ok {
			repro = m
		}
		if _, err := r.submitFindingAndVerify(ctx, mission, runID, sessionID, gate, executor.FindingSubmission{
			FindingID:        asString(rawFind["finding_id"]),
			Title:            title,
			Summary:          asString(rawFind["summary"]),
			CWE:              asString(rawFind["cwe"]),
			Severity:         asString(rawFind["severity"]),
			ImpactProof:      asString(rawFind["impact_proof"]),
			EvidenceRefs:     asStringSlice(rawFind["evidence_refs"]),
			ArtifactHash:     asString(rawFind["artifact_hash"]),
			Quote:            asString(rawFind["quote"]),
			HypothesisID:     asString(rawFind["hypothesis_id"]),
			ReproductionSpec: repro,
		}); err != nil {
			return err
		}
	}
	return nil
}

// AddScopeRule persists a new RoE scope rule via Controller and updates the live ScopeGate immediately.
func (r *MissionRunner) AddScopeRule(ctx context.Context, missionID string, rule storage.ScopeRule) (storage.ScopeRule, error) {
	mission, err := r.cfg.Store.GetMission(ctx, missionID)
	if err != nil {
		return storage.ScopeRule{}, err
	}
	if strings.TrimSpace(rule.ID) == "" {
		rule.ID = "roe-" + shortID()
	}
	effect := scope.RuleEffect(rule.Effect)
	kind := scope.RuleKind(rule.Kind)
	sRule := scope.Rule{
		ID:      rule.ID,
		Effect:  effect,
		Pattern: strings.TrimSpace(rule.Pattern),
		Kind:    kind,
		Note:    rule.Note,
	}
	// Validate via temporary gate before persisting.
	if err := scope.NewGate(scope.Policy{}, nil).AddRule(sRule); err != nil {
		return storage.ScopeRule{}, err
	}
	rule.Pattern = sRule.Pattern
	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     mission.RunID,
		Epoch:     mission.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "mission.scope_rule_added",
		Payload:   map[string]any{"mission_id": missionID, "rule": rule},
	}); err != nil {
		return storage.ScopeRule{}, err
	}
	r.mu.Lock()
	ar := r.active[mission.RunID]
	r.mu.Unlock()
	if ar != nil && ar.gate != nil {
		_ = ar.gate.AddRule(sRule)
	}
	return rule, nil
}

// DeleteScopeRule removes an RoE scope rule via Controller and updates the live ScopeGate immediately.
func (r *MissionRunner) DeleteScopeRule(ctx context.Context, missionID, ruleID string) error {
	mission, err := r.cfg.Store.GetMission(ctx, missionID)
	if err != nil {
		return err
	}
	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     mission.RunID,
		Epoch:     mission.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "mission.scope_rule_removed",
		Payload:   map[string]any{"mission_id": missionID, "rule_id": ruleID},
	}); err != nil {
		return err
	}
	r.mu.Lock()
	ar := r.active[mission.RunID]
	r.mu.Unlock()
	if ar != nil && ar.gate != nil {
		ar.gate.RemoveRule(ruleID)
	}
	return nil
}

// VerifyFinding executes deterministic L1-L3 verification gates against a stored finding.
func (r *MissionRunner) VerifyFinding(ctx context.Context, findingID string) (storage.Finding, error) {
	finding, runID, err := r.cfg.Store.GetFinding(ctx, findingID)
	if err != nil {
		return storage.Finding{}, err
	}
	mission, err := r.cfg.Store.GetMissionByRunID(ctx, runID)
	if err != nil {
		return storage.Finding{}, err
	}
	r.mu.Lock()
	ar := r.active[runID]
	r.mu.Unlock()
	var gate *scope.Gate
	verifierSessID := ""
	if ar != nil && ar.gate != nil {
		gate = ar.gate
		verifierSessID = ar.verifierSessionID
	} else {
		gate = r.buildGateFromMission(mission)
		if ss, sErr := r.cfg.Store.ListMissionSessions(ctx, mission.MissionID); sErr == nil {
			for _, s := range ss {
				if s.Role == "verifier" {
					verifierSessID = s.SessionID
					break
				}
			}
		}
	}
	vRes, err := r.verifier.Verify(ctx, finding, gate, verifier.VerifyOptions{AllowL3: true})
	if err != nil {
		return storage.Finding{}, err
	}
	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     mission.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "verifier.finding_promoted",
		Payload:   map[string]any{"session_id": verifierSessID, "finding": vRes.Finding},
		Artifacts: vRes.Artifacts,
	}); err != nil {
		return storage.Finding{}, err
	}
	updated, _, err := r.cfg.Store.GetFinding(ctx, findingID)
	return updated, err
}

// AdjudicateFinding records a human operator verdict (verified | refuted | needs_human) with audit reason.
func (r *MissionRunner) AdjudicateFinding(ctx context.Context, findingID, decision, reason string) (storage.Finding, error) {
	switch decision {
	case "verified", "refuted", "needs_human":
	default:
		return storage.Finding{}, errors.New("kernel: adjudication decision must be verified, refuted or needs_human")
	}
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return storage.Finding{}, errors.New("kernel: adjudication reason is required")
	}
	_, runID, err := r.cfg.Store.GetFinding(ctx, findingID)
	if err != nil {
		return storage.Finding{}, err
	}
	var epoch uint64
	if m, mErr := r.cfg.Store.GetMissionByRunID(ctx, runID); mErr == nil {
		epoch = m.Epoch
	}
	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     epoch,
		EventID:   "evt-" + shortID(),
		EventType: "verifier.human_adjudication",
		Payload: map[string]any{
			"finding_id": findingID,
			"decision":   decision,
			"reason":     reason,
			"actor":      "operator",
		},
	}); err != nil {
		return storage.Finding{}, err
	}
	updated, _, err := r.cfg.Store.GetFinding(ctx, findingID)
	return updated, err
}

func policyFromMission(m storage.Mission) scope.Policy {
	rules := make([]scope.Rule, 0, len(m.RoE.Rules))
	for _, rr := range m.RoE.Rules {
		rules = append(rules, scope.Rule{
			ID:      rr.ID,
			Effect:  scope.RuleEffect(rr.Effect),
			Pattern: rr.Pattern,
			Kind:    scope.RuleKind(rr.Kind),
			Note:    rr.Note,
		})
	}
	p := scope.Policy{
		Mode:                    scope.PolicyMode(m.RoE.Mode),
		FailClosed:              true,
		AllowedTools:            scope.DefaultCoreTools(),
		Rules:                   rules,
		MaxConcurrencyPerTarget: m.RoE.MaxConcurrencyPerTarget,
		RespectRetryAfter429:    m.RoE.RespectRetryAfter429,
	}
	if len(p.Rules) == 0 && m.Target != "" {
		p = scope.BuildPolicyFromTarget(m.Target, scope.ModeStrict, m.RoE.MaxConcurrencyPerTarget, nil)
	}
	return p
}

func (r *MissionRunner) buildGateFromMission(m storage.Mission) *scope.Gate {
	p := policyFromMission(m)
	return scope.NewGate(p, func(ctx context.Context, eventType string, payload any) error {
		_, err := r.cfg.Controller.Commit(ctx, Transition{
			RunID:     m.RunID,
			Epoch:     m.Epoch,
			EventID:   "evt-" + shortID(),
			EventType: eventType,
			Payload:   payload,
		})
		return err
	})
}

// Pause pauses an active mission before its next step.
func (r *MissionRunner) Pause(ctx context.Context, runID string) error {
	return r.setPaused(ctx, runID, true)
}

// Resume unblocks a paused mission.
func (r *MissionRunner) Resume(ctx context.Context, runID string) error {
	return r.setPaused(ctx, runID, false)
}

func (r *MissionRunner) setPaused(ctx context.Context, runID string, paused bool) error {
	ar := r.activeRun(runID)
	if ar == nil {
		if _, err := r.cfg.Store.GetMissionByRunID(ctx, runID); err != nil {
			return err
		}
		return fmt.Errorf("%w: no live worker for this run", storage.ErrMissionConflict)
	}
	ar.mu.Lock()
	defer ar.mu.Unlock()
	if ar.finished || ar.baseCtx.Err() != nil {
		return storage.ErrMissionConflict
	}
	if ar.paused == paused {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Once accepted, finish both the durable and in-memory sides of the change.
	ctx = context.WithoutCancel(ctx)
	eventType, status := "controller.mission_resumed", "running"
	if paused {
		eventType, status = "controller.mission_paused", "paused"
	}
	_, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     ar.epoch,
		EventID:   "evt-" + shortID(),
		EventType: eventType,
		Payload:   map[string]any{"actor": "operator"},
	})
	if err != nil {
		return err
	}
	if paused {
		ar.pauseCh = make(chan struct{})
	} else {
		close(ar.pauseCh)
		ar.pauseCh = nil
	}
	ar.paused = paused
	r.updateSessionStatus(ctx, ar, status)
	return nil
}

// Abort cancels an active mission and records emergency kill.
func (r *MissionRunner) Abort(ctx context.Context, runID string) error {
	if ar := r.activeRun(runID); ar != nil {
		ar.mu.Lock()
		if !ar.finished && ar.stopStatus != "deleting" {
			ar.stopStatus = "aborted"
			ar.cancel()
			ar.mu.Unlock()
			select {
			case <-ar.done:
				return ar.finalErr
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		ar.mu.Unlock()
	}
	m, err := r.cfg.Store.GetMissionByRunID(ctx, runID)
	if err != nil {
		return err
	}
	if m.Status == "aborted" {
		return nil
	}
	if m.Status != "paused" && m.Status != "running" && m.Status != "awaiting_approval" {
		return storage.ErrMissionConflict
	}
	sessions, err := r.cfg.Store.ListMissionSessions(ctx, m.MissionID)
	if err != nil {
		return err
	}
	var workerID string
	for _, s := range sessions {
		if s.Role == "worker" {
			workerID = s.SessionID
			break
		}
	}
	return r.finishMission(ctx, m, workerID, "aborted", operatorAbortReason, true)
}

// Steer enqueues human operator guidance for injection on the next worker step.
func (r *MissionRunner) Steer(ctx context.Context, runID, sessionID, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("kernel: steer text is required")
	}
	m, err := r.cfg.Store.GetMissionByRunID(ctx, runID)
	if err != nil {
		return err
	}
	r.mu.Lock()
	ar := r.active[runID]
	r.mu.Unlock()
	if ar != nil {
		ar.mu.Lock()
		ar.steerQueue = append(ar.steerQueue, text)
		ar.mu.Unlock()
	}
	_, err = r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     m.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "session.steered",
		Payload:   map[string]any{"session_id": sessionID, "text": text},
	})
	return err
}

// DecideApproval resolves a pending human approval gate.
func (r *MissionRunner) DecideApproval(ctx context.Context, approvalID, decision, note string) (storage.Approval, error) {
	if decision != "approved" && decision != "denied" {
		return storage.Approval{}, errors.New("kernel: decision must be approved or denied")
	}
	existing, err := r.cfg.Store.GetApproval(ctx, approvalID)
	if err != nil {
		return storage.Approval{}, err
	}
	if existing.Status != "pending" {
		return existing, nil
	}
	r.mu.Lock()
	pending := r.approvals[approvalID]
	r.mu.Unlock()
	if pending != nil {
		select {
		case pending.ch <- approvalDecisionMsg{approved: decision == "approved", status: decision, note: note}:
		default:
		}
		time.Sleep(15 * time.Millisecond)
		if updated, err := r.cfg.Store.GetApproval(ctx, approvalID); err == nil {
			return updated, nil
		}
	}
	mission, err := r.cfg.Store.GetMission(ctx, existing.MissionID)
	if err != nil {
		return storage.Approval{}, err
	}
	auditHash := sha256Hex(approvalID + "|" + decision + "|" + note)
	if _, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     mission.RunID,
		Epoch:     mission.Epoch,
		EventID:   "evt-" + shortID(),
		EventType: "guard.approval_decided",
		Payload: map[string]any{
			"approval_id":   approvalID,
			"status":        decision,
			"decision_note": note,
			"audit_hash":    auditHash,
		},
	}); err != nil {
		return storage.Approval{}, err
	}
	return r.cfg.Store.GetApproval(ctx, approvalID)
}

// ProbeProvider delegates connectivity testing exclusively to runtime/pi-bridge.
func (r *MissionRunner) ProbeProvider(ctx context.Context, providerID string) (ProbeResult, error) {
	rt, err := r.cfg.Store.GetProviderRuntime(ctx, providerID)
	if err != nil {
		return ProbeResult{}, err
	}
	if r.cfg.Bridge == nil || !r.cfg.Bridge.Ready() {
		errMsg := "pi-bridge runtime is offline"
		_ = r.cfg.Store.UpdateProviderHealth(ctx, rt.ID, "degraded", 0, errMsg)
		return ProbeResult{OK: false, Health: "degraded", Error: errMsg}, nil
	}
	latencyMS, probeErr := r.cfg.Bridge.ProbeProvider(ctx, rt)
	if probeErr != nil {
		_ = r.cfg.Store.UpdateProviderHealth(ctx, rt.ID, "degraded", latencyMS, probeErr.Error())
		return ProbeResult{OK: false, Health: "degraded", LatencyMS: latencyMS, Error: probeErr.Error()}, nil
	}
	_ = r.cfg.Store.UpdateProviderHealth(ctx, rt.ID, "ok", latencyMS, "")
	return ProbeResult{OK: true, Health: "ok", LatencyMS: latencyMS}, nil
}

func (r *MissionRunner) waitIfPaused(ctx context.Context, ar *activeRun) error {
	for {
		ar.mu.Lock()
		ch := ar.pauseCh
		paused := ar.paused
		ar.mu.Unlock()
		if !paused || ch == nil {
			return nil
		}
		select {
		case <-ch:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (r *MissionRunner) drainSteer(ar *activeRun) []string {
	ar.mu.Lock()
	defer ar.mu.Unlock()
	if len(ar.steerQueue) == 0 {
		return nil
	}
	out := append([]string(nil), ar.steerQueue...)
	ar.steerQueue = nil
	return out
}

func (r *MissionRunner) commitStatus(ctx context.Context, runID string, epoch uint64, status, reason string) error {
	_, err := r.cfg.Controller.Commit(ctx, Transition{
		RunID:     runID,
		Epoch:     epoch,
		EventID:   "evt-" + shortID(),
		EventType: "mission.status_changed",
		Payload:   map[string]any{"status": status, "reason": reason},
	})
	return err
}

func parseReproductionSpec(raw map[string]any, fallbackSummary string) storage.ReproductionSpec {
	spec := storage.ReproductionSpec{
		Mode:            "manual",
		Preconditions:   []string{},
		SuccessCriteria: fallbackSummary,
		TimeoutMS:       30000,
	}
	if raw == nil {
		return spec
	}
	if m := asString(raw["mode"]); m != "" {
		switch m {
		case "read_only", "idempotent", "stateful_mutating", "manual":
			spec.Mode = m
		}
	}
	spec.Command = asString(raw["command"])
	if c := asString(raw["cleanup"]); c != "" {
		spec.Cleanup = &c
	}
	if sc := asString(raw["success_criteria"]); sc != "" {
		spec.SuccessCriteria = sc
	}
	if pre := asStringSlice(raw["preconditions"]); len(pre) > 0 {
		spec.Preconditions = pre
	}
	if t, ok := raw["timeout_ms"].(float64); ok && t > 0 {
		spec.TimeoutMS = int(t)
	}
	return spec
}

func normalizeSeverity(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "critical", "high", "medium", "low", "info":
		return strings.ToLower(strings.TrimSpace(s))
	default:
		return "info"
	}
}

func clipRunes(s string, max int) string {
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

func shortID() string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func asString(v any) string {
	s, _ := v.(string)
	return strings.TrimSpace(s)
}

func asStringSlice(v any) []string {
	arr, ok := v.([]any)
	if !ok {
		return []string{}
	}
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		if s, ok := item.(string); ok && s != "" {
			out = append(out, s)
		}
	}
	return out
}

func defaultStr(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}
