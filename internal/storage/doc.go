// Package storage provides Aporia's durable event log and content-addressed artifact store.
//
// SQLite writes are serialized by one writer goroutine and a bounded queue. Each event and
// its artifact references commit in one transaction, with event_id implementing idempotent
// replay. Raw artifacts are stored by SHA-256 before their lightweight references are logged.
// Open removes unreferenced artifacts and interrupted temporary files before accepting writes.
package storage
