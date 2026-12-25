package reportserver

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"aporia/internal/benchmark"
	"aporia/internal/storage"
)

func request(t *testing.T, h http.Handler, method, path, cursor string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, prefix+path, nil)
	if cursor != "" {
		r.Header.Set("Last-Event-ID", cursor)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestArchiveService(t *testing.T) {
	if _, err := exec.LookPath("bun"); err != nil {
		t.Skip("Bun is required to generate a fresh archive")
	}
	t.Chdir("../..")
	dir, summary, err := benchmark.Run(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := benchmark.LoadArchive(dir)
	if err != nil {
		t.Fatal(err)
	}
	h := Handler(a)
	get := func(path string, v any) {
		t.Helper()
		w := request(t, h, "GET", path, "")
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), v) != nil {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
	}
	var health struct {
		Mode       string `json:"mode"`
		DataSource string `json:"data_source"`
		Integrity  string `json:"trace_integrity"`
	}
	get("/health", &health)
	if health.Mode != "replay" || health.DataSource != "benchmark_archive" || health.Integrity != "sha256" {
		t.Fatal(health)
	}
	var runs []benchmark.ArchiveRun
	get("/runs", &runs)
	if len(runs) != 12 {
		t.Fatalf("got %d runs", len(runs))
	}
	var total int
	for _, run := range runs {
		var events []storage.Event
		get("/runs/"+run.RunID+"/events", &events)
		if events == nil || len(events) != run.Ledger.Events {
			t.Fatalf("%s: event count mismatch", run.RunID)
		}
		total += len(events)
	}
	if total != summary.Events {
		t.Fatal("run index and summary differ")
	}
	var artifacts []benchmark.ArchiveArtifact
	get("/artifacts", &artifacts)
	if len(artifacts) == 0 {
		t.Fatal("missing artifact index")
	}
	for _, item := range artifacts {
		var detail benchmark.ArchiveArtifact
		get("/artifacts/"+item.ArtifactHash, &detail)
		if detail.Artifact != item.Artifact || len(detail.References) == 0 {
			t.Fatal("artifact lookup mismatch")
		}
		for _, ref := range detail.References {
			var events []storage.Event
			get("/runs/"+ref.RunID+"/events", &events)
			found := false
			for _, e := range events {
				if e.EventID == ref.EventID && e.Sequence == ref.Sequence {
					for _, r := range e.Artifacts {
						if r.ArtifactHash == item.ArtifactHash && r.ByteSize == item.ByteSize && r.Preview == "" {
							found = true
						}
					}
				}
			}
			if !found {
				t.Fatalf("unresolved artifact reference: %+v", ref)
			}
		}
	}

	// A changed file cannot affect the published snapshot or pass a fresh load.
	trace := filepath.Join(dir, "traces", "worker_tool_denied.jsonl")
	original, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(trace, append(original, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = benchmark.LoadArchive(dir); err == nil {
		t.Fatal("accepted an altered trace")
	}
	var denied []storage.Event
	get("/runs/bench-worker-denied-001/events", &denied)
	if len(denied) != 7 {
		t.Fatal("published snapshot changed")
	}
	if err = os.WriteFile(trace, original, 0600); err != nil {
		t.Fatal(err)
	}
	summary.TraceDigestAlgorithm = ""
	for i := range summary.Cases {
		summary.Cases[i].TraceSHA256 = ""
	}
	legacy, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "summary.json"), legacy, 0600); err != nil {
		t.Fatal(err)
	}
	old, err := benchmark.LoadArchive(dir)
	if err != nil || old.Integrity != "legacy" {
		t.Fatalf("legacy load failed: %v", err)
	}
	changed := bytes.ReplaceAll(original, []byte("bench-worker-denied-001"), []byte("other-run"))
	if err = os.WriteFile(trace, changed, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = benchmark.LoadArchive(dir); err == nil {
		t.Fatal("accepted cross-run legacy trace")
	}
}

func TestSSECursorAndReadOnlyRoutes(t *testing.T) {
	a := &benchmark.Archive{Runs: []benchmark.ArchiveRun{
		{RunID: "run", Events: []storage.Event{{Sequence: 3, EventID: "a"}, {Sequence: 9, EventID: "b"}}},
		{RunID: "empty", Events: []storage.Event{}},
	}}
	h := Handler(a)
	path := "/runs/run/events/stream"
	for _, tc := range []struct {
		cursor string
		want   []int64
	}{{"", []int64{3, 9}}, {"3", []int64{9}}, {"7", []int64{9}}} {
		w := request(t, h, "GET", path, tc.cursor)
		if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") {
			t.Fatal(w.Result().Status, w.Header())
		}
		var got []int64
		s := bufio.NewScanner(w.Body)
		for s.Scan() {
			line := s.Text()
			if after, ok := strings.CutPrefix(line, "data: "); ok {
				var event storage.Event
				if err := json.Unmarshal([]byte(after), &event); err != nil {
					t.Fatal(err)
				}
				if event.EventID != "" {
					got = append(got, event.Sequence)
				}
			}
		}
		if err := s.Err(); err != nil {
			t.Fatal(err)
		}
		if len(got) != len(tc.want) {
			t.Fatalf("cursor %q: %v", tc.cursor, got)
		}
		for i, v := range tc.want {
			if got[i] != v {
				t.Fatal(got)
			}
		}
	}
	for _, tc := range []struct {
		method, path, cursor string
		status               int
	}{
		{"GET", path, "9", 204}, {"GET", path, "999", 204}, {"GET", path, "-1", 400}, {"GET", path, "abc", 400},
		{"GET", "/runs/empty/events/stream", "0", 204}, {"GET", "/artifacts/unknown", "", 404},
		{"GET", "/runs/missing/events/stream", "", 404}, {"POST", "/runs", "", 405},
	} {
		if w := request(t, h, tc.method, tc.path, tc.cursor); w.Code != tc.status {
			t.Fatalf("%s %s %q: %d", tc.method, tc.path, tc.cursor, w.Code)
		}
	}
	for _, tc := range []struct {
		id   string
		last int
	}{{"empty", 0}, {"run", 9}} {
		w := request(t, h, "GET", "/runs/"+tc.id+"/events/stream", "")
		body, err := io.ReadAll(w.Result().Body)
		if err != nil || !bytes.Contains(body, []byte("id: "+strconv.Itoa(tc.last)+"\nevent: end\n")) {
			t.Fatalf("missing end: %s", body)
		}
	}
}
