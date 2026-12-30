package storage

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const schemaVersion = 5

const schemaSQL = `
CREATE TABLE events (
	sequence INTEGER PRIMARY KEY AUTOINCREMENT,
	event_id TEXT NOT NULL UNIQUE CHECK (length(event_id) > 0),
	run_id TEXT NOT NULL CHECK (length(run_id) > 0),
	event_type TEXT NOT NULL CHECK (length(event_type) > 0),
	epoch INTEGER NOT NULL CHECK (epoch >= 0),
	payload BLOB NOT NULL CHECK (length(payload) > 0),
	created_at TEXT NOT NULL
);

CREATE INDEX events_run_sequence ON events(run_id, sequence);

CREATE TABLE artifact_references (
	event_id TEXT NOT NULL,
	position INTEGER NOT NULL CHECK (position >= 0),
	artifact_hash TEXT NOT NULL
		CHECK (
			length(artifact_hash) = 64
			AND artifact_hash NOT GLOB '*[^0-9a-f]*'
		),
	byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
	preview TEXT NOT NULL CHECK (length(CAST(preview AS BLOB)) <= 4096),
	media_type TEXT NOT NULL CHECK (length(CAST(media_type AS BLOB)) <= 128),
	line_count INTEGER CHECK (line_count IS NULL OR line_count >= 0),
	redaction_state TEXT NOT NULL CHECK (redaction_state IN ('', 'raw', 'redacted')),
	PRIMARY KEY (event_id, position),
	UNIQUE (event_id, artifact_hash),
	FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE CASCADE
);
`

// Store owns the single SQLite writer and the artifact directory.
type Store struct {
	config    Config
	artifacts *ArtifactStore
	writerDB  *sql.DB
	readerDB  *sql.DB

	queue      chan writeRequest
	stop       chan struct{}
	writerDone chan struct{}

	stateMu      sync.RWMutex
	closed       bool
	closeOnce    sync.Once
	closeErr     error
	startupClean CleanupResult

	subMu       sync.RWMutex
	subscribers map[uint64]eventSubscriber
	nextSubID   uint64
}

type eventSubscriber struct {
	runID string
	ch    chan Event
}

type writeRequest struct {
	ctx                context.Context
	event              Event
	generatedCreatedAt bool
	customFn           func(ctx context.Context, tx *sql.Tx) error
	result             chan writeResponse
}

type writeResponse struct {
	result AppendResult
	err    error
}

// Open creates or reopens a store, verifies WAL mode for file-backed databases,
// migrates the schema, and removes artifact files that are not referenced by the
// durable event log.
func Open(ctx context.Context, config Config) (*Store, error) {
	if ctx == nil {
		return nil, errors.New("storage: nil context")
	}
	normalized, err := normalizeConfig(config)
	if err != nil {
		return nil, err
	}

	artifacts, err := NewArtifactStore(normalized.ArtifactDir)
	if err != nil {
		return nil, err
	}

	databasePath := normalized.DatabasePath
	if normalized.DatabasePath != ":memory:" {
		databasePath, err = filepath.Abs(normalized.DatabasePath)
		if err != nil {
			return nil, fmt.Errorf("storage: resolve database path: %w", err)
		}
		if err := os.MkdirAll(filepath.Dir(databasePath), 0o700); err != nil {
			return nil, fmt.Errorf("storage: create database directory: %w", err)
		}
	}

	writerDB, err := openSQLite(normalized, databasePath, true)
	if err != nil {
		return nil, err
	}
	store := &Store{
		config:      normalized,
		artifacts:   artifacts,
		writerDB:    writerDB,
		readerDB:    writerDB,
		stop:        make(chan struct{}),
		writerDone:  make(chan struct{}),
		subscribers: make(map[uint64]eventSubscriber),
	}

	cleanupOpen := func(openErr error) (*Store, error) {
		_ = writerDB.Close()
		if store.readerDB != nil && store.readerDB != writerDB {
			_ = store.readerDB.Close()
		}
		return nil, openErr
	}

	if err := store.configureAndMigrate(ctx); err != nil {
		return cleanupOpen(err)
	}
	if normalized.DatabasePath != ":memory:" {
		readerDB, err := openSQLite(normalized, databasePath, false)
		if err != nil {
			return cleanupOpen(err)
		}
		store.readerDB = readerDB
	}

	referenced, err := store.referencedArtifacts(ctx)
	if err != nil {
		return cleanupOpen(err)
	}
	cleanup, err := artifacts.CleanupOrphans(ctx, referenced)
	if err != nil {
		return cleanupOpen(err)
	}
	store.startupClean = cleanup
	store.queue = make(chan writeRequest, normalized.QueueCapacity)

	go store.runWriter()
	return store, nil
}

