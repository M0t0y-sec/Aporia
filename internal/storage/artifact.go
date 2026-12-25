package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"
)

const copyBufferSize = 64 * 1024

// ArtifactStore stores raw artifacts under their lowercase SHA-256 digest.
type ArtifactStore struct {
	root string
}

// NewArtifactStore creates the artifact directory and returns a content-addressed store.
func NewArtifactStore(root string) (*ArtifactStore, error) {
	if strings.TrimSpace(root) == "" {
		return nil, fmt.Errorf("%w: artifact directory is required", ErrInvalidConfig)
	}

	absoluteRoot, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("storage: resolve artifact directory: %w", err)
	}
	if err := os.MkdirAll(absoluteRoot, 0o700); err != nil {
		return nil, fmt.Errorf("storage: create artifact directory: %w", err)
	}
	info, err := os.Stat(absoluteRoot)
	if err != nil {
		return nil, fmt.Errorf("storage: inspect artifact directory: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%w: artifact path is not a directory", ErrInvalidConfig)
	}

	return &ArtifactStore{root: absoluteRoot}, nil
}

// Root returns the absolute artifact directory.
func (store *ArtifactStore) Root() string {
	if store == nil {
		return ""
	}
	return store.root
}

// Put streams r to disk and returns its SHA-256 identity. Existing valid content is
// deduplicated. Partial files are written to a temporary name and atomically renamed.
func (store *ArtifactStore) Put(ctx context.Context, r io.Reader) (Artifact, error) {
	if ctx == nil {
		return Artifact{}, errors.New("storage: nil context")
	}
	if r == nil {
		return Artifact{}, fmt.Errorf("%w: nil artifact reader", ErrInvalidArtifact)
	}
	if err := ctx.Err(); err != nil {
		return Artifact{}, err
	}

	tempFile, err := os.CreateTemp(store.root, ".put-*")
	if err != nil {
		return Artifact{}, fmt.Errorf("storage: create artifact temp file: %w", err)
	}
	tempName := tempFile.Name()
	keepTemp := false
	defer func() {
		if !keepTemp {
			_ = os.Remove(tempName)
		}
	}()

	hasher := sha256.New()
	written, copyErr := io.CopyBuffer(
		io.MultiWriter(tempFile, hasher),
		&contextReader{ctx: ctx, reader: r},
		make([]byte, copyBufferSize),
	)
	if copyErr != nil {
		_ = tempFile.Close()
		return Artifact{}, fmt.Errorf("storage: write artifact: %w", copyErr)
	}
	if err := tempFile.Sync(); err != nil {
		_ = tempFile.Close()
		return Artifact{}, fmt.Errorf("storage: sync artifact: %w", err)
	}
	if err := tempFile.Close(); err != nil {
		return Artifact{}, fmt.Errorf("storage: close artifact temp file: %w", err)
	}

	artifact := Artifact{
		ArtifactHash: hex.EncodeToString(hasher.Sum(nil)),
		ByteSize:     written,
	}
	destination := filepath.Join(store.root, artifact.ArtifactHash)
	replaceCorrupt := false

	existing, statErr := os.Lstat(destination)
	switch {
	case statErr == nil:
		if !existing.Mode().IsRegular() {
			return Artifact{}, fmt.Errorf("%w: artifact path is not a regular file", ErrArtifactCorrupt)
		}
		stored, verifyErr := verifyArtifactFile(ctx, destination, artifact.ArtifactHash)
		if verifyErr == nil && stored.ByteSize == artifact.ByteSize {
			return artifact, nil
		}
		if errors.Is(verifyErr, ErrArtifactNotFound) {
			break
		}
		if verifyErr != nil && !errors.Is(verifyErr, ErrArtifactCorrupt) {
			return Artifact{}, verifyErr
		}
		replaceCorrupt = true
	case !errors.Is(statErr, os.ErrNotExist):
		return Artifact{}, fmt.Errorf("storage: inspect artifact destination: %w", statErr)
	}

	if err := os.Rename(tempName, destination); err != nil {
		if stored, verifyErr := verifyArtifactFile(ctx, destination, artifact.ArtifactHash); verifyErr == nil {
			if stored.ByteSize != artifact.ByteSize {
				return Artifact{}, fmt.Errorf("%w: existing artifact size differs", ErrArtifactCorrupt)
			}
			return artifact, nil
		}
		if !replaceCorrupt {
			return Artifact{}, fmt.Errorf("storage: commit artifact: %w", err)
		}
		if removeErr := os.Remove(destination); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
			return Artifact{}, fmt.Errorf("storage: remove corrupt artifact before replacement: %w", removeErr)
		}
		if retryErr := os.Rename(tempName, destination); retryErr != nil {
			return Artifact{}, fmt.Errorf("storage: commit replacement artifact: %w", retryErr)
		}
	}
	keepTemp = true
	return artifact, nil
}

