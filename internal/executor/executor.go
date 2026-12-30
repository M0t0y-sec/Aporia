package executor

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"aporia/internal/host"
	"aporia/internal/scope"
	"aporia/internal/storage"
)

const (
	defaultCommandTimeout      = 30 * time.Second
	defaultHTTPTimeout         = 15 * time.Second
	defaultMaxOutputBytes      = 4 * 1024 * 1024
	defaultSpillThresholdBytes = 2048
	maxPreviewBytes            = 3072
	maxSummaryBodyBytes        = 2400
	maxInlineRawBytes          = 16000
	defaultReadArtifactLimit   = 4096
	maxReadArtifactLimit       = 32768
)

// CommandSpec describes a controlled sandbox command invocation.
type CommandSpec struct {
	Command  string
	Args     []string
	Dir      string
	Env      []string
	Timeout  time.Duration
	OnCancel func()
}

// CommandOutput captures bounded stdout/stderr and termination metadata.
type CommandOutput struct {
	Stdout    []byte
	Stderr    []byte
	ExitCode  int
	Truncated bool
	Duration  time.Duration
	TimedOut  bool
	Cancelled bool
}

// CommandRunner executes commands inside an isolation boundary.
type CommandRunner interface {
	Name() string
	Run(ctx context.Context, spec CommandSpec) (CommandOutput, error)
}

// DockerRunner executes commands inside an ephemeral hardened Docker container.
type DockerRunner struct {
	Image       string
	WorkDir     string
	NetworkMode string
	MemoryLimit string
	CPUs        string
	PIDsLimit   int
}

func (r *DockerRunner) Name() string { return "docker" }

// Available checks whether a local Docker daemon is reachable.
func (r *DockerRunner) Available(ctx context.Context) bool {
	checkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(checkCtx, "docker", "info", "--format", "{{.ServerVersion}}")
	return cmd.Run() == nil
}

// ImageReady checks whether the configured sandbox image exists locally.
func (r *DockerRunner) ImageReady(ctx context.Context) bool {
	image := strings.TrimSpace(r.Image)
	if image == "" {
		return false
	}
	checkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(checkCtx, "docker", "image", "inspect", image)
	return cmd.Run() == nil
}

func (r *DockerRunner) buildDockerArgs(spec CommandSpec, cid string) ([]string, error) {
	image := strings.TrimSpace(r.Image)
	if image == "" {
		image = "alpine:3.20"
	}
	mem := strings.TrimSpace(r.MemoryLimit)
	if mem == "" {
		mem = "256m"
	}
	cpus := strings.TrimSpace(r.CPUs)
	if cpus == "" {
		cpus = "1"
	}
	pids := r.PIDsLimit
	if pids <= 0 {
		pids = 128
	}
	workDir := r.WorkDir
	if workDir == "" {
		workDir = spec.Dir
	}
	absWork, err := filepath.Abs(workDir)
	if err != nil {
		return nil, err
	}
	containerCwd := "/workspace"
	if spec.Dir != "" && spec.Dir != absWork {
		if rel, relErr := filepath.Rel(absWork, spec.Dir); relErr == nil && !strings.HasPrefix(rel, "..") {
			containerCwd = "/workspace/" + filepath.ToSlash(rel)
		}
	}
	args := []string{
		"run", "--rm", "--init", "--read-only",
		"--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
		"--pids-limit=" + strconv.Itoa(pids),
		"--memory=" + mem,
		"--cpus=" + cpus,
		"--name", cid,
		"-v", absWork + ":/workspace:rw",
		"-w", containerCwd,
	}
	if r.NetworkMode != "" {
		args = append(args, "--network", r.NetworkMode)
	}
	if r.NetworkMode != "host" {
		args = append(args, "--add-host=host.docker.internal:host-gateway")
	}
	args = append(args, image, spec.Command)
	args = append(args, spec.Args...)
	return args, nil
}

func (r *DockerRunner) Run(ctx context.Context, spec CommandSpec) (CommandOutput, error) {
	cid := "aporia-sbx-" + randomHex(6)
	args, err := r.buildDockerArgs(spec, cid)
	if err != nil {
		return CommandOutput{}, err
	}
	return runManagedCommand(ctx, CommandSpec{
		Command: "docker",
		Args:    args,
		Timeout: spec.Timeout,
		OnCancel: func() {
			rmCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = exec.CommandContext(rmCtx, "docker", "rm", "-f", cid).Run()
		},
	})
}

// LabOnlyLocalRunner executes commands directly on the host strictly for authorized
// local lab/test environments. It MUST be explicitly opted into via AllowLabOnlyLocal.
type LabOnlyLocalRunner struct {
	AllowLabOnlyLocal bool
}

func (r *LabOnlyLocalRunner) Name() string { return "lab_only_local" }

func (r *LabOnlyLocalRunner) Run(ctx context.Context, spec CommandSpec) (CommandOutput, error) {
	if !r.AllowLabOnlyLocal {
		return CommandOutput{}, errors.New("executor: lab-only local execution is disabled")
	}
	if spec.Env == nil {
		spec.Env = sanitizedEnv()
	}
	return runManagedCommand(ctx, spec)
}