// StartupCleanup returns a copy of the cleanup summary produced by Open.
func (store *Store) StartupCleanup() CleanupResult {
	if store == nil {
		return CleanupResult{}
	}
	result := store.startupClean
	result.RemovedHashes = append([]string(nil), result.RemovedHashes...)
	return result
}

// Artifacts exposes the artifact store for verification and read access. Writes
// through Store.PutArtifact honor Store's lifecycle state and are preferred.
func (store *Store) Artifacts() *ArtifactStore {
	if store == nil {
		return nil
	}
	return store.artifacts
}

// PutArtifact streams and durably stores a large object before an event references it.
func (store *Store) PutArtifact(ctx context.Context, r io.Reader) (Artifact, error) {
	if ctx == nil {
		return Artifact{}, errors.New("storage: nil context")
	}
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Artifact{}, ErrClosed
	}
	return store.artifacts.Put(ctx, r)
}

// AppendEvent inserts an event and all of its artifact references in one transaction.
// Replaying the same event_id with equivalent content is a successful no-op.
func (store *Store) AppendEvent(ctx context.Context, event Event) (AppendResult, error) {
	if ctx == nil {
		return AppendResult{}, errors.New("storage: nil context")
	}

	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return AppendResult{}, ErrClosed
	}

	normalized, generatedCreatedAt, err := normalizeEvent(ctx, event)
	if err != nil {
		return AppendResult{}, err
	}
	for _, ref := range normalized.Artifacts {
		if err := store.artifacts.verifyRef(ctx, ref); err != nil {
			return AppendResult{}, err
		}
	}
	if err := ctx.Err(); err != nil {
		return AppendResult{}, err
	}

	response := make(chan writeResponse, 1)
	request := writeRequest{
		ctx:                ctx,
		event:              normalized,
		generatedCreatedAt: generatedCreatedAt,
		result:             response,
	}
	select {
	case store.queue <- request:
	case <-ctx.Done():
		return AppendResult{}, ctx.Err()
	}

	select {
	case result := <-response:
		return result.result, result.err
	case <-ctx.Done():
		return AppendResult{}, ctx.Err()
	}
}

// Event fetches one durable event by event_id.
func (store *Store) Event(ctx context.Context, eventID string) (Event, error) {
	if ctx == nil {
		return Event{}, errors.New("storage: nil context")
	}
	if strings.TrimSpace(eventID) == "" {
		return Event{}, fmt.Errorf("%w: event_id is required", ErrInvalidEvent)
	}

	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Event{}, ErrClosed
	}

	event, err := readEventByID(ctx, store.readerDB, eventID)
	if err != nil {
		return Event{}, err
	}
	event.Artifacts, err = readArtifactRefs(ctx, store.readerDB, eventID)
	if err != nil {
		return Event{}, err
	}
	return event, nil
}

