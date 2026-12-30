package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"aporia/internal/contracts"
)

const deletedMissionsSQL = `
CREATE TABLE deleted_missions (
	mission_id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL UNIQUE,
	epoch INTEGER NOT NULL,
	workspace_removed INTEGER NOT NULL DEFAULT 0
);`

const projectionSchemaSQL = deletedMissionsSQL + `
CREATE TABLE IF NOT EXISTS missions (
	mission_id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL UNIQUE,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	goal TEXT NOT NULL,
	target TEXT NOT NULL DEFAULT '',
	model_profile_id TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL,
	status_reason TEXT NOT NULL DEFAULT '',
	epoch INTEGER NOT NULL DEFAULT 0,
	current_seq INTEGER NOT NULL DEFAULT 0,
	usage_json TEXT NOT NULL,
	roe_json TEXT NOT NULL,
	workers_json TEXT NOT NULL DEFAULT '[]',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
	mission_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	asset_id TEXT NOT NULL,
	label TEXT NOT NULL,
	kind TEXT NOT NULL,
	address TEXT NOT NULL,
	coverage_pct REAL NOT NULL DEFAULT 0,
	anchors_json TEXT NOT NULL DEFAULT '[]',
	tested_endpoints INTEGER NOT NULL DEFAULT 0,
	total_endpoints INTEGER NOT NULL DEFAULT 0,
	finding_count INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (run_id, asset_id)
);

CREATE TABLE IF NOT EXISTS facts (
	id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL,
	mission_id TEXT NOT NULL DEFAULT '',
	canonical_key TEXT NOT NULL,
	kind TEXT NOT NULL,
	title TEXT NOT NULL,
	description TEXT NOT NULL,
	data_json TEXT NOT NULL DEFAULT '{}',
	doc_ref_json TEXT,
	evidence_refs_json TEXT NOT NULL DEFAULT '[]',
	confidence REAL NOT NULL DEFAULT 0,
	source TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('active', 'superseded', 'invalidated')),
	superseded_by TEXT,
	seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS facts_run_key ON facts(run_id, canonical_key);

CREATE TABLE IF NOT EXISTS hypotheses (
	id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL,
	statement TEXT NOT NULL,
	criteria TEXT NOT NULL DEFAULT '',
	supporting_json TEXT NOT NULL DEFAULT '[]',
	against_json TEXT NOT NULL DEFAULT '[]',
	state TEXT NOT NULL CHECK (state IN ('open', 'confirmed', 'refuted', 'parked')),
	knowledge_refs_json TEXT NOT NULL DEFAULT '[]',
	parked_reason TEXT NOT NULL DEFAULT '',
	seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS hypotheses_run ON hypotheses(run_id);

CREATE TABLE IF NOT EXISTS findings (
	finding_id TEXT PRIMARY KEY,
	mission_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	asset_id TEXT NOT NULL DEFAULT '',
	hypothesis_id TEXT NOT NULL DEFAULT '',
	title TEXT NOT NULL,
	summary TEXT NOT NULL DEFAULT '',
	cwe TEXT NOT NULL DEFAULT '',
	severity TEXT NOT NULL,
	provenance TEXT NOT NULL CHECK (provenance IN ('tool_verified', 'model')),
	verification_level INTEGER NOT NULL DEFAULT 0,
	retest_status TEXT NOT NULL,
	refuter_status TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('hypothesis', 'proposed', 'observed', 'verified', 'refuted')),
	receipts_json TEXT NOT NULL DEFAULT '[]',
	reproduction_spec_json TEXT NOT NULL DEFAULT '{}',
	refuter_checks_json TEXT NOT NULL DEFAULT '[]',
	evidence_refs_json TEXT NOT NULL DEFAULT '[]',
	impact_proof TEXT NOT NULL DEFAULT '',
	adjudication_note TEXT NOT NULL DEFAULT '',
	seq INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS findings_mission ON findings(mission_id);
CREATE INDEX IF NOT EXISTS findings_run ON findings(run_id);

CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL,
	hypothesis_id TEXT,
	parent_id TEXT,
	title TEXT NOT NULL,
	dependencies_json TEXT NOT NULL DEFAULT '[]',
	attempt_count INTEGER NOT NULL DEFAULT 0,
	max_attempts INTEGER NOT NULL DEFAULT 1,
	lease_owner TEXT,
	status TEXT NOT NULL CHECK (status IN ('queued', 'leased', 'completed', 'failed', 'cancelled', 'dead_end')),
	seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tasks_run ON tasks(run_id);

CREATE TABLE IF NOT EXISTS traffic_exchanges (
	flow_id TEXT PRIMARY KEY,
	mission_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	mission_name TEXT NOT NULL DEFAULT '',
	seq INTEGER NOT NULL DEFAULT 0,
	timestamp TEXT NOT NULL,
	worker_id TEXT NOT NULL DEFAULT '',
	identity_role TEXT NOT NULL DEFAULT 'unauth',
	method TEXT NOT NULL,
	host TEXT NOT NULL,
	path TEXT NOT NULL,
	status_code INTEGER NOT NULL,
	resp_bytes INTEGER NOT NULL,
	latency_ms INTEGER NOT NULL,
	content_type TEXT NOT NULL DEFAULT '',
	artifact_hash TEXT NOT NULL,
	redaction_state TEXT NOT NULL CHECK (redaction_state IN ('raw', 'redacted')),
	linked_finding_id TEXT NOT NULL DEFAULT '',
	request_raw TEXT NOT NULL,
	response_raw TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS traffic_mission ON traffic_exchanges(mission_id, seq);

CREATE TABLE IF NOT EXISTS approvals (
	approval_id TEXT PRIMARY KEY,
	mission_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	mission_name TEXT NOT NULL DEFAULT '',
	worker_id TEXT NOT NULL DEFAULT '',
	tool_name TEXT NOT NULL,
	action_summary TEXT NOT NULL DEFAULT '',
	proposed_command TEXT NOT NULL DEFAULT '',
	arguments_json TEXT NOT NULL DEFAULT '{}',
	scope_check_json TEXT NOT NULL DEFAULT '{}',
	risk TEXT NOT NULL CHECK (risk IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
	timeout_seconds INTEGER NOT NULL DEFAULT 60,
	remaining_seconds INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'timed_out')),
	decision_note TEXT NOT NULL DEFAULT '',
	audit_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS approvals_mission ON approvals(mission_id);

CREATE TABLE IF NOT EXISTS sessions (
	session_id TEXT PRIMARY KEY,
	mission_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('main', 'planner', 'worker', 'verifier', 'system')),
	name TEXT NOT NULL,
	subtitle TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'backoff_429', 'done', 'blocked', 'pending')),
	model TEXT NOT NULL DEFAULT '',
	target_asset TEXT NOT NULL DEFAULT '',
	usage_json TEXT NOT NULL,
	unread INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_run ON sessions(run_id);
CREATE INDEX IF NOT EXISTS sessions_mission ON sessions(mission_id);

CREATE TABLE IF NOT EXISTS session_steps (
	id TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	mission_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	seq INTEGER NOT NULL DEFAULT 0,
	timestamp TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('round', 'human', 'thinking', 'message', 'tool_call', 'intercept', 'finding_event')),
	actor TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	content TEXT NOT NULL DEFAULT '',
	tool_name TEXT NOT NULL DEFAULT '',
	tool_command TEXT NOT NULL DEFAULT '',
	tool_status TEXT NOT NULL DEFAULT '',
	tool_output TEXT NOT NULL DEFAULT '',
	duration_ms INTEGER NOT NULL DEFAULT 0,
	artifact_ref_json TEXT,
	artifact_refs_json TEXT NOT NULL DEFAULT '[]',
	approval_id TEXT NOT NULL DEFAULT '',
	finding_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS session_steps_session ON session_steps(session_id, seq);
CREATE INDEX IF NOT EXISTS session_steps_run ON session_steps(run_id, seq);
`

func migrateV2ToV3Tx(ctx context.Context, tx *sql.Tx) error {
	stmts := []string{
		`DROP TABLE IF EXISTS flags`,
		`CREATE TABLE IF NOT EXISTS session_steps (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			mission_id TEXT NOT NULL,
			run_id TEXT NOT NULL,
			seq INTEGER NOT NULL DEFAULT 0,
			timestamp TEXT NOT NULL,
			kind TEXT NOT NULL CHECK (kind IN ('round', 'human', 'thinking', 'message', 'tool_call', 'intercept', 'finding_event')),
			actor TEXT NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			content TEXT NOT NULL DEFAULT '',
			tool_name TEXT NOT NULL DEFAULT '',
			tool_command TEXT NOT NULL DEFAULT '',
			tool_status TEXT NOT NULL DEFAULT '',
			tool_output TEXT NOT NULL DEFAULT '',
			duration_ms INTEGER NOT NULL DEFAULT 0,
			artifact_ref_json TEXT,
			artifact_refs_json TEXT NOT NULL DEFAULT '[]',
			approval_id TEXT NOT NULL DEFAULT '',
			finding_id TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE INDEX IF NOT EXISTS session_steps_session ON session_steps(session_id, seq)`,
		`CREATE INDEX IF NOT EXISTS session_steps_run ON session_steps(run_id, seq)`,
		`CREATE INDEX IF NOT EXISTS sessions_mission ON sessions(mission_id)`,
	}
	for _, stmt := range stmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	alters := []struct {
		table  string
		column string
		ddl    string
	}{
		{"findings", "evidence_refs_json", `ALTER TABLE findings ADD COLUMN evidence_refs_json TEXT NOT NULL DEFAULT '[]'`},
		{"findings", "impact_proof", `ALTER TABLE findings ADD COLUMN impact_proof TEXT NOT NULL DEFAULT ''`},
		{"findings", "adjudication_note", `ALTER TABLE findings ADD COLUMN adjudication_note TEXT NOT NULL DEFAULT ''`},
		{"sessions", "subtitle", `ALTER TABLE sessions ADD COLUMN subtitle TEXT NOT NULL DEFAULT ''`},
		{"sessions", "unread", `ALTER TABLE sessions ADD COLUMN unread INTEGER NOT NULL DEFAULT 0`},
	}
	for _, alt := range alters {
		exists, err := columnExistsTx(ctx, tx, alt.table, alt.column)
		if err != nil {
			return err
		}
		if !exists {
			if _, err := tx.ExecContext(ctx, alt.ddl); err != nil {
				return err
			}
		}
	}
	return nil
}