func sanitizedEnv() []string {
	raw := os.Environ()
	out := make([]string, 0, len(raw))
	for _, entry := range raw {
		idx := strings.IndexByte(entry, '=')
		if idx <= 0 {
			continue
		}
		key := strings.ToUpper(entry[:idx])
		if strings.Contains(key, "API_KEY") ||
			strings.Contains(key, "SECRET") ||
			strings.Contains(key, "PASSWORD") ||
			strings.Contains(key, "ACCESS_TOKEN") ||
			strings.Contains(key, "AUTH_TOKEN") {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// ApprovalPrompt describes a dangerous tool call paused for human approval.
type ApprovalPrompt struct {
	ToolName        string
	ActionSummary   string
	ProposedCommand string
	Arguments       map[string]any
	ScopeCheck      storage.ScopeCheck
	Risk            string
}

// FactSubmission carries a typed discovery fact reported via record_fact.
type FactSubmission struct {
	ID               string
	CanonicalKey     string
	Kind             string
	Title            string
	Description      string
	ArtifactHash     string
	EvidenceRefs     []string
	Confidence       float64
	InvalidateFactID string
}

// HypothesisSubmission carries a hypothesis update reported via record_hypothesis.
type HypothesisSubmission struct {
	ID           string
	Statement    string
	Criteria     string
	State        string
	Supporting   []string
	Against      []string
	ParkedReason string
}

// FindingSubmission carries a candidate vulnerability reported via submit_finding.
type FindingSubmission struct {
	FindingID        string
	Title            string
	Summary          string
	CWE              string
	Severity         string
	ImpactProof      string
	EvidenceRefs     []string
	ArtifactHash     string
	Quote            string
	HypothesisID     string
	ReproductionSpec map[string]any
}

// TaskSubmission carries structured worker results submitted via task_result_submit.
type TaskSubmission struct {
	Summary    string
	Status     string
	Facts      []map[string]any
	Hypotheses []map[string]any
	Findings   []map[string]any
}

// Config configures SandboxExecutor.
type Config struct {
	Store               *storage.Store
	Gate                *scope.Gate
	Runner              CommandRunner
	HTTPClient          *http.Client
	WorkDir             string
	MissionID           string
	MissionName         string
	RunID               string
	Epoch               uint64
	WorkerID            string
	HeaderProfile       map[string]string
	SpillThresholdBytes int
	ApprovalHandler     func(ctx context.Context, req ApprovalPrompt) (approved bool, note string, err error)
	OnTraffic           func(ctx context.Context, flow storage.TrafficExchange, ref storage.ArtifactRef) error
	OnRecordFact        func(ctx context.Context, sub FactSubmission) (storage.Fact, error)
	OnRecordHypothesis  func(ctx context.Context, sub HypothesisSubmission) (storage.Hypothesis, error)
	OnFinding           func(ctx context.Context, sub FindingSubmission) (storage.Finding, error)
	OnTaskSubmit        func(ctx context.Context, sub TaskSubmission) error
}

// SandboxExecutor implements host.ToolExecutor with ScopeGate authorization,
// SHA-256 artifact spilling, redacted traffic logging, per-mission cookie jars,
// and cross-platform process cleanup.
type SandboxExecutor struct {
	cfg        Config
	workDirAbs string
	httpClient *http.Client
	jarMu      sync.Mutex
	jars       map[string]*cookiejar.Jar
}

// NewSandboxExecutor validates config and creates a controlled tool executor.
func NewSandboxExecutor(cfg Config) (*SandboxExecutor, error) {
	if cfg.Store == nil {
		return nil, errors.New("executor: store is required")
	}
	if cfg.Gate == nil {
		return nil, errors.New("executor: scope gate is required")
	}
	workDir := strings.TrimSpace(cfg.WorkDir)
	if workDir == "" {
		return nil, errors.New("executor: work dir is required")
	}
	absWork, err := filepath.Abs(workDir)
	if err != nil {
		return nil, fmt.Errorf("executor: resolve work dir: %w", err)
	}
	if err := os.MkdirAll(absWork, 0o700); err != nil {
		return nil, fmt.Errorf("executor: create work dir: %w", err)
	}
	if cfg.SpillThresholdBytes <= 0 {
		cfg.SpillThresholdBytes = defaultSpillThresholdBytes
	}
	if cfg.WorkerID == "" {
		cfg.WorkerID = "worker-1"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: defaultHTTPTimeout}
	}
	clientCopy := *client
	return &SandboxExecutor{
		cfg:        cfg,
		workDirAbs: absWork,
		httpClient: &clientCopy,
		jars:       make(map[string]*cookiejar.Jar),
	}, nil
}

func (e *SandboxExecutor) getCookieJar(name string) *cookiejar.Jar {
	e.jarMu.Lock()
	defer e.jarMu.Unlock()
	if jar, ok := e.jars[name]; ok {
		return jar
	}
	jar, _ := cookiejar.New(nil)
	e.jars[name] = jar
	return jar
}

func (e *SandboxExecutor) makeHTTPClient(followRedirects bool, sessionName string) *http.Client {
	client := *e.httpClient
	if sessionName != "" {
		client.Jar = e.getCookieJar(sessionName)
	}
	if !followRedirects {
		client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
		return &client
	}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		decision := e.cfg.Gate.Evaluate(req.Context(), scope.CheckRequest{
			ToolName: "http_request",
			URL:      req.URL.String(),
			Method:   req.Method,
			WorkerID: e.cfg.WorkerID,
		})
		if !decision.Allowed {
			return fmt.Errorf("redirect out of scope: %s (%s)", decision.Reason, decision.MatchedRule)
		}
		return nil
	}
	return &client
}

// ExecuteTool authorizes and dispatches one JSON-RPC tool_call callback.
func (e *SandboxExecutor) ExecuteTool(ctx context.Context, req host.ToolCallRequest) host.ToolCallResponse {
	if ctx.Err() != nil {
		return cancelledResp(ctx.Err())
	}
	checkReq := scope.CheckRequest{
		ToolName: req.ToolName,
		WorkerID: e.cfg.WorkerID,
	}
	if req.ToolName == "http_request" {
		checkReq.URL = getString(req.Arguments, "url")
		checkReq.Method = strings.ToUpper(defaultString(getString(req.Arguments, "method"), http.MethodGet))
	}
	if req.ToolName == "exec_cmd" {
		checkReq.Command = getString(req.Arguments, "command")
		checkReq.Args = getStringSlice(req.Arguments, "args")
		checkReq.Shell = getBool(req.Arguments, "shell", false)
	}

	decision := e.cfg.Gate.Evaluate(ctx, checkReq)
	if !decision.Allowed {
		return errorResp(fmt.Sprintf("scope denied (%s): %s", decision.MatchedRule, decision.Reason), false)
	}
	if decision.RequiresApproval {
		if e.cfg.ApprovalHandler == nil {
			return errorResp("human approval required but no approval handler is configured (fail-closed)", false)
		}
		proposedCmd := checkReq.Command
		if proposedCmd == "" {
			if rawArgs, err := json.Marshal(req.Arguments); err == nil {
				proposedCmd = string(rawArgs)
			}
		}
		approved, note, err := e.cfg.ApprovalHandler(ctx, ApprovalPrompt{
			ToolName:        req.ToolName,
			ActionSummary:   fmt.Sprintf("Execute %s on %s", req.ToolName, defaultString(decision.Target, "workspace")),
			ProposedCommand: clipPreview(proposedCmd, 4000),
			Arguments:       req.Arguments,
			ScopeCheck: storage.ScopeCheck{
				Passed:      true,
				MatchedRule: decision.MatchedRule,
				Target:      decision.Target,
			},
			Risk: defaultString(decision.Risk, "HIGH"),
		})
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return cancelledResp(err)
			}
			return errorResp(fmt.Sprintf("approval check failed (fail-closed): %v", err), false)
		}
		if !approved {
			return errorResp(fmt.Sprintf("action denied by human approval gate: %s", defaultString(note, "denied")), false)
		}
	}

	switch req.ToolName {
	case "exec_cmd":
		return e.execCmd(ctx, req.Arguments)
	case "http_request":
		return e.httpRequest(ctx, req.Arguments, decision.TargetKey)
	case "file_read":
		return e.fileRead(ctx, req.Arguments)
	case "file_write":
		return e.fileWrite(ctx, req.Arguments)
	case "read_artifact":
		return e.readArtifact(ctx, req.Arguments)
	case "record_fact":
		return e.recordFact(ctx, req.Arguments)
	case "record_hypothesis":
		return e.recordHypothesis(ctx, req.Arguments)
	case "submit_finding":
		return e.submitFinding(ctx, req.Arguments)
	case "task_result_submit":
		return e.taskResultSubmit(ctx, req.Arguments)
	default:
		return errorResp(fmt.Sprintf("unsupported tool %q", req.ToolName), false)
	}
}

