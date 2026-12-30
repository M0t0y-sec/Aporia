package verifier

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"aporia/internal/scope"
	"aporia/internal/storage"
)

func openTestStore(t *testing.T) *storage.Store {
	t.Helper()
	dir := t.TempDir()
	store, err := storage.Open(context.Background(), storage.Config{
		DatabasePath: filepath.Join(dir, "state.db"),
		ArtifactDir:  filepath.Join(dir, "artifacts"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func TestVerifierL0ToL3Gates(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/leak" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("INTERNAL_SECRET_LEAK=true"))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	store := openTestStore(t)
	ctx := context.Background()
	v := &Verifier{Store: store}
	gate := scope.NewGate(scope.BuildPolicyFromTarget(srv.URL, scope.ModeStrict, 2, nil), nil)

	// 1. Model-only finding without artifact stays L0 proposed.
	res0, err := v.Verify(ctx, storage.Finding{
		FindingID: "f-l0",
		Title:     "Unbacked Claim",
		State:     "proposed",
	}, gate, VerifyOptions{AllowL3: true})
	if err != nil || res0.Finding.VerificationLevel != 0 || res0.Finding.State != "proposed" {
		t.Fatalf("expected L0 proposed, got %+v err=%v", res0.Finding, err)
	}

	// Store a real tool-referenced artifact.
	artData := []byte("HTTP/1.1 200 OK\r\n\r\nINTERNAL_SECRET_LEAK=true")
	art, err := store.PutArtifact(ctx, bytes.NewReader(artData))
	if err != nil {
		t.Fatal(err)
	}
	ref := storage.ArtifactRef{ArtifactHash: art.ArtifactHash, ByteSize: art.ByteSize, Preview: "INTERNAL_SECRET_LEAK=true"}
	if _, err := store.AppendEvent(ctx, storage.Event{
		EventID:   "evt-art",
		RunID:     "run-v",
		EventType: "tool.output",
		Payload:   json.RawMessage(`{}`),
		Artifacts: []storage.ArtifactRef{ref},
	}); err != nil {
		t.Fatal(err)
	}

	// 2. L1+L2 pass when quote matches verbatim.
	fValid := storage.Finding{
		FindingID:    "f-l2",
		Title:        "Secret Leak",
		EvidenceRefs: []string{art.ArtifactHash},
		Receipts: []storage.EvidenceReceipt{{
			ReceiptID:   "r-1",
			Kind:        "http_pair",
			ArtifactRef: ref,
			QuoteOffset: storage.QuoteOffset{Quote: "INTERNAL_SECRET_LEAK=true"},
		}},
		ReproductionSpec: storage.ReproductionSpec{
			Mode:            "read_only",
			Command:         "GET " + srv.URL + "/leak",
			SuccessCriteria: "status=200 INTERNAL_SECRET_LEAK=true",
			TimeoutMS:       5000,
		},
	}
	resL2, err := v.Verify(ctx, fValid, gate, VerifyOptions{AllowL3: false})
	if err != nil || resL2.Finding.VerificationLevel != 2 || resL2.Finding.State != "observed" || !resL2.Finding.Receipts[0].SHA256Verified {
		t.Fatalf("expected L2 observed, got %+v err=%v", resL2.Finding, err)
	}

	// 3. Mismatched quote fails L2.
	fBadQuote := fValid
	fBadQuote.Receipts = []storage.EvidenceReceipt{{
		ReceiptID:   "r-bad",
		Kind:        "http_pair",
		ArtifactRef: ref,
		QuoteOffset: storage.QuoteOffset{Quote: "NOT_IN_ARTIFACT"},
	}}
	resBadQ, err := v.Verify(ctx, fBadQuote, gate, VerifyOptions{AllowL3: false})
	if err != nil || resBadQ.Finding.VerificationLevel != 1 || resBadQ.Finding.State != "proposed" {
		t.Fatalf("expected L2 rejection on bad quote, got %+v err=%v", resBadQ.Finding, err)
	}

	// 4. L3 read_only HTTP retest promotes to L3 verified.
	resL3, err := v.Verify(ctx, resL2.Finding, gate, VerifyOptions{AllowL3: true})
	if err != nil || resL3.Finding.VerificationLevel != 3 || resL3.Finding.State != "verified" || resL3.Finding.RetestStatus != "passed" {
		t.Fatalf("expected L3 verified, got %+v checks=%+v err=%v", resL3.Finding, resL3.Checks, err)
	}

	// 5. stateful_mutating / missing cleanup -> needs_human, never auto-verified.
	fMut := resL2.Finding
	fMut.ReproductionSpec.Mode = "stateful_mutating"
	resMut, err := v.Verify(ctx, fMut, gate, VerifyOptions{AllowL3: true})
	if err != nil || resMut.Finding.RetestStatus != "needs_human" || resMut.Finding.State == "verified" {
		t.Fatalf("expected needs_human for stateful_mutating, got %+v err=%v", resMut.Finding, err)
	}
	fIdemp := resL2.Finding
	fIdemp.ReproductionSpec.Mode = "idempotent"
	fIdemp.ReproductionSpec.Cleanup = nil
	resIdemp, err := v.Verify(ctx, fIdemp, gate, VerifyOptions{AllowL3: true})
	if err != nil || resIdemp.Finding.RetestStatus != "needs_human" || resIdemp.Finding.State == "verified" {
		t.Fatalf("expected needs_human for idempotent without cleanup, got %+v err=%v", resIdemp.Finding, err)
	}

	// 6. Out-of-scope L3 retest fails closed.
	fOOS := resL2.Finding
	fOOS.ReproductionSpec.Command = "GET http://198.51.100.20/leak"
	resOOS, err := v.Verify(ctx, fOOS, gate, VerifyOptions{AllowL3: true})
	if err != nil || resOOS.Finding.RetestStatus != "failed" || resOOS.Finding.State == "verified" {
		t.Fatalf("expected fail-closed on OOS retest, got %+v err=%v", resOOS.Finding, err)
	}

	// 7. Corrupted artifact fails L2 integrity.
	p, _ := store.Artifacts().Path(art.ArtifactHash)
	_ = os.WriteFile(p, []byte("tampered"), 0o600)
	resCorrupt, err := v.Verify(ctx, fValid, gate, VerifyOptions{AllowL3: true})
	if err != nil || resCorrupt.Finding.VerificationLevel != 1 || !strings.Contains(resCorrupt.Checks[1].Detail, "integrity failed") {
		t.Fatalf("expected integrity failure on tampered artifact, got %+v checks=%+v", resCorrupt.Finding, resCorrupt.Checks)
	}
}