func migrateV3ToV4Tx(ctx context.Context, tx *sql.Tx) error {
	exists, err := columnExistsTx(ctx, tx, "missions", "workers_json")
	if err != nil {
		return err
	}
	if !exists {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE missions ADD COLUMN workers_json TEXT NOT NULL DEFAULT '[]'`); err != nil {
			return err
		}
	}
	return nil
}

func columnExistsTx(ctx context.Context, tx *sql.Tx, table, column string) (bool, error) {
	rows, err := tx.QueryContext(ctx, "PRAGMA table_info("+table+")")
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

const (
	DefaultArtifactReadLimit = 4096
	MaxArtifactReadLimit     = 65536
)

var (
	ErrNotFound        = errors.New("storage: record not found")
	ErrMissionConflict = errors.New("mission cannot perform this action in its current state")
)

type ScopeRule struct {
	ID      string `json:"id"`
	Effect  string `json:"effect"`
	Pattern string `json:"pattern"`
	Kind    string `json:"kind"`
	Note    string `json:"note"`
}

type MissionRoE struct {
	Mode                    string            `json:"mode"`
	FailClosed              bool              `json:"fail_closed"`
	MaxConcurrencyPerTarget int               `json:"max_concurrency_per_target"`
	RespectRetryAfter429    bool              `json:"respect_retry_after_429"`
	MaxBudgetUSD            float64           `json:"max_budget_usd"`
	SpentUSD                float64           `json:"spent_usd"`
	DeadlineMinutes         int               `json:"deadline_minutes"`
	ElapsedMinutes          float64           `json:"elapsed_minutes"`
	HeaderProfile           map[string]string `json:"header_profile"`
	Rules                   []ScopeRule       `json:"rules"`
}

type Asset struct {
	AssetID         string   `json:"asset_id"`
	Label           string   `json:"label"`
	Kind            string   `json:"kind"`
	Address         string   `json:"address"`
	CoveragePct     float64  `json:"coverage_pct"`
	Anchors         []string `json:"anchors"`
	TestedEndpoints int      `json:"tested_endpoints"`
	TotalEndpoints  int      `json:"total_endpoints"`
	FindingCount    int      `json:"finding_count"`
}

type Fact struct {
	ID           string         `json:"id"`
	CanonicalKey string         `json:"canonical_key"`
	Kind         string         `json:"kind"`
	Title        string         `json:"title"`
	Description  string         `json:"description"`
	Data         map[string]any `json:"data"`
	DocRef       *ArtifactRef   `json:"doc_ref,omitempty"`
	EvidenceRefs []string       `json:"evidence_refs"`
	Confidence   float64        `json:"confidence"`
	Source       string         `json:"source"`
	State        string         `json:"state"`
	SupersededBy *string        `json:"superseded_by"`
	Seq          int64          `json:"seq"`
}

type Hypothesis struct {
	ID            string   `json:"id"`
	Statement     string   `json:"statement"`
	Criteria      string   `json:"criteria"`
	Supporting    []string `json:"supporting"`
	Against       []string `json:"against"`
	State         string   `json:"state"`
	KnowledgeRefs []string `json:"knowledge_refs"`
	ParkedReason  string   `json:"parked_reason,omitempty"`
	Seq           int64    `json:"seq"`
}

type QuoteOffset struct {
	Start int    `json:"start"`
	End   int    `json:"end"`
	Quote string `json:"quote"`
}

type EvidenceReceipt struct {
	ReceiptID      string      `json:"receipt_id"`
	Kind           string      `json:"kind"`
	ArtifactRef    ArtifactRef `json:"artifact_ref"`
	Title          string      `json:"title"`
	RequestRaw     string      `json:"request_raw,omitempty"`
	ResponseRaw    string      `json:"response_raw,omitempty"`
	SourceFile     string      `json:"source_file,omitempty"`
	CLICommand     string      `json:"cli_command,omitempty"`
	CLIOutput      string      `json:"cli_output,omitempty"`
	QuoteOffset    QuoteOffset `json:"quote_offset"`
	SHA256Verified bool        `json:"sha256_verified"`
	CapturedAt     string      `json:"captured_at"`
}

type ReproductionSpec struct {
	Mode            string   `json:"mode"`
	Command         string   `json:"command,omitempty"`
	Preconditions   []string `json:"preconditions"`
	Cleanup         *string  `json:"cleanup"`
	SuccessCriteria string   `json:"success_criteria"`
	TimeoutMS       int      `json:"timeout_ms"`
}

type Finding struct {
	FindingID         string            `json:"finding_id"`
	MissionID         string            `json:"mission_id"`
	AssetID           string            `json:"asset_id"`
	HypothesisID      string            `json:"hypothesis_id"`
	Title             string            `json:"title"`
	Summary           string            `json:"summary"`
	CWE               string            `json:"cwe"`
	Severity          string            `json:"severity"`
	Provenance        string            `json:"provenance"`
	VerificationLevel int               `json:"verification_level"`
	RetestStatus      string            `json:"retest_status"`
	RefuterStatus     string            `json:"refuter_status"`
	State             string            `json:"state"`
	Receipts          []EvidenceReceipt `json:"receipts"`
	ReproductionSpec  ReproductionSpec  `json:"reproduction_spec"`
	RefuterChecks     []any             `json:"refuter_checks"`
	EvidenceRefs      []string          `json:"evidence_refs,omitempty"`
	ImpactProof       string            `json:"impact_proof,omitempty"`
	AdjudicationNote  string            `json:"adjudication_note,omitempty"`
	Seq               int64             `json:"seq"`
	UpdatedAt         string            `json:"updated_at"`
}

type Task struct {
	ID           string   `json:"id"`
	HypothesisID *string  `json:"hypothesis_id,omitempty"`
	ParentID     *string  `json:"parent_id,omitempty"`
	Title        string   `json:"title"`
	Dependencies []string `json:"dependencies,omitempty"`
	AttemptCount int      `json:"attempt_count"`
	MaxAttempts  int      `json:"max_attempts"`
	LeaseOwner   *string  `json:"lease_owner,omitempty"`
	Status       string   `json:"status"`
	Seq          int64    `json:"seq"`
}

type WorkerNode struct {
	WorkerID          string          `json:"worker_id"`
	ContainerName     string          `json:"container_name"`
	MissionID         string          `json:"mission_id"`
	Role              string          `json:"role,omitempty"`
	Status            string          `json:"status"`
	IntentID          *string         `json:"intent_id"`
	IntentSummary     string          `json:"intent_summary"`
	LeaseExpiresInSec int             `json:"lease_expires_in_sec"`
	HeartbeatMS       int64           `json:"heartbeat_ms"`
	Usage             contracts.Usage `json:"usage"`
	Model             string          `json:"model"`
	SandboxNetwork    string          `json:"sandbox_network"`
}

type Mission struct {
	MissionID      string          `json:"mission_id"`
	RunID          string          `json:"run_id"`
	Name           string          `json:"name"`
	Kind           string          `json:"kind"`
	Goal           string          `json:"goal"`
	Status         string          `json:"status"`
	StatusReason   string          `json:"status_reason"`
	Epoch          uint64          `json:"epoch"`
	CurrentSeq     int64           `json:"current_seq"`
	CreatedAt      string          `json:"created_at"`
	UpdatedAt      string          `json:"updated_at"`
	Usage          contracts.Usage `json:"usage"`
	RoE            MissionRoE      `json:"roe"`
	Assets         []Asset         `json:"assets"`
	Identities     []any           `json:"identities"`
	Workers        []WorkerNode    `json:"workers"`
	Facts          []Fact          `json:"facts"`
	Hypotheses     []Hypothesis    `json:"hypotheses"`
	Findings       []Finding       `json:"findings"`
	Tasks          []Task          `json:"tasks"`
	Events         []Event         `json:"events"`
	TurnUsage      []any           `json:"turn_usage"`
	Target         string          `json:"target,omitempty"`
	ModelProfileID string          `json:"model_profile_id,omitempty"`
}

type Graph struct {
	RunID      string       `json:"run_id"`
	CurrentSeq int64        `json:"current_seq"`
	Facts      []Fact       `json:"facts"`
	Hypotheses []Hypothesis `json:"hypotheses"`
	Findings   []Finding    `json:"findings"`
	Assets     []Asset      `json:"assets"`
	Tasks      []Task       `json:"tasks"`
}

type TrafficExchange struct {
	FlowID          string `json:"flow_id"`
	MissionID       string `json:"mission_id"`
	MissionName     string `json:"mission_name"`
	Seq             int64  `json:"seq"`
	Timestamp       string `json:"timestamp"`
	WorkerID        string `json:"worker_id"`
	IdentityRole    string `json:"identity_role"`
	Method          string `json:"method"`
	Host            string `json:"host"`
	Path            string `json:"path"`
	StatusCode      int    `json:"status_code"`
	RespBytes       int64  `json:"resp_bytes"`
	LatencyMS       int64  `json:"latency_ms"`
	ContentType     string `json:"content_type"`
	ArtifactHash    string `json:"artifact_hash"`
	RedactionState  string `json:"redaction_state"`
	LinkedFindingID string `json:"linked_finding_id,omitempty"`
	RequestRaw      string `json:"request_raw"`
	ResponseRaw     string `json:"response_raw"`
}

type ScopeCheck struct {
	Passed      bool   `json:"passed"`
	MatchedRule string `json:"matched_rule"`
	Target      string `json:"target"`
}

type Approval struct {
	ApprovalID       string         `json:"approval_id"`
	MissionID        string         `json:"mission_id"`
	MissionName      string         `json:"mission_name"`
	WorkerID         string         `json:"worker_id"`
	ToolName         string         `json:"tool_name"`
	ActionSummary    string         `json:"action_summary"`
	ProposedCommand  string         `json:"proposed_command"`
	Arguments        map[string]any `json:"arguments"`
	ScopeCheck       ScopeCheck     `json:"scope_check"`
	Risk             string         `json:"risk"`
	TimeoutSeconds   int            `json:"timeout_seconds"`
	RemainingSeconds int            `json:"remaining_seconds"`
	CreatedAt        string         `json:"created_at"`
	Status           string         `json:"status"`
	DecisionNote     string         `json:"decision_note,omitempty"`
	AuditHash        string         `json:"audit_hash,omitempty"`
}

type SessionStep struct {
	ID           string        `json:"id"`
	Seq          int64         `json:"seq"`
	Timestamp    string        `json:"timestamp"`
	Kind         string        `json:"kind"`
	Actor        string        `json:"actor"`
	Title        string        `json:"title,omitempty"`
	Content      string        `json:"content,omitempty"`
	ToolName     string        `json:"tool_name,omitempty"`
	ToolCommand  string        `json:"tool_command,omitempty"`
	ToolStatus   string        `json:"tool_status,omitempty"`
	ToolOutput   string        `json:"tool_output,omitempty"`
	DurationMS   int64         `json:"duration_ms,omitempty"`
	ArtifactRef  *ArtifactRef  `json:"artifact_ref,omitempty"`
	ArtifactRefs []ArtifactRef `json:"artifact_refs,omitempty"`
	ApprovalID   string        `json:"approval_id,omitempty"`
	FindingID    string        `json:"finding_id,omitempty"`
}

type Session struct {
	SessionID   string          `json:"session_id"`
	MissionID   string          `json:"mission_id"`
	RunID       string          `json:"run_id"`
	Role        string          `json:"role"`
	Name        string          `json:"name"`
	Subtitle    string          `json:"subtitle"`
	Status      string          `json:"status"`
	Model       string          `json:"model"`
	TargetAsset string          `json:"target_asset"`
	Usage       contracts.Usage `json:"usage"`
	Unread      int             `json:"unread"`
	Steps       []SessionStep   `json:"steps"`
	UpdatedAt   string          `json:"updated_at"`
}

type ArtifactContent struct {
	ArtifactHash   string `json:"artifact_hash"`
	ByteSize       int64  `json:"byte_size"`
	MediaType      string `json:"media_type,omitempty"`
	RedactionState string `json:"redaction_state,omitempty"`
	Content        string `json:"content"`
	Truncated      bool   `json:"truncated"`
	Offset         int64  `json:"offset"`
	Limit          int    `json:"limit"`
}

var missionProjectionTables = []string{
	"session_steps", "sessions", "approvals", "traffic_exchanges", "tasks",
	"findings", "hypotheses", "facts", "assets", "missions",
}

// RebuildProjections wipes all projection tables and deterministically replays the entire EventLog.
func (store *Store) RebuildProjections(ctx context.Context) error {
	return store.execWrite(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM deleted_missions"); err != nil {
			return err
		}
		for _, table := range missionProjectionTables {
			if _, err := tx.ExecContext(ctx, "DELETE FROM "+table); err != nil {
				return fmt.Errorf("storage: clear projection %s: %w", table, err)
			}
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT sequence, event_id, run_id, event_type, epoch, payload, created_at
			FROM events
			ORDER BY sequence ASC`)
		if err != nil {
			return fmt.Errorf("storage: scan events for rebuild: %w", err)
		}
		var events []Event
		for rows.Next() {
			ev, scanErr := scanEvent(rows)
			if scanErr != nil {
				_ = rows.Close()
				return scanErr
			}
			events = append(events, ev)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, ev := range events {
			if err := applyProjectionTx(ctx, tx, ev, ev.Sequence); err != nil {
				return fmt.Errorf("storage: replay event %s (%s): %w", ev.EventID, ev.EventType, err)
			}
		}
		return nil
	})
}