func (e *SandboxExecutor) execCmd(ctx context.Context, args map[string]any) host.ToolCallResponse {
	if e.cfg.Runner == nil {
		return errorResp("当前未启动 Docker 沙箱或未启用 -lab-local，命令执行不可用 (exec_cmd unavailable: start Docker sandbox or pass -lab-local)", false)
	}
	command := strings.TrimSpace(getString(args, "command"))
	if command == "" {
		return errorResp("command is required", false)
	}
	cmdArgs := getStringSlice(args, "args")
	useShell := getBool(args, "shell", false)
	if !useShell && len(cmdArgs) == 0 && strings.ContainsAny(command, " \t|;&><") {
		return errorResp("command contains whitespace or shell operators with shell=false; pass arguments in args[] or set shell=true to run via /bin/sh -c", false)
	}
	runCmd := command
	runArgs := cmdArgs
	if useShell {
		full := command
		if len(cmdArgs) > 0 {
			full = full + " " + strings.Join(cmdArgs, " ")
		}
		if e.cfg.Runner.Name() == "docker" || runtime.GOOS != "windows" {
			runCmd = "/bin/sh"
			runArgs = []string{"-c", full}
		} else {
			runCmd = "cmd"
			runArgs = []string{"/c", full}
		}
	}
	cwd := e.workDirAbs
	if relCwd := strings.TrimSpace(getString(args, "cwd")); relCwd != "" {
		resolved, err := e.resolveWorkspacePath(relCwd)
		if err != nil {
			return errorResp(err.Error(), false)
		}
		cwd = resolved
	}
	timeout := defaultCommandTimeout
	if ms := getInt(args, "timeout_ms", 0); ms > 0 {
		timeout = time.Duration(ms) * time.Millisecond
		if timeout > 5*time.Minute {
			timeout = 5 * time.Minute
		}
	}
	out, err := e.cfg.Runner.Run(ctx, CommandSpec{
		Command: runCmd,
		Args:    runArgs,
		Dir:     cwd,
		Timeout: timeout,
	})
	var combined bytes.Buffer
	fmt.Fprintf(&combined, "exit_code=%d duration_ms=%d truncated=%v\n", out.ExitCode, out.Duration.Milliseconds(), out.Truncated)
	if len(out.Stdout) > 0 {
		combined.WriteString("--- stdout ---\n")
		combined.Write(out.Stdout)
		combined.WriteByte('\n')
	}
	if len(out.Stderr) > 0 {
		combined.WriteString("--- stderr ---\n")
		combined.Write(out.Stderr)
		combined.WriteByte('\n')
	}
	if out.TimedOut {
		ref, _ := e.spillToArtifact(ctx, combined.Bytes(), "text/plain", "raw")
		arts := []storage.ArtifactRef{}
		if ref.ArtifactHash != "" {
			arts = append(arts, ref)
		}
		return host.ToolCallResponse{
			Status:    "deadline_exceeded",
			Summary:   "command timed out and process tree was terminated",
			Artifacts: arts,
			Error:     &host.RPCError{Code: "deadline_exceeded", Message: "command timed out", Retryable: false},
		}
	}
	if out.Cancelled {
		return cancelledResp(context.Canceled)
	}

	rawBytes := combined.Bytes()
	var artifacts []storage.ArtifactRef
	summary := wrapUntrusted(clipPreview(string(rawBytes), maxSummaryBodyBytes), "", int64(len(rawBytes)))
	if len(rawBytes) > e.cfg.SpillThresholdBytes {
		ref, spillErr := e.spillToArtifact(ctx, rawBytes, "text/plain", "raw")
		if spillErr != nil {
			return errorResp(fmt.Sprintf("spill command output: %v", spillErr), false)
		}
		artifacts = []storage.ArtifactRef{ref}
		summary = wrapUntrusted(ref.Preview, ref.ArtifactHash, ref.ByteSize)
	} else {
		artifacts = []storage.ArtifactRef{}
	}
	if err != nil && out.ExitCode == 0 {
		return host.ToolCallResponse{
			Status:    "error",
			Summary:   summary,
			Artifacts: artifacts,
			Error:     &host.RPCError{Code: "tool_error", Message: err.Error(), Retryable: false},
		}
	}
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   summary,
		Artifacts: artifacts,
	}
}