// ListEvents returns events ordered by ascending sequence.
func (store *Store) ListEvents(ctx context.Context, filter EventFilter) ([]Event, error) {
	if ctx == nil {
		return nil, errors.New("storage: nil context")
	}
	if filter.AfterSequence < 0 {
		return nil, fmt.Errorf("%w: after_sequence must not be negative", ErrInvalidEvent)
	}
	if filter.Tail < 0 {
		return nil, fmt.Errorf("%w: tail must not be negative", ErrInvalidEvent)
	}
	limit := filter.Limit
	if filter.Tail > 0 {
		limit = filter.Tail
	} else if limit <= 0 {
		limit = DefaultEventLimit
	}
	if limit > MaxEventLimit {
		limit = MaxEventLimit
	}

	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}

	query := `
		SELECT sequence, event_id, run_id, event_type, epoch, payload, created_at
		FROM events
		WHERE sequence > ?`
	arguments := []any{filter.AfterSequence}
	if filter.RunID != "" {
		query += ` AND run_id = ?`
		arguments = append(arguments, filter.RunID)
	}
	if len(filter.ExcludeEventTypes) > 0 {
		seen := make(map[string]struct{}, len(filter.ExcludeEventTypes))
		placeholders := make([]string, 0, len(filter.ExcludeEventTypes))
		for _, raw := range filter.ExcludeEventTypes {
			evType := strings.TrimSpace(raw)
			if evType == "" {
				continue
			}
			if _, ok := seen[evType]; ok {
				continue
			}
			seen[evType] = struct{}{}
			placeholders = append(placeholders, "?")
			arguments = append(arguments, evType)
		}
		if len(placeholders) > 0 {
			query += ` AND event_type NOT IN (` + strings.Join(placeholders, ",") + `)`
		}
	}
	if filter.Tail > 0 {
		query += ` ORDER BY sequence DESC LIMIT ?`
	} else {
		query += ` ORDER BY sequence ASC LIMIT ?`
	}
	arguments = append(arguments, limit)

	rows, err := store.readerDB.QueryContext(ctx, query, arguments...)
	if err != nil {
		return nil, fmt.Errorf("storage: list events: %w", err)
	}
	defer rows.Close()

	events := make([]Event, 0)
	for rows.Next() {
		event, err := scanEvent(rows)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list events: %w", err)
	}
	if filter.Tail > 0 {
		for left, right := 0, len(events)-1; left < right; left, right = left+1, right-1 {
			events[left], events[right] = events[right], events[left]
		}
	}
	if err := readArtifactRefsBatch(ctx, store.readerDB, events); err != nil {
		return nil, err
	}
	return events, nil
}

// Close stops intake, drains all accepted writes, checkpoints WAL, and closes SQLite.
func (store *Store) Close() error {
	if store == nil {
		return nil
	}
	store.closeOnce.Do(func() {
		store.stateMu.Lock()
		store.closed = true
		close(store.stop)
		store.stateMu.Unlock()

		<-store.writerDone

		checkpointCtx, cancel := context.WithTimeout(context.Background(), store.config.BusyTimeout)
		_, checkpointErr := store.writerDB.ExecContext(checkpointCtx, "PRAGMA wal_checkpoint(TRUNCATE)")
		cancel()

		writerErr := store.writerDB.Close()
		var readerErr error
		if store.readerDB != nil && store.readerDB != store.writerDB {
			readerErr = store.readerDB.Close()
		}
		store.closeErr = errors.Join(checkpointErr, writerErr, readerErr)
	})
	return store.closeErr
}

func (store *Store) runWriter() {
	defer close(store.writerDone)
	for {
		select {
		case request := <-store.queue:
			store.dispatchWrite(request)
		case <-store.stop:
			store.drainWriter()
			return
		}
	}
}

func (store *Store) drainWriter() {
	for {
		select {
		case request := <-store.queue:
			store.dispatchWrite(request)
		default:
			return
		}
	}
}

