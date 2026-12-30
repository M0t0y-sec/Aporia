package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func openTestStore(t *testing.T, queueCapacity int) (*Store, string) {
	t.Helper()
	root := t.TempDir()
	store, err := Open(context.Background(), Config{
		DatabasePath:  filepath.Join(root, "aporia.db"),
		ArtifactDir:   filepath.Join(root, "artifacts"),
		QueueCapacity: queueCapacity,
		BusyTimeout:   time.Second,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		_ = store.Close()
	})
	return store, root
}

func sampleEvent(t *testing.T, eventID string) Event {
	t.Helper()
	lineCount := int64(2)
	return Event{
		EventID:   eventID,
		RunID:     "run-1",
		EventType: "worker_result",
		Epoch:     3,
		Payload:   json.RawMessage(`{"status":"ok"}`),
		Artifacts: []ArtifactRef{{
			ArtifactHash:   "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			ByteSize:       12,
			Preview:        "hello\nworld!",
			MediaType:      "text/plain",
			LineCount:      &lineCount,
			RedactionState: "raw",
		}},
		CreatedAt: time.Date(2026, 12, 24, 12, 0, 0, 123456789, time.FixedZone("CST", 8*60*60)),
	}
}

func storeTestArtifact(t *testing.T, store *Store, content []byte) Artifact {
	t.Helper()
	artifact, err := store.PutArtifact(context.Background(), bytes.NewReader(content))
	if err != nil {
		t.Fatalf("PutArtifact: %v", err)
	}
	return artifact
}

func TestAppendEventIdempotencyPersistenceAndWAL(t *testing.T) {
	store, root := openTestStore(t, 8)
	artifact := storeTestArtifact(t, store, []byte("hello\nworld!"))

	event := sampleEvent(t, "evt-1")
	event.Artifacts[0].ArtifactHash = artifact.ArtifactHash
	event.Artifacts[0].ByteSize = artifact.ByteSize

	first, err := store.AppendEvent(context.Background(), event)
	if err != nil {
		t.Fatalf("AppendEvent: %v", err)
	}
	if !first.Inserted || first.Sequence <= 0 {
		t.Fatalf("first append = %+v", first)
	}

	// Zero CreatedAt is intentionally ignored for replay matching, so callers can retry
	// without having to preserve a locally generated timestamp.
	replay := event
	replay.CreatedAt = time.Time{}
	second, err := store.AppendEvent(context.Background(), replay)
	if err != nil {
		t.Fatalf("idempotent AppendEvent: %v", err)
	}
	if second.Inserted || second.Sequence != first.Sequence {
		t.Fatalf("replay result = %+v, want sequence %d inserted=false", second, first.Sequence)
	}

	conflict := event
	conflict.Payload = json.RawMessage(`{"status":"failed"}`)
	if _, err := store.AppendEvent(context.Background(), conflict); !errors.Is(err, ErrEventIDConflict) {
		t.Fatalf("conflicting append error = %v, want ErrEventIDConflict", err)
	}

	var journalMode string
	if err := store.readerDB.QueryRow("PRAGMA journal_mode").Scan(&journalMode); err != nil {
		t.Fatalf("read journal_mode: %v", err)
	}
	if journalMode != "wal" {
		t.Fatalf("journal_mode = %q, want wal", journalMode)
	}

	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	reopened, err := Open(context.Background(), Config{
		DatabasePath: filepath.Join(root, "aporia.db"),
		ArtifactDir:  filepath.Join(root, "artifacts"),
	})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()

	got, err := reopened.Event(context.Background(), event.EventID)
	if err != nil {
		t.Fatalf("Event after reopen: %v", err)
	}
	if got.Sequence != first.Sequence || got.EventType != event.EventType ||
		!bytes.Equal(got.Payload, event.Payload) || len(got.Artifacts) != 1 {
		t.Fatalf("reopened event = %+v", got)
	}
	if !got.CreatedAt.Equal(event.CreatedAt) {
		t.Fatalf("created_at = %s, want %s", got.CreatedAt, event.CreatedAt)
	}
	if got.Artifacts[0].ArtifactHash != artifact.ArtifactHash ||
		got.Artifacts[0].Preview != event.Artifacts[0].Preview {
		t.Fatalf("reopened artifact ref = %+v", got.Artifacts[0])
	}
}

