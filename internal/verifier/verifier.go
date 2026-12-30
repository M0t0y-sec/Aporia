package verifier

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"aporia/internal/executor"
	"aporia/internal/scope"
	"aporia/internal/storage"
)

const maxVerifyBodyBytes = 4 * 1024 * 1024

// RefuterCheck records one deterministic verification gate decision.
type RefuterCheck struct {
	Criterion string `json:"criterion"`
	Passed    bool   `json:"passed"`
	Detail    string `json:"detail"`
}

// VerifyOptions controls how deeply the verification pipeline executes.
type VerifyOptions struct {
	AllowL3 bool
}

// Verifier implements deterministic L1 (provenance), L2 (verbatim SHA-256 receipt),
// and L3 (isolated non-destructive PoC retest) gates.
type Verifier struct {
	Store         *storage.Store
	HTTPClient    *http.Client
	CommandRunner executor.CommandRunner
}

// Result reports the updated finding, gate checks, and any new retest artifacts to attach.
type Result struct {
	Finding   storage.Finding
	Checks    []RefuterCheck
	Artifacts []storage.ArtifactRef
}

var statusPattern = regexp.MustCompile(`(?i)\bstatus\s*=\s*(\d{3})\b`)
var urlPattern = regexp.MustCompile(`https?://[^\s'"<>]+`)

