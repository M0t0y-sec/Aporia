package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"testing"
)

func TestV4FailureMigrationAndReplay(t *testing.T) {
	ctx := context.Background()
	old, _ := openTestStore(t, 8)
	cfg := old.config
	const run = "run-legacy"
	const id = "mission-legacy"
	const reason = "backend disconnected\nrequest ended early"
	var stopSeq int64
	for _, e := range []Event{
		{EventID: "create", EventType: "mission.created", Payload: mustJSON(t, map[string]string{"mission_id": id})},
		{EventID: "session", EventType: "session.created", Payload: json.RawMessage(`{"session":{"session_id":"s","mission_id":"mission-legacy","role":"worker","status":"running"}}`)},
		{EventID: "worker", EventType: "worker.updated", Payload: json.RawMessage(`{"worker":{"worker_id":"w","role":"worker","status":"active"}}`)},
		{EventID: "failure", EventType: "mission.status_changed", Payload: mustJSON(t, map[string]string{"status": "failed", "reason": reason})},
		{EventID: "old-finalizer", EventType: "session.updated", Payload: json.RawMessage(`{"session":{"session_id":"s","mission_id":"mission-legacy","role":"worker","status":"done"}}`)},
	} {
		e.RunID = run
		result, err := old.AppendEvent(ctx, e)
		if err != nil {
			t.Fatal(err)
		}
		if e.EventID == "failure" {
			stopSeq = result.Sequence
		}
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	// Recreate the on-disk v4 projection produced by the historical finalizer.
	db, err := sql.Open("sqlite", cfg.DatabasePath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.ExecContext(ctx, `
		DROP TABLE deleted_missions;
		ALTER TABLE missions DROP COLUMN status_reason;
		UPDATE sessions SET status = 'done';
		DELETE FROM session_steps;
		PRAGMA user_version = 4;`)
	closeErr := db.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("prepare v4 database: %v, %v", err, closeErr)
	}
	store, err := Open(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	check := func() {
		t.Helper()
		ms, err := store.ListMissions(ctx)
		if err != nil || len(ms) != 1 || ms[0].StatusReason != reason || len(ms[0].Workers) != 1 || ms[0].Workers[0].Status != "terminated" {
			t.Fatalf("historical failure projection = %+v, %v", ms, err)
		}
		ss, err := store.ListMissionSessions(ctx, id)
		if err != nil || len(ss) != 1 || ss[0].Status != "blocked" || len(ss[0].Steps) != 1 {
			t.Fatalf("historical session = %+v, %v", ss, err)
		}
		tail := ss[0].Steps[0]
		if tail.Seq != stopSeq || tail.Kind != "intercept" || tail.Title != "任务终止" || tail.Content != reason {
			t.Fatalf("reconstructed stop = %+v", tail)
		}
	}
	check()
	if err := store.RebuildProjections(ctx); err != nil {
		t.Fatal(err)
	}
	check()
}