func (e *SandboxExecutor) httpRequest(ctx context.Context, args map[string]any, targetKey string) host.ToolCallResponse {
	rawURL := strings.TrimSpace(getString(args, "url"))
	if rawURL == "" {
		return errorResp("url is required", false)
	}
	method := strings.ToUpper(defaultString(getString(args, "method"), http.MethodGet))
	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch, http.MethodHead, http.MethodOptions:
	default:
		return errorResp(fmt.Sprintf("unsupported HTTP method %q", method), false)
	}
	bodyText := getString(args, "body")
	req, err := http.NewRequestWithContext(ctx, method, rawURL, strings.NewReader(bodyText))
	if err != nil {
		return errorResp(fmt.Sprintf("build request: %v", err), false)
	}
	for k, v := range e.cfg.HeaderProfile {
		if strings.TrimSpace(k) != "" {
			req.Header.Set(k, v)
		}
	}
	if hdrMap, ok := args["headers"].(map[string]any); ok {
		for k, v := range hdrMap {
			if s, ok := v.(string); ok && strings.TrimSpace(k) != "" {
				req.Header.Set(k, s)
			}
		}
	}

	followRedirects := getBool(args, "follow_redirects", true)
	sessionName := strings.TrimSpace(getString(args, "session_name"))
	httpClient := e.makeHTTPClient(followRedirects, sessionName)

	release, err := e.cfg.Gate.AcquireTarget(ctx, targetKey)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return cancelledResp(err)
		}
		return errorResp(err.Error(), true)
	}
	defer release()

	start := time.Now()
	resp, err := httpClient.Do(req)
	latencyMS := time.Since(start).Milliseconds()
	if err != nil {
		if ctx.Err() != nil {
			return cancelledResp(ctx.Err())
		}
		return errorResp(fmt.Sprintf("http request failed: %v", err), true)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, defaultMaxOutputBytes+1))
	if err != nil {
		return errorResp(fmt.Sprintf("read response body: %v", err), true)
	}
	if len(respBody) > defaultMaxOutputBytes {
		respBody = respBody[:defaultMaxOutputBytes]
	}

	retryAfter := parseRetryAfter(resp.Header.Get("Retry-After"))
	e.cfg.Gate.RecordHTTPStatus(ctx, targetKey, resp.StatusCode, retryAfter)

	reqRaw := formatRedactedRequest(req, bodyText)
	respRaw := formatRedactedResponse(resp, respBody)
	exchangeBytes := []byte(reqRaw + "\n\n---\n\n" + respRaw)
	ref, spillErr := e.spillToArtifact(ctx, exchangeBytes, defaultString(resp.Header.Get("Content-Type"), "text/plain"), "redacted")
	if spillErr != nil {
		return errorResp(fmt.Sprintf("store traffic artifact: %v", spillErr), false)
	}

	parsedURL, _ := url.Parse(rawURL)
	hostStr := ""
	pathStr := "/"
	if parsedURL != nil {
		hostStr = parsedURL.Host
		pathStr = defaultString(parsedURL.RequestURI(), "/")
	}
	flow := storage.TrafficExchange{
		FlowID:         "flow-" + randomHex(8),
		MissionID:      e.cfg.MissionID,
		MissionName:    e.cfg.MissionName,
		Timestamp:      time.Now().UTC().Format(time.RFC3339Nano),
		WorkerID:       e.cfg.WorkerID,
		IdentityRole:   "unauth",
		Method:         method,
		Host:           hostStr,
		Path:           pathStr,
		StatusCode:     resp.StatusCode,
		RespBytes:      int64(len(respBody)),
		LatencyMS:      latencyMS,
		ContentType:    resp.Header.Get("Content-Type"),
		ArtifactHash:   ref.ArtifactHash,
		RedactionState: "redacted",
		RequestRaw:     clipPreview(reqRaw, maxInlineRawBytes),
		ResponseRaw:    clipPreview(respRaw, maxInlineRawBytes),
	}
	if e.cfg.OnTraffic != nil {
		_ = e.cfg.OnTraffic(ctx, flow, ref)
	}

	var sessionInfo string
	if sessionName != "" && parsedURL != nil {
		names := cookieNamesForURL(httpClient.Jar, parsedURL)
		if len(names) > 0 {
			sessionInfo = fmt.Sprintf("session=%s cookies=[%s] (values redacted)\n", sessionName, strings.Join(names, ", "))
		} else {
			sessionInfo = fmt.Sprintf("session=%s cookies=[]\n", sessionName)
		}
	}
	headerLines := formatSummaryHeaders(resp.Header)
	previewText := fmt.Sprintf("HTTP %s (%d bytes, %dms)\n%s%s\n%s",
		resp.Status, len(respBody), latencyMS, sessionInfo, headerLines, clipPreview(string(respBody), maxSummaryBodyBytes))
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   wrapUntrusted(previewText, ref.ArtifactHash, ref.ByteSize),
		Artifacts: []storage.ArtifactRef{ref},
	}
}