// PutBytes stores an in-memory artifact.
func (store *ArtifactStore) PutBytes(ctx context.Context, data []byte) (Artifact, error) {
	return store.Put(ctx, bytes.NewReader(data))
}

// Open returns a reader for a validated artifact hash.
func (store *ArtifactStore) Open(hash string) (io.ReadCloser, error) {
	path, err := store.Path(hash)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("%w: %s", ErrArtifactNotFound, hash)
	}
	if err != nil {
		return nil, fmt.Errorf("storage: inspect artifact: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: artifact path is not a regular file", ErrArtifactCorrupt)
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("storage: open artifact: %w", err)
	}
	return file, nil
}

// Verify recomputes the digest and size of a stored artifact.
func (store *ArtifactStore) Verify(ctx context.Context, hash string) (Artifact, error) {
	if ctx == nil {
		return Artifact{}, errors.New("storage: nil context")
	}
	path, err := store.Path(hash)
	if err != nil {
		return Artifact{}, err
	}
	return verifyArtifactFile(ctx, path, hash)
}

// Path validates a hash and returns the corresponding blob path.
func (store *ArtifactStore) Path(hash string) (string, error) {
	if !isArtifactHash(hash) {
		return "", fmt.Errorf("%w: hash must be 64 lowercase hexadecimal characters", ErrInvalidArtifact)
	}
	return filepath.Join(store.root, hash), nil
}

// CleanupOrphans removes unreferenced blobs and stale Put temporary files. It is
// intended to run before writes are accepted, while the referenced set is stable.
func (store *ArtifactStore) CleanupOrphans(
	ctx context.Context,
	referenced map[string]struct{},
) (CleanupResult, error) {
	if ctx == nil {
		return CleanupResult{}, errors.New("storage: nil context")
	}
	for hash := range referenced {
		if !isArtifactHash(hash) {
			return CleanupResult{}, fmt.Errorf("%w: invalid referenced hash %q", ErrArtifactCorrupt, hash)
		}
	}

	entries, err := os.ReadDir(store.root)
	if err != nil {
		return CleanupResult{}, fmt.Errorf("storage: scan artifact directory: %w", err)
	}

	result := CleanupResult{RemovedHashes: make([]string, 0)}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return CleanupResult{}, err
		}
		name := entry.Name()
		path := filepath.Join(store.root, name)

		if strings.HasPrefix(name, ".put-") {
			if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
				return CleanupResult{}, fmt.Errorf("storage: remove stale artifact temp file: %w", err)
			}
			result.RemovedTemps++
			continue
		}
		if !isArtifactHash(name) || entry.IsDir() {
			continue
		}

		if _, ok := referenced[name]; ok {
			info, err := os.Lstat(path)
			if err != nil {
				return CleanupResult{}, fmt.Errorf("storage: inspect referenced artifact: %w", err)
			}
			if !info.Mode().IsRegular() {
				return CleanupResult{}, fmt.Errorf("%w: referenced artifact is not a regular file", ErrArtifactCorrupt)
			}
			result.Kept++
			continue
		}

		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return CleanupResult{}, fmt.Errorf("storage: remove orphan artifact: %w", err)
		}
		result.RemovedHashes = append(result.RemovedHashes, name)
	}
	sort.Strings(result.RemovedHashes)
	return result, nil
}