// Verify runs L1 -> L2 (and optionally L3) deterministically against the finding.
func (v *Verifier) Verify(ctx context.Context, finding storage.Finding, gate *scope.Gate, opts VerifyOptions) (Result, error) {
	if v.Store == nil {
		return Result{}, errors.New("verifier: store is required")
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	updated := finding
	if updated.Receipts == nil {
		updated.Receipts = []storage.EvidenceReceipt{}
	}
	if updated.EvidenceRefs == nil {
		updated.EvidenceRefs = []string{}
	}
	checks := make([]RefuterCheck, 0, 4)
	newArtifacts := make([]storage.ArtifactRef, 0, 2)

	// Collect unique 64-hex hashes from evidence_refs and receipts.
	hashes := collectEvidenceHashes(updated)

	// --- L1: Provenance Gate ---
	provenanceOK := false
	for _, h := range hashes {
		ok, err := v.Store.HasArtifactReference(ctx, h)
		if err != nil {
			return Result{}, err
		}
		if ok {
			provenanceOK = true
			break
		}
	}
	if !provenanceOK {
		checks = append(checks, RefuterCheck{
			Criterion: "L1_provenance",
			Passed:    false,
			Detail:    "no tool/traffic-referenced artifact hash found; remains model-only L0 proposed",
		})
		updated.Provenance = "model"
		updated.VerificationLevel = 0
		updated.State = "proposed"
		updated.RetestStatus = "pending"
		updated.RefuterStatus = "pending"
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}
	checks = append(checks, RefuterCheck{
		Criterion: "L1_provenance",
		Passed:    true,
		Detail:    fmt.Sprintf("verified tool/traffic provenance across %d artifact ref(s)", len(hashes)),
	})
	updated.Provenance = "tool_verified"
	if updated.VerificationLevel < 1 {
		updated.VerificationLevel = 1
	}

	// --- L2: Verbatim Receipt & SHA-256 Integrity Gate ---
	l2OK := true
	l2Details := make([]string, 0, len(hashes))
	loadedContents := make(map[string]string, len(hashes))
	for _, h := range hashes {
		info, err := v.Store.Artifacts().Verify(ctx, h)
		if err != nil {
			l2OK = false
			l2Details = append(l2Details, fmt.Sprintf("%s integrity failed: %v", h[:12], err))
			continue
		}
		slice, err := v.Store.ReadArtifactRange(ctx, h, 0, storage.MaxArtifactReadLimit)
		if err != nil {
			l2OK = false
			l2Details = append(l2Details, fmt.Sprintf("%s read failed: %v", h[:12], err))
			continue
		}
		loadedContents[h] = slice.Content
		if info.ByteSize == 0 {
			l2OK = false
			l2Details = append(l2Details, fmt.Sprintf("%s is empty", h[:12]))
		}
	}

	// Verify explicit verbatim quotes on receipts if present.
	if l2OK {
		for i := range updated.Receipts {
			rcpt := &updated.Receipts[i]
			h := rcpt.ArtifactRef.ArtifactHash
			content, ok := loadedContents[h]
			if !ok {
				l2OK = false
				l2Details = append(l2Details, fmt.Sprintf("receipt %s references unverified artifact", rcpt.ReceiptID))
				continue
			}
			if q := strings.TrimSpace(rcpt.QuoteOffset.Quote); q != "" {
				if !strings.Contains(content, q) {
					l2OK = false
					l2Details = append(l2Details, fmt.Sprintf("receipt %s quote not found verbatim in artifact %s", rcpt.ReceiptID, h[:12]))
					continue
				}
			}
			rcpt.SHA256Verified = true
		}
	}

	if !l2OK {
		checks = append(checks, RefuterCheck{
			Criterion: "L2_verbatim_receipt",
			Passed:    false,
			Detail:    strings.Join(l2Details, "; "),
		})
		updated.VerificationLevel = 1
		updated.State = "proposed"
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}
	checks = append(checks, RefuterCheck{
		Criterion: "L2_verbatim_receipt",
		Passed:    true,
		Detail:    fmt.Sprintf("SHA-256 and verbatim receipts verified for %d artifact(s)", len(loadedContents)),
	})
	if updated.VerificationLevel < 2 {
		updated.VerificationLevel = 2
	}
	if updated.State == "" || updated.State == "proposed" || updated.State == "hypothesis" {
		updated.State = "observed"
	}

	if !opts.AllowL3 {
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}

	// --- L3: Isolated Non-Destructive PoC Retest Gate ---
	spec := updated.ReproductionSpec
	cleanupMissing := spec.Cleanup == nil || strings.TrimSpace(*spec.Cleanup) == ""
	if spec.Mode == "stateful_mutating" || spec.Mode == "manual" || (spec.Mode == "idempotent" && cleanupMissing) {
		reason := fmt.Sprintf("reproduction_spec.mode=%s requires human review", spec.Mode)
		if spec.Mode == "idempotent" && cleanupMissing {
			reason = "idempotent reproduction_spec lacks cleanup command; forced needs_human"
		}
		checks = append(checks, RefuterCheck{
			Criterion: "L3_isolated_retest",
			Passed:    false,
			Detail:    reason,
		})
		updated.RetestStatus = "needs_human"
		updated.RefuterStatus = "pending"
		if updated.State != "refuted" {
			updated.State = "observed"
		}
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}
	if strings.TrimSpace(spec.Command) == "" {
		checks = append(checks, RefuterCheck{
			Criterion: "L3_isolated_retest",
			Passed:    false,
			Detail:    "reproduction_spec.command is empty; forced needs_human",
		})
		updated.RetestStatus = "needs_human"
		updated.State = "observed"
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}

	if method, targetURL, ok := parseHTTPPoC(spec.Command); ok {
		if spec.Mode == "read_only" && method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions {
			checks = append(checks, RefuterCheck{
				Criterion: "L3_isolated_retest",
				Passed:    false,
				Detail:    fmt.Sprintf("non-read-only method %s rejected in read_only retest; forced needs_human", method),
			})
			updated.RetestStatus = "needs_human"
			updated.State = "observed"
			updated.RefuterChecks = toAnySlice(checks)
			updated.UpdatedAt = now
			return Result{Finding: updated, Checks: checks}, nil
		}
		if gate == nil {
			checks = append(checks, RefuterCheck{
				Criterion: "L3_isolated_retest",
				Passed:    false,
				Detail:    "no scope gate available for L3 retest (fail-closed)",
			})
			updated.RetestStatus = "failed"
			updated.RefuterChecks = toAnySlice(checks)
			updated.UpdatedAt = now
			return Result{Finding: updated, Checks: checks}, nil
		}
		dec := gate.Evaluate(ctx, scope.CheckRequest{ToolName: "http_request", Method: method, URL: targetURL, WorkerID: "verifier"})
		if !dec.Allowed {
			checks = append(checks, RefuterCheck{
				Criterion: "L3_isolated_retest",
				Passed:    false,
				Detail:    fmt.Sprintf("scope denied retest (%s): %s", dec.MatchedRule, dec.Reason),
			})
			updated.RetestStatus = "failed"
			updated.State = "observed"
			updated.RefuterChecks = toAnySlice(checks)
			updated.UpdatedAt = now
			return Result{Finding: updated, Checks: checks}, nil
		}
		if dec.RequiresApproval {
			checks = append(checks, RefuterCheck{
				Criterion: "L3_isolated_retest",
				Passed:    false,
				Detail:    "scope policy requires human approval for retest; forced needs_human",
			})
			updated.RetestStatus = "needs_human"
			updated.State = "observed"
			updated.RefuterChecks = toAnySlice(checks)
			updated.UpdatedAt = now
			return Result{Finding: updated, Checks: checks}, nil
		}

		client := v.HTTPClient
		if client == nil {
			client = &http.Client{Timeout: 15 * time.Second}
		}
		clientCopy := *client
		clientCopy.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			rd := gate.Evaluate(req.Context(), scope.CheckRequest{ToolName: "http_request", Method: req.Method, URL: req.URL.String(), WorkerID: "verifier"})
			if !rd.Allowed {
				return fmt.Errorf("retest redirect out of scope: %s", rd.MatchedRule)
			}
			return nil
		}
		timeout := time.Duration(spec.TimeoutMS) * time.Millisecond
		if timeout <= 0 || timeout > 60*time.Second {
			timeout = 15 * time.Second
		}
		retestCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		req, err := http.NewRequestWithContext(retestCtx, method, targetURL, nil)
		if err != nil {
			checks = append(checks, RefuterCheck{Criterion: "L3_isolated_retest", Passed: false, Detail: err.Error()})
			updated.RetestStatus = "failed"
			updated.RefuterChecks = toAnySlice(checks)
			updated.UpdatedAt = now
			return Result{Finding: updated, Checks: checks}, nil
		}
		resp, err := clientCopy.Do(req)
		if err != nil {
			checks = append(checks, RefuterCheck{Criterion: "L3_isolated_retest", Passed: false, Detail: err.Error()})
			updated.RetestStatus = "failed"
			updated.RefuterChecks = toAnySlice(checks)
			updated.UpdatedAt = now
			return Result{Finding: updated, Checks: checks}, nil
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, maxVerifyBodyBytes))
		pair := fmt.Sprintf("HTTP/1.1 %s\r\n\r\n%s", resp.Status, string(body))
		art, putErr := v.Store.PutArtifact(ctx, bytes.NewReader([]byte(pair)))
		if putErr != nil {
			return Result{}, putErr
		}
		ref := storage.ArtifactRef{
			ArtifactHash:   art.ArtifactHash,
			ByteSize:       art.ByteSize,
			Preview:        clipUTF8(pair, 1024),
			MediaType:      resp.Header.Get("Content-Type"),
			RedactionState: "redacted",
		}
		newArtifacts = append(newArtifacts, ref)
		passed, detail := evaluateSuccessCriteria(spec.SuccessCriteria, resp.StatusCode, string(body))
		checks = append(checks, RefuterCheck{
			Criterion: "L3_isolated_retest",
			Passed:    passed,
			Detail:    detail,
		})
		if passed {
			updated.VerificationLevel = 3
			updated.RetestStatus = "passed"
			updated.RefuterStatus = "supported"
			updated.State = "verified"
			updated.EvidenceRefs = appendUnique(updated.EvidenceRefs, ref.ArtifactHash)
			updated.Receipts = append(updated.Receipts, storage.EvidenceReceipt{
				ReceiptID:      "rcpt-l3-" + shortHex(),
				Kind:           "http_pair",
				ArtifactRef:    ref,
				Title:          "L3 isolated retest receipt",
				ResponseRaw:    clipUTF8(pair, 4096),
				SHA256Verified: true,
				CapturedAt:     now,
			})
		} else {
			updated.RetestStatus = "failed"
			updated.RefuterStatus = "refuted"
			updated.State = "observed"
		}
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks, Artifacts: newArtifacts}, nil
	}

	// Non-HTTP command retest requires isolated CommandRunner + ScopeGate approval.
	if v.CommandRunner == nil || gate == nil {
		checks = append(checks, RefuterCheck{
			Criterion: "L3_isolated_retest",
			Passed:    false,
			Detail:    "isolated command runner unavailable for CLI PoC retest; forced needs_human",
		})
		updated.RetestStatus = "needs_human"
		updated.State = "observed"
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}
	dec := gate.Evaluate(ctx, scope.CheckRequest{ToolName: "exec_cmd", Command: spec.Command, WorkerID: "verifier"})
	if !dec.Allowed || dec.RequiresApproval {
		checks = append(checks, RefuterCheck{
			Criterion: "L3_isolated_retest",
			Passed:    false,
			Detail:    "CLI PoC retest blocked or requires approval; forced needs_human",
		})
		updated.RetestStatus = "needs_human"
		updated.State = "observed"
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}
	parts := strings.Fields(spec.Command)
	out, err := v.CommandRunner.Run(ctx, executor.CommandSpec{
		Command: parts[0],
		Args:    parts[1:],
		Timeout: 15 * time.Second,
	})
	if err != nil && out.ExitCode == 0 {
		checks = append(checks, RefuterCheck{Criterion: "L3_isolated_retest", Passed: false, Detail: err.Error()})
		updated.RetestStatus = "failed"
		updated.RefuterChecks = toAnySlice(checks)
		updated.UpdatedAt = now
		return Result{Finding: updated, Checks: checks}, nil
	}
	combined := string(out.Stdout) + "\n" + string(out.Stderr)
	art, putErr := v.Store.PutArtifact(ctx, bytes.NewReader([]byte(combined)))
	if putErr != nil {
		return Result{}, putErr
	}
	ref := storage.ArtifactRef{
		ArtifactHash:   art.ArtifactHash,
		ByteSize:       art.ByteSize,
		Preview:        clipUTF8(combined, 1024),
		MediaType:      "text/plain",
		RedactionState: "raw",
	}
	newArtifacts = append(newArtifacts, ref)
	passed, detail := evaluateSuccessCriteria(spec.SuccessCriteria, 0, combined)
	if out.ExitCode != 0 {
		passed = false
		detail = fmt.Sprintf("retest command exited %d", out.ExitCode)
	}
	checks = append(checks, RefuterCheck{Criterion: "L3_isolated_retest", Passed: passed, Detail: detail})
	if passed {
		updated.VerificationLevel = 3
		updated.RetestStatus = "passed"
		updated.RefuterStatus = "supported"
		updated.State = "verified"
		updated.EvidenceRefs = appendUnique(updated.EvidenceRefs, ref.ArtifactHash)
	} else {
		updated.RetestStatus = "failed"
		updated.State = "observed"
	}
	updated.RefuterChecks = toAnySlice(checks)
	updated.UpdatedAt = now
	return Result{Finding: updated, Checks: checks, Artifacts: newArtifacts}, nil
}

