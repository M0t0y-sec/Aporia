package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestArtifactStoreRoundTripAndIntegrity(t *testing.T) {
	t.Parallel()

	store, err := NewArtifactStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewArtifactStore: %v", err)
	}
	content := []byte("large output\nwith multiple bytes\n")
	expectedHash := sha256.Sum256(content)

	artifact, err := store.PutBytes(context.Background(), content)
	if err != nil {
		t.Fatalf("PutBytes: %v", err)
	}
	if artifact.ArtifactHash != hex.EncodeToString(expectedHash[:]) {
		t.Fatalf("hash = %q, want %x", artifact.ArtifactHash, expectedHash)
	}
	if artifact.ByteSize != int64(len(content)) {
		t.Fatalf("size = %d, want %d", artifact.ByteSize, len(content))
	}

	replayed, err := store.Put(context.Background(), bytes.NewReader(content))
	if err != nil {
		t.Fatalf("deduplicated Put: %v", err)
	}
	if replayed != artifact {
		t.Fatalf("replayed artifact = %+v, want %+v", replayed, artifact)
	}

	verified, err := store.Verify(context.Background(), artifact.ArtifactHash)
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if verified != artifact {
		t.Fatalf("verified artifact = %+v, want %+v", verified, artifact)
	}

	reader, err := store.Open(artifact.ArtifactHash)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	got, err := io.ReadAll(reader)
	closeErr := reader.Close()
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	if closeErr != nil {
		t.Fatalf("Close artifact: %v", closeErr)
	}
	if !bytes.Equal(got, content) {
		t.Fatalf("artifact content = %q, want %q", got, content)
	}

	path, err := store.Path(artifact.ArtifactHash)
	if err != nil {
		t.Fatalf("Path: %v", err)
	}
	if err := os.WriteFile(path, bytes.Repeat([]byte{'x'}, len(content)), 0o600); err != nil {
		t.Fatalf("corrupt artifact: %v", err)
	}
	if _, err := store.Verify(context.Background(), artifact.ArtifactHash); !errors.Is(err, ErrArtifactCorrupt) {
		t.Fatalf("Verify corrupt error = %v, want ErrArtifactCorrupt", err)
	}

	if _, err := store.PutBytes(context.Background(), content); err != nil {
		t.Fatalf("Put repair: %v", err)
	}
	if _, err := store.Verify(context.Background(), artifact.ArtifactHash); err != nil {
		t.Fatalf("Verify after repair: %v", err)
	}
}

func TestArtifactStoreRejectsInvalidHashAndHonorsCancellation(t *testing.T) {
	t.Parallel()

	store, err := NewArtifactStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewArtifactStore: %v", err)
	}
	for _, hash := range []string{"", "../escape", strings.Repeat("A", 64), strings.Repeat("g", 64)} {
		if _, err := store.Verify(context.Background(), hash); !errors.Is(err, ErrInvalidArtifact) {
			t.Errorf("Verify(%q) error = %v, want ErrInvalidArtifact", hash, err)
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := store.Put(ctx, strings.NewReader("payload")); !errors.Is(err, context.Canceled) {
		t.Fatalf("Put canceled error = %v, want context.Canceled", err)
	}
}

func TestArtifactStoreCleanupOrphans(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	store, err := NewArtifactStore(root)
	if err != nil {
		t.Fatalf("NewArtifactStore: %v", err)
	}
	kept, err := store.PutBytes(context.Background(), []byte("referenced"))
	if err != nil {
		t.Fatalf("Put referenced: %v", err)
	}
	orphan, err := store.PutBytes(context.Background(), []byte("orphan"))
	if err != nil {
		t.Fatalf("Put orphan: %v", err)
	}
	tempPath := filepath.Join(root, ".put-stale")
	if err := os.WriteFile(tempPath, []byte("partial"), 0o600); err != nil {
		t.Fatalf("write temp: %v", err)
	}

	result, err := store.CleanupOrphans(
		context.Background(),
		map[string]struct{}{kept.ArtifactHash: {}},
	)
	if err != nil {
		t.Fatalf("CleanupOrphans: %v", err)
	}
	if result.Kept != 1 || result.RemovedTemps != 1 {
		t.Fatalf("cleanup result = %+v", result)
	}
	if len(result.RemovedHashes) != 1 || result.RemovedHashes[0] != orphan.ArtifactHash {
		t.Fatalf("removed hashes = %v, want [%s]", result.RemovedHashes, orphan.ArtifactHash)
	}
	if _, err := store.Verify(context.Background(), kept.ArtifactHash); err != nil {
		t.Fatalf("kept artifact unavailable: %v", err)
	}
	if _, err := store.Verify(context.Background(), orphan.ArtifactHash); !errors.Is(err, ErrArtifactNotFound) {
		t.Fatalf("orphan Verify error = %v, want ErrArtifactNotFound", err)
	}
	if _, err := os.Stat(tempPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale temp file still exists: %v", err)
	}
}
