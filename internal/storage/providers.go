package storage

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

const providerSchemaSQL = `
CREATE TABLE IF NOT EXISTS providers (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	protocol TEXT NOT NULL CHECK (protocol IN ('openai', 'anthropic', 'openai-responses', 'gemini', 'ollama')),
	base_url TEXT NOT NULL,
	model TEXT NOT NULL,
	api_key_secret TEXT NOT NULL DEFAULT '',
	is_default INTEGER NOT NULL DEFAULT 0,
	in_failover_pool INTEGER NOT NULL DEFAULT 0,
	prefix_cache_enabled INTEGER NOT NULL DEFAULT 1,
	context_window INTEGER NOT NULL DEFAULT 128000,
	auto_compact_enabled INTEGER NOT NULL DEFAULT 1,
	auto_compact_threshold_pct REAL NOT NULL DEFAULT 80,
	compaction_strategy TEXT NOT NULL DEFAULT 'artifact_spill_and_digest',
	keep_recent_turns INTEGER NOT NULL DEFAULT 6,
	thinking_type TEXT NOT NULL DEFAULT '',
	reasoning_effort TEXT NOT NULL DEFAULT '',
	max_tokens_field TEXT NOT NULL DEFAULT '',
	max_output_tokens INTEGER NOT NULL DEFAULT 4096,
	timeout_sec INTEGER NOT NULL DEFAULT 60,
	health TEXT NOT NULL DEFAULT 'unverified' CHECK (health IN ('ok', 'unverified', 'degraded', 'tripped', 'no_key')),
	last_latency_ms INTEGER NOT NULL DEFAULT 0,
	last_error TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
`

// Provider is the public metadata view returned over HTTP. It NEVER exposes plaintext API keys.
type Provider struct {
	ID                      string  `json:"id"`
	Name                    string  `json:"name"`
	Protocol                string  `json:"protocol"`
	BaseURL                 string  `json:"base_url"`
	Model                   string  `json:"model"`
	APIKeyMasked            string  `json:"api_key_masked"`
	HasAPIKey               bool    `json:"has_api_key"`
	IsDefault               bool    `json:"is_default"`
	InFailoverPool          bool    `json:"in_failover_pool"`
	PrefixCacheEnabled      bool    `json:"prefix_cache_enabled"`
	ContextWindow           int     `json:"context_window"`
	AutoCompactEnabled      bool    `json:"auto_compact_enabled"`
	AutoCompactThresholdPct float64 `json:"auto_compact_threshold_pct"`
	CompactionStrategy      string  `json:"compaction_strategy"`
	KeepRecentTurns         int     `json:"keep_recent_turns"`
	ThinkingType            string  `json:"thinking_type"`
	ReasoningEffort         string  `json:"reasoning_effort"`
	MaxTokensField          string  `json:"max_tokens_field"`
	MaxOutputTokens         int     `json:"max_output_tokens"`
	TimeoutSec              int     `json:"timeout_sec"`
	Health                  string  `json:"health"`
	LastLatencyMS           int64   `json:"last_latency_ms,omitempty"`
	LastError               string  `json:"last_error,omitempty"`
}

// ProviderRuntime holds backend-only invocation details including resolved keys for pi-bridge IPC.
// Never serialize this struct into HTTP responses or EventLog payloads.
type ProviderRuntime struct {
	Provider
	APIKeys []string
}

// CreateProviderInput defines the server-side creation payload.
type CreateProviderInput struct {
	Name                    string  `json:"name"`
	Protocol                string  `json:"protocol"`
	BaseURL                 string  `json:"base_url"`
	Model                   string  `json:"model"`
	RawAPIKey               string  `json:"raw_api_key,omitempty"`
	SetDefault              bool    `json:"set_default,omitempty"`
	InFailoverPool          bool    `json:"in_failover_pool,omitempty"`
	PrefixCacheEnabled      *bool   `json:"prefix_cache_enabled,omitempty"`
	ContextWindow           int     `json:"context_window,omitempty"`
	AutoCompactEnabled      *bool   `json:"auto_compact_enabled,omitempty"`
	AutoCompactThresholdPct float64 `json:"auto_compact_threshold_pct,omitempty"`
	CompactionStrategy      string  `json:"compaction_strategy,omitempty"`
	KeepRecentTurns         *int    `json:"keep_recent_turns,omitempty"`
	ThinkingType            string  `json:"thinking_type,omitempty"`
	ReasoningEffort         string  `json:"reasoning_effort,omitempty"`
	MaxTokensField          string  `json:"max_tokens_field,omitempty"`
	MaxOutputTokens         int     `json:"max_output_tokens,omitempty"`
	TimeoutSec              int     `json:"timeout_sec,omitempty"`
}