func collectEvidenceHashes(f storage.Finding) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0, len(f.EvidenceRefs)+len(f.Receipts))
	add := func(h string) {
		h = strings.ToLower(strings.TrimSpace(h))
		if len(h) != 64 {
			return
		}
		if _, ok := seen[h]; !ok {
			seen[h] = struct{}{}
			out = append(out, h)
		}
	}
	for _, h := range f.EvidenceRefs {
		add(h)
	}
	for _, r := range f.Receipts {
		add(r.ArtifactRef.ArtifactHash)
	}
	return out
}

func parseHTTPPoC(cmd string) (method, targetURL string, ok bool) {
	trimmed := strings.TrimSpace(cmd)
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		fields := strings.Fields(trimmed)
		return http.MethodGet, fields[0], true
	}
	upper := strings.ToUpper(trimmed)
	for _, m := range []string{http.MethodGet, http.MethodHead, http.MethodOptions, http.MethodPost, http.MethodPut, http.MethodDelete} {
		if strings.HasPrefix(upper, m+" ") {
			rest := strings.TrimSpace(trimmed[len(m):])
			if u := urlPattern.FindString(rest); u != "" {
				return m, u, true
			}
		}
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "curl ") {
		method = http.MethodGet
		if m := regexp.MustCompile(`(?i)(?:-X|--request)\s+([A-Z]+)`).FindStringSubmatch(trimmed); len(m) == 2 {
			method = strings.ToUpper(m[1])
		}
		if u := urlPattern.FindString(trimmed); u != "" {
			return method, u, true
		}
	}
	return "", "", false
}