func TestEventAndArtifactReferenceCommitAtomically(t *testing.T) {
	t.Parallel()

	store, _ := openTestStore(t, 4)
	artifact := storeTestArtifact(t, store, []byte("rollback me"))
	event := sampleEvent(t, "evt-rollback")
	event.Artifacts[0].ArtifactHash = artifact.ArtifactHash
	event.Artifacts[0].ByteSize = artifact.ByteSize

	if _, err := store.writerDB.Exec(`
		CREATE TRIGGER reject_artifact_ref
		BEFORE INSERT ON artifact_references
		BEGIN
			SELECT RAISE(ABORT, 'injected artifact reference failure');
		END;
	`); err != nil {
		t.Fatalf("create failure trigger: %v", err)
	}

	if _, err := store.AppendEvent(context.Background(), event); err == nil {
		t.Fatal("AppendEvent succeeded despite artifact reference failure")
	}
	if _, err := store.Event(context.Background(), event.EventID); !errors.Is(err, ErrEventNotFound) {
		t.Fatalf("Event after rollback error = %v, want ErrEventNotFound", err)
	}

	if _, err := store.writerDB.Exec(`DROP TRIGGER reject_artifact_ref`); err != nil {
		t.Fatalf("drop failure trigger: %v", err)
	}
	result, err := store.AppendEvent(context.Background(), event)
	if err != nil {
		t.Fatalf("AppendEvent after trigger removal: %v", err)
	}
	if !result.Inserted {
		t.Fatalf("append after rollback = %+v, want inserted", result)
	}
}

func TestConcurrentWritersAreSerializedAndBounded(t *testing.T) {
	t.Parallel()

	store, _ := openTestStore(t, 3)
	if got := cap(store.queue); got != 3 {
		t.Fatalf("queue capacity = %d, want 3", got)
	}

	const eventCount = 64
	results := make(chan error, eventCount)
	var waitGroup sync.WaitGroup
	for index := 0; index < eventCount; index++ {
		waitGroup.Add(1)
		go func(index int) {
			defer waitGroup.Done()
			event := sampleEvent(t, fmt.Sprintf("evt-%03d", index))
			event.Artifacts = nil
			event.Payload = json.RawMessage(fmt.Sprintf(`{"index":%d}`, index))
			if _, err := store.AppendEvent(context.Background(), event); err != nil {
				results <- err
			}
		}(index)
	}
	waitGroup.Wait()
	close(results)
	for err := range results {
		t.Errorf("concurrent AppendEvent: %v", err)
	}

	events, err := store.ListEvents(context.Background(), EventFilter{RunID: "run-1", Limit: 100})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(events) != eventCount {
		t.Fatalf("event count = %d, want %d", len(events), eventCount)
	}
	for index := 1; index < len(events); index++ {
		if events[index].Sequence <= events[index-1].Sequence {
			t.Fatalf("non-increasing sequence at %d: %d then %d", index, events[index-1].Sequence, events[index].Sequence)
		}
	}
}

func TestConcurrentReplaysInsertOnce(t *testing.T) {
	t.Parallel()

	store, _ := openTestStore(t, 2)
	event := sampleEvent(t, "evt-shared")
	event.Artifacts = nil

	const workers = 32
	var waitGroup sync.WaitGroup
	results := make(chan AppendResult, workers)
	errs := make(chan error, workers)
	for index := 0; index < workers; index++ {
		waitGroup.Add(1)
		go func() {
			defer waitGroup.Done()
			result, err := store.AppendEvent(context.Background(), event)
			if err != nil {
				errs <- err
				return
			}
			results <- result
		}()
	}
	waitGroup.Wait()
	close(results)
	close(errs)
	for err := range errs {
		t.Errorf("AppendEvent: %v", err)
	}

	inserted := 0
	var sequence int64
	for result := range results {
		if result.Inserted {
			inserted++
		}
		if sequence == 0 {
			sequence = result.Sequence
		} else if result.Sequence != sequence {
			t.Errorf("sequence = %d, want %d", result.Sequence, sequence)
		}
	}
	if inserted != 1 {
		t.Fatalf("inserted count = %d, want 1", inserted)
	}
	events, err := store.ListEvents(context.Background(), EventFilter{RunID: "run-1"})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("stored event count = %d, want 1", len(events))
	}
}