func (store *Store) dispatchWrite(request writeRequest) {
	if err := request.ctx.Err(); err != nil {
		request.result <- writeResponse{err: err}
		return
	}
	if request.customFn != nil {
		err := store.runCustomTx(request.ctx, request.customFn)
		request.result <- writeResponse{err: err}
		return
	}
	result, err := store.writeEvent(request)
	if err == nil && result.Inserted {
		ev := request.event
		ev.Sequence = result.Sequence
		store.publishEvent(ev)
	}
	request.result <- writeResponse{result: result, err: err}
}

func (store *Store) runCustomTx(ctx context.Context, fn func(ctx context.Context, tx *sql.Tx) error) error {
	tx, err := store.writerDB.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("storage: begin transaction: %w", err)
	}
	defer func() {
		_ = tx.Rollback()
	}()
	if err := fn(ctx, tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: commit transaction: %w", err)
	}
	return nil
}

func (store *Store) execWrite(ctx context.Context, fn func(ctx context.Context, tx *sql.Tx) error) error {
	if ctx == nil {
		return errors.New("storage: nil context")
	}
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return ErrClosed
	}
	response := make(chan writeResponse, 1)
	req := writeRequest{ctx: ctx, customFn: fn, result: response}
	select {
	case store.queue <- req:
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case res := <-response:
		return res.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Subscribe registers a live event stream listener for runID (or all runs if empty).
// Drops oldest/excess notifications instead of blocking the SQLite writer.
func (store *Store) Subscribe(runID string) (<-chan Event, func()) {
	ch := make(chan Event, 256)
	store.subMu.Lock()
	store.nextSubID++
	id := store.nextSubID
	if store.subscribers == nil {
		store.subscribers = make(map[uint64]eventSubscriber)
	}
	store.subscribers[id] = eventSubscriber{runID: runID, ch: ch}
	store.subMu.Unlock()
	var once sync.Once
	cancel := func() {
		once.Do(func() {
			store.subMu.Lock()
			delete(store.subscribers, id)
			store.subMu.Unlock()
		})
	}
	return ch, cancel
}

func (store *Store) publishEvent(event Event) {
	store.subMu.RLock()
	defer store.subMu.RUnlock()
	for _, sub := range store.subscribers {
		if sub.runID != "" && sub.runID != event.RunID {
			continue
		}
		select {
		case sub.ch <- event:
		default:
		}
	}
}

func (store *Store) writeEvent(request writeRequest) (AppendResult, error) {
	tx, err := store.writerDB.BeginTx(request.ctx, &sql.TxOptions{})
	if err != nil {
		return AppendResult{}, fmt.Errorf("storage: begin event transaction: %w", err)
	}
	defer func() {
		_ = tx.Rollback()
	}()

	existing, existingRefs, found, err := readEventForCompare(request.ctx, tx, request.event.EventID)
	if err != nil {
		return AppendResult{}, err
	}
	if found {
		matches, compareErr := eventsMatch(request, existing, existingRefs)
		if compareErr != nil {
			return AppendResult{}, compareErr
		}
		if !matches {
			return AppendResult{}, ErrEventIDConflict
		}
		if err := tx.Commit(); err != nil {
			return AppendResult{}, fmt.Errorf("storage: commit duplicate event check: %w", err)
		}
		return AppendResult{Sequence: existing.Sequence, Inserted: false}, nil
	}

	result, err := tx.ExecContext(
		request.ctx,
		`INSERT INTO events(event_id, run_id, event_type, epoch, payload, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		request.event.EventID,
		request.event.RunID,
		request.event.EventType,
		int64(request.event.Epoch),
		[]byte(request.event.Payload),
		formatTimestamp(request.event.CreatedAt),
	)
	if err != nil {
		return AppendResult{}, fmt.Errorf("storage: insert event: %w", err)
	}
	sequence, err := result.LastInsertId()
	if err != nil {
		return AppendResult{}, fmt.Errorf("storage: read event sequence: %w", err)
	}

	for position, ref := range request.event.Artifacts {
		var lineCount any
		if ref.LineCount != nil {
			lineCount = *ref.LineCount
		}
		if _, err := tx.ExecContext(
			request.ctx,
			`INSERT INTO artifact_references(
				event_id, position, artifact_hash, byte_size, preview,
				media_type, line_count, redaction_state
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			request.event.EventID,
			position,
			ref.ArtifactHash,
			ref.ByteSize,
			ref.Preview,
			ref.MediaType,
			lineCount,
			ref.RedactionState,
		); err != nil {
			return AppendResult{}, fmt.Errorf("storage: insert artifact reference: %w", err)
		}
	}

	if err := applyProjectionTx(request.ctx, tx, request.event, sequence); err != nil {
		return AppendResult{}, fmt.Errorf("storage: project event %s: %w", request.event.EventType, err)
	}

	if err := tx.Commit(); err != nil {
		return AppendResult{}, fmt.Errorf("storage: commit event: %w", err)
	}
	return AppendResult{Sequence: sequence, Inserted: true}, nil
}

func (store *Store) referencedArtifacts(ctx context.Context) (map[string]struct{}, error) {
	rows, err := store.writerDB.QueryContext(ctx, `SELECT DISTINCT artifact_hash FROM artifact_references`)
	if err != nil {
		return nil, fmt.Errorf("storage: query referenced artifacts: %w", err)
	}
	defer rows.Close()

	referenced := make(map[string]struct{})
	for rows.Next() {
		var hash string
		if err := rows.Scan(&hash); err != nil {
			return nil, fmt.Errorf("storage: scan referenced artifact: %w", err)
		}
		referenced[hash] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: iterate referenced artifacts: %w", err)
	}
	return referenced, nil
}

func (store *Store) configureAndMigrate(ctx context.Context) error {
	if store.config.DatabasePath != ":memory:" {
		var journalMode string
		if err := store.writerDB.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&journalMode); err != nil {
			return fmt.Errorf("storage: read journal mode: %w", err)
		}
		if !strings.EqualFold(journalMode, "wal") {
			return fmt.Errorf("storage: sqlite journal_mode is %q, expected wal", journalMode)
		}
	}

	tx, err := store.writerDB.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("storage: begin schema transaction: %w", err)
	}
	defer func() {
		_ = tx.Rollback()
	}()

	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return fmt.Errorf("storage: read schema version: %w", err)
	}
	switch version {
	case 0:
		if _, err := tx.ExecContext(ctx, schemaSQL); err != nil {
			return fmt.Errorf("storage: create schema: %w", err)
		}
		if _, err := tx.ExecContext(ctx, projectionSchemaSQL); err != nil {
			return fmt.Errorf("storage: create projection schema: %w", err)
		}
		if _, err := tx.ExecContext(ctx, providerSchemaSQL); err != nil {
			return fmt.Errorf("storage: create provider schema: %w", err)
		}
	case 1:
		if _, err := tx.ExecContext(ctx, projectionSchemaSQL); err != nil {
			return fmt.Errorf("storage: migrate projection schema: %w", err)
		}
		if _, err := tx.ExecContext(ctx, providerSchemaSQL); err != nil {
			return fmt.Errorf("storage: migrate provider schema: %w", err)
		}
	case 2:
		if err := migrateV2ToV3Tx(ctx, tx); err != nil {
			return fmt.Errorf("storage: migrate v2 to v3: %w", err)
		}
		fallthrough
	case 3:
		if err := migrateV3ToV4Tx(ctx, tx); err != nil {
			return fmt.Errorf("storage: migrate v3 to v4: %w", err)
		}
		fallthrough
	case 4:
		if err := migrateV4ToV5Tx(ctx, tx); err != nil {
			return fmt.Errorf("storage: migrate v4 to v5: %w", err)
		}
	case schemaVersion:
	default:
		return fmt.Errorf("%w: got %d, supported %d", ErrUnsupportedSchema, version, schemaVersion)
	}
	if version != schemaVersion {
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", schemaVersion)); err != nil {
			return fmt.Errorf("storage: set schema version: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: commit schema transaction: %w", err)
	}
	return nil
}