func evaluateSuccessCriteria(criteria string, statusCode int, body string) (bool, string) {
	criteria = strings.TrimSpace(criteria)
	if criteria == "" {
		if statusCode >= 200 && statusCode < 400 && len(body) > 0 {
			return true, fmt.Sprintf("retest returned HTTP %d with %d bytes", statusCode, len(body))
		}
		return false, "no success_criteria specified for retest"
	}
	if m := statusPattern.FindStringSubmatch(criteria); len(m) == 2 {
		wantStatus, _ := strconv.Atoi(m[1])
		if statusCode != wantStatus {
			return false, fmt.Sprintf("expected status %d, got %d", wantStatus, statusCode)
		}
	}
	cleaned := strings.TrimSpace(statusPattern.ReplaceAllString(criteria, ""))
	cleaned = strings.Trim(cleaned, " ;,&")
	if cleaned == "" {
		return true, fmt.Sprintf("matched HTTP status %d", statusCode)
	}
	if strings.Contains(body, cleaned) {
		return true, fmt.Sprintf("retest matched success criteria (%q)", clipUTF8(cleaned, 80))
	}
	return false, fmt.Sprintf("retest output did not contain %q", clipUTF8(cleaned, 80))
}

func appendUnique(list []string, val string) []string {
	for _, existing := range list {
		if existing == val {
			return list
		}
	}
	return append(list, val)
}

func toAnySlice(checks []RefuterCheck) []any {
	out := make([]any, len(checks))
	for i := range checks {
		out[i] = checks[i]
	}
	return out
}

func clipUTF8(s string, maxBytes int) string {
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

func shortHex() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