func maskAPIKey(raw string) (string, bool) {
	if strings.TrimSpace(raw) == "" {
		return "", false
	}
	return "••••••", true
}

func resolveEnvKey(protocol string) string {
	if protocol == "anthropic" {
		return strings.TrimSpace(os.Getenv("ANTHROPIC_API_KEY"))
	}
	return strings.TrimSpace(os.Getenv("OPENAI_API_KEY"))
}

func newProviderID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("prov-%d", time.Now().UnixNano())
	}
	return "prov-" + hex.EncodeToString(b[:])
}

// CreateProvider persists a provider configuration through the single writer queue
// and returns strictly masked public metadata.
func (store *Store) CreateProvider(ctx context.Context, input CreateProviderInput) (Provider, error) {
	name := strings.TrimSpace(input.Name)
	baseURL := strings.TrimSpace(input.BaseURL)
	model := strings.TrimSpace(input.Model)
	protocol := strings.TrimSpace(input.Protocol)
	if name == "" || baseURL == "" || model == "" {
		return Provider{}, errors.New("storage: provider name, base_url and model are required")
	}
	switch protocol {
	case "openai", "anthropic", "openai-responses", "gemini", "ollama":
	default:
		return Provider{}, fmt.Errorf("storage: unsupported provider protocol %q", protocol)
	}
	prefixCache := true
	if input.PrefixCacheEnabled != nil {
		prefixCache = *input.PrefixCacheEnabled
	}
	autoCompact := true
	if input.AutoCompactEnabled != nil {
		autoCompact = *input.AutoCompactEnabled
	}
	contextWindow := input.ContextWindow
	if contextWindow <= 0 {
		contextWindow = 128000
	}
	threshold := input.AutoCompactThresholdPct
	if threshold <= 0 || threshold > 100 {
		threshold = 80
	}
	strategy := input.CompactionStrategy
	if strategy == "" {
		strategy = "artifact_spill_and_digest"
	}
	keepRecent := 6
	if input.KeepRecentTurns != nil && *input.KeepRecentTurns >= 0 {
		keepRecent = *input.KeepRecentTurns
	}
	maxOutput := input.MaxOutputTokens
	if maxOutput <= 0 {
		maxOutput = 4096
	}
	timeoutSec := input.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 60
	}
	secret := strings.TrimSpace(input.RawAPIKey)
	hasKey := secret != "" || resolveEnvKey(protocol) != ""
	health := "unverified"
	if !hasKey && protocol != "ollama" {
		health = "no_key"
	}

	id := newProviderID()
	now := formatTimestamp(time.Now().UTC())
	err := store.execWrite(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var count int
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM providers`).Scan(&count)
		isDefault := input.SetDefault || count == 0
		if isDefault {
			if _, err := tx.ExecContext(ctx, `UPDATE providers SET is_default = 0`); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO providers(
				id, name, protocol, base_url, model, api_key_secret,
				is_default, in_failover_pool, prefix_cache_enabled, context_window,
				auto_compact_enabled, auto_compact_threshold_pct, compaction_strategy,
				keep_recent_turns, thinking_type, reasoning_effort, max_tokens_field,
				max_output_tokens, timeout_sec, health, last_latency_ms, last_error,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?)`,
			id, name, protocol, baseURL, model, secret,
			boolToInt(isDefault), boolToInt(input.InFailoverPool), boolToInt(prefixCache), contextWindow,
			boolToInt(autoCompact), threshold, strategy,
			keepRecent, input.ThinkingType, input.ReasoningEffort, input.MaxTokensField,
			maxOutput, timeoutSec, health, now, now,
		)
		return err
	})
	if err != nil {
		return Provider{}, err
	}
	return store.GetProvider(ctx, id)
}