func normalizeConfig(config Config) (Config, error) {
	if strings.TrimSpace(config.DatabasePath) == "" {
		return Config{}, fmt.Errorf("%w: database path is required", ErrInvalidConfig)
	}
	if strings.TrimSpace(config.ArtifactDir) == "" {
		return Config{}, fmt.Errorf("%w: artifact directory is required", ErrInvalidConfig)
	}
	if config.QueueCapacity == 0 {
		config.QueueCapacity = DefaultQueueCapacity
	}
	if config.QueueCapacity < 0 {
		return Config{}, fmt.Errorf("%w: queue capacity must be positive", ErrInvalidConfig)
	}
	if config.BusyTimeout == 0 {
		config.BusyTimeout = DefaultBusyTimeout
	}
	if config.BusyTimeout < 0 {
		return Config{}, fmt.Errorf("%w: busy timeout must be positive", ErrInvalidConfig)
	}
	return config, nil
}

func openSQLite(config Config, databasePath string, writer bool) (*sql.DB, error) {
	query := url.Values{}
	busyTimeoutMS := config.BusyTimeout.Milliseconds()
	if busyTimeoutMS < 1 {
		busyTimeoutMS = 1
	}
	query.Add("_pragma", fmt.Sprintf("busy_timeout(%d)", busyTimeoutMS))
	query.Add("_pragma", "foreign_keys(1)")
	if databasePath != ":memory:" {
		query.Add("_pragma", "journal_mode(WAL)")
	}
	query.Add("_pragma", "synchronous(FULL)")
	if writer {
		query.Set("_txlock", "immediate")
	}
	if databasePath != ":memory:" && writer {
		query.Set("mode", "rwc")
	} else if databasePath != ":memory:" {
		query.Set("mode", "rw")
	}

	dsn := sqliteDSN(databasePath, query)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("storage: open sqlite: %w", err)
	}
	if writer {
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	} else {
		db.SetMaxOpenConns(4)
		db.SetMaxIdleConns(4)
	}
	db.SetConnMaxLifetime(0)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("storage: connect sqlite: %w", err)
	}
	return db, nil
}

