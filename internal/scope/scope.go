package scope

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// PolicyMode defines how strict the mission rules of engagement are.
type PolicyMode string

const (
	ModeStrict     PolicyMode = "STRICT"
	ModeLabSandbox PolicyMode = "LAB_SANDBOX"
)

// RuleEffect determines whether a scope rule permits or forbids matching access.
type RuleEffect string

const (
	EffectAllow RuleEffect = "allow"
	EffectDeny  RuleEffect = "deny"
)

// RuleKind specifies what a scope rule pattern matches against.
type RuleKind string

const (
	RuleCIDR      RuleKind = "cidr"
	RuleDomain    RuleKind = "domain"
	RuleURLPrefix RuleKind = "url_prefix"
	RulePort      RuleKind = "port"
	RuleTool      RuleKind = "tool"
)

// Rule is one deterministic scope rule matching the control-plane schema.
type Rule struct {
	ID      string     `json:"id"`
	Effect  RuleEffect `json:"effect"`
	Pattern string     `json:"pattern"`
	Kind    RuleKind   `json:"kind"`
	Note    string     `json:"note"`
}

// Policy configures the fail-closed ScopeGate for a mission.
type Policy struct {
	Mode                    PolicyMode
	FailClosed              bool
	AllowedTools            []string
	RequireApprovalTools    []string
	AllowedPorts            []int
	Rules                   []Rule
	MaxConcurrencyPerTarget int
	RespectRetryAfter429    bool
	CircuitBreakerThreshold int
	CircuitBreakerCooldown  time.Duration
}

// DefaultCoreTools returns the standard v0.2 sandbox tool set.
func DefaultCoreTools() []string {
	return []string{
		"http_request",
		"exec_cmd",
		"file_read",
		"file_write",
		"read_artifact",
		"record_fact",
		"record_hypothesis",
		"submit_finding",
		"task_result_submit",
	}
}

// CheckRequest is an authorization request evaluated by Gate.
type CheckRequest struct {
	ToolName string
	Target   string
	URL      string
	Host     string
	Port     int
	Method   string
	Command  string
	Args     []string
	Shell    bool
	WorkerID string
}

// Decision is the deterministic audit outcome of a ScopeGate evaluation.
type Decision struct {
	Allowed          bool          `json:"allowed"`
	RequiresApproval bool          `json:"requires_approval"`
	Risk             string        `json:"risk,omitempty"`
	MatchedRule      string        `json:"matched_rule"`
	Reason           string        `json:"reason"`
	Target           string        `json:"target"`
	TargetKey        string        `json:"target_key,omitempty"`
	RetryAfter       time.Duration `json:"retry_after,omitempty"`
}

// AuditFunc persists every scope decision, backoff, and circuit-breaker event.
type AuditFunc func(ctx context.Context, eventType string, payload any) error

type targetHealth struct {
	consecutiveErrors int
	backoffUntil      time.Time
	openUntil         time.Time
	lastStatus        int
	sem               chan struct{}
}

// Gate enforces fail-closed target/tool whitelists, approval gates, per-target
// concurrency limits, and 429/503 Retry-After circuit breaking.
type Gate struct {
	mu     sync.Mutex
	policy Policy
	audit  AuditFunc
	now    func() time.Time
	health map[string]*targetHealth
}

// NewGate constructs a Gate with normalized fail-closed defaults.
func NewGate(policy Policy, audit AuditFunc) *Gate {
	p := policy
	p.FailClosed = true
	if p.Mode == "" {
		p.Mode = ModeStrict
	}
	if p.MaxConcurrencyPerTarget <= 0 {
		p.MaxConcurrencyPerTarget = 2
	}
	if p.CircuitBreakerThreshold <= 0 {
		p.CircuitBreakerThreshold = 3
	}
	if p.CircuitBreakerCooldown <= 0 {
		p.CircuitBreakerCooldown = 30 * time.Second
	}
	p.AllowedTools = append([]string(nil), p.AllowedTools...)
	p.RequireApprovalTools = append([]string(nil), p.RequireApprovalTools...)
	p.AllowedPorts = append([]int(nil), p.AllowedPorts...)
	p.Rules = append([]Rule(nil), p.Rules...)
	return &Gate{
		policy: p,
		audit:  audit,
		now:    time.Now,
		health: make(map[string]*targetHealth),
	}
}