// ListProviders returns all providers with masked credentials only.
func (store *Store) ListProviders(ctx context.Context) ([]Provider, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT id, name, protocol, base_url, model, api_key_secret,
		       is_default, in_failover_pool, prefix_cache_enabled, context_window,
		       auto_compact_enabled, auto_compact_threshold_pct, compaction_strategy,
		       keep_recent_turns, thinking_type, reasoning_effort, max_tokens_field,
		       max_output_tokens, timeout_sec, health, last_latency_ms, last_error
		FROM providers ORDER BY is_default DESC, created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Provider, 0)
	for rows.Next() {
		rt, err := scanProvider(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rt.Provider)
	}
	return out, rows.Err()
}

// GetProvider returns public metadata for one provider.
func (store *Store) GetProvider(ctx context.Context, id string) (Provider, error) {
	rt, err := store.GetProviderRuntime(ctx, id)
	if err != nil {
		return Provider{}, err
	}
	return rt.Provider, nil
}

// GetProviderRuntime returns backend-only provider invocation details including resolved keys.
func (store *Store) GetProviderRuntime(ctx context.Context, id string) (ProviderRuntime, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return ProviderRuntime{}, ErrClosed
	}
	var row *sql.Row
	if strings.TrimSpace(id) == "" {
		row = store.readerDB.QueryRowContext(ctx, `
			SELECT id, name, protocol, base_url, model, api_key_secret,
			       is_default, in_failover_pool, prefix_cache_enabled, context_window,
			       auto_compact_enabled, auto_compact_threshold_pct, compaction_strategy,
			       keep_recent_turns, thinking_type, reasoning_effort, max_tokens_field,
			       max_output_tokens, timeout_sec, health, last_latency_ms, last_error
			FROM providers ORDER BY is_default DESC, created_at DESC LIMIT 1`)
	} else {
		row = store.readerDB.QueryRowContext(ctx, `
			SELECT id, name, protocol, base_url, model, api_key_secret,
			       is_default, in_failover_pool, prefix_cache_enabled, context_window,
			       auto_compact_enabled, auto_compact_threshold_pct, compaction_strategy,
			       keep_recent_turns, thinking_type, reasoning_effort, max_tokens_field,
			       max_output_tokens, timeout_sec, health, last_latency_ms, last_error
			FROM providers WHERE id = ?`, id)
	}
	rt, err := scanProvider(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ProviderRuntime{}, ErrNotFound
	}
	return rt, err
}

// UpdateProviderInput defines partial server-side updates for PATCH /api/v1/providers/{id}.
type UpdateProviderInput struct {
	Name                    *string  `json:"name,omitempty"`
	Protocol                *string  `json:"protocol,omitempty"`
	BaseURL                 *string  `json:"base_url,omitempty"`
	Model                   *string  `json:"model,omitempty"`
	RawAPIKey               *string  `json:"raw_api_key,omitempty"`
	InFailoverPool          *bool    `json:"in_failover_pool,omitempty"`
	PrefixCacheEnabled      *bool    `json:"prefix_cache_enabled,omitempty"`
	ContextWindow           *int     `json:"context_window,omitempty"`
	AutoCompactEnabled      *bool    `json:"auto_compact_enabled,omitempty"`
	AutoCompactThresholdPct *float64 `json:"auto_compact_threshold_pct,omitempty"`
	CompactionStrategy      *string  `json:"compaction_strategy,omitempty"`
	KeepRecentTurns         *int     `json:"keep_recent_turns,omitempty"`
	ThinkingType            *string  `json:"thinking_type,omitempty"`
	ReasoningEffort         *string  `json:"reasoning_effort,omitempty"`
	MaxTokensField          *string  `json:"max_tokens_field,omitempty"`
	MaxOutputTokens         *int     `json:"max_output_tokens,omitempty"`
	TimeoutSec              *int     `json:"timeout_sec,omitempty"`
}