func sqliteDSN(databasePath string, query url.Values) string {
	if databasePath == ":memory:" {
		return ":memory:?" + query.Encode()
	}
	slashPath := filepath.ToSlash(databasePath)
	if !strings.HasPrefix(slashPath, "/") {
		slashPath = "/" + slashPath
	}
	fileURL := url.URL{Scheme: "file", Path: slashPath}
	fileURL.RawQuery = query.Encode()
	return fileURL.String()
}

func normalizeEvent(ctx context.Context, event Event) (Event, bool, error) {
	if err := ctx.Err(); err != nil {
		return Event{}, false, err
	}
	if strings.TrimSpace(event.EventID) == "" {
		return Event{}, false, fmt.Errorf("%w: event_id is required", ErrInvalidEvent)
	}
	if len(event.EventID) > 256 {
		return Event{}, false, fmt.Errorf("%w: event_id exceeds 256 bytes", ErrInvalidEvent)
	}
	if strings.TrimSpace(event.RunID) == "" {
		return Event{}, false, fmt.Errorf("%w: run_id is required", ErrInvalidEvent)
	}
	if len(event.RunID) > 256 {
		return Event{}, false, fmt.Errorf("%w: run_id exceeds 256 bytes", ErrInvalidEvent)
	}
	if strings.TrimSpace(event.EventType) == "" {
		return Event{}, false, fmt.Errorf("%w: event_type is required", ErrInvalidEvent)
	}
	if len(event.EventType) > 256 {
		return Event{}, false, fmt.Errorf("%w: event_type exceeds 256 bytes", ErrInvalidEvent)
	}
	if event.Epoch > math.MaxInt64 {
		return Event{}, false, fmt.Errorf("%w: epoch exceeds sqlite integer range", ErrInvalidEvent)
	}
	if len(event.Payload) == 0 || !json.Valid(event.Payload) {
		return Event{}, false, fmt.Errorf("%w: payload must be valid JSON", ErrInvalidEvent)
	}

	normalized := event
	normalized.Payload = append(json.RawMessage(nil), event.Payload...)
	normalized.Artifacts = make([]ArtifactRef, len(event.Artifacts))
	seenHashes := make(map[string]struct{}, len(event.Artifacts))
	for index, ref := range event.Artifacts {
		if err := validateArtifactRef(ref); err != nil {
			return Event{}, false, err
		}
		if _, exists := seenHashes[ref.ArtifactHash]; exists {
			return Event{}, false, fmt.Errorf("%w: duplicate artifact hash %s", ErrInvalidEvent, ref.ArtifactHash)
		}
		seenHashes[ref.ArtifactHash] = struct{}{}
		if ref.LineCount != nil {
			lineCount := *ref.LineCount
			ref.LineCount = &lineCount
		}
		normalized.Artifacts[index] = ref
	}

	generatedCreatedAt := event.CreatedAt.IsZero()
	if generatedCreatedAt {
		normalized.CreatedAt = time.Now().UTC()
	} else {
		normalized.CreatedAt = event.CreatedAt.UTC()
	}
	return normalized, generatedCreatedAt, nil
}

