package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"aporia/internal/kernel"
	"aporia/internal/storage"
)

const (
	apiPrefix      = "/api/v1"
	sseCatchupTail = 200
)

var sseExcludedEventTypes = []string{"bridge.worker_delta"}

// Dependencies bundles the live control-plane backends and optional SPA directory.
type Dependencies struct {
	Store  *storage.Store
	Runner *kernel.MissionRunner
	WebDir string
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	return nil
}

func decodeOptionalJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return nil
	}
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return err
	}
	return nil
}

func isTerminalMissionStatus(status string) bool {
	return status == "completed" || status == "aborted" || status == "failed"
}

// Handler returns the live HTTP/SSE control-plane router mounted under /api/v1,
// optionally serving a built SPA frontend from Dependencies.WebDir on the same port.
func Handler(deps Dependencies) http.Handler {
	mux := http.NewServeMux()
	store := deps.Store
	runner := deps.Runner

	mux.HandleFunc("GET "+apiPrefix+"/health", func(w http.ResponseWriter, r *http.Request) {
		bridgeState := "offline"
		sandboxState := "offline"
		if runner != nil {
			bridgeState = runner.BridgeStatus()
			sandboxState = runner.SandboxStatus(r.Context())
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":             "live",
			"data_source":      "control_plane",
			"go_control_plane": "online",
			"pi_bridge":        bridgeState,
			"sqlite_wal":       "healthy",
			"docker_sandbox":   sandboxState,
			"api_base_url":     apiPrefix,
			"last_checked":     time.Now().UTC().Format(time.RFC3339Nano),
		})
	})

	// Missions
	mux.HandleFunc("GET "+apiPrefix+"/missions", func(w http.ResponseWriter, r *http.Request) {
		missions, err := store.ListMissions(r.Context())
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, missions)
	})

	mux.HandleFunc("GET "+apiPrefix+"/missions/{id}", func(w http.ResponseWriter, r *http.Request) {
		m, err := store.GetMission(r.Context(), r.PathValue("id"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown mission")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, m)
	})

	mux.HandleFunc("POST "+apiPrefix+"/missions", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var req kernel.CreateMissionInput
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid mission payload: "+err.Error())
			return
		}
		mission, err := runner.CreateAndStart(r.Context(), req)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, mission)
	})

	mux.HandleFunc("DELETE "+apiPrefix+"/missions/{id}", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		id := r.PathValue("id")
		err := runner.DeleteMission(r.Context(), id)
		switch {
		case errors.Is(err, storage.ErrNotFound):
			writeError(w, http.StatusNotFound, "unknown mission")
		case errors.Is(err, storage.ErrMissionConflict):
			writeError(w, http.StatusConflict, "abort the mission before deleting it")
		case err != nil:
			writeError(w, http.StatusInternalServerError, err.Error())
		default:
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "mission_id": id})
		}
	})

	mux.HandleFunc("POST "+apiPrefix+"/missions/{id}/retry", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var req kernel.RetryMissionInput
		if err := decodeOptionalJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid retry payload: "+err.Error())
			return
		}
		mission, err := runner.RetryMission(r.Context(), r.PathValue("id"), req)
		switch {
		case errors.Is(err, storage.ErrNotFound):
			writeError(w, http.StatusNotFound, "unknown mission")
		case err != nil:
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeJSON(w, http.StatusCreated, mission)
		}
	})

	// Mission sessions (hydrated with structured transcript steps)
	mux.HandleFunc("GET "+apiPrefix+"/missions/{id}/sessions", func(w http.ResponseWriter, r *http.Request) {
		missionID := r.PathValue("id")
		if _, err := store.GetMission(r.Context(), missionID); errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown mission")
			return
		} else if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		sessions, err := store.ListMissionSessions(r.Context(), missionID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, sessions)
	})

	// Mission RoE scope rules dynamic management
	mux.HandleFunc("POST "+apiPrefix+"/missions/{id}/scope-rules", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var rule storage.ScopeRule
		if err := decodeJSON(r, &rule); err != nil {
			writeError(w, http.StatusBadRequest, "invalid scope rule payload: "+err.Error())
			return
		}
		created, err := runner.AddScopeRule(r.Context(), r.PathValue("id"), rule)
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown mission")
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, created)
	})

	mux.HandleFunc("DELETE "+apiPrefix+"/missions/{id}/scope-rules/{ruleId}", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		err := runner.DeleteScopeRule(r.Context(), r.PathValue("id"), r.PathValue("ruleId"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown mission")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rule_id": r.PathValue("ruleId")})
	})

	// Mission penetration test report export
	mux.HandleFunc("GET "+apiPrefix+"/missions/{id}/report", func(w http.ResponseWriter, r *http.Request) {
		report, err := BuildMissionReport(r.Context(), store, r.PathValue("id"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown mission")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
		if format == "" || format == "json" {
			writeJSON(w, http.StatusOK, report)
			return
		}
		if format == "markdown" || format == "md" {
			w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, RenderMarkdownReport(report))
			return
		}
		writeError(w, http.StatusBadRequest, "unsupported report format (use markdown or json)")
	})

	// Events & live SSE stream
	mux.HandleFunc("GET "+apiPrefix+"/runs/{run}/events", func(w http.ResponseWriter, r *http.Request) {
		runID := r.PathValue("run")
		if _, err := store.GetMissionByRunID(r.Context(), runID); errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown run")
			return
		}
		after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
		if after < 0 {
			after = 0
		}
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		if limit <= 0 {
			limit = storage.MaxEventLimit
		}
		var tail int
		if rawTail := strings.TrimSpace(r.URL.Query().Get("tail")); rawTail != "" {
			parsed, err := strconv.Atoi(rawTail)
			if err != nil || parsed < 0 {
				writeError(w, http.StatusBadRequest, "invalid tail parameter")
				return
			}
			tail = parsed
		}
		var exclude []string
		for _, rawExclude := range r.URL.Query()["exclude"] {
			for _, part := range strings.Split(rawExclude, ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					exclude = append(exclude, trimmed)
				}
			}
		}
		events, err := store.ListEvents(r.Context(), storage.EventFilter{
			RunID:             runID,
			AfterSequence:     after,
			Limit:             limit,
			Tail:              tail,
			ExcludeEventTypes: exclude,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, events)
	})

	mux.HandleFunc("GET "+apiPrefix+"/runs/{run}/events/stream", func(w http.ResponseWriter, r *http.Request) {
		serveLiveSSE(w, r, store)
	})

	// Cognitive graph
	mux.HandleFunc("GET "+apiPrefix+"/runs/{run}/graph", func(w http.ResponseWriter, r *http.Request) {
		graph, err := store.GetGraph(r.Context(), r.PathValue("run"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown run")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, graph)
	})

	// Run control actions
	mux.HandleFunc("POST "+apiPrefix+"/runs/{run}/continue", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var req kernel.ContinueMissionInput
		if err := decodeOptionalJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid continue payload: "+err.Error())
			return
		}
		mission, err := runner.ContinueMission(r.Context(), r.PathValue("run"), req)
		switch {
		case errors.Is(err, storage.ErrNotFound):
			writeError(w, http.StatusNotFound, "unknown run")
		case errors.Is(err, storage.ErrMissionConflict):
			writeError(w, http.StatusConflict, err.Error())
		case errors.Is(err, kernel.ErrInvalidInput):
			writeError(w, http.StatusBadRequest, err.Error())
		case err != nil:
			writeError(w, http.StatusInternalServerError, err.Error())
		default:
			writeJSON(w, http.StatusOK, mission)
		}
	})

	for _, action := range []string{"pause", "resume", "abort"} {
		act := action
		mux.HandleFunc("POST "+apiPrefix+"/runs/{run}/"+act, func(w http.ResponseWriter, r *http.Request) {
			if runner == nil {
				writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
				return
			}
			runID := r.PathValue("run")
			var err error
			var status string
			switch act {
			case "pause":
				err = runner.Pause(r.Context(), runID)
				status = "paused"
			case "resume":
				err = runner.Resume(r.Context(), runID)
				status = "running"
			case "abort":
				err = runner.Abort(r.Context(), runID)
				status = "aborted"
			}
			if errors.Is(err, storage.ErrNotFound) {
				writeError(w, http.StatusNotFound, "unknown run")
				return
			}
			if errors.Is(err, storage.ErrMissionConflict) {
				writeError(w, http.StatusConflict, err.Error())
				return
			}
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":     true,
				"run_id": runID,
				"action": act,
				"status": status,
			})
		})
	}

	// Session steering
	mux.HandleFunc("POST "+apiPrefix+"/runs/{run}/sessions/{sid}/steer", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var req struct {
			Text string `json:"text"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid steer payload")
			return
		}
		if strings.TrimSpace(req.Text) == "" {
			writeError(w, http.StatusBadRequest, "steer text is required")
			return
		}
		runID := r.PathValue("run")
		if err := runner.Steer(r.Context(), runID, r.PathValue("sid"), req.Text); errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown run")
			return
		} else if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":     true,
			"run_id": runID,
			"action": "steer",
		})
	})

	// Traffic
	mux.HandleFunc("GET "+apiPrefix+"/traffic", func(w http.ResponseWriter, r *http.Request) {
		flows, err := store.ListTraffic(r.Context(), r.URL.Query().Get("mission_id"))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, flows)
	})
	mux.HandleFunc("GET "+apiPrefix+"/missions/{id}/traffic", func(w http.ResponseWriter, r *http.Request) {
		flows, err := store.ListTraffic(r.Context(), r.PathValue("id"))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, flows)
	})

	// Findings, deterministic verification (L1-L3) and human adjudication
	mux.HandleFunc("GET "+apiPrefix+"/findings", func(w http.ResponseWriter, r *http.Request) {
		findings, err := store.ListFindings(r.Context(), r.URL.Query().Get("mission_id"))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, findings)
	})
	mux.HandleFunc("GET "+apiPrefix+"/missions/{id}/findings", func(w http.ResponseWriter, r *http.Request) {
		findings, err := store.ListFindings(r.Context(), r.PathValue("id"))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, findings)
	})
	mux.HandleFunc("POST "+apiPrefix+"/findings/{id}/verify", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		updated, err := runner.VerifyFinding(r.Context(), r.PathValue("id"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown finding")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, updated)
	})
	mux.HandleFunc("POST "+apiPrefix+"/findings/{id}/adjudicate", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var req struct {
			Decision string `json:"decision"`
			Reason   string `json:"reason"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid adjudication payload: "+err.Error())
			return
		}
		updated, err := runner.AdjudicateFinding(r.Context(), r.PathValue("id"), req.Decision, req.Reason)
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown finding")
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, updated)
	})

	// Approvals
	mux.HandleFunc("GET "+apiPrefix+"/approvals", func(w http.ResponseWriter, r *http.Request) {
		approvals, err := store.ListApprovals(r.Context(), r.URL.Query().Get("mission_id"))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, approvals)
	})
	mux.HandleFunc("POST "+apiPrefix+"/approvals/{id}/decision", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		var req struct {
			Decision string `json:"decision"`
			Note     string `json:"note"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid decision payload")
			return
		}
		approval, err := runner.DecideApproval(r.Context(), r.PathValue("id"), req.Decision, req.Note)
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown approval")
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, approval)
	})

	// Artifact ranged content
	mux.HandleFunc("GET "+apiPrefix+"/artifacts/{hash}/content", func(w http.ResponseWriter, r *http.Request) {
		offset, _ := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		content, err := store.ReadArtifactRange(r.Context(), r.PathValue("hash"), offset, limit)
		if errors.Is(err, storage.ErrArtifactNotFound) {
			writeError(w, http.StatusNotFound, "unknown artifact")
			return
		}
		if errors.Is(err, storage.ErrInvalidArtifact) {
			writeError(w, http.StatusBadRequest, "invalid artifact hash")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, content)
	})

	// Providers full CRUD (never return plaintext keys)
	mux.HandleFunc("GET "+apiPrefix+"/providers", func(w http.ResponseWriter, r *http.Request) {
		providers, err := store.ListProviders(r.Context())
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, providers)
	})
	mux.HandleFunc("POST "+apiPrefix+"/providers", func(w http.ResponseWriter, r *http.Request) {
		var req storage.CreateProviderInput
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid provider payload: "+err.Error())
			return
		}
		provider, err := store.CreateProvider(r.Context(), req)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, provider)
	})
	mux.HandleFunc("PATCH "+apiPrefix+"/providers/{id}", func(w http.ResponseWriter, r *http.Request) {
		var req storage.UpdateProviderInput
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid provider update payload: "+err.Error())
			return
		}
		provider, err := store.UpdateProvider(r.Context(), r.PathValue("id"), req)
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown provider")
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, provider)
	})
	mux.HandleFunc("DELETE "+apiPrefix+"/providers/{id}", func(w http.ResponseWriter, r *http.Request) {
		err := store.DeleteProvider(r.Context(), r.PathValue("id"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown provider")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": r.PathValue("id")})
	})
	mux.HandleFunc("POST "+apiPrefix+"/providers/{id}/default", func(w http.ResponseWriter, r *http.Request) {
		provider, err := store.SetDefaultProvider(r.Context(), r.PathValue("id"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown provider")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, provider)
	})
	mux.HandleFunc("POST "+apiPrefix+"/providers/{id}/test", func(w http.ResponseWriter, r *http.Request) {
		if runner == nil {
			writeError(w, http.StatusServiceUnavailable, "mission runner unavailable")
			return
		}
		res, err := runner.ProbeProvider(r.Context(), r.PathValue("id"))
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "unknown provider")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, res)
	})

	// Isolate unknown /api/v1/* routes as JSON 404 even when SPA hosting is enabled.
	mux.HandleFunc(apiPrefix+"/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "unknown api endpoint")
	})

	var spaHandler http.Handler
	if strings.TrimSpace(deps.WebDir) != "" {
		if absWeb, err := filepath.Abs(deps.WebDir); err == nil {
			spaHandler = makeSPAHandler(absWeb)
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, apiPrefix+"/") || r.URL.Path == apiPrefix {
			w.Header().Set("Cache-Control", "no-store")
			mux.ServeHTTP(w, r)
			return
		}
		if spaHandler != nil && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			spaHandler.ServeHTTP(w, r)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func makeSPAHandler(absRoot string) http.Handler {
	indexPath := filepath.Join(absRoot, "index.html")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rel := filepath.Clean(strings.TrimPrefix(r.URL.Path, "/"))
		if rel == "." || rel == string(filepath.Separator) {
			http.ServeFile(w, r, indexPath)
			return
		}
		candidate := filepath.Join(absRoot, rel)
		relCheck, err := filepath.Rel(absRoot, candidate)
		if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
			writeError(w, http.StatusBadRequest, "invalid path")
			return
		}
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
			http.ServeFile(w, r, candidate)
			return
		}
		if _, err := os.Stat(indexPath); err != nil {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, indexPath)
	})
}

func serveLiveSSE(w http.ResponseWriter, r *http.Request, store *storage.Store) {
	runID := r.PathValue("run")
	mission, err := store.GetMissionByRunID(r.Context(), runID)
	if errors.Is(err, storage.ErrNotFound) {
		writeError(w, http.StatusNotFound, "unknown run")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var after int64
	hasCursor := false
	rawCursor := strings.TrimSpace(r.Header.Get("Last-Event-ID"))
	if rawCursor == "" {
		rawCursor = strings.TrimSpace(r.URL.Query().Get("last_event_id"))
	}
	if rawCursor != "" {
		parsed, err := strconv.ParseInt(rawCursor, 10, 64)
		if err != nil || parsed < 0 {
			writeError(w, http.StatusBadRequest, "invalid Last-Event-ID")
			return
		}
		after = parsed
		hasCursor = true
	}

	subCh, unsub := store.Subscribe(runID)
	defer unsub()

	initialFilter := storage.EventFilter{
		RunID:             runID,
		AfterSequence:     after,
		ExcludeEventTypes: sseExcludedEventTypes,
	}
	if hasCursor {
		initialFilter.Limit = storage.MaxEventLimit
	} else {
		initialFilter.Tail = sseCatchupTail
	}
	initialEvents, err := store.ListEvents(r.Context(), initialFilter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if hasCursor && isTerminalMissionStatus(mission.Status) && len(initialEvents) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	controller := http.NewResponseController(w)
	_ = controller.Flush()

	lastSeq := after
	sendEvent := func(ev storage.Event) bool {
		if ev.Sequence <= lastSeq {
			return true
		}
		data, err := json.Marshal(ev)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "id: %d\nevent: storage_event\ndata: %s\n\n", ev.Sequence, data); err != nil {
			return false
		}
		if err := controller.Flush(); err != nil {
			return false
		}
		lastSeq = ev.Sequence
		return true
	}
	sendEnd := func(finalSeq int64) {
		if finalSeq > lastSeq {
			lastSeq = finalSeq
		}
		_, _ = fmt.Fprintf(w, "id: %d\nevent: end\ndata: {\"last_sequence\":%d}\n\n", lastSeq, lastSeq)
		_ = controller.Flush()
	}

	for _, ev := range initialEvents {
		if r.Context().Err() != nil {
			return
		}
		if !sendEvent(ev) {
			return
		}
	}

	if cur, err := store.GetMissionByRunID(r.Context(), runID); errors.Is(err, storage.ErrNotFound) {
		sendEnd(lastSeq)
		return
	} else if err == nil && isTerminalMissionStatus(cur.Status) {
		sendEnd(cur.CurrentSeq)
		return
	}

	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case ev := <-subCh:
			if ev.EventType == "bridge.worker_delta" {
				continue
			}
			if !sendEvent(ev) {
				return
			}
			if ev.EventType == "mission.status_changed" {
				var p struct {
					Status string `json:"status"`
				}
				if json.Unmarshal(ev.Payload, &p) == nil && isTerminalMissionStatus(p.Status) {
					finalSeq := lastSeq
					if cur, err := store.GetMissionByRunID(r.Context(), runID); err == nil && cur.CurrentSeq > finalSeq {
						finalSeq = cur.CurrentSeq
					}
					sendEnd(finalSeq)
					return
				}
			}
			if ev.EventType == "controller.emergency_kill" || ev.EventType == "controller.mission_deleted" {
				finalSeq := lastSeq
				if cur, err := store.GetMissionByRunID(r.Context(), runID); err == nil && cur.CurrentSeq > finalSeq {
					finalSeq = cur.CurrentSeq
				}
				sendEnd(finalSeq)
				return
			}
		case <-keepalive.C:
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			if err := controller.Flush(); err != nil {
				return
			}
		}
	}
}