func applyProjectionTx(ctx context.Context, tx *sql.Tx, event Event, seq int64) error {
	ts := formatTimestamp(event.CreatedAt)
	if event.CreatedAt.IsZero() {
		ts = formatTimestamp(time.Now().UTC())
	}

	if event.EventType == "controller.mission_workspace_removed" {
		_, err := tx.ExecContext(ctx, "UPDATE deleted_missions SET workspace_removed = 1 WHERE run_id = ?", event.RunID)
		return err
	}
	res, err := tx.ExecContext(ctx,
		`UPDATE missions SET current_seq = CASE WHEN current_seq < ? THEN ? ELSE current_seq END, updated_at = ? WHERE run_id = ?`,
		seq, seq, ts, event.RunID,
	)
	if err != nil {
		return err
	}
	if count, err := res.RowsAffected(); err != nil {
		return err
	} else if count == 0 {
		// Late events are still audited but cannot recreate deleted projections.
		var deleted bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM deleted_missions WHERE run_id = ?)`, event.RunID).Scan(&deleted)
		if err != nil || deleted {
			return err
		}
	}

	switch event.EventType {
	case "mission.created":
		var p struct {
			MissionID      string          `json:"mission_id"`
			RunID          string          `json:"run_id"`
			Name           string          `json:"name"`
			Kind           string          `json:"kind"`
			Goal           string          `json:"goal"`
			Target         string          `json:"target"`
			ModelProfileID string          `json:"model_profile_id"`
			Status         string          `json:"status"`
			Usage          contracts.Usage `json:"usage"`
			RoE            MissionRoE      `json:"roe"`
			Assets         []Asset         `json:"assets"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.MissionID == "" {
			return nil
		}
		if p.RunID == "" {
			p.RunID = event.RunID
		}
		if p.Status == "" {
			p.Status = "running"
		}
		if p.RoE.Rules == nil {
			p.RoE.Rules = []ScopeRule{}
		}
		if p.RoE.HeaderProfile == nil {
			p.RoE.HeaderProfile = map[string]string{}
		}
		p.RoE.FailClosed = true
		usageJSON, _ := json.Marshal(p.Usage)
		roeJSON, _ := json.Marshal(p.RoE)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO missions(
				mission_id, run_id, name, kind, goal, target, model_profile_id,
				status, epoch, current_seq, usage_json, roe_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(mission_id) DO UPDATE SET
				status=excluded.status, current_seq=excluded.current_seq, updated_at=excluded.updated_at`,
			p.MissionID, p.RunID, p.Name, p.Kind, p.Goal, p.Target, p.ModelProfileID,
			p.Status, int64(event.Epoch), seq, string(usageJSON), string(roeJSON), ts, ts,
		); err != nil {
			return err
		}
		for _, a := range p.Assets {
			if err := upsertAssetTx(ctx, tx, p.MissionID, p.RunID, a); err != nil {
				return err
			}
		}

	case "mission.status_changed":
		var p struct {
			Status string `json:"status"`
			Reason string `json:"reason"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.Status != "" {
			return projectMissionStatusTx(ctx, tx, event, seq, ts, p.Status, p.Reason)
		}

	case "controller.mission_paused":
		_, err := tx.ExecContext(ctx, `UPDATE missions SET status = 'paused', status_reason = '', updated_at = ? WHERE run_id = ?`, ts, event.RunID)
		return err

	case "controller.mission_resumed":
		_, err := tx.ExecContext(ctx, `UPDATE missions SET status = 'running', status_reason = '', updated_at = ? WHERE run_id = ?`, ts, event.RunID)
		return err

	case "controller.emergency_kill":
		return projectMissionStatusTx(ctx, tx, event, seq, ts, "aborted", "任务已被操作者中止")

	case "controller.mission_continued":
		return projectMissionContinuedTx(ctx, tx, event, ts)

	case "controller.mission_deleted":
		return projectMissionDeletionTx(ctx, tx, event.RunID)

	case "worker.updated":
		var p struct {
			Worker WorkerNode `json:"worker"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.Worker.WorkerID == "" {
			return nil
		}
		return updateMissionWorkersTx(ctx, tx, event.RunID, ts, func(workers []WorkerNode) []WorkerNode {
			for i := range workers {
				if workers[i].WorkerID == p.Worker.WorkerID {
					// Preserve accumulated usage if incoming snapshot reports zero.
					if p.Worker.Usage.Input == 0 && p.Worker.Usage.Output == 0 && (workers[i].Usage.Input > 0 || workers[i].Usage.Output > 0) {
						p.Worker.Usage = workers[i].Usage
					}
					workers[i] = p.Worker
					return workers
				}
			}
			return append(workers, p.Worker)
		})

	case "mission.scope_rule_added":
		var p struct {
			Rule ScopeRule `json:"rule"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.Rule.ID == "" {
			return nil
		}
		return updateMissionRoERulesTx(ctx, tx, event.RunID, ts, func(rules []ScopeRule) []ScopeRule {
			for i := range rules {
				if rules[i].ID == p.Rule.ID {
					rules[i] = p.Rule
					return rules
				}
			}
			return append(rules, p.Rule)
		})

	case "mission.scope_rule_removed":
		var p struct {
			RuleID string `json:"rule_id"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.RuleID == "" {
			return nil
		}
		return updateMissionRoERulesTx(ctx, tx, event.RunID, ts, func(rules []ScopeRule) []ScopeRule {
			next := make([]ScopeRule, 0, len(rules))
			for _, r := range rules {
				if r.ID != p.RuleID {
					next = append(next, r)
				}
			}
			return next
		})

	case "asset.registered":
		var p struct {
			MissionID string `json:"mission_id"`
			Asset     Asset  `json:"asset"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.Asset.AssetID != "" {
			return upsertAssetTx(ctx, tx, p.MissionID, event.RunID, p.Asset)
		}

	case "fact.recorded", "fact.created":
		var p struct {
			MissionID string `json:"mission_id"`
			Fact      Fact   `json:"fact"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		f := p.Fact
		if f.ID == "" {
			return nil
		}
		if f.State == "" {
			f.State = "active"
		}
		if f.Data == nil {
			f.Data = map[string]any{}
		}
		if f.EvidenceRefs == nil {
			f.EvidenceRefs = []string{}
		}
		if f.Source == "" {
			f.Source = "tool_output"
		}
		if f.CanonicalKey != "" && f.State == "active" {
			if _, err := tx.ExecContext(ctx, `
				UPDATE facts SET state = 'superseded', superseded_by = ?
				WHERE run_id = ? AND canonical_key = ? AND state = 'active' AND id != ?`,
				f.ID, event.RunID, f.CanonicalKey, f.ID,
			); err != nil {
				return err
			}
		}
		dataJSON, _ := json.Marshal(f.Data)
		evRefsJSON, _ := json.Marshal(f.EvidenceRefs)
		var docRef any
		if f.DocRef != nil {
			b, _ := json.Marshal(f.DocRef)
			docRef = string(b)
		}
		var superseded any
		if f.SupersededBy != nil {
			superseded = *f.SupersededBy
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO facts(
				id, run_id, mission_id, canonical_key, kind, title, description,
				data_json, doc_ref_json, evidence_refs_json, confidence, source,
				state, superseded_by, seq
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				title=excluded.title, description=excluded.description, data_json=excluded.data_json,
				evidence_refs_json=excluded.evidence_refs_json, confidence=excluded.confidence,
				state=excluded.state, superseded_by=excluded.superseded_by, seq=excluded.seq`,
			f.ID, event.RunID, p.MissionID, f.CanonicalKey, f.Kind, f.Title, f.Description,
			string(dataJSON), docRef, string(evRefsJSON), f.Confidence, f.Source,
			f.State, superseded, seq,
		)
		return err

	case "fact.invalidated":
		var p struct {
			FactID string `json:"fact_id"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.FactID != "" {
			_, err := tx.ExecContext(ctx, `UPDATE facts SET state = 'invalidated', seq = ? WHERE id = ? AND run_id = ?`, seq, p.FactID, event.RunID)
			return err
		}

	case "hypothesis.created", "hypothesis.updated":
		var p struct {
			Hypothesis Hypothesis `json:"hypothesis"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		h := p.Hypothesis
		if h.ID == "" {
			return nil
		}
		if h.State == "" {
			h.State = "open"
		}
		if h.Supporting == nil {
			h.Supporting = []string{}
		}
		if h.Against == nil {
			h.Against = []string{}
		}
		if h.KnowledgeRefs == nil {
			h.KnowledgeRefs = []string{}
		}
		supJSON, _ := json.Marshal(h.Supporting)
		agJSON, _ := json.Marshal(h.Against)
		krJSON, _ := json.Marshal(h.KnowledgeRefs)
		_, err := tx.ExecContext(ctx, `
			INSERT INTO hypotheses(
				id, run_id, statement, criteria, supporting_json, against_json,
				state, knowledge_refs_json, parked_reason, seq
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				statement=excluded.statement, criteria=excluded.criteria,
				supporting_json=excluded.supporting_json, against_json=excluded.against_json,
				state=excluded.state, knowledge_refs_json=excluded.knowledge_refs_json,
				parked_reason=excluded.parked_reason, seq=excluded.seq`,
			h.ID, event.RunID, h.Statement, h.Criteria, string(supJSON), string(agJSON),
			h.State, string(krJSON), h.ParkedReason, seq,
		)
		return err

	case "finding.created", "finding.updated", "verifier.finding_promoted":
		var p struct {
			SessionID string  `json:"session_id"`
			Finding   Finding `json:"finding"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		f := p.Finding
		if f.FindingID == "" {
			return nil
		}
		if f.Provenance == "" {
			f.Provenance = "model"
		}
		if f.Severity == "" {
			f.Severity = "info"
		}
		if f.State == "" {
			f.State = "proposed"
		}
		if f.RetestStatus == "" {
			f.RetestStatus = "pending"
		}
		if f.RefuterStatus == "" {
			f.RefuterStatus = "pending"
		}
		if f.Receipts == nil {
			f.Receipts = []EvidenceReceipt{}
		}
		if f.ReproductionSpec.Mode == "" {
			f.ReproductionSpec.Mode = "manual"
		}
		if f.ReproductionSpec.Preconditions == nil {
			f.ReproductionSpec.Preconditions = []string{}
		}
		if f.ReproductionSpec.TimeoutMS <= 0 {
			f.ReproductionSpec.TimeoutMS = 30000
		}
		if f.RefuterChecks == nil {
			f.RefuterChecks = []any{}
		}
		if f.EvidenceRefs == nil {
			f.EvidenceRefs = []string{}
		}
		// Hard anti-verified invariant: model-provenance findings can NEVER be verified.
		if f.Provenance == "model" && f.State == "verified" {
			if len(f.Receipts) > 0 || len(f.EvidenceRefs) > 0 {
				f.State = "observed"
			} else {
				f.State = "proposed"
			}
			f.RetestStatus = "pending"
			f.RefuterStatus = "pending"
		}
		if f.UpdatedAt == "" {
			f.UpdatedAt = ts
		}
		if err := upsertFindingTx(ctx, tx, event.RunID, f, seq); err != nil {
			return err
		}
		if sessID := resolveSessionIDTx(ctx, tx, event.RunID, p.SessionID); sessID != "" {
			actor := "verifier"
			if event.EventType == "finding.created" {
				actor = "worker"
			}
			_ = insertSessionStepTx(ctx, tx, sessID, f.MissionID, event.RunID, SessionStep{
				ID:        "step-" + event.EventID,
				Seq:       seq,
				Timestamp: ts,
				Kind:      "finding_event",
				Actor:     actor,
				Title:     fmt.Sprintf("%s · L%d · %s", f.Title, f.VerificationLevel, f.State),
				Content:   f.ImpactProof,
				FindingID: f.FindingID,
			})
		}
		return nil

	case "verifier.human_adjudication":
		var p struct {
			FindingID string `json:"finding_id"`
			Decision  string `json:"decision"`
			Reason    string `json:"reason"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.FindingID == "" {
			return nil
		}
		var state, retest, refuter string
		var level int
		switch p.Decision {
		case "verified":
			state = "verified"
			retest = "passed"
			refuter = "supported"
			level = 3
		case "refuted":
			state = "refuted"
			retest = "failed"
			refuter = "refuted"
			level = 0
		default:
			state = "observed"
			retest = "needs_human"
			refuter = "pending"
			level = 2
		}
		var missionID string
		_ = tx.QueryRowContext(ctx, `SELECT mission_id FROM findings WHERE finding_id = ?`, p.FindingID).Scan(&missionID)
		_, err := tx.ExecContext(ctx, `
			UPDATE findings SET
				state = ?, retest_status = ?, refuter_status = ?,
				verification_level = CASE WHEN ? > verification_level OR ? = 'refuted' THEN ? ELSE verification_level END,
				adjudication_note = ?, seq = ?, updated_at = ?
			WHERE finding_id = ?`,
			state, retest, refuter, level, state, level, p.Reason, seq, ts, p.FindingID,
		)
		if err != nil {
			return err
		}
		if sessID := resolveSessionIDTx(ctx, tx, event.RunID, ""); sessID != "" {
			_ = insertSessionStepTx(ctx, tx, sessID, missionID, event.RunID, SessionStep{
				ID:        "step-" + event.EventID,
				Seq:       seq,
				Timestamp: ts,
				Kind:      "finding_event",
				Actor:     "operator",
				Title:     fmt.Sprintf("人工裁决 %s -> %s", p.FindingID, p.Decision),
				Content:   p.Reason,
				FindingID: p.FindingID,
			})
		}
		return nil

	case "task.created", "task.updated":
		var p struct {
			Task Task `json:"task"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		t := p.Task
		if t.ID == "" {
			return nil
		}
		if t.Status == "" {
			t.Status = "queued"
		}
		if t.MaxAttempts <= 0 {
			t.MaxAttempts = 1
		}
		depJSON, _ := json.Marshal(t.Dependencies)
		_, err := tx.ExecContext(ctx, `
			INSERT INTO tasks(
				id, run_id, hypothesis_id, parent_id, title, dependencies_json,
				attempt_count, max_attempts, lease_owner, status, seq
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				title=excluded.title, attempt_count=excluded.attempt_count,
				lease_owner=excluded.lease_owner, status=excluded.status, seq=excluded.seq`,
			t.ID, event.RunID, t.HypothesisID, t.ParentID, t.Title, string(depJSON),
			t.AttemptCount, t.MaxAttempts, t.LeaseOwner, t.Status, seq,
		)
		return err

	case "traffic.captured":
		var p struct {
			Flow TrafficExchange `json:"flow"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		fl := p.Flow
		if fl.FlowID == "" {
			return nil
		}
		if fl.Timestamp == "" {
			fl.Timestamp = ts
		}
		if fl.RedactionState == "" {
			fl.RedactionState = "redacted"
		}
		if fl.IdentityRole == "" {
			fl.IdentityRole = "unauth"
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO traffic_exchanges(
				flow_id, mission_id, run_id, mission_name, seq, timestamp,
				worker_id, identity_role, method, host, path, status_code,
				resp_bytes, latency_ms, content_type, artifact_hash,
				redaction_state, linked_finding_id, request_raw, response_raw
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(flow_id) DO NOTHING`,
			fl.FlowID, fl.MissionID, event.RunID, fl.MissionName, seq, fl.Timestamp,
			fl.WorkerID, fl.IdentityRole, fl.Method, fl.Host, fl.Path, fl.StatusCode,
			fl.RespBytes, fl.LatencyMS, fl.ContentType, fl.ArtifactHash,
			fl.RedactionState, fl.LinkedFindingID, fl.RequestRaw, fl.ResponseRaw,
		)
		return err

	case "guard.approval_requested":
		var p struct {
			Approval Approval `json:"approval"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		a := p.Approval
		if a.ApprovalID == "" {
			return nil
		}
		if a.CreatedAt == "" {
			a.CreatedAt = ts
		}
		if a.Status == "" {
			a.Status = "pending"
		}
		if a.Risk == "" {
			a.Risk = "HIGH"
		}
		if a.Arguments == nil {
			a.Arguments = map[string]any{}
		}
		if a.TimeoutSeconds <= 0 {
			a.TimeoutSeconds = 60
		}
		argsJSON, _ := json.Marshal(a.Arguments)
		scopeJSON, _ := json.Marshal(a.ScopeCheck)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO approvals(
				approval_id, mission_id, run_id, mission_name, worker_id, tool_name,
				action_summary, proposed_command, arguments_json, scope_check_json,
				risk, timeout_seconds, remaining_seconds, created_at, status,
				decision_note, audit_hash
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(approval_id) DO NOTHING`,
			a.ApprovalID, a.MissionID, event.RunID, a.MissionName, a.WorkerID, a.ToolName,
			a.ActionSummary, a.ProposedCommand, string(argsJSON), string(scopeJSON),
			a.Risk, a.TimeoutSeconds, a.RemainingSeconds, a.CreatedAt, a.Status,
			a.DecisionNote, a.AuditHash,
		); err != nil {
			return err
		}
		if sessID := resolveSessionIDTx(ctx, tx, event.RunID, ""); sessID != "" {
			_ = insertSessionStepTx(ctx, tx, sessID, a.MissionID, event.RunID, SessionStep{
				ID:         "step-" + event.EventID,
				Seq:        seq,
				Timestamp:  ts,
				Kind:       "intercept",
				Actor:      "system",
				Title:      fmt.Sprintf("审批拦截 · %s (%s)", a.ToolName, a.Risk),
				Content:    a.ProposedCommand,
				ToolName:   a.ToolName,
				ApprovalID: a.ApprovalID,
			})
		}
		return nil

	case "guard.approval_decided":
		var p struct {
			ApprovalID   string `json:"approval_id"`
			Status       string `json:"status"`
			DecisionNote string `json:"decision_note"`
			AuditHash    string `json:"audit_hash"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		if p.ApprovalID != "" && p.Status != "" {
			_, err := tx.ExecContext(ctx, `
				UPDATE approvals SET status = ?, decision_note = ?, audit_hash = ?, remaining_seconds = 0
				WHERE approval_id = ?`,
				p.Status, p.DecisionNote, p.AuditHash, p.ApprovalID,
			)
			return err
		}

	case "session.created", "session.updated":
		var p struct {
			Session Session `json:"session"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		s := p.Session
		if s.SessionID == "" {
			return nil
		}
		if s.RunID == "" {
			s.RunID = event.RunID
		}
		if s.Role == "" {
			s.Role = "worker"
		}
		if s.Status == "" {
			s.Status = "running"
		}
		if s.Subtitle == "" {
			s.Subtitle = s.Model
		}
		if s.UpdatedAt == "" {
			s.UpdatedAt = ts
		}
		usageJSON, _ := json.Marshal(s.Usage)
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sessions(
				session_id, mission_id, run_id, role, name, subtitle, status,
				model, target_asset, usage_json, unread, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(session_id) DO UPDATE SET
				status=CASE WHEN sessions.status IN ('done','blocked')
					AND EXISTS(SELECT 1 FROM missions WHERE run_id = excluded.run_id AND status IN ('failed','aborted','completed'))
					THEN sessions.status ELSE excluded.status END, model=excluded.model,
				subtitle=CASE WHEN excluded.subtitle != '' THEN excluded.subtitle ELSE sessions.subtitle END,
				usage_json=CASE WHEN excluded.usage_json != '{}' AND excluded.usage_json != '{"input_tokens":0,"cached_input_tokens":0,"uncached_input_tokens":0,"output_tokens":0}' THEN excluded.usage_json ELSE sessions.usage_json END,
				updated_at=excluded.updated_at`,
			s.SessionID, s.MissionID, s.RunID, s.Role, s.Name, s.Subtitle, s.Status,
			s.Model, s.TargetAsset, string(usageJSON), s.Unread, s.UpdatedAt,
		)
		return err

	case "session.step":
		var p struct {
			SessionID string      `json:"session_id"`
			MissionID string      `json:"mission_id"`
			Step      SessionStep `json:"step"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		sessID := resolveSessionIDTx(ctx, tx, event.RunID, p.SessionID)
		if sessID == "" {
			return nil
		}
		step := p.Step
		if step.ID == "" {
			step.ID = "step-" + event.EventID
		}
		step.Seq = seq
		if step.Timestamp == "" {
			step.Timestamp = ts
		}
		if step.Kind == "" {
			step.Kind = "message"
		}
		if step.Actor == "" {
			step.Actor = "worker"
		}
		if err := insertSessionStepTx(ctx, tx, sessID, p.MissionID, event.RunID, step); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE sessions SET updated_at = ? WHERE session_id = ?`, ts, sessID)
		return err

	case "session.steered":
		var p struct {
			SessionID string `json:"session_id"`
			Text      string `json:"text"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return err
		}
		sessID := resolveSessionIDTx(ctx, tx, event.RunID, p.SessionID)
		if sessID != "" {
			var missionID string
			_ = tx.QueryRowContext(ctx, `SELECT mission_id FROM missions WHERE run_id = ?`, event.RunID).Scan(&missionID)
			_ = insertSessionStepTx(ctx, tx, sessID, missionID, event.RunID, SessionStep{
				ID:        "step-" + event.EventID,
				Seq:       seq,
				Timestamp: ts,
				Kind:      "human",
				Actor:     "operator",
				Title:     "人工干预指令",
				Content:   p.Text,
			})
			_, err := tx.ExecContext(ctx, `UPDATE sessions SET updated_at = ? WHERE session_id = ?`, ts, sessID)
			return err
		}

	case "usage", "bridge.usage":
		var p struct {
			SessionID string          `json:"session_id"`
			WorkerID  string          `json:"worker_id"`
			Usage     contracts.Usage `json:"usage"`
		}
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return nil
		}
		if p.Usage.Input == 0 && p.Usage.Output == 0 {
			return nil
		}
		var rawUsage string
		if err := tx.QueryRowContext(ctx, `SELECT usage_json FROM missions WHERE run_id = ?`, event.RunID).Scan(&rawUsage); err == nil {
			var cur contracts.Usage
			_ = json.Unmarshal([]byte(rawUsage), &cur)
			if err := cur.Add(p.Usage); err == nil {
				if b, err := json.Marshal(cur); err == nil {
					_, _ = tx.ExecContext(ctx, `UPDATE missions SET usage_json = ?, updated_at = ? WHERE run_id = ?`, string(b), ts, event.RunID)
				}
			}
		}
		// Accumulate onto the worker node ledger as well.
		_ = updateMissionWorkersTx(ctx, tx, event.RunID, ts, func(workers []WorkerNode) []WorkerNode {
			idx := -1
			for i := range workers {
				if p.WorkerID != "" && workers[i].WorkerID == p.WorkerID {
					idx = i
					break
				}
				if idx == -1 && (workers[i].Role == "worker" || workers[i].WorkerID == "worker-1") {
					idx = i
				}
			}
			if idx >= 0 {
				_ = workers[idx].Usage.Add(p.Usage)
			}
			return workers
		})
		targetSess := p.SessionID
		if targetSess == "" {
			_ = tx.QueryRowContext(ctx, `SELECT session_id FROM sessions WHERE run_id = ? AND role = 'worker' ORDER BY updated_at DESC LIMIT 1`, event.RunID).Scan(&targetSess)
		}
		if targetSess != "" {
			var sRaw string
			if err := tx.QueryRowContext(ctx, `SELECT usage_json FROM sessions WHERE session_id = ?`, targetSess).Scan(&sRaw); err == nil {
				var cur contracts.Usage
				_ = json.Unmarshal([]byte(sRaw), &cur)
				if err := cur.Add(p.Usage); err == nil {
					if b, err := json.Marshal(cur); err == nil {
						_, _ = tx.ExecContext(ctx, `UPDATE sessions SET usage_json = ?, updated_at = ? WHERE session_id = ?`, string(b), ts, targetSess)
					}
				}
			}
		}
	}
	return nil
}

func updateMissionWorkersTx(ctx context.Context, tx *sql.Tx, runID, ts string, mutate func([]WorkerNode) []WorkerNode) error {
	var raw string
	if err := tx.QueryRowContext(ctx, `SELECT workers_json FROM missions WHERE run_id = ?`, runID).Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	var workers []WorkerNode
	_ = json.Unmarshal([]byte(raw), &workers)
	if workers == nil {
		workers = []WorkerNode{}
	}
	workers = mutate(workers)
	if workers == nil {
		workers = []WorkerNode{}
	}
	updated, err := json.Marshal(workers)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE missions SET workers_json = ?, updated_at = ? WHERE run_id = ?`, string(updated), ts, runID)
	return err
}

func updateMissionRoERulesTx(ctx context.Context, tx *sql.Tx, runID, ts string, mutate func([]ScopeRule) []ScopeRule) error {
	var raw string
	if err := tx.QueryRowContext(ctx, `SELECT roe_json FROM missions WHERE run_id = ?`, runID).Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	var roe MissionRoE
	if err := json.Unmarshal([]byte(raw), &roe); err != nil {
		return err
	}
	roe.FailClosed = true
	roe.Rules = mutate(roe.Rules)
	if roe.Rules == nil {
		roe.Rules = []ScopeRule{}
	}
	updated, err := json.Marshal(roe)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE missions SET roe_json = ?, updated_at = ? WHERE run_id = ?`, string(updated), ts, runID)
	return err
}

func resolveSessionIDTx(ctx context.Context, tx *sql.Tx, runID, preferred string) string {
	if preferred != "" {
		return preferred
	}
	var sid string
	if err := tx.QueryRowContext(ctx, `SELECT session_id FROM sessions WHERE run_id = ? ORDER BY updated_at ASC LIMIT 1`, runID).Scan(&sid); err == nil {
		return sid
	}
	return ""
}

func insertSessionStepTx(ctx context.Context, tx *sql.Tx, sessionID, missionID, runID string, step SessionStep) error {
	if missionID == "" {
		_ = tx.QueryRowContext(ctx, `SELECT mission_id FROM missions WHERE run_id = ?`, runID).Scan(&missionID)
	}
	var artRefJSON any
	if step.ArtifactRef != nil {
		b, _ := json.Marshal(step.ArtifactRef)
		artRefJSON = string(b)
	}
	if step.ArtifactRefs == nil {
		step.ArtifactRefs = []ArtifactRef{}
	}
	artRefsJSON, _ := json.Marshal(step.ArtifactRefs)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO session_steps(
			id, session_id, mission_id, run_id, seq, timestamp, kind, actor,
			title, content, tool_name, tool_command, tool_status, tool_output,
			duration_ms, artifact_ref_json, artifact_refs_json, approval_id, finding_id
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			seq=excluded.seq,
			timestamp=excluded.timestamp,
			title=CASE WHEN excluded.title != '' THEN excluded.title ELSE session_steps.title END,
			content=CASE WHEN excluded.content != '' THEN excluded.content ELSE session_steps.content END,
			tool_status=CASE WHEN excluded.tool_status != '' THEN excluded.tool_status ELSE session_steps.tool_status END,
			tool_output=CASE WHEN excluded.tool_output != '' THEN excluded.tool_output ELSE session_steps.tool_output END,
			duration_ms=CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE session_steps.duration_ms END,
			artifact_ref_json=COALESCE(excluded.artifact_ref_json, session_steps.artifact_ref_json),
			artifact_refs_json=CASE WHEN excluded.artifact_refs_json != '[]' THEN excluded.artifact_refs_json ELSE session_steps.artifact_refs_json END`,
		step.ID, sessionID, missionID, runID, step.Seq, step.Timestamp, step.Kind, step.Actor,
		step.Title, step.Content, step.ToolName, step.ToolCommand, step.ToolStatus, step.ToolOutput,
		step.DurationMS, artRefJSON, string(artRefsJSON), step.ApprovalID, step.FindingID,
	)
	return err
}

func upsertFindingTx(ctx context.Context, tx *sql.Tx, runID string, f Finding, seq int64) error {
	rcptJSON, _ := json.Marshal(f.Receipts)
	specJSON, _ := json.Marshal(f.ReproductionSpec)
	refJSON, _ := json.Marshal(f.RefuterChecks)
	evRefsJSON, _ := json.Marshal(f.EvidenceRefs)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO findings(
			finding_id, mission_id, run_id, asset_id, hypothesis_id, title, summary,
			cwe, severity, provenance, verification_level, retest_status, refuter_status,
			state, receipts_json, reproduction_spec_json, refuter_checks_json,
			evidence_refs_json, impact_proof, adjudication_note, seq, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(finding_id) DO UPDATE SET
			title=excluded.title, summary=excluded.summary, cwe=excluded.cwe,
			severity=excluded.severity, provenance=excluded.provenance,
			verification_level=excluded.verification_level, retest_status=excluded.retest_status,
			refuter_status=excluded.refuter_status, state=excluded.state,
			receipts_json=excluded.receipts_json, reproduction_spec_json=excluded.reproduction_spec_json,
			refuter_checks_json=excluded.refuter_checks_json,
			evidence_refs_json=excluded.evidence_refs_json,
			impact_proof=CASE WHEN excluded.impact_proof != '' THEN excluded.impact_proof ELSE findings.impact_proof END,
			adjudication_note=CASE WHEN excluded.adjudication_note != '' THEN excluded.adjudication_note ELSE findings.adjudication_note END,
			seq=excluded.seq, updated_at=excluded.updated_at`,
		f.FindingID, f.MissionID, runID, f.AssetID, f.HypothesisID, f.Title, f.Summary,
		f.CWE, f.Severity, f.Provenance, f.VerificationLevel, f.RetestStatus, f.RefuterStatus,
		f.State, string(rcptJSON), string(specJSON), string(refJSON),
		string(evRefsJSON), f.ImpactProof, f.AdjudicationNote, seq, f.UpdatedAt,
	)
	return err
}

func upsertAssetTx(ctx context.Context, tx *sql.Tx, missionID, runID string, a Asset) error {
	if a.Anchors == nil {
		a.Anchors = []string{}
	}
	anchorsJSON, _ := json.Marshal(a.Anchors)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO assets(
			mission_id, run_id, asset_id, label, kind, address, coverage_pct,
			anchors_json, tested_endpoints, total_endpoints, finding_count
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(run_id, asset_id) DO UPDATE SET
			label=excluded.label, coverage_pct=excluded.coverage_pct,
			tested_endpoints=excluded.tested_endpoints, total_endpoints=excluded.total_endpoints,
			finding_count=excluded.finding_count`,
		missionID, runID, a.AssetID, a.Label, a.Kind, a.Address, a.CoveragePct,
		string(anchorsJSON), a.TestedEndpoints, a.TotalEndpoints, a.FindingCount,
	)
	return err
}

// HasArtifactReference checks whether hash is referenced by any tool/event artifact reference or traffic flow.
func (store *Store) HasArtifactReference(ctx context.Context, hash string) (bool, error) {
	if !isArtifactHash(hash) {
		return false, nil
	}
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return false, ErrClosed
	}
	var count int
	if err := store.readerDB.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM artifact_references WHERE artifact_hash = ?`, hash).Scan(&count); err == nil && count > 0 {
		return true, nil
	}
	if err := store.readerDB.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM traffic_exchanges WHERE artifact_hash = ?`, hash).Scan(&count); err == nil && count > 0 {
		return true, nil
	}
	return false, nil
}

// ListMissions returns all projected missions ordered newest first.
func (store *Store) ListMissions(ctx context.Context) ([]Mission, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT mission_id, run_id, name, kind, goal, target, model_profile_id,
		       status, status_reason, epoch, current_seq, usage_json, roe_json, workers_json, created_at, updated_at
		FROM missions ORDER BY updated_at DESC, mission_id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	missions := make([]Mission, 0)
	for rows.Next() {
		m, err := scanMission(rows)
		if err != nil {
			return nil, err
		}
		missions = append(missions, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range missions {
		if err := store.hydrateMission(ctx, &missions[i]); err != nil {
			return nil, err
		}
	}
	return missions, nil
}

// GetMission fetches one projected mission by mission_id.
func (store *Store) GetMission(ctx context.Context, missionID string) (Mission, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Mission{}, ErrClosed
	}
	row := store.readerDB.QueryRowContext(ctx, `
		SELECT mission_id, run_id, name, kind, goal, target, model_profile_id,
		       status, status_reason, epoch, current_seq, usage_json, roe_json, workers_json, created_at, updated_at
		FROM missions WHERE mission_id = ?`, missionID)
	m, err := scanMission(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Mission{}, ErrNotFound
	}
	if err != nil {
		return Mission{}, err
	}
	if err := store.hydrateMission(ctx, &m); err != nil {
		return Mission{}, err
	}
	return m, nil
}

// GetMissionByRunID fetches one projected mission by run_id.
func (store *Store) GetMissionByRunID(ctx context.Context, runID string) (Mission, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Mission{}, ErrClosed
	}
	row := store.readerDB.QueryRowContext(ctx, `
		SELECT mission_id, run_id, name, kind, goal, target, model_profile_id,
		       status, status_reason, epoch, current_seq, usage_json, roe_json, workers_json, created_at, updated_at
		FROM missions WHERE run_id = ?`, runID)
	m, err := scanMission(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Mission{}, ErrNotFound
	}
	if err != nil {
		return Mission{}, err
	}
	if err := store.hydrateMission(ctx, &m); err != nil {
		return Mission{}, err
	}
	return m, nil
}

func scanMission(scanner rowScanner) (Mission, error) {
	var m Mission
	var epoch int64
	var usageJSON, roeJSON, workersJSON string
	if err := scanner.Scan(
		&m.MissionID, &m.RunID, &m.Name, &m.Kind, &m.Goal, &m.Target, &m.ModelProfileID,
		&m.Status, &m.StatusReason, &epoch, &m.CurrentSeq, &usageJSON, &roeJSON, &workersJSON, &m.CreatedAt, &m.UpdatedAt,
	); err != nil {
		return Mission{}, err
	}
	m.Epoch = uint64(epoch)
	_ = json.Unmarshal([]byte(usageJSON), &m.Usage)
	_ = json.Unmarshal([]byte(roeJSON), &m.RoE)
	_ = json.Unmarshal([]byte(workersJSON), &m.Workers)
	for i := range m.Workers {
		switch m.Status {
		case "failed", "aborted", "completed":
			m.Workers[i].Status = "terminated"
		case "paused":
			m.Workers[i].Status = "idle"
		default:
			continue
		}
		m.Workers[i].IntentID = nil
		m.Workers[i].LeaseExpiresInSec = 0
	}
	if m.RoE.Rules == nil {
		m.RoE.Rules = []ScopeRule{}
	}
	if m.RoE.HeaderProfile == nil {
		m.RoE.HeaderProfile = map[string]string{}
	}
	if m.Workers == nil {
		m.Workers = []WorkerNode{}
	}
	m.Identities = []any{}
	m.TurnUsage = []any{}
	m.Events = []Event{}
	return m, nil
}

func (store *Store) hydrateMission(ctx context.Context, m *Mission) error {
	var err error
	if m.Assets, err = store.listAssetsLocked(ctx, m.RunID); err != nil {
		return err
	}
	if m.Facts, err = store.listFactsLocked(ctx, m.RunID); err != nil {
		return err
	}
	if m.Hypotheses, err = store.listHypothesesLocked(ctx, m.RunID); err != nil {
		return err
	}
	if m.Findings, err = store.listFindingsLocked(ctx, "", m.RunID); err != nil {
		return err
	}
	if m.Tasks, err = store.listTasksLocked(ctx, m.RunID); err != nil {
		return err
	}
	return nil
}

// GetGraph returns the cognitive graph projection for a run.
func (store *Store) GetGraph(ctx context.Context, runID string) (Graph, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Graph{}, ErrClosed
	}
	var currentSeq int64
	if err := store.readerDB.QueryRowContext(ctx, `SELECT current_seq FROM missions WHERE run_id = ?`, runID).Scan(&currentSeq); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Graph{}, ErrNotFound
		}
		return Graph{}, err
	}
	facts, err := store.listFactsLocked(ctx, runID)
	if err != nil {
		return Graph{}, err
	}
	hyps, err := store.listHypothesesLocked(ctx, runID)
	if err != nil {
		return Graph{}, err
	}
	findings, err := store.listFindingsLocked(ctx, "", runID)
	if err != nil {
		return Graph{}, err
	}
	assets, err := store.listAssetsLocked(ctx, runID)
	if err != nil {
		return Graph{}, err
	}
	tasks, err := store.listTasksLocked(ctx, runID)
	if err != nil {
		return Graph{}, err
	}
	return Graph{
		RunID:      runID,
		CurrentSeq: currentSeq,
		Facts:      facts,
		Hypotheses: hyps,
		Findings:   findings,
		Assets:     assets,
		Tasks:      tasks,
	}, nil
}

func (store *Store) listAssetsLocked(ctx context.Context, runID string) ([]Asset, error) {
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT asset_id, label, kind, address, coverage_pct, anchors_json,
		       tested_endpoints, total_endpoints, finding_count
		FROM assets WHERE run_id = ? ORDER BY asset_id ASC`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Asset, 0)
	for rows.Next() {
		var a Asset
		var anchorsJSON string
		if err := rows.Scan(&a.AssetID, &a.Label, &a.Kind, &a.Address, &a.CoveragePct, &anchorsJSON, &a.TestedEndpoints, &a.TotalEndpoints, &a.FindingCount); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(anchorsJSON), &a.Anchors)
		if a.Anchors == nil {
			a.Anchors = []string{}
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (store *Store) listFactsLocked(ctx context.Context, runID string) ([]Fact, error) {
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT id, canonical_key, kind, title, description, data_json, doc_ref_json,
		       evidence_refs_json, confidence, source, state, superseded_by, seq
		FROM facts WHERE run_id = ? ORDER BY seq ASC, id ASC`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Fact, 0)
	for rows.Next() {
		var f Fact
		var dataJSON, evJSON string
		var docRef sql.NullString
		var superseded sql.NullString
		if err := rows.Scan(&f.ID, &f.CanonicalKey, &f.Kind, &f.Title, &f.Description, &dataJSON, &docRef, &evJSON, &f.Confidence, &f.Source, &f.State, &superseded, &f.Seq); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(dataJSON), &f.Data)
		if f.Data == nil {
			f.Data = map[string]any{}
		}
		_ = json.Unmarshal([]byte(evJSON), &f.EvidenceRefs)
		if f.EvidenceRefs == nil {
			f.EvidenceRefs = []string{}
		}
		if docRef.Valid && docRef.String != "" {
			var ref ArtifactRef
			if json.Unmarshal([]byte(docRef.String), &ref) == nil {
				f.DocRef = &ref
			}
		}
		if superseded.Valid {
			s := superseded.String
			f.SupersededBy = &s
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func (store *Store) listHypothesesLocked(ctx context.Context, runID string) ([]Hypothesis, error) {
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT id, statement, criteria, supporting_json, against_json, state, knowledge_refs_json, parked_reason, seq
		FROM hypotheses WHERE run_id = ? ORDER BY seq ASC, id ASC`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Hypothesis, 0)
	for rows.Next() {
		var h Hypothesis
		var supJSON, agJSON, krJSON string
		if err := rows.Scan(&h.ID, &h.Statement, &h.Criteria, &supJSON, &agJSON, &h.State, &krJSON, &h.ParkedReason, &h.Seq); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(supJSON), &h.Supporting)
		_ = json.Unmarshal([]byte(agJSON), &h.Against)
		_ = json.Unmarshal([]byte(krJSON), &h.KnowledgeRefs)
		if h.Supporting == nil {
			h.Supporting = []string{}
		}
		if h.Against == nil {
			h.Against = []string{}
		}
		if h.KnowledgeRefs == nil {
			h.KnowledgeRefs = []string{}
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// GetFinding fetches one finding by finding_id along with its owning run_id.
func (store *Store) GetFinding(ctx context.Context, findingID string) (Finding, string, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Finding{}, "", ErrClosed
	}
	row := store.readerDB.QueryRowContext(ctx, `
		SELECT finding_id, mission_id, run_id, asset_id, hypothesis_id, title, summary, cwe,
		       severity, provenance, verification_level, retest_status, refuter_status,
		       state, receipts_json, reproduction_spec_json, refuter_checks_json,
		       evidence_refs_json, impact_proof, adjudication_note, seq, updated_at
		FROM findings WHERE finding_id = ?`, findingID)
	var f Finding
	var runID string
	var rcptJSON, specJSON, refJSON, evJSON string
	err := row.Scan(&f.FindingID, &f.MissionID, &runID, &f.AssetID, &f.HypothesisID, &f.Title, &f.Summary, &f.CWE,
		&f.Severity, &f.Provenance, &f.VerificationLevel, &f.RetestStatus, &f.RefuterStatus,
		&f.State, &rcptJSON, &specJSON, &refJSON, &evJSON, &f.ImpactProof, &f.AdjudicationNote, &f.Seq, &f.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Finding{}, "", ErrNotFound
	}
	if err != nil {
		return Finding{}, "", err
	}
	hydrateFindingJSON(&f, rcptJSON, specJSON, refJSON, evJSON)
	return f, runID, nil
}

// ListFindings returns findings optionally scoped to missionID.
func (store *Store) ListFindings(ctx context.Context, missionID string) ([]Finding, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	return store.listFindingsLocked(ctx, missionID, "")
}

func (store *Store) listFindingsLocked(ctx context.Context, missionID, runID string) ([]Finding, error) {
	query := `
		SELECT finding_id, mission_id, asset_id, hypothesis_id, title, summary, cwe,
		       severity, provenance, verification_level, retest_status, refuter_status,
		       state, receipts_json, reproduction_spec_json, refuter_checks_json,
		       evidence_refs_json, impact_proof, adjudication_note, seq, updated_at
		FROM findings`
	var args []any
	switch {
	case missionID != "":
		query += ` WHERE mission_id = ?`
		args = append(args, missionID)
	case runID != "":
		query += ` WHERE run_id = ?`
		args = append(args, runID)
	}
	query += ` ORDER BY seq DESC, finding_id ASC`
	rows, err := store.readerDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Finding, 0)
	for rows.Next() {
		var f Finding
		var rcptJSON, specJSON, refJSON, evJSON string
		if err := rows.Scan(&f.FindingID, &f.MissionID, &f.AssetID, &f.HypothesisID, &f.Title, &f.Summary, &f.CWE,
			&f.Severity, &f.Provenance, &f.VerificationLevel, &f.RetestStatus, &f.RefuterStatus,
			&f.State, &rcptJSON, &specJSON, &refJSON, &evJSON, &f.ImpactProof, &f.AdjudicationNote, &f.Seq, &f.UpdatedAt); err != nil {
			return nil, err
		}
		hydrateFindingJSON(&f, rcptJSON, specJSON, refJSON, evJSON)
		out = append(out, f)
	}
	return out, rows.Err()
}

func hydrateFindingJSON(f *Finding, rcptJSON, specJSON, refJSON, evJSON string) {
	_ = json.Unmarshal([]byte(rcptJSON), &f.Receipts)
	_ = json.Unmarshal([]byte(specJSON), &f.ReproductionSpec)
	_ = json.Unmarshal([]byte(refJSON), &f.RefuterChecks)
	_ = json.Unmarshal([]byte(evJSON), &f.EvidenceRefs)
	if f.Receipts == nil {
		f.Receipts = []EvidenceReceipt{}
	}
	if f.ReproductionSpec.Preconditions == nil {
		f.ReproductionSpec.Preconditions = []string{}
	}
	if f.RefuterChecks == nil {
		f.RefuterChecks = []any{}
	}
}

func (store *Store) listTasksLocked(ctx context.Context, runID string) ([]Task, error) {
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT id, hypothesis_id, parent_id, title, dependencies_json, attempt_count, max_attempts, lease_owner, status, seq
		FROM tasks WHERE run_id = ? ORDER BY seq ASC, id ASC`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Task, 0)
	for rows.Next() {
		var t Task
		var hypID, parentID, leaseOwner sql.NullString
		var depJSON string
		if err := rows.Scan(&t.ID, &hypID, &parentID, &t.Title, &depJSON, &t.AttemptCount, &t.MaxAttempts, &leaseOwner, &t.Status, &t.Seq); err != nil {
			return nil, err
		}
		if hypID.Valid {
			v := hypID.String
			t.HypothesisID = &v
		}
		if parentID.Valid {
			v := parentID.String
			t.ParentID = &v
		}
		if leaseOwner.Valid {
			v := leaseOwner.String
			t.LeaseOwner = &v
		}
		_ = json.Unmarshal([]byte(depJSON), &t.Dependencies)
		out = append(out, t)
	}
	return out, rows.Err()
}

// ListTraffic returns recorded HTTP traffic exchanges optionally filtered by missionID.
func (store *Store) ListTraffic(ctx context.Context, missionID string) ([]TrafficExchange, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	query := `
		SELECT flow_id, mission_id, mission_name, seq, timestamp, worker_id, identity_role,
		       method, host, path, status_code, resp_bytes, latency_ms, content_type,
		       artifact_hash, redaction_state, linked_finding_id, request_raw, response_raw
		FROM traffic_exchanges`
	var args []any
	if missionID != "" {
		query += ` WHERE mission_id = ?`
		args = append(args, missionID)
	}
	query += ` ORDER BY seq DESC, flow_id ASC`
	rows, err := store.readerDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]TrafficExchange, 0)
	for rows.Next() {
		var fl TrafficExchange
		if err := rows.Scan(&fl.FlowID, &fl.MissionID, &fl.MissionName, &fl.Seq, &fl.Timestamp,
			&fl.WorkerID, &fl.IdentityRole, &fl.Method, &fl.Host, &fl.Path, &fl.StatusCode,
			&fl.RespBytes, &fl.LatencyMS, &fl.ContentType, &fl.ArtifactHash, &fl.RedactionState,
			&fl.LinkedFindingID, &fl.RequestRaw, &fl.ResponseRaw); err != nil {
			return nil, err
		}
		out = append(out, fl)
	}
	return out, rows.Err()
}

// ListApprovals returns approval requests optionally filtered by missionID.
func (store *Store) ListApprovals(ctx context.Context, missionID string) ([]Approval, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	query := `
		SELECT approval_id, mission_id, mission_name, worker_id, tool_name, action_summary,
		       proposed_command, arguments_json, scope_check_json, risk, timeout_seconds,
		       remaining_seconds, created_at, status, decision_note, audit_hash
		FROM approvals`
	var args []any
	if missionID != "" {
		query += ` WHERE mission_id = ?`
		args = append(args, missionID)
	}
	query += ` ORDER BY created_at DESC, approval_id DESC`
	rows, err := store.readerDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Approval, 0)
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// GetApproval returns one approval record by approval_id.
func (store *Store) GetApproval(ctx context.Context, approvalID string) (Approval, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return Approval{}, ErrClosed
	}
	row := store.readerDB.QueryRowContext(ctx, `
		SELECT approval_id, mission_id, mission_name, worker_id, tool_name, action_summary,
		       proposed_command, arguments_json, scope_check_json, risk, timeout_seconds,
		       remaining_seconds, created_at, status, decision_note, audit_hash
		FROM approvals WHERE approval_id = ?`, approvalID)
	a, err := scanApproval(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Approval{}, ErrNotFound
	}
	return a, err
}

func scanApproval(scanner rowScanner) (Approval, error) {
	var a Approval
	var argsJSON, scopeJSON string
	if err := scanner.Scan(&a.ApprovalID, &a.MissionID, &a.MissionName, &a.WorkerID, &a.ToolName,
		&a.ActionSummary, &a.ProposedCommand, &argsJSON, &scopeJSON, &a.Risk, &a.TimeoutSeconds,
		&a.RemainingSeconds, &a.CreatedAt, &a.Status, &a.DecisionNote, &a.AuditHash); err != nil {
		return Approval{}, err
	}
	_ = json.Unmarshal([]byte(argsJSON), &a.Arguments)
	if a.Arguments == nil {
		a.Arguments = map[string]any{}
	}
	_ = json.Unmarshal([]byte(scopeJSON), &a.ScopeCheck)
	return a, nil
}

// ListSessions returns projected sessions optionally filtered by runID, hydrated with steps.
func (store *Store) ListSessions(ctx context.Context, runID string) ([]Session, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	return store.listSessionsLocked(ctx, "", runID)
}

// ListMissionSessions returns projected sessions for a mission hydrated with ordered transcript steps.
func (store *Store) ListMissionSessions(ctx context.Context, missionID string) ([]Session, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	return store.listSessionsLocked(ctx, missionID, "")
}

func (store *Store) listSessionsLocked(ctx context.Context, missionID, runID string) ([]Session, error) {
	query := `
		SELECT session_id, mission_id, run_id, role, name, subtitle, status, model, target_asset, usage_json, unread, updated_at
		FROM sessions`
	var args []any
	switch {
	case missionID != "":
		query += ` WHERE mission_id = ?`
		args = append(args, missionID)
	case runID != "":
		query += ` WHERE run_id = ?`
		args = append(args, runID)
	}
	query += ` ORDER BY updated_at DESC, session_id ASC`
	rows, err := store.readerDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Session, 0)
	for rows.Next() {
		var s Session
		var usageJSON string
		if err := rows.Scan(&s.SessionID, &s.MissionID, &s.RunID, &s.Role, &s.Name, &s.Subtitle, &s.Status, &s.Model, &s.TargetAsset, &usageJSON, &s.Unread, &s.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(usageJSON), &s.Usage)
		s.Steps = []SessionStep{}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		steps, err := store.listSessionStepsLocked(ctx, out[i].SessionID)
		if err != nil {
			return nil, err
		}
		out[i].Steps = steps
	}
	return out, nil
}