func TestStartupCleanupRemovesOnlyUnreferencedArtifacts(t *testing.T) {
	store, root := openTestStore(t, 8)
	referenced := storeTestArtifact(t, store, []byte("referenced content"))
	orphan := storeTestArtifact(t, store, []byte("orphan content"))

	event := sampleEvent(t, "evt-cleanup")
	event.Artifacts[0].ArtifactHash = referenced.ArtifactHash
	event.Artifacts[0].ByteSize = referenced.ByteSize
	if _, err := store.AppendEvent(context.Background(), event); err != nil {
		t.Fatalf("AppendEvent: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	artifactRoot := filepath.Join(root, "artifacts")
	staleTemp := filepath.Join(artifactRoot, ".put-interrupted")
	if err := os.WriteFile(staleTemp, []byte("partial"), 0o600); err != nil {
		t.Fatalf("write stale temp: %v", err)
	}

	reopened, err := Open(context.Background(), Config{
		DatabasePath: filepath.Join(root, "aporia.db"),
		ArtifactDir:  artifactRoot,
	})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()

	cleanup := reopened.StartupCleanup()
	if len(cleanup.RemovedHashes) != 1 || cleanup.RemovedHashes[0] != orphan.ArtifactHash {
		t.Fatalf("startup cleanup = %+v, want orphan %s", cleanup, orphan.ArtifactHash)
	}
	if cleanup.RemovedTemps != 1 || cleanup.Kept != 1 {
		t.Fatalf("startup cleanup counts = %+v", cleanup)
	}
	if _, err := reopened.Artifacts().Verify(context.Background(), referenced.ArtifactHash); err != nil {
		t.Fatalf("referenced artifact missing: %v", err)
	}
	if _, err := reopened.Artifacts().Verify(context.Background(), orphan.ArtifactHash); !errors.Is(err, ErrArtifactNotFound) {
		t.Fatalf("orphan Verify error = %v, want ErrArtifactNotFound", err)
	}
	if _, err := os.Stat(staleTemp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale temp file still exists: %v", err)
	}
}

func TestAppendValidationAndArtifactOrdering(t *testing.T) {
	t.Parallel()

	store, _ := openTestStore(t, 4)
	unreferenced := sampleEvent(t, "evt-missing-artifact")
	if _, err := store.AppendEvent(context.Background(), unreferenced); !errors.Is(err, ErrArtifactNotFound) {
		t.Fatalf("missing artifact error = %v, want ErrArtifactNotFound", err)
	}

	artifact := storeTestArtifact(t, store, []byte("1234"))
	wrongSize := sampleEvent(t, "evt-wrong-size")
	wrongSize.Artifacts[0].ArtifactHash = artifact.ArtifactHash
	wrongSize.Artifacts[0].ByteSize = artifact.ByteSize + 1
	if _, err := store.AppendEvent(context.Background(), wrongSize); !errors.Is(err, ErrArtifactSize) {
		t.Fatalf("wrong size error = %v, want ErrArtifactSize", err)
	}

	invalidJSON := sampleEvent(t, "evt-invalid-json")
	invalidJSON.Artifacts = nil
	invalidJSON.Payload = json.RawMessage(`{"broken"`)
	if _, err := store.AppendEvent(context.Background(), invalidJSON); !errors.Is(err, ErrInvalidEvent) {
		t.Fatalf("invalid JSON error = %v, want ErrInvalidEvent", err)
	}

	events, err := store.ListEvents(context.Background(), EventFilter{})
	if err != nil {
		t.Fatalf("ListEvents: %v", err)
	}
	if len(events) != 0 {
		t.Fatalf("invalid appends persisted %d events", len(events))
	}
}

func TestCloseDrainsAcceptedWritesAndRejectsNewOnes(t *testing.T) {
	root := t.TempDir()
	store, err := Open(context.Background(), Config{
		DatabasePath:  filepath.Join(root, "aporia.db"),
		ArtifactDir:   filepath.Join(root, "artifacts"),
		QueueCapacity: 2,
		BusyTimeout:   time.Second,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		_ = store.Close()
	})

	heldConnection, err := store.writerDB.Conn(context.Background())
	if err != nil {
		t.Fatalf("hold writer connection: %v", err)
	}

	const eventCount = 8
	var waitGroup sync.WaitGroup
	type appendOutcome struct {
		result AppendResult
		err    error
	}
	outcomes := make(chan appendOutcome, eventCount)
	for index := 0; index < eventCount; index++ {
		waitGroup.Add(1)
		go func(index int) {
			defer waitGroup.Done()
			event := sampleEvent(t, fmt.Sprintf("evt-close-%02d", index))
			event.Artifacts = nil
			result, appendErr := store.AppendEvent(context.Background(), event)
			outcomes <- appendOutcome{result: result, err: appendErr}
		}(index)
	}

	deadline := time.Now().Add(time.Second)
	for len(store.queue) < 2 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if len(store.queue) != 2 {
		_ = heldConnection.Close()
		t.Fatalf("queue length = %d, want full queue of 2", len(store.queue))
	}

	closeDone := make(chan error, 1)
	go func() {
		closeDone <- store.Close()
	}()
	time.Sleep(2 * time.Millisecond)
	if err := heldConnection.Close(); err != nil {
		t.Fatalf("release writer connection: %v", err)
	}
	if err := <-closeDone; err != nil {
		t.Fatalf("Close: %v", err)
	}
	waitGroup.Wait()
	close(outcomes)

	inserted := 0
	rejected := 0
	for outcome := range outcomes {
		switch {
		case outcome.err == nil && outcome.result.Inserted:
			inserted++
		case errors.Is(outcome.err, ErrClosed):
			rejected++
		default:
			t.Errorf("unexpected append outcome: result=%+v err=%v", outcome.result, outcome.err)
		}
	}
	if inserted == 0 || inserted+rejected != eventCount {
		t.Fatalf("accepted=%d rejected=%d, want at least one accepted and total %d", inserted, rejected, eventCount)
	}

	reopened, err := Open(context.Background(), Config{
		DatabasePath: filepath.Join(root, "aporia.db"),
		ArtifactDir:  filepath.Join(root, "artifacts"),
	})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()
	persisted, err := reopened.ListEvents(context.Background(), EventFilter{})
	if err != nil {
		t.Fatalf("ListEvents after reopen: %v", err)
	}
	if len(persisted) != inserted {
		t.Fatalf("persisted accepted writes = %d, want %d", len(persisted), inserted)
	}

	if err := store.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}

	event := sampleEvent(t, "evt-after-close")
	event.Artifacts = nil
	if _, err := store.AppendEvent(context.Background(), event); !errors.Is(err, ErrClosed) {
		t.Fatalf("AppendEvent after Close error = %v, want ErrClosed", err)
	}
	if _, err := store.PutArtifact(context.Background(), bytes.NewReader([]byte("x"))); !errors.Is(err, ErrClosed) {
		t.Fatalf("PutArtifact after Close error = %v, want ErrClosed", err)
	}
}

func TestListEventsFiltersRunAndAfterSequence(t *testing.T) {
	t.Parallel()

	store, _ := openTestStore(t, 8)
	for index := 0; index < 4; index++ {
		event := sampleEvent(t, fmt.Sprintf("evt-list-%02d", index))
		event.Artifacts = nil
		if index >= 2 {
			event.RunID = "run-2"
		}
		if _, err := store.AppendEvent(context.Background(), event); err != nil {
			t.Fatalf("AppendEvent %d: %v", index, err)
		}
	}

	runOne, err := store.ListEvents(context.Background(), EventFilter{RunID: "run-1", Limit: 10})
	if err != nil {
		t.Fatalf("ListEvents run-1: %v", err)
	}
	if len(runOne) != 2 {
		t.Fatalf("run-1 events = %d, want 2", len(runOne))
	}
	afterFirst, err := store.ListEvents(context.Background(), EventFilter{
		RunID:         "run-2",
		AfterSequence: runOne[1].Sequence,
	})
	if err != nil {
		t.Fatalf("ListEvents after sequence: %v", err)
	}
	if len(afterFirst) != 2 || afterFirst[0].Sequence <= runOne[1].Sequence {
		t.Fatalf("events after run-1 = %+v, want two later run-2 events", afterFirst)
	}
}

func TestMemoryStore(t *testing.T) {
	store, err := Open(context.Background(), Config{
		DatabasePath: ":memory:",
		ArtifactDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("Open memory store: %v", err)
	}
	defer store.Close()

	event := sampleEvent(t, "evt-memory")
	event.Artifacts = nil
	if _, err := store.AppendEvent(context.Background(), event); err != nil {
		t.Fatalf("AppendEvent: %v", err)
	}
	if _, err := store.Event(context.Background(), event.EventID); err != nil {
		t.Fatalf("Event: %v", err)
	}
}

func TestListEventsTailAndExclude(t *testing.T) {
	ctx := context.Background()
	store, _ := openTestStore(t, 64)
	art := storeTestArtifact(t, store, []byte("tail-artifact-data"))
	const runID = "run-tail"

	for i := 0; i < 1500; i++ {
		if _, err := store.AppendEvent(ctx, Event{
			EventID:   fmt.Sprintf("delta-%04d", i),
			RunID:     runID,
			EventType: "bridge.worker_delta",
			Epoch:     0,
			Payload:   json.RawMessage(`{"d":"x"}`),
		}); err != nil {
			t.Fatalf("append delta %d: %v", i, err)
		}
	}
	for i := 0; i < 250; i++ {
		ev := Event{
			EventID:   fmt.Sprintf("biz-%04d", i),
			RunID:     runID,
			EventType: "session.step",
			Epoch:     0,
			Payload:   json.RawMessage(fmt.Sprintf(`{"i":%d}`, i)),
		}
		if i%50 == 0 || i == 249 {
			ev.Artifacts = []ArtifactRef{{
				ArtifactHash:   art.ArtifactHash,
				ByteSize:       art.ByteSize,
				Preview:        "tail-artifact-data",
				MediaType:      "text/plain",
				RedactionState: "raw",
			}}
		}
		if _, err := store.AppendEvent(ctx, ev); err != nil {
			t.Fatalf("append biz %d: %v", i, err)
		}
	}

	excluded, err := store.ListEvents(ctx, EventFilter{
		RunID:             runID,
		Limit:             MaxEventLimit,
		ExcludeEventTypes: []string{"bridge.worker_delta", " ", "bridge.worker_delta"},
	})
	if err != nil {
		t.Fatalf("ListEvents exclude: %v", err)
	}
	if len(excluded) != 250 {
		t.Fatalf("excluded len = %d, want 250", len(excluded))
	}
	if len(excluded[0].Artifacts) != 1 || excluded[0].Artifacts[0].ArtifactHash != art.ArtifactHash {
		t.Fatalf("expected artifact ref on first biz event, got %+v", excluded[0].Artifacts)
	}

	tailed, err := store.ListEvents(ctx, EventFilter{
		RunID:             runID,
		Tail:              40,
		ExcludeEventTypes: []string{"bridge.worker_delta"},
	})
	if err != nil {
		t.Fatalf("ListEvents tail+exclude: %v", err)
	}
	if len(tailed) != 40 {
		t.Fatalf("tailed len = %d, want 40", len(tailed))
	}
	if tailed[0].EventID != "biz-0210" || tailed[39].EventID != "biz-0249" {
		t.Fatalf("unexpected tail range: %s .. %s", tailed[0].EventID, tailed[39].EventID)
	}
	for i := 1; i < len(tailed); i++ {
		if tailed[i].Sequence <= tailed[i-1].Sequence {
			t.Fatalf("tailed not ascending at %d", i)
		}
	}
	if len(tailed[39].Artifacts) != 1 || tailed[39].Artifacts[0].ArtifactHash != art.ArtifactHash {
		t.Fatalf("expected batched artifact ref on last biz event, got %+v", tailed[39].Artifacts)
	}

	tailAll, err := store.ListEvents(ctx, EventFilter{RunID: runID, Tail: 10})
	if err != nil || len(tailAll) != 10 || tailAll[9].EventID != "biz-0249" {
		t.Fatalf("tailAll = %d err=%v", len(tailAll), err)
	}
	if _, err := store.ListEvents(ctx, EventFilter{RunID: runID, Tail: -1}); !errors.Is(err, ErrInvalidEvent) {
		t.Fatalf("negative tail err = %v, want ErrInvalidEvent", err)
	}
}