func (e *SandboxExecutor) fileRead(ctx context.Context, args map[string]any) host.ToolCallResponse {
	relPath := strings.TrimSpace(getString(args, "path"))
	if relPath == "" {
		return errorResp("path is required", false)
	}
	targetPath, err := e.resolveWorkspacePath(relPath)
	if err != nil {
		return errorResp(err.Error(), false)
	}
	data, err := os.ReadFile(targetPath)
	if err != nil {
		return errorResp(fmt.Sprintf("read file: %v", err), false)
	}
	offset := getInt(args, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	if offset > len(data) {
		offset = len(data)
	}
	slice := data[offset:]
	if limit := getInt(args, "limit", 0); limit > 0 && limit < len(slice) {
		slice = slice[:limit]
	}
	if len(slice) > e.cfg.SpillThresholdBytes {
		ref, spillErr := e.spillToArtifact(ctx, data, "text/plain", "raw")
		if spillErr != nil {
			return errorResp(fmt.Sprintf("spill file content: %v", spillErr), false)
		}
		return host.ToolCallResponse{
			Status:    "ok",
			Summary:   wrapUntrusted(ref.Preview, ref.ArtifactHash, ref.ByteSize),
			Artifacts: []storage.ArtifactRef{ref},
		}
	}
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   wrapUntrusted(string(slice), "", int64(len(data))),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) fileWrite(_ context.Context, args map[string]any) host.ToolCallResponse {
	relPath := strings.TrimSpace(getString(args, "path"))
	if relPath == "" {
		return errorResp("path is required", false)
	}
	targetPath, err := e.resolveWorkspacePath(relPath)
	if err != nil {
		return errorResp(err.Error(), false)
	}
	content := getString(args, "content")
	if err := os.MkdirAll(filepath.Dir(targetPath), 0o700); err != nil {
		return errorResp(fmt.Sprintf("create parent dir: %v", err), false)
	}
	if err := os.WriteFile(targetPath, []byte(content), 0o600); err != nil {
		return errorResp(fmt.Sprintf("write file: %v", err), false)
	}
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   fmt.Sprintf("wrote %d bytes to %s", len(content), filepath.ToSlash(relPath)),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) readArtifact(ctx context.Context, args map[string]any) host.ToolCallResponse {
	hash := strings.TrimSpace(getString(args, "artifact_hash"))
	if hash == "" {
		return errorResp("artifact_hash is required", false)
	}
	offset := int64(getInt(args, "offset", 0))
	limit := getInt(args, "limit", defaultReadArtifactLimit)
	if limit <= 0 {
		limit = defaultReadArtifactLimit
	}
	if limit > maxReadArtifactLimit {
		limit = maxReadArtifactLimit
	}
	slice, err := e.cfg.Store.ReadArtifactRange(ctx, hash, offset, limit)
	if err != nil {
		return errorResp(fmt.Sprintf("read artifact: %v", err), false)
	}
	preview := fmt.Sprintf("offset=%d limit=%d byte_size=%d truncated=%v\n%s",
		slice.Offset, slice.Limit, slice.ByteSize, slice.Truncated, clipPreview(slice.Content, 3000))
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   wrapUntrusted(preview, slice.ArtifactHash, slice.ByteSize),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) recordFact(ctx context.Context, args map[string]any) host.ToolCallResponse {
	title := strings.TrimSpace(getString(args, "title"))
	kind := strings.ToLower(strings.TrimSpace(getString(args, "kind")))
	if title == "" || kind == "" {
		return errorResp("kind and title are required", false)
	}
	switch kind {
	case "host", "service", "endpoint", "cred", "vuln", "loot", "note":
	default:
		return errorResp(fmt.Sprintf("unsupported fact kind %q", kind), false)
	}
	if e.cfg.OnRecordFact == nil {
		return errorResp("record_fact handler is not configured", false)
	}
	conf := 0.75
	if raw, ok := args["confidence"].(float64); ok && raw >= 0 && raw <= 1 {
		conf = raw
	}
	sub := FactSubmission{
		ID:               strings.TrimSpace(getString(args, "id")),
		CanonicalKey:     strings.TrimSpace(getString(args, "canonical_key")),
		Kind:             kind,
		Title:            title,
		Description:      getString(args, "description"),
		ArtifactHash:     strings.TrimSpace(getString(args, "artifact_hash")),
		EvidenceRefs:     getStringSlice(args, "evidence_refs"),
		Confidence:       conf,
		InvalidateFactID: strings.TrimSpace(getString(args, "invalidate_fact_id")),
	}
	fact, err := e.cfg.OnRecordFact(ctx, sub)
	if err != nil {
		return errorResp(fmt.Sprintf("record_fact: %v", err), false)
	}
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   fmt.Sprintf("fact %s (%s) recorded: %s", fact.ID, fact.Kind, fact.Title),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) recordHypothesis(ctx context.Context, args map[string]any) host.ToolCallResponse {
	stmt := strings.TrimSpace(getString(args, "statement"))
	if stmt == "" {
		return errorResp("statement is required", false)
	}
	if e.cfg.OnRecordHypothesis == nil {
		return errorResp("record_hypothesis handler is not configured", false)
	}
	state := defaultString(strings.ToLower(strings.TrimSpace(getString(args, "state"))), "open")
	switch state {
	case "open", "confirmed", "refuted", "parked":
	default:
		return errorResp(fmt.Sprintf("unsupported hypothesis state %q", state), false)
	}
	sub := HypothesisSubmission{
		ID:           strings.TrimSpace(getString(args, "id")),
		Statement:    stmt,
		Criteria:     getString(args, "criteria"),
		State:        state,
		Supporting:   getStringSlice(args, "supporting"),
		Against:      getStringSlice(args, "against"),
		ParkedReason: getString(args, "parked_reason"),
	}
	hyp, err := e.cfg.OnRecordHypothesis(ctx, sub)
	if err != nil {
		return errorResp(fmt.Sprintf("record_hypothesis: %v", err), false)
	}
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   fmt.Sprintf("hypothesis %s (%s) recorded", hyp.ID, hyp.State),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) submitFinding(ctx context.Context, args map[string]any) host.ToolCallResponse {
	title := strings.TrimSpace(getString(args, "title"))
	summary := strings.TrimSpace(getString(args, "summary"))
	if title == "" || summary == "" {
		return errorResp("title and summary are required", false)
	}
	if e.cfg.OnFinding == nil {
		return errorResp("finding submission handler is not configured", false)
	}
	var reproSpec map[string]any
	if raw, ok := args["reproduction_spec"].(map[string]any); ok {
		reproSpec = raw
	}
	sub := FindingSubmission{
		FindingID:        strings.TrimSpace(getString(args, "finding_id")),
		Title:            title,
		Summary:          summary,
		CWE:              strings.TrimSpace(getString(args, "cwe")),
		Severity:         defaultString(strings.ToLower(getString(args, "severity")), "info"),
		ImpactProof:      strings.TrimSpace(getString(args, "impact_proof")),
		EvidenceRefs:     getStringSlice(args, "evidence_refs"),
		ArtifactHash:     strings.TrimSpace(getString(args, "artifact_hash")),
		Quote:            getString(args, "quote"),
		HypothesisID:     strings.TrimSpace(getString(args, "hypothesis_id")),
		ReproductionSpec: reproSpec,
	}
	finding, err := e.cfg.OnFinding(ctx, sub)
	if err != nil {
		return errorResp(fmt.Sprintf("submit_finding: %v", err), false)
	}
	return host.ToolCallResponse{
		Status: "ok",
		Summary: fmt.Sprintf("finding %s recorded: level=L%d state=%s provenance=%s",
			finding.FindingID, finding.VerificationLevel, finding.State, finding.Provenance),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) taskResultSubmit(ctx context.Context, args map[string]any) host.ToolCallResponse {
	summary := strings.TrimSpace(getString(args, "summary"))
	if summary == "" {
		return errorResp("summary is required", false)
	}
	sub := TaskSubmission{
		Summary:    summary,
		Status:     defaultString(getString(args, "status"), "completed"),
		Facts:      getObjectSlice(args, "facts"),
		Hypotheses: getObjectSlice(args, "hypotheses"),
		Findings:   getObjectSlice(args, "findings"),
	}
	if e.cfg.OnTaskSubmit == nil {
		return errorResp("task submission handler is not configured", false)
	}
	if err := e.cfg.OnTaskSubmit(ctx, sub); err != nil {
		return errorResp(fmt.Sprintf("task_result_submit failed: %v", err), false)
	}
	return host.ToolCallResponse{
		Status:    "ok",
		Summary:   fmt.Sprintf("task result submitted: %d facts, %d hypotheses, %d findings", len(sub.Facts), len(sub.Hypotheses), len(sub.Findings)),
		Artifacts: []storage.ArtifactRef{},
	}
}

func (e *SandboxExecutor) resolveWorkspacePath(rel string) (string, error) {
	if filepath.IsAbs(rel) {
		return "", errors.New("path must be relative to mission workspace")
	}
	cleaned := filepath.Clean(rel)
	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", errors.New("path traversal outside workspace is forbidden")
	}
	candidate := filepath.Join(e.workDirAbs, cleaned)
	// Resolve symlinks on existing target or nearest existing parent.
	baseEval, err := filepath.EvalSymlinks(e.workDirAbs)
	if err != nil {
		baseEval = e.workDirAbs
	}
	checkPath := candidate
	for {
		eval, evalErr := filepath.EvalSymlinks(checkPath)
		if evalErr == nil {
			relEval, relErr := filepath.Rel(baseEval, eval)
			if relErr != nil || relEval == ".." || strings.HasPrefix(relEval, ".."+string(filepath.Separator)) {
				return "", errors.New("symlink escapes mission workspace")
			}
			break
		}
		parent := filepath.Dir(checkPath)
		if parent == checkPath {
			break
		}
		checkPath = parent
	}
	relFinal, err := filepath.Rel(e.workDirAbs, candidate)
	if err != nil || relFinal == ".." || strings.HasPrefix(relFinal, ".."+string(filepath.Separator)) {
		return "", errors.New("path escapes mission workspace")
	}
	return candidate, nil
}

func (e *SandboxExecutor) spillToArtifact(ctx context.Context, data []byte, mediaType, redactionState string) (storage.ArtifactRef, error) {
	art, err := e.cfg.Store.PutArtifact(ctx, bytes.NewReader(data))
	if err != nil {
		return storage.ArtifactRef{}, err
	}
	if len(mediaType) > 128 {
		mediaType = mediaType[:128]
	}
	lines := int64(bytes.Count(data, []byte("\n")) + 1)
	if len(data) == 0 {
		lines = 0
	}
	return storage.ArtifactRef{
		ArtifactHash:   art.ArtifactHash,
		ByteSize:       art.ByteSize,
		Preview:        clipPreview(string(data), maxPreviewBytes),
		MediaType:      mediaType,
		LineCount:      &lines,
		RedactionState: redactionState,
	}, nil
}

func formatSummaryHeaders(hdr http.Header) string {
	var lines []string
	interesting := []string{"Content-Type", "Location", "Server", "WWW-Authenticate"}
	for _, key := range interesting {
		for _, val := range hdr.Values(key) {
			lines = append(lines, fmt.Sprintf("%s: %s", key, clipPreview(val, 256)))
		}
	}
	var xKeys []string
	for key := range hdr {
		if strings.HasPrefix(strings.ToLower(key), "x-") {
			xKeys = append(xKeys, key)
		}
	}
	sort.Strings(xKeys)
	for _, key := range xKeys {
		for _, val := range hdr.Values(key) {
			if isSensitiveHeader(key) {
				val = "[REDACTED]"
			}
			lines = append(lines, fmt.Sprintf("%s: %s", key, clipPreview(val, 256)))
		}
	}
	for _, sc := range hdr.Values("Set-Cookie") {
		name := sc
		if eq := strings.IndexByte(sc, '='); eq > 0 {
			name = strings.TrimSpace(sc[:eq])
		}
		lines = append(lines, fmt.Sprintf("Set-Cookie: %s=[REDACTED]", name))
	}
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, "\n") + "\n"
}

