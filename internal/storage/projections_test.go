package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func mustJSON(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestProjectionsRebuildFactSupersedingAndFindingDowngrade(t *testing.T) {
	store, _ := openTestStore(t, 16)
	ctx := context.Background()

	ch, unsub := store.Subscribe("run-proj-1")
	defer unsub()

	artData := bytes.Repeat([]byte("line-payload-"), 600)
	art, err := store.PutArtifact(ctx, bytes.NewReader(artData))
	if err != nil {
		t.Fatal(err)
	}
	ref := ArtifactRef{
		ArtifactHash:   art.ArtifactHash,
		ByteSize:       art.ByteSize,
		Preview:        string(artData[:120]),
		MediaType:      "text/plain",
		RedactionState: "redacted",
	}

	events := []Event{
		{
			EventID: "e-1", RunID: "run-proj-1", EventType: "mission.created",
			Payload: mustJSON(t, map[string]any{
				"mission_id": "msn-1", "run_id": "run-proj-1", "name": "Lab", "kind": "web_blackbox",
				"goal": "Test", "target": "http://127.0.0.1:18080", "status": "running",
				"roe":    MissionRoE{Mode: "STRICT", FailClosed: true, MaxConcurrencyPerTarget: 2, RespectRetryAfter429: true, MaxBudgetUSD: 5, DeadlineMinutes: 10},
				"assets": []Asset{{AssetID: "ast-1", Label: "target", Kind: "web_app", Address: "http://127.0.0.1:18080", TotalEndpoints: 1}},
			}),
		},
		{
			EventID: "e-2", RunID: "run-proj-1", EventType: "session.created",
			Payload: mustJSON(t, map[string]any{
				"session": Session{SessionID: "sess-1", MissionID: "msn-1", RunID: "run-proj-1", Role: "worker", Name: "MVP", Status: "running", Model: "openai/local"},
			}),
		},
		{
			EventID: "e-3", RunID: "run-proj-1", EventType: "fact.recorded",
			Payload: mustJSON(t, map[string]any{
				"mission_id": "msn-1",
				"fact":       Fact{ID: "f-1", CanonicalKey: "svc:http", Kind: "service", Title: "HTTP v1", Source: "tool_output", State: "active"},
			}),
		},
		{
			EventID: "e-4", RunID: "run-proj-1", EventType: "fact.recorded",
			Payload: mustJSON(t, map[string]any{
				"mission_id": "msn-1",
				"fact":       Fact{ID: "f-2", CanonicalKey: "svc:http", Kind: "service", Title: "HTTP v2", Source: "tool_output", State: "active"},
			}),
		},
		{
			EventID: "e-5", RunID: "run-proj-1", EventType: "fact.recorded",
			Payload: mustJSON(t, map[string]any{
				"mission_id": "msn-1",
				"fact":       Fact{ID: "f-3", CanonicalKey: "note:old", Kind: "note", Title: "Stale", Source: "inference", State: "active"},
			}),
		},
		{
			EventID: "e-6", RunID: "run-proj-1", EventType: "fact.invalidated",
			Payload: mustJSON(t, map[string]any{"fact_id": "f-3"}),
		},
		{
			EventID: "e-7", RunID: "run-proj-1", EventType: "hypothesis.created",
			Payload: mustJSON(t, map[string]any{
				"hypothesis": Hypothesis{ID: "h-1", Statement: "Large endpoint reveals flag", State: "open", Supporting: []string{"f-2"}},
			}),
		},
		{
			EventID: "e-8", RunID: "run-proj-1", EventType: "finding.created",
			Payload: mustJSON(t, map[string]any{
				"finding": Finding{
					FindingID: "find-1", MissionID: "msn-1", Title: "Claimed Verified",
					Severity: "medium", Provenance: "model", State: "verified",
					RetestStatus: "passed", RefuterStatus: "supported",
				},
			}),
		},
		{
			EventID: "e-9", RunID: "run-proj-1", EventType: "traffic.captured",
			Artifacts: []ArtifactRef{ref},
			Payload: mustJSON(t, map[string]any{
				"flow": TrafficExchange{
					FlowID: "flow-1", MissionID: "msn-1", MissionName: "Lab", Method: "GET",
					Host: "127.0.0.1:18080", Path: "/large", StatusCode: 200, RespBytes: art.ByteSize,
					LatencyMS: 5, ContentType: "text/plain", ArtifactHash: art.ArtifactHash,
					RedactionState: "redacted", RequestRaw: "GET /large", ResponseRaw: "200 OK",
				},
			}),
		},
		{
			EventID: "e-10", RunID: "run-proj-1", EventType: "mission.scope_rule_added",
			Payload: mustJSON(t, map[string]any{
				"rule": ScopeRule{ID: "roe-extra", Effect: "deny", Kind: "url_prefix", Pattern: "http://127.0.0.1:18080/admin", Note: "block admin"},
			}),
		},
		{
			EventID: "e-10b", RunID: "run-proj-1", EventType: "session.step",
			Payload: mustJSON(t, map[string]any{
				"session_id": "sess-1",
				"mission_id": "msn-1",
				"step": SessionStep{
					ID: "st-1", Kind: "tool_call", Actor: "worker",
					ToolName: "http_request", ToolCommand: "GET /large", ToolStatus: "running",
				},
			}),
		},
		{
			EventID: "e-10c", RunID: "run-proj-1", EventType: "session.step",
			Payload: mustJSON(t, map[string]any{
				"session_id": "sess-1",
				"mission_id": "msn-1",
				"step": SessionStep{
					ID: "st-1", Kind: "tool_call", Actor: "worker",
					ToolName: "http_request", ToolCommand: "GET /large", ToolStatus: "ok",
					ToolOutput: "HTTP 200", DurationMS: 5, ArtifactRefs: []ArtifactRef{ref},
				},
			}),
		},
		{
			EventID: "e-10d", RunID: "run-proj-1", EventType: "worker.updated",
			Payload: mustJSON(t, map[string]any{
				"worker": WorkerNode{
					WorkerID: "worker-1", MissionID: "msn-1", Role: "worker",
					Status: "active", IntentSummary: "Probe /large", Model: "openai/local",
				},
			}),
		},
		{
			EventID: "e-11", RunID: "run-proj-1", EventType: "guard.approval_requested",
			Payload: mustJSON(t, map[string]any{
				"approval": Approval{ApprovalID: "apr-1", MissionID: "msn-1", ToolName: "exec_cmd", Risk: "HIGH", TimeoutSeconds: 30, Status: "pending"},
			}),
		},
		{
			EventID: "e-12", RunID: "run-proj-1", EventType: "guard.approval_decided",
			Payload: mustJSON(t, map[string]any{"approval_id": "apr-1", "status": "approved", "decision_note": "ok"}),
		},
		{
			EventID: "e-13", RunID: "run-proj-1", EventType: "bridge.usage",
			Payload: mustJSON(t, map[string]any{
				"usage": map[string]any{"input_tokens": 100, "cached_input_tokens": 40, "uncached_input_tokens": 60, "output_tokens": 25},
			}),
		},
	}

	for _, ev := range events {
		if _, err := store.AppendEvent(ctx, ev); err != nil {
			t.Fatalf("append %s: %v", ev.EventID, err)
		}
	}

	// Verify live pubsub received events.
	select {
	case got := <-ch:
		if got.EventID != "e-1" {
			t.Fatalf("first pubsub event = %s, want e-1", got.EventID)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for pubsub event")
	}

	checkState := func(label string) Graph {
		g, err := store.GetGraph(ctx, "run-proj-1")
		if err != nil {
			t.Fatalf("%s GetGraph: %v", label, err)
		}
		if len(g.Facts) != 3 {
			t.Fatalf("%s facts = %d, want 3", label, len(g.Facts))
		}
		if g.Facts[0].State != "superseded" || g.Facts[0].SupersededBy == nil || *g.Facts[0].SupersededBy != "f-2" {
			t.Fatalf("%s fact f-1 not superseded: %+v", label, g.Facts[0])
		}
		if g.Facts[1].State != "active" || g.Facts[2].State != "invalidated" {
			t.Fatalf("%s unexpected fact states: %+v %+v", label, g.Facts[1], g.Facts[2])
		}
		if len(g.Findings) != 1 || g.Findings[0].State != "proposed" || g.Findings[0].RetestStatus != "pending" {
			t.Fatalf("%s model finding was not downgraded from verified: %+v", label, g.Findings)
		}
		m, err := store.GetMission(ctx, "msn-1")
		if err != nil {
			t.Fatalf("%s GetMission: %v", label, err)
		}
		if m.Usage.Input != 100 || m.Usage.Cached != 40 || m.Usage.Uncached != 60 || m.Usage.Output != 25 {
			t.Fatalf("%s mission usage = %+v", label, m.Usage)
		}
		if len(m.Workers) != 1 || m.Workers[0].Usage.Input != 100 || m.Workers[0].Role != "worker" {
			t.Fatalf("%s mission workers = %+v", label, m.Workers)
		}
		if tr, _ := store.ListTraffic(ctx, "msn-1"); len(tr) != 1 || tr[0].ArtifactHash != art.ArtifactHash {
			t.Fatalf("%s traffic = %+v", label, tr)
		}
		if hasRef, _ := store.HasArtifactReference(ctx, art.ArtifactHash); !hasRef {
			t.Fatalf("%s expected HasArtifactReference=true", label)
		}
		if len(m.RoE.Rules) != 1 || m.RoE.Rules[0].ID != "roe-extra" {
			t.Fatalf("%s expected projected scope rule, got %+v", label, m.RoE.Rules)
		}
		if ap, _ := store.GetApproval(ctx, "apr-1"); ap.Status != "approved" {
			t.Fatalf("%s approval = %+v", label, ap)
		}
		if ss, _ := store.ListMissionSessions(ctx, "msn-1"); len(ss) != 1 || ss[0].Usage.Output != 25 || len(ss[0].Steps) == 0 {
			t.Fatalf("%s sessions/steps = %+v", label, ss)
		} else {
			var foundUpdated bool
			for _, st := range ss[0].Steps {
				if st.ID == "st-1" && st.ToolStatus == "ok" && st.DurationMS == 5 {
					foundUpdated = true
				}
			}
			if !foundUpdated {
				t.Fatalf("%s expected in-place upsert of st-1 to ok, got %+v", label, ss[0].Steps)
			}
		}
		return g
	}

	before := checkState("live")
	if err := store.RebuildProjections(ctx); err != nil {
		t.Fatalf("RebuildProjections: %v", err)
	}
	after := checkState("rebuilt")
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("rebuilt graph differs from live graph:\nbefore=%+v\nafter=%+v", before, after)
	}

	// ReadArtifactRange checks offset/limit/truncation.
	slice, err := store.ReadArtifactRange(ctx, art.ArtifactHash, 13, 26)
	if err != nil {
		t.Fatalf("ReadArtifactRange: %v", err)
	}
	if !slice.Truncated || slice.Content != string(artData[13:39]) || slice.ByteSize != art.ByteSize {
		t.Fatalf("unexpected artifact slice: %+v", slice)
	}
}

func TestProviderRegistryNeverExposesPlaintextKey(t *testing.T) {
	store, _ := openTestStore(t, 4)
	ctx := context.Background()
	const secret = "sk-super-secret-do-not-expose"

	pub, err := store.CreateProvider(ctx, CreateProviderInput{
		Name:      "Local OpenAI",
		Protocol:  "openai",
		BaseURL:   "http://127.0.0.1:18081/v1",
		Model:     "local-model",
		RawAPIKey: secret,
	})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(pub)
	if strings.Contains(string(encoded), secret) || !pub.HasAPIKey || pub.APIKeyMasked != "••••••" {
		t.Fatalf("public provider leaked or failed masking: %s", encoded)
	}
	rt, err := store.GetProviderRuntime(ctx, pub.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rt.APIKeys) == 0 || rt.APIKeys[0] != secret {
		t.Fatalf("runtime provider missing secret key")
	}
	if err := store.UpdateProviderHealth(ctx, pub.ID, "ok", 17, ""); err != nil {
		t.Fatal(err)
	}
	listed, err := store.ListProviders(ctx)
	if err != nil || len(listed) != 1 || listed[0].Health != "ok" || listed[0].LastLatencyMS != 17 {
		t.Fatalf("unexpected listed providers: %+v err=%v", listed, err)
	}
	newName := "Updated OpenAI"
	newTimeout := 90
	updated, err := store.UpdateProvider(ctx, pub.ID, UpdateProviderInput{Name: &newName, TimeoutSec: &newTimeout})
	if err != nil || updated.Name != newName || updated.TimeoutSec != 90 || !updated.HasAPIKey {
		t.Fatalf("UpdateProvider failed: %+v err=%v", updated, err)
	}
	pub2, err := store.CreateProvider(ctx, CreateProviderInput{
		Name: "Backup", Protocol: "anthropic", BaseURL: "http://127.0.0.1:18082", Model: "claude-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	def, err := store.SetDefaultProvider(ctx, pub2.ID)
	if err != nil || !def.IsDefault {
		t.Fatalf("SetDefaultProvider failed: %+v err=%v", def, err)
	}
	if err := store.DeleteProvider(ctx, pub2.ID); err != nil {
		t.Fatalf("DeleteProvider failed: %v", err)
	}
	afterDel, err := store.ListProviders(ctx)
	if err != nil || len(afterDel) != 1 || !afterDel[0].IsDefault {
		t.Fatalf("expected original provider promoted back to default: %+v err=%v", afterDel, err)
	}
}
