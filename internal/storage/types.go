package storage

import (
	"encoding/json"
	"errors"
	"time"
)

const (
	DefaultQueueCapacity = 256
	DefaultBusyTimeout   = 5 * time.Second
	DefaultEventLimit    = 100
	MaxEventLimit        = 1000
)

var (
	ErrClosed            = errors.New("storage: store is closed")
	ErrEventNotFound     = errors.New("storage: event not found")
	ErrEventIDConflict   = errors.New("storage: event_id already exists with different content")
	ErrInvalidEvent      = errors.New("storage: invalid event")
	ErrInvalidArtifact   = errors.New("storage: invalid artifact")
	ErrArtifactNotFound  = errors.New("storage: artifact not found")
	ErrArtifactCorrupt   = errors.New("storage: artifact integrity check failed")
	ErrArtifactSize      = errors.New("storage: artifact byte_size does not match stored content")
	ErrInvalidConfig     = errors.New("storage: invalid configuration")
	ErrUnsupportedSchema = errors.New("storage: unsupported database schema version")
)

// Config configures both the SQLite event log and the content-addressed artifact store.
type Config struct {
	DatabasePath  string
	ArtifactDir   string
	QueueCapacity int
	BusyTimeout   time.Duration
}

// Artifact is the immutable identity and size of an artifact stored on disk.
type Artifact struct {
	ArtifactHash string `json:"artifact_hash"`
	ByteSize     int64  `json:"byte_size"`
}

// ArtifactRef is the lightweight artifact contract persisted alongside an event.
type ArtifactRef struct {
	ArtifactHash   string `json:"artifact_hash"`
	ByteSize       int64  `json:"byte_size"`
	Preview        string `json:"preview"`
	MediaType      string `json:"media_type,omitempty"`
	LineCount      *int64 `json:"line_count,omitempty"`
	RedactionState string `json:"redaction_state,omitempty"`
}

// Event is one durable state-log entry. Payload must contain valid JSON.
type Event struct {
	Sequence  int64           `json:"sequence,omitempty"`
	EventID   string          `json:"event_id"`
	RunID     string          `json:"run_id"`
	EventType string          `json:"event_type"`
	Epoch     uint64          `json:"epoch"`
	Payload   json.RawMessage `json:"payload"`
	Artifacts []ArtifactRef   `json:"artifact_refs,omitempty"`
	CreatedAt time.Time       `json:"created_at"`
}

// AppendResult reports whether an event was inserted or was an idempotent replay.
type AppendResult struct {
	Sequence int64 `json:"sequence"`
	Inserted bool  `json:"inserted"`
}

// EventFilter selects a deterministic, ascending page of events.
type EventFilter struct {
	RunID             string
	AfterSequence     int64
	Limit             int
	Tail              int
	ExcludeEventTypes []string
}

// CleanupResult describes files removed by startup orphan cleanup.
type CleanupResult struct {
	RemovedHashes []string `json:"removed_hashes"`
	RemovedTemps  int      `json:"removed_temps"`
	Kept          int      `json:"kept"`
}