func cookieNamesForURL(jar http.CookieJar, u *url.URL) []string {
	if jar == nil || u == nil {
		return nil
	}
	cookies := jar.Cookies(u)
	names := make([]string, 0, len(cookies))
	for _, c := range cookies {
		if c.Name != "" {
			names = append(names, c.Name)
		}
	}
	sort.Strings(names)
	return names
}

func getBool(m map[string]any, key string, fallback bool) bool {
	v, ok := m[key]
	if !ok {
		return fallback
	}
	b, ok := v.(bool)
	if !ok {
		return fallback
	}
	return b
}

func formatRedactedRequest(req *http.Request, body string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s HTTP/1.1\r\nHost: %s\r\n", req.Method, defaultString(req.URL.RequestURI(), "/"), req.URL.Host)
	for k, vals := range req.Header {
		for _, v := range vals {
			if isSensitiveHeader(k) {
				v = "[REDACTED]"
			}
			fmt.Fprintf(&b, "%s: %s\r\n", k, v)
		}
	}
	b.WriteString("\r\n")
	if body != "" {
		b.WriteString(clipPreview(body, maxInlineRawBytes))
	}
	return b.String()
}

func formatRedactedResponse(resp *http.Response, body []byte) string {
	var b strings.Builder
	fmt.Fprintf(&b, "HTTP/1.1 %s\r\n", resp.Status)
	for k, vals := range resp.Header {
		for _, v := range vals {
			if isSensitiveHeader(k) {
				v = "[REDACTED]"
			}
			fmt.Fprintf(&b, "%s: %s\r\n", k, v)
		}
	}
	b.WriteString("\r\n")
	if len(body) > 0 {
		b.Write(body)
	}
	return b.String()
}