func (store *Store) listSessionStepsLocked(ctx context.Context, sessionID string) ([]SessionStep, error) {
	rows, err := store.readerDB.QueryContext(ctx, `
		SELECT id, seq, timestamp, kind, actor, title, content, tool_name, tool_command,
		       tool_status, tool_output, duration_ms, artifact_ref_json, artifact_refs_json,
		       approval_id, finding_id
		FROM session_steps WHERE session_id = ? ORDER BY seq ASC, id ASC`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	steps := make([]SessionStep, 0)
	for rows.Next() {
		var st SessionStep
		var artRef sql.NullString
		var artRefsJSON string
		if err := rows.Scan(&st.ID, &st.Seq, &st.Timestamp, &st.Kind, &st.Actor, &st.Title, &st.Content,
			&st.ToolName, &st.ToolCommand, &st.ToolStatus, &st.ToolOutput, &st.DurationMS,
			&artRef, &artRefsJSON, &st.ApprovalID, &st.FindingID); err != nil {
			return nil, err
		}
		if artRef.Valid && artRef.String != "" {
			var ref ArtifactRef
			if json.Unmarshal([]byte(artRef.String), &ref) == nil {
				st.ArtifactRef = &ref
			}
		}
		_ = json.Unmarshal([]byte(artRefsJSON), &st.ArtifactRefs)
		if len(st.ArtifactRefs) == 0 {
			st.ArtifactRefs = nil
		}
		steps = append(steps, st)
	}
	return steps, rows.Err()
}

// ReadArtifactRange reads a bounded UTF-8 slice [offset : offset+limit] from the ArtifactStore.
func (store *Store) ReadArtifactRange(ctx context.Context, hash string, offset int64, limit int) (ArtifactContent, error) {
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = DefaultArtifactReadLimit
	}
	if limit > MaxArtifactReadLimit {
		limit = MaxArtifactReadLimit
	}
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return ArtifactContent{}, ErrClosed
	}
	reader, err := store.artifacts.Open(hash)
	if err != nil {
		return ArtifactContent{}, err
	}
	defer reader.Close()

	var byteSize int64
	if seeker, ok := reader.(io.Seeker); ok {
		end, seekErr := seeker.Seek(0, io.SeekEnd)
		if seekErr == nil {
			byteSize = end
			if offset > byteSize {
				offset = byteSize
			}
			_, _ = seeker.Seek(offset, io.SeekStart)
		}
	} else if offset > 0 {
		if _, err := io.CopyN(io.Discard, reader, offset); err != nil && !errors.Is(err, io.EOF) {
			return ArtifactContent{}, err
		}
	}

	buf := make([]byte, limit+1)
	n, readErr := io.ReadFull(reader, buf)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		return ArtifactContent{}, readErr
	}
	truncated := false
	if n > limit {
		truncated = true
		n = limit
	}
	chunk := buf[:n]
	if byteSize == 0 {
		if info, verifyErr := store.artifacts.Verify(ctx, hash); verifyErr == nil {
			byteSize = info.ByteSize
		}
	}
	if offset+int64(n) < byteSize {
		truncated = true
	}
	content := string(chunk)
	if !utf8.ValidString(content) {
		content = strings.ToValidUTF8(content, "?")
	}

	var mediaType, redactionState string
	_ = store.readerDB.QueryRowContext(ctx, `
		SELECT media_type, redaction_state FROM artifact_references
		WHERE artifact_hash = ? LIMIT 1`, hash).Scan(&mediaType, &redactionState)

	return ArtifactContent{
		ArtifactHash:   hash,
		ByteSize:       byteSize,
		MediaType:      mediaType,
		RedactionState: redactionState,
		Content:        content,
		Truncated:      truncated,
		Offset:         offset,
		Limit:          limit,
	}, nil
}