// UpdateProvider updates selected fields on an existing provider through the single writer queue.
func (store *Store) UpdateProvider(ctx context.Context, id string, input UpdateProviderInput) (Provider, error) {
	now := formatTimestamp(time.Now().UTC())
	err := store.execWrite(ctx, func(ctx context.Context, tx *sql.Tx) error {
		row := tx.QueryRowContext(ctx, `
			SELECT name, protocol, base_url, model, api_key_secret,
			       in_failover_pool, prefix_cache_enabled, context_window,
			       auto_compact_enabled, auto_compact_threshold_pct, compaction_strategy,
			       keep_recent_turns, thinking_type, reasoning_effort, max_tokens_field,
			       max_output_tokens, timeout_sec, health
			FROM providers WHERE id = ?`, id)
		var name, protocol, baseURL, model, secret, strategy, thinking, effort, maxField, health string
		var inPool, prefixCache, autoCompact, ctxWin, keepRecent, maxOut, timeoutSec int
		var threshold float64
		if err := row.Scan(&name, &protocol, &baseURL, &model, &secret,
			&inPool, &prefixCache, &ctxWin, &autoCompact, &threshold, &strategy,
			&keepRecent, &thinking, &effort, &maxField, &maxOut, &timeoutSec, &health); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		if input.Name != nil && strings.TrimSpace(*input.Name) != "" {
			name = strings.TrimSpace(*input.Name)
		}
		if input.Protocol != nil {
			p := strings.TrimSpace(*input.Protocol)
			switch p {
			case "openai", "anthropic", "openai-responses", "gemini", "ollama":
				protocol = p
			default:
				return fmt.Errorf("storage: unsupported provider protocol %q", p)
			}
		}
		if input.BaseURL != nil && strings.TrimSpace(*input.BaseURL) != "" {
			baseURL = strings.TrimSpace(*input.BaseURL)
		}
		if input.Model != nil && strings.TrimSpace(*input.Model) != "" {
			model = strings.TrimSpace(*input.Model)
		}
		if input.RawAPIKey != nil {
			secret = strings.TrimSpace(*input.RawAPIKey)
			if secret != "" || resolveEnvKey(protocol) != "" || protocol == "ollama" {
				health = "unverified"
			} else {
				health = "no_key"
			}
		}
		if input.InFailoverPool != nil {
			inPool = boolToInt(*input.InFailoverPool)
		}
		if input.PrefixCacheEnabled != nil {
			prefixCache = boolToInt(*input.PrefixCacheEnabled)
		}
		if input.ContextWindow != nil && *input.ContextWindow > 0 {
			ctxWin = *input.ContextWindow
		}
		if input.AutoCompactEnabled != nil {
			autoCompact = boolToInt(*input.AutoCompactEnabled)
		}
		if input.AutoCompactThresholdPct != nil && *input.AutoCompactThresholdPct >= 1 && *input.AutoCompactThresholdPct <= 100 {
			threshold = *input.AutoCompactThresholdPct
		}
		if input.CompactionStrategy != nil && *input.CompactionStrategy != "" {
			strategy = *input.CompactionStrategy
		}
		if input.KeepRecentTurns != nil && *input.KeepRecentTurns >= 0 {
			keepRecent = *input.KeepRecentTurns
		}
		if input.ThinkingType != nil {
			thinking = *input.ThinkingType
		}
		if input.ReasoningEffort != nil {
			effort = *input.ReasoningEffort
		}
		if input.MaxTokensField != nil {
			maxField = *input.MaxTokensField
		}
		if input.MaxOutputTokens != nil && *input.MaxOutputTokens > 0 {
			maxOut = *input.MaxOutputTokens
		}
		if input.TimeoutSec != nil && *input.TimeoutSec > 0 {
			timeoutSec = *input.TimeoutSec
		}
		_, err := tx.ExecContext(ctx, `
			UPDATE providers SET
				name=?, protocol=?, base_url=?, model=?, api_key_secret=?,
				in_failover_pool=?, prefix_cache_enabled=?, context_window=?,
				auto_compact_enabled=?, auto_compact_threshold_pct=?, compaction_strategy=?,
				keep_recent_turns=?, thinking_type=?, reasoning_effort=?, max_tokens_field=?,
				max_output_tokens=?, timeout_sec=?, health=?, updated_at=?
			WHERE id=?`,
			name, protocol, baseURL, model, secret,
			inPool, prefixCache, ctxWin, autoCompact, threshold, strategy,
			keepRecent, thinking, effort, maxField, maxOut, timeoutSec, health, now, id,
		)
		return err
	})
	if err != nil {
		return Provider{}, err
	}
	return store.GetProvider(ctx, id)
}