func isSensitiveHeader(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "x-auth-token":
		return true
	default:
		return false
	}
}

func parseRetryAfter(raw string) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if secs, err := strconv.Atoi(raw); err == nil && secs >= 0 {
		return time.Duration(secs) * time.Second
	}
	if ts, err := http.ParseTime(raw); err == nil {
		if d := time.Until(ts); d > 0 {
			return d
		}
	}
	return 0
}

func wrapUntrusted(content, artifactHash string, byteSize int64) string {
	if artifactHash != "" {
		return fmt.Sprintf("<untrusted_data artifact_hash=%q byte_size=\"%d\">\n%s\n</untrusted_data>",
			artifactHash, byteSize, content)
	}
	return fmt.Sprintf("<untrusted_data byte_size=\"%d\">\n%s\n</untrusted_data>", byteSize, content)
}

func clipPreview(s string, maxBytes int) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "?")
	}
	if len(s) <= maxBytes {
		return s
	}
	var b strings.Builder
	for _, r := range s {
		n := utf8.RuneLen(r)
		if b.Len()+n > maxBytes {
			break
		}
		b.WriteRune(r)
	}
	return b.String()
}

func errorResp(msg string, retryable bool) host.ToolCallResponse {
	return host.ToolCallResponse{
		Status:    "error",
		Summary:   clipPreview(msg, 512),
		Artifacts: []storage.ArtifactRef{},
		Error:     &host.RPCError{Code: "tool_error", Message: clipPreview(msg, 1024), Retryable: retryable},
	}
}