// Policy returns a copy of the active policy.
func (g *Gate) Policy() Policy {
	g.mu.Lock()
	defer g.mu.Unlock()
	p := g.policy
	p.AllowedTools = append([]string(nil), p.AllowedTools...)
	p.RequireApprovalTools = append([]string(nil), p.RequireApprovalTools...)
	p.AllowedPorts = append([]int(nil), p.AllowedPorts...)
	p.Rules = append([]Rule(nil), p.Rules...)
	return p
}

// AddRule validates and inserts (or replaces by ID) a rule on the live Gate.
func (g *Gate) AddRule(rule Rule) error {
	if rule.Effect != EffectAllow && rule.Effect != EffectDeny {
		return fmt.Errorf("scope: invalid rule effect %q", rule.Effect)
	}
	switch rule.Kind {
	case RuleCIDR, RuleDomain, RuleURLPrefix, RulePort, RuleTool:
	default:
		return fmt.Errorf("scope: invalid rule kind %q", rule.Kind)
	}
	if strings.TrimSpace(rule.Pattern) == "" {
		return fmt.Errorf("scope: rule pattern is required")
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	for i := range g.policy.Rules {
		if rule.ID != "" && g.policy.Rules[i].ID == rule.ID {
			g.policy.Rules[i] = rule
			return nil
		}
	}
	g.policy.Rules = append(g.policy.Rules, rule)
	return nil
}

// RemoveRule deletes a rule by ID from the live Gate.
func (g *Gate) RemoveRule(ruleID string) bool {
	if strings.TrimSpace(ruleID) == "" {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	for i, r := range g.policy.Rules {
		if r.ID == ruleID {
			g.policy.Rules = append(g.policy.Rules[:i], g.policy.Rules[i+1:]...)
			return true
		}
	}
	return false
}

// BuildPolicyFromTarget builds a fail-closed policy permitting the specified target
// (URL prefix, CIDR, IP, or domain/host:port) and core sandbox tools.
func BuildPolicyFromTarget(target string, mode PolicyMode, maxConcurrency int, requireApprovalTools []string) Policy {
	if mode == "" {
		mode = ModeStrict
	}
	if maxConcurrency <= 0 {
		maxConcurrency = 2
	}
	trimmed := strings.TrimSpace(target)
	rules := make([]Rule, 0, 2)
	if trimmed != "" {
		switch {
		case strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://"):
			rules = append(rules, Rule{
				ID:      "roe-target-1",
				Effect:  EffectAllow,
				Kind:    RuleURLPrefix,
				Pattern: strings.TrimRight(trimmed, "/"),
				Note:    "authorized mission target url prefix",
			})
		case isCIDR(trimmed):
			rules = append(rules, Rule{
				ID:      "roe-target-1",
				Effect:  EffectAllow,
				Kind:    RuleCIDR,
				Pattern: trimmed,
				Note:    "authorized mission target cidr",
			})
		case isIP(trimmed):
			addr, _ := netip.ParseAddr(trimmed)
			bits := 32
			if addr.Is6() {
				bits = 128
			}
			rules = append(rules, Rule{
				ID:      "roe-target-1",
				Effect:  EffectAllow,
				Kind:    RuleCIDR,
				Pattern: fmt.Sprintf("%s/%d", addr.String(), bits),
				Note:    "authorized mission target ip",
			})
		default:
			rules = append(rules, Rule{
				ID:      "roe-target-1",
				Effect:  EffectAllow,
				Kind:    RuleDomain,
				Pattern: trimmed,
				Note:    "authorized mission target domain",
			})
		}
	}
	return Policy{
		Mode:                    mode,
		FailClosed:              true,
		AllowedTools:            DefaultCoreTools(),
		RequireApprovalTools:    append([]string(nil), requireApprovalTools...),
		Rules:                   rules,
		MaxConcurrencyPerTarget: maxConcurrency,
		RespectRetryAfter429:    true,
		CircuitBreakerThreshold: 3,
		CircuitBreakerCooldown:  30 * time.Second,
	}
}

// Evaluate checks tool allowlist, network scope rules, target health breaker,
// and human approval requirements. Every decision emits an audit event.
func (g *Gate) Evaluate(ctx context.Context, req CheckRequest) Decision {
	decision := g.evaluateInternal(req)
	g.emitAudit(ctx, "scope.decision", map[string]any{
		"tool_name":         req.ToolName,
		"worker_id":         req.WorkerID,
		"method":            req.Method,
		"target":            decision.Target,
		"target_key":        decision.TargetKey,
		"allowed":           decision.Allowed,
		"requires_approval": decision.RequiresApproval,
		"risk":              decision.Risk,
		"matched_rule":      decision.MatchedRule,
		"reason":            decision.Reason,
		"retry_after_ms":    decision.RetryAfter.Milliseconds(),
	})
	return decision
}

func (g *Gate) evaluateInternal(req CheckRequest) Decision {
	tool := strings.TrimSpace(req.ToolName)
	targetDisplay := firstNonEmpty(req.URL, req.Target, req.Host)
	if tool == "" {
		return Decision{
			Allowed:     false,
			MatchedRule: "default_deny",
			Reason:      "tool name is required",
			Target:      targetDisplay,
		}
	}

	g.mu.Lock()
	policy := g.policy
	g.mu.Unlock()

	// 1. Explicit tool deny rules win over everything.
	for _, r := range policy.Rules {
		if r.Kind == RuleTool && r.Effect == EffectDeny && matchTool(r.Pattern, tool) {
			return Decision{
				Allowed:     false,
				MatchedRule: ruleLabel(r),
				Reason:      "tool explicitly denied by scope policy",
				Target:      targetDisplay,
			}
		}
	}

	// 2. Tool must be explicitly allowed (whitelist).
	toolAllowed := false
	matchedToolRule := ""
	for _, allowed := range policy.AllowedTools {
		if matchTool(allowed, tool) {
			toolAllowed = true
			matchedToolRule = "tool:" + tool
			break
		}
	}
	if !toolAllowed {
		for _, r := range policy.Rules {
			if r.Kind == RuleTool && r.Effect == EffectAllow && matchTool(r.Pattern, tool) {
				toolAllowed = true
				matchedToolRule = ruleLabel(r)
				break
			}
		}
	}
	if !toolAllowed {
		return Decision{
			Allowed:     false,
			MatchedRule: "default_deny",
			Reason:      fmt.Sprintf("tool %q is not in allowlist", tool),
			Target:      targetDisplay,
		}
	}

	// 3. Network target enforcement (mandatory for http_request or when a network target is supplied).
	isNetwork := tool == "http_request" || req.URL != "" || req.Host != ""
	matchedRule := matchedToolRule
	targetKey := ""
	if isNetwork {
		parsed, err := parseTarget(req.URL, firstNonEmpty(req.Host, req.Target), req.Port)
		if err != nil {
			return Decision{
				Allowed:     false,
				MatchedRule: "default_deny",
				Reason:      fmt.Sprintf("invalid network target: %v", err),
				Target:      targetDisplay,
			}
		}
		targetDisplay = parsed.display
		targetKey = parsed.key

		// 3a. Deny rules take precedence over allow rules.
		for _, r := range policy.Rules {
			if r.Effect != EffectDeny || r.Kind == RuleTool {
				continue
			}
			if matchNetworkRule(r, parsed) {
				return Decision{
					Allowed:     false,
					MatchedRule: ruleLabel(r),
					Reason:      "target explicitly denied by scope policy",
					Target:      targetDisplay,
					TargetKey:   targetKey,
				}
			}
		}

		// 3b. AllowedPorts restriction if configured.
		if len(policy.AllowedPorts) > 0 && parsed.port > 0 {
			portOK := false
			for _, p := range policy.AllowedPorts {
				if p == parsed.port {
					portOK = true
					break
				}
			}
			if !portOK {
				return Decision{
					Allowed:     false,
					MatchedRule: "allowed_ports",
					Reason:      fmt.Sprintf("port %d is not in allowed_ports", parsed.port),
					Target:      targetDisplay,
					TargetKey:   targetKey,
				}
			}
		}

		// 3c. Require at least one matching allow rule (fail-closed).
		allowMatch := ""
		for _, r := range policy.Rules {
			if r.Effect != EffectAllow || r.Kind == RuleTool {
				continue
			}
			if matchNetworkRule(r, parsed) {
				allowMatch = ruleLabel(r)
				break
			}
		}
		if allowMatch == "" {
			return Decision{
				Allowed:     false,
				MatchedRule: "default_deny",
				Reason:      "target does not match any allow rule (fail-closed)",
				Target:      targetDisplay,
				TargetKey:   targetKey,
			}
		}
		matchedRule = allowMatch

		// 3d. Check 429/503 backoff and circuit breaker health.
		if ok, retryAfter, reason := g.CheckTargetHealth(targetKey); !ok {
			return Decision{
				Allowed:     false,
				MatchedRule: "circuit_breaker",
				Reason:      reason,
				Target:      targetDisplay,
				TargetKey:   targetKey,
				RetryAfter:  retryAfter,
			}
		}
	}

	// 3.5. Command-level URL/IP extraction audit for exec_cmd.
	if tool == "exec_cmd" {
		rawCmd := strings.TrimSpace(req.Command + " " + strings.Join(req.Args, " "))
		if denied := g.auditExecCmdTargets(policy, rawCmd); denied != nil {
			return *denied
		}
	}

	// 4. Dangerous action human approval gate.
	for _, approvalTool := range policy.RequireApprovalTools {
		if matchTool(approvalTool, tool) {
			risk := "HIGH"
			if tool == "file_write" {
				risk = "MEDIUM"
			}
			return Decision{
				Allowed:          true,
				RequiresApproval: true,
				Risk:             risk,
				MatchedRule:      matchedRule,
				Reason:           fmt.Sprintf("tool %q requires human approval", tool),
				Target:           targetDisplay,
				TargetKey:        targetKey,
			}
		}
	}

	return Decision{
		Allowed:     true,
		MatchedRule: matchedRule,
		Reason:      "allowed by scope policy",
		Target:      targetDisplay,
		TargetKey:   targetKey,
	}
}

// CheckTargetHealth reports whether a target is currently allowed to receive requests
// or is blocked by an active 429/503 backoff or open circuit breaker.
func (g *Gate) CheckTargetHealth(targetKey string) (bool, time.Duration, string) {
	if targetKey == "" {
		return true, 0, ""
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	state := g.health[targetKey]
	if state == nil {
		return true, 0, ""
	}
	now := g.now()
	if state.openUntil.After(now) {
		return false, state.openUntil.Sub(now), "target circuit breaker open"
	}
	if state.backoffUntil.After(now) {
		return false, state.backoffUntil.Sub(now), "target backoff active"
	}
	return true, 0, ""
}

// AcquireTarget enforces target-level concurrency limits and fails closed if the
// target circuit breaker or backoff is active.
func (g *Gate) AcquireTarget(ctx context.Context, targetKey string) (func(), error) {
	if targetKey == "" {
		return func() {}, nil
	}
	if ok, retryAfter, reason := g.CheckTargetHealth(targetKey); !ok {
		return nil, fmt.Errorf("scope: %s (retry after %s)", reason, retryAfter.Round(time.Millisecond))
	}
	g.mu.Lock()
	state := g.getOrCreateHealthLocked(targetKey)
	sem := state.sem
	g.mu.Unlock()

	select {
	case sem <- struct{}{}:
		var once sync.Once
		return func() {
			once.Do(func() { <-sem })
		}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// RecordHTTPStatus updates target backoff and circuit breaker state from observed HTTP statuses.
func (g *Gate) RecordHTTPStatus(ctx context.Context, targetKey string, statusCode int, retryAfter time.Duration) {
	if targetKey == "" {
		return
	}
	now := g.now()
	var auditEvent string
	var auditPayload map[string]any

	g.mu.Lock()
	state := g.getOrCreateHealthLocked(targetKey)
	state.lastStatus = statusCode
	if statusCode == 429 || statusCode == 503 {
		state.consecutiveErrors++
		backoff := retryAfter
		if !g.policy.RespectRetryAfter429 || backoff < 0 {
			backoff = 0
		}
		if backoff > 0 {
			until := now.Add(backoff)
			if until.After(state.backoffUntil) {
				state.backoffUntil = until
			}
			auditEvent = "scope.backoff"
			auditPayload = map[string]any{
				"target_key":         targetKey,
				"status_code":        statusCode,
				"consecutive_errors": state.consecutiveErrors,
				"retry_after_ms":     backoff.Milliseconds(),
				"backoff_until":      state.backoffUntil.UTC().Format(time.RFC3339Nano),
			}
		}
		if state.consecutiveErrors >= g.policy.CircuitBreakerThreshold {
			cooldown := g.policy.CircuitBreakerCooldown
			if backoff > cooldown {
				cooldown = backoff
			}
			state.openUntil = now.Add(cooldown)
			auditEvent = "scope.circuit_tripped"
			auditPayload = map[string]any{
				"target_key":         targetKey,
				"status_code":        statusCode,
				"consecutive_errors": state.consecutiveErrors,
				"open_until":         state.openUntil.UTC().Format(time.RFC3339Nano),
			}
		}
	} else {
		state.consecutiveErrors = 0
		if !state.backoffUntil.After(now) {
			state.backoffUntil = time.Time{}
		}
		if !state.openUntil.After(now) {
			state.openUntil = time.Time{}
		}
	}
	g.mu.Unlock()

	if auditEvent != "" {
		g.emitAudit(ctx, auditEvent, auditPayload)
	}
}

func (g *Gate) getOrCreateHealthLocked(targetKey string) *targetHealth {
	state := g.health[targetKey]
	if state == nil {
		state = &targetHealth{
			sem: make(chan struct{}, g.policy.MaxConcurrencyPerTarget),
		}
		g.health[targetKey] = state
	}
	return state
}

func (g *Gate) emitAudit(ctx context.Context, eventType string, payload any) {
	if g.audit == nil {
		return
	}
	_ = g.audit(ctx, eventType, payload)
}

type parsedTarget struct {
	rawURL  *url.URL
	host    string
	port    int
	addr    netip.Addr
	hasAddr bool
	display string
	key     string
}

func parseTarget(rawURL, host string, explicitPort int) (parsedTarget, error) {
	if rawURL != "" {
		u, err := url.Parse(rawURL)
		if err != nil {
			return parsedTarget{}, err
		}
		if u.Scheme != "http" && u.Scheme != "https" {
			return parsedTarget{}, fmt.Errorf("unsupported scheme %q", u.Scheme)
		}
		if u.Hostname() == "" {
			return parsedTarget{}, fmt.Errorf("missing host in url")
		}
		h := strings.ToLower(u.Hostname())
		port := explicitPort
		if p := u.Port(); p != "" {
			parsedPort, err := strconv.Atoi(p)
			if err != nil || parsedPort <= 0 || parsedPort > 65535 {
				return parsedTarget{}, fmt.Errorf("invalid port %q", p)
			}
			port = parsedPort
		} else if port == 0 {
			if u.Scheme == "https" {
				port = 443
			} else {
				port = 80
			}
		}
		t := parsedTarget{
			rawURL:  u,
			host:    h,
			port:    port,
			display: rawURL,
			key:     net.JoinHostPort(h, strconv.Itoa(port)),
		}
		if addr, err := netip.ParseAddr(h); err == nil {
			t.addr = addr.Unmap()
			t.hasAddr = true
		}
		return t, nil
	}
	if host == "" {
		return parsedTarget{}, fmt.Errorf("target host or url is required")
	}
	h := host
	port := explicitPort
	if splitHost, splitPort, err := net.SplitHostPort(host); err == nil {
		h = splitHost
		p, err := strconv.Atoi(splitPort)
		if err != nil || p <= 0 || p > 65535 {
			return parsedTarget{}, fmt.Errorf("invalid port %q", splitPort)
		}
		port = p
	}
	h = strings.ToLower(strings.Trim(h, "[]"))
	key := h
	if port > 0 {
		key = net.JoinHostPort(h, strconv.Itoa(port))
	}
	t := parsedTarget{
		host:    h,
		port:    port,
		display: key,
		key:     key,
	}
	if addr, err := netip.ParseAddr(h); err == nil {
		t.addr = addr.Unmap()
		t.hasAddr = true
	}
	return t, nil
}

var (
	execURLRe  = regexp.MustCompile(`https?://[^\s'"<>|;&()]+`)
	execIPv4Re = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b`)
)

func (g *Gate) auditExecCmdTargets(policy Policy, rawCmd string) *Decision {
	if rawCmd == "" {
		return nil
	}
	seen := make(map[string]struct{})
	checkOne := func(raw string, isURL bool) *Decision {
		raw = strings.TrimRight(raw, ".,;'\")")
		if raw == "" {
			return nil
		}
		if _, dup := seen[raw]; dup {
			return nil
		}
		seen[raw] = struct{}{}
		var parsed parsedTarget
		var err error
		if isURL {
			parsed, err = parseTarget(raw, "", 0)
		} else {
			parsed, err = parseTarget("", raw, 0)
			if err == nil && parsed.hasAddr {
				s := parsed.addr.String()
				if s == "0.0.0.0" || s == "255.255.255.255" {
					return nil
				}
			}
		}
		if err != nil {
			return nil
		}
		for _, r := range policy.Rules {
			if r.Effect != EffectDeny || r.Kind == RuleTool {
				continue
			}
			if matchNetworkRule(r, parsed) {
				return &Decision{
					Allowed:     false,
					MatchedRule: ruleLabel(r),
					Reason:      fmt.Sprintf("exec_cmd references denied target %s", parsed.display),
					Target:      parsed.display,
					TargetKey:   parsed.key,
				}
			}
		}
		// Match explicit allow rules; for bare IPv4 in exec_cmd also permit if an allow url_prefix shares that host/IP.
		for _, r := range policy.Rules {
			if r.Effect != EffectAllow || r.Kind == RuleTool {
				continue
			}
			if matchNetworkRule(r, parsed) {
				return nil
			}
			if !isURL && r.Kind == RuleURLPrefix {
				if pu, puErr := url.Parse(strings.TrimRight(r.Pattern, "/")); puErr == nil {
					if strings.EqualFold(pu.Hostname(), parsed.host) {
						return nil
					}
				}
			}
		}
		return &Decision{
			Allowed:     false,
			MatchedRule: "exec_cmd_scope_violation",
			Reason:      fmt.Sprintf("exec_cmd references out-of-scope target %s (fail-closed)", parsed.display),
			Target:      parsed.display,
			TargetKey:   parsed.key,
		}
	}

	urlSpans := execURLRe.FindAllStringIndex(rawCmd, -1)
	for _, span := range urlSpans {
		if d := checkOne(rawCmd[span[0]:span[1]], true); d != nil {
			return d
		}
	}
	// Strip URLs before scanning bare IPv4 so URL hosts aren't double-checked as bare IPs.
	stripped := execURLRe.ReplaceAllString(rawCmd, " ")
	for _, ip := range execIPv4Re.FindAllString(stripped, -1) {
		if d := checkOne(ip, false); d != nil {
			return d
		}
	}
	return nil
}

func matchNetworkRule(r Rule, t parsedTarget) bool {
	pattern := strings.TrimSpace(r.Pattern)
	if pattern == "" {
		return false
	}
	switch r.Kind {
	case RulePort:
		if t.port <= 0 {
			return false
		}
		return matchPortPattern(pattern, t.port)
	case RuleCIDR:
		if !t.hasAddr {
			return false
		}
		prefix, err := netip.ParsePrefix(pattern)
		if err != nil {
			addr, addrErr := netip.ParseAddr(pattern)
			if addrErr != nil {
				return false
			}
			return t.addr == addr.Unmap()
		}
		return prefix.Contains(t.addr)
	case RuleDomain:
		return matchDomainPattern(pattern, t.host, t.port)
	case RuleURLPrefix:
		if t.rawURL == nil {
			return false
		}
		return matchURLPrefix(pattern, t.rawURL, t.port)
	default:
		return false
	}
}

func matchTool(pattern, tool string) bool {
	p := strings.TrimSpace(pattern)
	if p == "*" {
		return true
	}
	return strings.EqualFold(p, tool)
}

func matchPortPattern(pattern string, port int) bool {
	if strings.Contains(pattern, "-") {
		parts := strings.SplitN(pattern, "-", 2)
		low, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
		high, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
		if err1 != nil || err2 != nil {
			return false
		}
		return port >= low && port <= high
	}
	want, err := strconv.Atoi(pattern)
	if err != nil {
		return false
	}
	return port == want
}

func matchDomainPattern(pattern, host string, port int) bool {
	p := strings.ToLower(strings.TrimSpace(pattern))
	wantPort := 0
	if splitHost, splitPort, err := net.SplitHostPort(p); err == nil {
		p = splitHost
		parsedPort, err := strconv.Atoi(splitPort)
		if err != nil {
			return false
		}
		wantPort = parsedPort
	}
	p = strings.Trim(p, "[]")
	if wantPort > 0 && port != wantPort {
		return false
	}
	if strings.HasPrefix(p, "*.") {
		suffix := p[1:] // ".example.com"
		return strings.HasSuffix(host, suffix) && len(host) > len(suffix)
	}
	return host == p
}

func matchURLPrefix(pattern string, target *url.URL, targetPort int) bool {
	pu, err := url.Parse(strings.TrimRight(pattern, "/"))
	if err != nil || pu.Scheme == "" || pu.Hostname() == "" {
		return false
	}
	if !strings.EqualFold(pu.Scheme, target.Scheme) {
		return false
	}
	if !strings.EqualFold(pu.Hostname(), target.Hostname()) {
		return false
	}
	prefixPort := defaultSchemePort(pu.Scheme)
	if p := pu.Port(); p != "" {
		parsedPort, err := strconv.Atoi(p)
		if err != nil {
			return false
		}
		prefixPort = parsedPort
	}
	if prefixPort != targetPort {
		return false
	}
	prefixPath := strings.TrimRight(pu.Path, "/")
	if prefixPath == "" {
		return true
	}
	targetPath := target.Path
	if targetPath == "" {
		targetPath = "/"
	}
	return targetPath == prefixPath || strings.HasPrefix(targetPath, prefixPath+"/")
}

func defaultSchemePort(scheme string) int {
	if strings.EqualFold(scheme, "https") {
		return 443
	}
	return 80
}

func ruleLabel(r Rule) string {
	if r.ID != "" {
		return r.ID
	}
	return fmt.Sprintf("%s:%s", r.Kind, r.Pattern)
}

func isCIDR(s string) bool {
	_, err := netip.ParsePrefix(s)
	return err == nil
}

func isIP(s string) bool {
	_, err := netip.ParseAddr(s)
	return err == nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
