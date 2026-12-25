package reportserver

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"testing"
	"time"

	"aporia/internal/benchmark"
)

func TestPublicHealthResponse(t *testing.T) {
	raw, err := os.ReadFile("../../contracts/fixtures/archive-api.json")
	if err != nil {
		t.Fatal(err)
	}
	var example struct {
		Health map[string]any `json:"health"`
	}
	if err := json.Unmarshal(raw, &example); err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(Handler(&benchmark.Archive{Integrity: "sha256", Runs: []benchmark.ArchiveRun{{RunID: "sample"}}}))
	defer s.Close()

	const marker = "private-health-test-marker"
	req, err := http.NewRequest(http.MethodGet, s.URL+prefix+"/health?key="+marker, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+marker)
	res, err := s.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK || bytes.Contains(body, []byte(marker)) {
		t.Fatal("invalid public health response")
	}
	var actual map[string]any
	if err := json.Unmarshal(body, &actual); err != nil {
		t.Fatal(err)
	}
	stamp, ok := actual["last_checked"].(string)
	if !ok {
		t.Fatal("missing health timestamp")
	}
	if _, err := time.Parse(time.RFC3339Nano, stamp); err != nil {
		t.Fatal("invalid health timestamp")
	}
	example.Health["last_checked"] = stamp
	if !reflect.DeepEqual(actual, example.Health) {
		t.Fatal("health fields or values differ from the public archive fixture")
	}
}

func TestHealthRejectsInvalidInternalStatus(t *testing.T) {
	const marker = "private-health-test-marker"
	h := Handler(&benchmark.Archive{Integrity: marker})
	w := request(t, h, http.MethodGet, "/health", "")
	if w.Code != http.StatusServiceUnavailable || bytes.Contains(w.Body.Bytes(), []byte(marker)) {
		t.Fatal("unexpected response for an unknown archive status")
	}
}