func cancelledResp(err error) host.ToolCallResponse {
	status := "cancelled"
	code := "cancelled"
	if errors.Is(err, context.DeadlineExceeded) {
		status = "deadline_exceeded"
		code = "deadline_exceeded"
	}
	return host.ToolCallResponse{
		Status:    status,
		Summary:   status,
		Artifacts: []storage.ArtifactRef{},
		Error:     &host.RPCError{Code: code, Message: err.Error(), Retryable: false},
	}
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func newLimitedBuffer(limit int) *limitedBuffer {
	return &limitedBuffer{limit: limit}
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	origLen := len(p)
	remaining := b.limit - b.buf.Len()
	if remaining <= 0 {
		b.truncated = true
		return origLen, nil
	}
	if len(p) > remaining {
		_, _ = b.buf.Write(p[:remaining])
		b.truncated = true
		return origLen, nil
	}
	_, _ = b.buf.Write(p)
	return origLen, nil
}

func (b *limitedBuffer) Bytes() []byte {
	return b.buf.Bytes()
}

func getString(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok {
		return ""
	}
	s, _ := v.(string)
	return s
}

func getStringSlice(m map[string]any, key string) []string {
	v, ok := m[key]
	if !ok {
		return nil
	}
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func getObjectSlice(m map[string]any, key string) []map[string]any {
	v, ok := m[key]
	if !ok {
		return nil
	}
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]map[string]any, 0, len(arr))
	for _, item := range arr {
		if obj, ok := item.(map[string]any); ok {
			out = append(out, obj)
		}
	}
	return out
}

func getInt(m map[string]any, key string, fallback int) int {
	v, ok := m[key]
	if !ok {
		return fallback
	}
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	default:
		return fallback
	}
}

func defaultString(val, fallback string) string {
	if strings.TrimSpace(val) == "" {
		return fallback
	}
	return val
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}
