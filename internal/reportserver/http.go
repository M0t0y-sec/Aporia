package reportserver

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"aporia/internal/benchmark"
)

const prefix = "/api/v1"

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func problem(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

// Handler serves only the immutable snapshot received at startup.
func Handler(a *benchmark.Archive) http.Handler {
	mux := http.NewServeMux()
	byRun := make(map[string]*benchmark.ArchiveRun, len(a.Runs))
	for i := range a.Runs {
		byRun[a.Runs[i].RunID] = &a.Runs[i]
	}
	withRun := func(next func(http.ResponseWriter, *http.Request, *benchmark.ArchiveRun)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			run := byRun[r.PathValue("run")]
			if run == nil {
				problem(w, http.StatusNotFound, "unknown run")
				return
			}
			next(w, r, run)
		}
	}
	mux.HandleFunc("GET "+prefix+"/health", func(w http.ResponseWriter, _ *http.Request) {
		if a.Integrity != "sha256" && a.Integrity != "legacy" {
			problem(w, http.StatusServiceUnavailable, "archive health unavailable")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode": "replay", "data_source": "benchmark_archive", "go_control_plane": "online",
			"pi_bridge": "offline", "sqlite_wal": "offline", "docker_sandbox": "offline",
			"api_base_url": prefix, "last_checked": time.Now().UTC(), "run_count": len(a.Runs), "trace_integrity": a.Integrity,
		})
	})
	mux.HandleFunc("GET "+prefix+"/runs", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, http.StatusOK, a.Runs) })
	mux.HandleFunc("GET "+prefix+"/runs/{run}", withRun(func(w http.ResponseWriter, _ *http.Request, run *benchmark.ArchiveRun) {
		writeJSON(w, http.StatusOK, run)
	}))
	mux.HandleFunc("GET "+prefix+"/runs/{run}/events", withRun(func(w http.ResponseWriter, _ *http.Request, run *benchmark.ArchiveRun) {
		writeJSON(w, http.StatusOK, run.Events)
	}))
	mux.HandleFunc("GET "+prefix+"/runs/{run}/events/stream", withRun(stream))
	mux.HandleFunc("GET "+prefix+"/artifacts", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, http.StatusOK, a.Artifacts) })
	mux.HandleFunc("GET "+prefix+"/artifacts/{hash}", func(w http.ResponseWriter, r *http.Request) {
		for _, item := range a.Artifacts {
			if item.ArtifactHash == r.PathValue("hash") {
				writeJSON(w, http.StatusOK, item)
				return
			}
		}
		problem(w, http.StatusNotFound, "unknown artifact")
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	})
}

// SSE IDs are persisted SQLite sequence numbers within the selected run. A
// replay attempt shares its original ID and is counted only in the run ledger.
func stream(w http.ResponseWriter, r *http.Request, run *benchmark.ArchiveRun) {
	var after, last int64
	if n := len(run.Events); n > 0 {
		last = run.Events[n-1].Sequence
	}
	if raw := r.Header.Get("Last-Event-ID"); raw != "" {
		cursor, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || cursor < 0 {
			problem(w, http.StatusBadRequest, "invalid Last-Event-ID")
			return
		}
		if cursor >= last {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		after = cursor
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	controller := http.NewResponseController(w)
	for _, event := range run.Events {
		if r.Context().Err() != nil {
			return
		}
		if event.Sequence <= after {
			continue
		}
		data, err := json.Marshal(event)
		if err != nil {
			return
		}
		if _, err = fmt.Fprintf(w, "id: %d\ndata: %s\n\n", event.Sequence, data); err != nil {
			return
		}
		if err = controller.Flush(); err != nil {
			return
		}
	}
	// Setting id=0 for an empty snapshot also stops EventSource reconnects (204).
	_, _ = fmt.Fprintf(w, "id: %d\nevent: end\ndata: {\"last_sequence\":%d}\n\n", last, last)
}