func (store *ArtifactStore) verifyRef(ctx context.Context, ref ArtifactRef) error {
	if err := validateArtifactRef(ref); err != nil {
		return err
	}
	stored, err := store.Verify(ctx, ref.ArtifactHash)
	if err != nil {
		return err
	}
	if stored.ByteSize != ref.ByteSize {
		return fmt.Errorf(
			"%w: %s is %d bytes, reference says %d",
			ErrArtifactSize,
			ref.ArtifactHash,
			stored.ByteSize,
			ref.ByteSize,
		)
	}
	return nil
}

func verifyArtifactFile(ctx context.Context, path, expectedHash string) (Artifact, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return Artifact{}, fmt.Errorf("%w: %s", ErrArtifactNotFound, expectedHash)
	}
	if err != nil {
		return Artifact{}, fmt.Errorf("storage: inspect artifact: %w", err)
	}
	if !info.Mode().IsRegular() {
		return Artifact{}, fmt.Errorf("%w: artifact path is not a regular file", ErrArtifactCorrupt)
	}

	file, err := os.Open(path)
	if err != nil {
		return Artifact{}, fmt.Errorf("storage: open artifact for verification: %w", err)
	}
	defer file.Close()

	hasher := sha256.New()
	written, err := io.CopyBuffer(hasher, &contextReader{ctx: ctx, reader: file}, make([]byte, copyBufferSize))
	if err != nil {
		return Artifact{}, fmt.Errorf("storage: verify artifact: %w", err)
	}
	actualHash := hex.EncodeToString(hasher.Sum(nil))
	if actualHash != expectedHash {
		return Artifact{}, fmt.Errorf("%w: expected %s, got %s", ErrArtifactCorrupt, expectedHash, actualHash)
	}
	return Artifact{ArtifactHash: actualHash, ByteSize: written}, nil
}

func validateArtifactRef(ref ArtifactRef) error {
	if !isArtifactHash(ref.ArtifactHash) {
		return fmt.Errorf("%w: invalid artifact hash", ErrInvalidArtifact)
	}
	if ref.ByteSize < 0 {
		return fmt.Errorf("%w: negative byte_size", ErrInvalidArtifact)
	}
	if !isUTF8Within(ref.Preview, 4096, 4096) {
		return fmt.Errorf("%w: preview must be valid UTF-8 and at most 4096 bytes", ErrInvalidArtifact)
	}
	if !isUTF8Within(ref.MediaType, 128, 128) {
		return fmt.Errorf("%w: media_type must be valid UTF-8 and at most 128 bytes", ErrInvalidArtifact)
	}
	if ref.LineCount != nil && *ref.LineCount < 0 {
		return fmt.Errorf("%w: negative line_count", ErrInvalidArtifact)
	}
	switch ref.RedactionState {
	case "", "raw", "redacted":
	default:
		return fmt.Errorf("%w: unsupported redaction_state %q", ErrInvalidArtifact, ref.RedactionState)
	}
	return nil
}

func isArtifactHash(hash string) bool {
	if len(hash) != sha256.Size*2 {
		return false
	}
	for _, char := range []byte(hash) {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return true
}

func isUTF8Within(value string, maxRunes, maxBytes int) bool {
	if !utf8.ValidString(value) {
		return false
	}
	if len(value) > maxBytes {
		return false
	}
	return len([]rune(value)) <= maxRunes
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (reader *contextReader) Read(buffer []byte) (int, error) {
	if err := reader.ctx.Err(); err != nil {
		return 0, err
	}
	return reader.reader.Read(buffer)
}