// DeleteProvider removes a provider and promotes another provider to default if needed.
func (store *Store) DeleteProvider(ctx context.Context, id string) error {
	return store.execWrite(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var wasDefault int
		if err := tx.QueryRowContext(ctx, `SELECT is_default FROM providers WHERE id = ?`, id).Scan(&wasDefault); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM providers WHERE id = ?`, id); err != nil {
			return err
		}
		if wasDefault != 0 {
			var nextID string
			if err := tx.QueryRowContext(ctx, `SELECT id FROM providers ORDER BY created_at DESC LIMIT 1`).Scan(&nextID); err == nil && nextID != "" {
				_, _ = tx.ExecContext(ctx, `UPDATE providers SET is_default = 1 WHERE id = ?`, nextID)
			}
		}
		return nil
	})
}

// SetDefaultProvider marks the given provider as default and clears all others.
func (store *Store) SetDefaultProvider(ctx context.Context, id string) (Provider, error) {
	now := formatTimestamp(time.Now().UTC())
	err := store.execWrite(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM providers WHERE id = ?`, id).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
		if _, err := tx.ExecContext(ctx, `UPDATE providers SET is_default = 0`); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE providers SET is_default = 1, updated_at = ? WHERE id = ?`, now, id)
		return err
	})
	if err != nil {
		return Provider{}, err
	}
	return store.GetProvider(ctx, id)
}

// UpdateProviderHealth updates connectivity probe status through the single writer queue.
func (store *Store) UpdateProviderHealth(ctx context.Context, id, health string, latencyMS int64, lastErr string) error {
	now := formatTimestamp(time.Now().UTC())
	return store.execWrite(ctx, func(ctx context.Context, tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			UPDATE providers SET health = ?, last_latency_ms = ?, last_error = ?, updated_at = ?
			WHERE id = ?`, health, latencyMS, lastErr, now, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return nil
	})
}

func scanProvider(scanner rowScanner) (ProviderRuntime, error) {
	var rt ProviderRuntime
	var secret string
	var isDefault, inPool, prefixCache, autoCompact int
	if err := scanner.Scan(
		&rt.ID, &rt.Name, &rt.Protocol, &rt.BaseURL, &rt.Model, &secret,
		&isDefault, &inPool, &prefixCache, &rt.ContextWindow,
		&autoCompact, &rt.AutoCompactThresholdPct, &rt.CompactionStrategy,
		&rt.KeepRecentTurns, &rt.ThinkingType, &rt.ReasoningEffort, &rt.MaxTokensField,
		&rt.MaxOutputTokens, &rt.TimeoutSec, &rt.Health, &rt.LastLatencyMS, &rt.LastError,
	); err != nil {
		return ProviderRuntime{}, err
	}
	rt.IsDefault = isDefault != 0
	rt.InFailoverPool = inPool != 0
	rt.PrefixCacheEnabled = prefixCache != 0
	rt.AutoCompactEnabled = autoCompact != 0

	keys := make([]string, 0, 2)
	if strings.TrimSpace(secret) != "" {
		keys = append(keys, strings.TrimSpace(secret))
	}
	if envKey := resolveEnvKey(rt.Protocol); envKey != "" && (len(keys) == 0 || keys[0] != envKey) {
		keys = append(keys, envKey)
	}
	rt.APIKeys = keys
	if len(keys) > 0 {
		rt.APIKeyMasked, rt.HasAPIKey = maskAPIKey(keys[0])
	}
	return rt, nil
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