func formatTimestamp(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanEvent(scanner rowScanner) (Event, error) {
	var event Event
	var epoch int64
	var payload []byte
	var createdAt string
	if err := scanner.Scan(
		&event.Sequence,
		&event.EventID,
		&event.RunID,
		&event.EventType,
		&epoch,
		&payload,
		&createdAt,
	); err != nil {
		return Event{}, fmt.Errorf("storage: scan event: %w", err)
	}
	parsedTime, err := time.Parse(time.RFC3339Nano, createdAt)
	if err != nil {
		return Event{}, fmt.Errorf("storage: parse created_at: %w", err)
	}
	event.Epoch = uint64(epoch)
	event.Payload = append(json.RawMessage(nil), payload...)
	event.CreatedAt = parsedTime.UTC()
	return event, nil
}

func readEventByID(ctx context.Context, queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, eventID string) (Event, error) {
	row := queryer.QueryRowContext(
		ctx,
		`SELECT sequence, event_id, run_id, event_type, epoch, payload, created_at
		 FROM events WHERE event_id = ?`,
		eventID,
	)
	event, err := scanEvent(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, fmt.Errorf("%w: %s", ErrEventNotFound, eventID)
	}
	if err != nil {
		return Event{}, err
	}
	return event, nil
}

func readEventForCompare(
	ctx context.Context,
	tx *sql.Tx,
	eventID string,
) (Event, []ArtifactRef, bool, error) {
	row := tx.QueryRowContext(
		ctx,
		`SELECT sequence, event_id, run_id, event_type, epoch, payload, created_at
		 FROM events WHERE event_id = ?`,
		eventID,
	)
	event, err := scanEvent(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, nil, false, nil
	}
	if err != nil {
		return Event{}, nil, false, err
	}
	refs, err := readArtifactRefs(ctx, tx, eventID)
	if err != nil {
		return Event{}, nil, false, err
	}
	return event, refs, true, nil
}

func readArtifactRefs(ctx context.Context, queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, eventID string) ([]ArtifactRef, error) {
	rows, err := queryer.QueryContext(
		ctx,
		`SELECT artifact_hash, byte_size, preview, media_type, line_count, redaction_state
		 FROM artifact_references
		 WHERE event_id = ?
		 ORDER BY position ASC`,
		eventID,
	)
	if err != nil {
		return nil, fmt.Errorf("storage: query artifact references: %w", err)
	}
	defer rows.Close()

	refs := make([]ArtifactRef, 0)
	for rows.Next() {
		var ref ArtifactRef
		var lineCount sql.NullInt64
		if err := rows.Scan(
			&ref.ArtifactHash,
			&ref.ByteSize,
			&ref.Preview,
			&ref.MediaType,
			&lineCount,
			&ref.RedactionState,
		); err != nil {
			return nil, fmt.Errorf("storage: scan artifact reference: %w", err)
		}
		if lineCount.Valid {
			value := lineCount.Int64
			ref.LineCount = &value
		}
		refs = append(refs, ref)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: iterate artifact references: %w", err)
	}
	return refs, nil
}

func readArtifactRefsBatch(ctx context.Context, queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, events []Event) error {
	if len(events) == 0 {
		return nil
	}
	refsByID := make(map[string][]ArtifactRef, len(events))
	const chunkSize = 500
	for start := 0; start < len(events); start += chunkSize {
		end := start + chunkSize
		if end > len(events) {
			end = len(events)
		}
		placeholders := make([]string, 0, end-start)
		args := make([]any, 0, end-start)
		for i := start; i < end; i++ {
			placeholders = append(placeholders, "?")
			args = append(args, events[i].EventID)
		}
		rows, err := queryer.QueryContext(
			ctx,
			`SELECT event_id, artifact_hash, byte_size, preview, media_type, line_count, redaction_state
			 FROM artifact_references
			 WHERE event_id IN (`+strings.Join(placeholders, ",")+`)
			 ORDER BY event_id ASC, position ASC`,
			args...,
		)
		if err != nil {
			return fmt.Errorf("storage: batch query artifact references: %w", err)
		}
		for rows.Next() {
			var eventID string
			var ref ArtifactRef
			var lineCount sql.NullInt64
			if err := rows.Scan(
				&eventID,
				&ref.ArtifactHash,
				&ref.ByteSize,
				&ref.Preview,
				&ref.MediaType,
				&lineCount,
				&ref.RedactionState,
			); err != nil {
				_ = rows.Close()
				return fmt.Errorf("storage: scan batch artifact reference: %w", err)
			}
			if lineCount.Valid {
				value := lineCount.Int64
				ref.LineCount = &value
			}
			refsByID[eventID] = append(refsByID[eventID], ref)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return fmt.Errorf("storage: iterate batch artifact references: %w", err)
		}
		if err := rows.Close(); err != nil {
			return fmt.Errorf("storage: close batch artifact references: %w", err)
		}
	}
	for i := range events {
		if refs, ok := refsByID[events[i].EventID]; ok {
			events[i].Artifacts = refs
		} else {
			events[i].Artifacts = []ArtifactRef{}
		}
	}
	return nil
}

func eventsMatch(request writeRequest, existing Event, existingRefs []ArtifactRef) (bool, error) {
	event := request.event
	if existing.EventID != event.EventID ||
		existing.RunID != event.RunID ||
		existing.EventType != event.EventType ||
		existing.Epoch != event.Epoch ||
		!bytes.Equal(existing.Payload, event.Payload) ||
		len(existingRefs) != len(event.Artifacts) {
		return false, nil
	}
	if !request.generatedCreatedAt && !existing.CreatedAt.Equal(event.CreatedAt) {
		return false, nil
	}
	for index := range event.Artifacts {
		if !artifactRefsEqual(existingRefs[index], event.Artifacts[index]) {
			return false, nil
		}
	}
	return true, nil
}

func artifactRefsEqual(left, right ArtifactRef) bool {
	if left.ArtifactHash != right.ArtifactHash ||
		left.ByteSize != right.ByteSize ||
		left.Preview != right.Preview ||
		left.MediaType != right.MediaType ||
		left.RedactionState != right.RedactionState {
		return false
	}
	if left.LineCount == nil || right.LineCount == nil {
		return left.LineCount == nil && right.LineCount == nil
	}
	return *left.LineCount == *right.LineCount
}
