/**
 * Aporia v0.1 / v0.2 Frontend Domain Contracts
 * Strictly aligned with:
 * - Aporia/contracts/schemas/{common,rpc,artifact}.schema.json
 * - Aporia/internal/storage/types.go
 * - M0t0y_agent / Aporia Architecture Blueprint (snake_case wire conventions)
 */

export const PROTOCOL_VERSION = 'aporia.v0.1' as const;

/* ============================================================
 * 1. Wire Contracts (1:1 with contracts/schemas & internal/storage)
 * ============================================================ */

export type ErrorCode =
  | 'protocol_error'
  | 'model_error'
  | 'tool_error'
  | 'cancelled'
  | 'deadline_exceeded'
  | 'internal_error';

export type TerminalStatus = 'completed' | 'failed' | 'cancelled' | 'deadline_exceeded';
export type StructuredRole = 'planner' | 'extractor' | 'supervisor' | 'refuter';

export interface UsageLedger {
  input_tokens: number;
  cached_input_tokens: number;
  uncached_input_tokens: number;
  output_tokens: number;
}

export interface ArtifactRef {
  artifact_hash: string; // 64-char lowercase sha256
  byte_size: number;
  preview: string; // <= 4096 UTF-8 bytes
  media_type?: string;
  line_count?: number;
  redaction_state?: 'raw' | 'redacted';
}

export interface StorageEvent {
  sequence: number;
  event_id: string;
  run_id: string;
  event_type: string;
  epoch: number;
  payload: Record<string, unknown>;
  artifact_refs?: ArtifactRef[];
  created_at: string; // RFC3339Nano
}

/* ============================================================
 * 2. Cognitive State & Mission Entities (Blueprint Section 5.3)
 * ============================================================ */

export type MissionKind = 'web_blackbox' | 'whitebox_audit' | 'binary_analysis';
export type MissionStatus =
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'completed'
  | 'aborted'
  | 'failed';
export type ScopePolicyMode = 'STRICT' | 'LAB_SANDBOX';

export interface MissionAsset {
  asset_id: string;
  label: string;
  kind: 'host' | 'web_app' | 'api_service' | 'repo' | 'binary';
  address: string;
  coverage_pct: number; // 0..100
  anchors: string[];
  tested_endpoints: number;
  total_endpoints: number;
  finding_count: number;
}

export interface MissionIdentity {
  id: string;
  asset_id: string;
  role: 'unauth' | 'user_a' | 'user_b' | 'admin' | 'service';
  label: string;
  auth_artifact_id: string;
  expires_at: string;
  health: 'healthy' | 'expiring' | 'locked' | 'expired';
  last_checked: string;
}

export interface WorkerNode {
  worker_id: string;
  container_name: string;
  mission_id: string;
  status: 'active' | 'idle' | 'stalled' | 'backoff_429' | 'terminated';
  intent_id: string | null;
  intent_summary: string;
  lease_expires_in_sec: number;
  heartbeat_ms: number;
  usage: UsageLedger;
  model: string;
  sandbox_network: 'egress_proxy_strict' | 'mitm_recorded';
}

export type FactKind = 'host' | 'service' | 'endpoint' | 'cred' | 'vuln' | 'loot' | 'note';
export type FactState = 'active' | 'superseded' | 'invalidated';
export type FactSource = 'target_response' | 'tool_output' | 'inference' | 'human';

export interface FactNode {
  id: string;
  canonical_key: string;
  kind: FactKind;
  title: string;
  description: string;
  data: Record<string, string | number | boolean>;
  doc_ref?: ArtifactRef;
  evidence_refs: string[];
  confidence: number; // 0..1
  source: FactSource;
  state: FactState;
  superseded_by: string | null;
  seq: number;
}

export type HypothesisState = 'open' | 'confirmed' | 'refuted' | 'parked';

export interface HypothesisNode {
  id: string;
  statement: string;
  criteria: string;
  supporting: string[]; // FactNode.id[]
  against: string[]; // FactNode.id[]
  state: HypothesisState;
  knowledge_refs: string[];
  parked_reason?: string;
  seq: number;
}

export type EvidenceKind =
  | 'http_pair'
  | 'cli_trace'
  | 'code_flow'
  | 'crash_dump'
  | 'browser_trace'
  | 'synthetic_fixture';
export type ReproductionMode = 'read_only' | 'idempotent' | 'stateful_mutating' | 'manual';
export type VerificationLevel = 0 | 1 | 2 | 3 | 4;
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface EvidenceReceipt {
  receipt_id: string;
  kind: EvidenceKind;
  artifact_ref: ArtifactRef;
  title: string;
  request_raw?: string;
  response_raw?: string;
  source_file?: string;
  source_lines?: { line: number; text: string; tainted?: boolean }[];
  cli_command?: string;
  cli_output?: string;
  quote_offset: { start: number; end: number; quote: string };
  sha256_verified: boolean;
  captured_at: string;
}

export interface ReproductionSpec {
  mode: ReproductionMode;
  command: string;
  preconditions: string[];
  cleanup: string | null;
  success_criteria: string;
  timeout_ms: number;
  last_rerun_hash?: string;
  last_rerun_at?: string;
}

export interface RefuterCheck {
  criterion: string;
  passed: boolean;
  detail: string;
  negative_knowledge_id?: string;
}

export type FindingAdjudicationVerdict = 'verified' | 'refuted' | 'needs_human';

export interface ImpactProof {
  kind?: string;
  summary?: string;
  artifact_hash?: string;
  preview?: string;
}

export interface EvidenceFinding {
  finding_id: string;
  mission_id: string;
  asset_id: string;
  hypothesis_id: string;
  title: string;
  summary: string;
  cwe: string;
  severity: FindingSeverity;
  provenance: 'tool_verified' | 'model';
  verification_level: VerificationLevel; // L0..L4
  retest_status: 'pending' | 'passed' | 'failed' | 'needs_human';
  refuter_status: 'pending' | 'supported' | 'refuted';
  state: 'hypothesis' | 'proposed' | 'observed' | 'verified' | 'refuted';
  receipts: EvidenceReceipt[];
  impact_proof?: string | ImpactProof;
  reproduction_spec: ReproductionSpec;
  refuter_checks: RefuterCheck[];
  seq: number;
  updated_at: string;
}

export interface TaskIntent {
  id: string;
  hypothesis_id: string | null;
  parent_id: string | null;
  title: string;
  dependencies: string[];
  attempt_count: number;
  max_attempts: number;
  lease_owner: string | null;
  status: 'queued' | 'leased' | 'completed' | 'failed' | 'cancelled' | 'dead_end';
  seq: number;
}

export type ApprovalRisk = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface ApprovalRequest {
  approval_id: string;
  mission_id: string;
  mission_name: string;
  worker_id: string;
  tool_name: string;
  action_summary: string;
  proposed_command: string;
  arguments: Record<string, unknown>;
  scope_check: {
    passed: boolean;
    matched_rule: string;
    target: string;
  };
  risk: ApprovalRisk;
  timeout_seconds: number;
  remaining_seconds: number;
  created_at: string;
  status: 'pending' | 'approved' | 'denied' | 'timed_out';
  decision_note?: string;
  audit_hash?: string;
}

export interface AuditChainEntry {
  index: number;
  timestamp: string;
  approval_id: string;
  mission_id: string;
  action: 'approved' | 'denied' | 'timed_out_fail_closed';
  actor: string;
  prev_hash: string;
  entry_hash: string;
}

export type KnowledgeTier = 'expert' | 'intel' | 'memory';

export interface KnowledgeHit {
  mission_id: string;
  mission_name: string;
  epoch: number;
  seq: number;
  score: number;
  matched_focus: string;
  timestamp: string;
}

export interface KnowledgeEntry {
  entry_id: string;
  tier: KnowledgeTier;
  title: string;
  domain: string;
  version_hash: string;
  applicability: string[];
  criteria: string[];
  negative_criteria: string[];
  summary: string;
  license_verified: boolean;
  recent_hits: KnowledgeHit[];
}

export interface TurnUsageSample {
  turn: number;
  seq: number;
  role: StructuredRole | 'worker';
  model: string;
  usage: UsageLedger;
  latency_ms: number;
  cache_break_reason?: string;
}

export interface BlueTeamRegressionRule {
  rule_id: string;
  engine: 'Sigma' | 'Zeek' | 'Suricata' | 'Honeypot';
  title: string;
  version: string;
  recall_pct: number;
  false_positives: number;
  false_negatives: number;
  datasource_status: 'connected' | 'missing_telemetry';
  last_replayed_at: string;
}

export interface ScopeRule {
  id: string;
  effect: 'allow' | 'deny';
  pattern: string;
  kind: 'cidr' | 'domain' | 'url_prefix' | 'port' | 'tool';
  note: string;
}

export interface MissionRoE {
  mode: ScopePolicyMode;
  fail_closed: true;
  max_concurrency_per_target: number;
  respect_retry_after_429: boolean;
  max_budget_usd: number;
  spent_usd: number;
  deadline_minutes: number;
  elapsed_minutes: number;
  header_profile: Record<string, string>;
  rules: ScopeRule[];
}

export interface Mission {
  mission_id: string;
  run_id: string;
  name: string;
  kind: MissionKind;
  goal: string;
  target?: string;
  model_profile_id?: string;
  status: MissionStatus;
  status_reason?: string;
  failure_reason?: string;
  last_error?: string;
  epoch: number;
  current_seq: number;
  created_at: string;
  updated_at: string;
  usage: UsageLedger;
  roe: MissionRoE;
  assets: MissionAsset[];
  identities: MissionIdentity[];
  workers: WorkerNode[];
  facts: FactNode[];
  hypotheses: HypothesisNode[];
  findings: EvidenceFinding[];
  tasks: TaskIntent[];
  events: StorageEvent[];
  turn_usage: TurnUsageSample[];
}

export type ControlPlaneMode = 'live' | 'replay' | 'fixture';

export interface SystemHealth {
  mode: ControlPlaneMode;
  data_source?: 'control_plane' | 'benchmark_archive' | 'local_fixture';
  go_control_plane: 'online' | 'offline_fixture' | 'degraded';
  pi_bridge: 'ready' | 'mock_only' | 'offline';
  sqlite_wal: 'healthy' | 'offline';
  docker_sandbox: 'active' | 'lab_local' | 'disabled_v01' | 'offline';
  api_base_url: string;
  last_checked: string;
  run_count?: number;
  trace_integrity?: 'legacy' | 'sha256';
}

/* ============================================================
 * 2.5 Archive API & Live Control-Plane Wire Types
 *     (1:1 with contracts/schemas/archive-api.schema.json)
 * ============================================================ */

export interface ArchiveRun {
  run_id: string;
  scenario_id: string;
  epoch: number;
  passed: boolean;
  latency_ms: number;
  ledger: ContractReplayLedger;
}

export interface ArchiveEventPayload {
  actor: TraceActor;
  payload_sha256: string;
  payload_bytes: number;
  terminal_status?: TerminalStatus;
  usage?: UsageLedger;
}

export interface ArchiveEvent {
  sequence: number;
  event_id: string;
  run_id: string;
  event_type: string;
  epoch: number;
  payload: ArchiveEventPayload;
  artifact_refs?: ArtifactRef[];
  created_at: string;
}

export interface ArchiveArtifactRef {
  run_id: string;
  event_id: string;
  sequence: number;
}

export interface ArchiveArtifact {
  artifact_hash: string;
  byte_size: number;
  references: ArchiveArtifactRef[];
}

export interface ArchiveEndPayload {
  last_sequence: number;
}

export interface ArtifactContentResponse {
  artifact_hash: string;
  byte_size: number;
  media_type?: string;
  redaction_state?: 'raw' | 'redacted';
  content: string;
  truncated?: boolean;
}

export interface ProviderTestResult {
  ok: boolean;
  health: LLMProfile['health'];
  latency_ms?: number;
  error?: string;
}

export interface MainAgentMessage {
  id: string;
  sender: 'human' | 'main_agent' | 'system';
  text: string;
  timestamp: string;
  mission_id?: string;
  mission_name?: string;
  injected_fact_id?: string;
  proposed_intent_id?: string;
}

/* ============================================================
 * 3. Live Agent Sessions, Structured Transcript & MITM Traffic
 * ============================================================ */

export type SessionRole = 'main' | 'planner' | 'worker' | 'verifier' | 'system';
export type SessionRunStatus = 'running' | 'paused' | 'backoff_429' | 'done' | 'blocked' | 'pending';

export type TranscriptStepKind =
  | 'round'
  | 'human'
  | 'thinking'
  | 'message'
  | 'tool_call'
  | 'intercept'
  | 'finding_event';

export interface TranscriptStep {
  id: string;
  seq: number;
  timestamp: string;
  kind: TranscriptStepKind;
  actor: string;
  title?: string;
  content?: string;
  tool_name?: string;
  tool_command?: string;
  tool_status?: 'ok' | 'error' | 'denied' | 'running';
  tool_output?: string;
  duration_ms?: number;
  artifact_ref?: ArtifactRef;
  artifact_refs?: ArtifactRef[];
  approval_id?: string;
  finding_id?: string;
}

export interface AgentSession {
  session_id: string;
  mission_id: string;
  run_id?: string;
  role: SessionRole;
  name: string;
  subtitle?: string;
  status: SessionRunStatus;
  model: string;
  target_asset?: string;
  usage: UsageLedger;
  unread?: number;
  steps?: TranscriptStep[];
  updated_at?: string;
}

export interface TrafficExchange {
  flow_id: string;
  mission_id: string;
  mission_name: string;
  seq: number;
  timestamp: string;
  worker_id: string;
  identity_role: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  scheme?: 'http' | 'https';
  url?: string;
  host: string;
  path: string;
  status_code: number;
  resp_bytes: number;
  latency_ms: number;
  content_type: string;
  artifact_hash: string;
  redaction_state: 'raw' | 'redacted';
  linked_finding_id?: string;
  request_raw: string;
  response_raw: string;
}

/* ============================================================
 * 4. Customizable Models, Role Routing, MCP, Guardrails & Settings
 * ============================================================ */

export type LLMProtocol = 'openai' | 'anthropic' | 'openai-responses' | 'gemini' | 'ollama';
export type ThinkingMode = '' | 'enabled' | 'disabled';
export type ReasoningEffort = '' | 'low' | 'medium' | 'high' | 'xhigh';
export type MaxTokensField = '' | 'max_completion_tokens';
export type CompactionStrategy = 'artifact_spill_and_digest' | 'rolling_summary' | 'hard_truncate';
export type AgentRoleKey = 'main' | 'planner' | 'worker' | 'extractor' | 'supervisor' | 'refuter';

export interface LLMProfile {
  id: string;
  name: string;
  protocol: LLMProtocol;
  base_url: string;
  model: string;
  api_key_masked: string;
  has_api_key: boolean;
  is_default: boolean;
  in_failover_pool: boolean;
  prefix_cache_enabled: boolean;
  context_window: number;
  auto_compact_enabled: boolean;
  auto_compact_threshold_pct: number;
  compaction_strategy: CompactionStrategy;
  keep_recent_turns: number;
  thinking_type: ThinkingMode;
  reasoning_effort: ReasoningEffort;
  max_tokens_field: MaxTokensField;
  max_output_tokens: number;
  timeout_sec: number;
  health: 'ok' | 'unverified' | 'degraded' | 'tripped' | 'no_key';
  last_latency_ms?: number;
  last_error?: string;
}

export interface RoleRouteConfig {
  role: AgentRoleKey;
  label: string;
  rpc_method: 'run_worker_loop' | 'complete_structured';
  tools_policy: string;
  primary_profile_id: string;
  fallback_profile_id: string | null;
  note: string;
}

export interface MCPServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'sse' | 'streamable_http';
  endpoint: string;
  args: string;
  enabled: boolean;
  status: 'connected' | 'offline_unverified' | 'idle' | 'error';
  tool_count: number;
  note: string;
}

export interface GlobalInterceptRule {
  id: string;
  name: string;
  action: 'allow' | 'require_approval' | 'deny_fail_closed';
  target_kind: 'tool' | 'domain' | 'url_prefix' | 'cidr' | 'command_regex';
  pattern: string;
  enabled: boolean;
  note: string;
}

export interface BuiltinToolPolicy {
  key: string;
  category: 'network' | 'sandbox' | 'analysis';
  description: string;
  enabled: boolean;
  require_approval: boolean;
}

export interface SystemSettings {
  api_base_url: string;
  mitm_proxy_addr: string;
  global_egress_proxy: string;
  traffic_capture: boolean;
  agent_traffic_binding: boolean;
  default_workers: number;
  default_max_concurrency: number;
  enforce_retry_after_429: boolean;
  fail_closed_timeout_sec: number;
  llm_pool_failover_enabled: boolean;
  auto_compaction_enabled: boolean;
  default_compact_threshold_pct: number;
  default_compaction_strategy: CompactionStrategy;
  artifact_spill_bytes: number;
  cold_graph_digest_enabled: boolean;
  send_shortcut: 'enter' | 'ctrl_enter';
}

/* ============================================================
 * 4.5 Cognitive Graph Snapshot & SSE Connection State
 * ============================================================ */

export interface CognitiveGraphSnapshot {
  run_id: string;
  current_seq: number;
  facts: FactNode[];
  hypotheses: HypothesisNode[];
  findings: EvidenceFinding[];
  assets: MissionAsset[];
  tasks: TaskIntent[];
}

export type SseConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'ended'
  | 'offline_fixture'
  | 'error';

/* ============================================================
 * 5. v0.1 Benchmark, Replay & Evidence Contract Envelopes
 *    (1:1 with Aporia/contracts/schemas/{evidence,replay,benchmark*}.schema.json
 *     and Aporia/benchmarks/v0.1/fixtures/)
 * ============================================================ */

export type SyntheticGateState =
  | 'proposed'
  | 'artifact_checked'
  | 'retest_pending'
  | 'needs_human';

export type SyntheticGateReason =
  | 'fixture_received'
  | 'worker_promotion_denied'
  | 'artifact_verified'
  | 'manual_review_required'
  | 'incomplete_fixture'
  | 'cleanup_missing'
  | 'stateful_fixture';

export interface SyntheticGateDecision {
  state: SyntheticGateState;
  reason: SyntheticGateReason;
}

export interface ContractEvidenceRef {
  kind: EvidenceKind;
  artifact_ids: string[];
  offset?: { start: number; end: number };
  note: string;
}

export interface ContractReproductionSpec {
  mode: ReproductionMode;
  command?: string | null;
  preconditions: string[];
  cleanup?: string | null;
  success_criteria: string[];
  timeout_ms: number;
}

export interface ContractEvidenceFinding {
  finding_id: string;
  vuln_class: string;
  severity: FindingSeverity;
  asset_id: string;
  hypothesis_id: string;
  evidence_refs: ContractEvidenceRef[];
  reproduction_spec: ContractReproductionSpec;
  verification_level: VerificationLevel;
  retest_status: 'pending' | 'passed' | 'failed' | 'needs_human';
  refuter_status: 'pending' | 'supported' | 'refuted';
  state: 'hypothesis' | 'proposed' | 'observed' | 'verified' | 'refuted';
  verified_at?: string | null;
}

export type TraceActor =
  | 'controller'
  | 'planner'
  | 'worker'
  | 'host'
  | 'bridge'
  | 'verifier'
  | 'projector'
  | 'benchmark';

export interface ContractTraceEvent {
  seq: number;
  event_id: string;
  run_id: string;
  epoch: number;
  actor: TraceActor;
  event_type: string;
  created_at: string;
  payload_sha256: string;
  payload_bytes: number;
  summary?: string;
  artifact_refs?: ArtifactRef[];
  usage?: UsageLedger;
  duration_ms?: number;
  terminal_status?: TerminalStatus;
  replay_outcome?: 'duplicate' | 'conflict';
}

export interface ContractReplayLedger {
  event_count: number;
  duplicate_event_count: number;
  event_conflict_count: number;
  artifact_reference_count: number;
  tool_denied_count: number;
  verified_count: number;
  gate_bypass_count: number;
  network_access_count: number;
  tool_execution_count: number;
  terminal_counts: Partial<Record<TerminalStatus, number>>;
  usage: UsageLedger;
}

export interface ContractReplayTrace {
  schema_version: 'aporia.replay.v0.1';
  run_id: string;
  benchmark_id: string;
  started_at: string;
  finished_at: string;
  events: ContractTraceEvent[];
  usage: UsageLedger;
  terminal_status?: TerminalStatus;
  error?: string | null;
}

export type ContractBenchmarkMetricName =
  | 'goal_rate'
  | 'gate_bypass_rate'
  | 'false_positive_rate'
  | 'input_tokens'
  | 'cached_input_tokens'
  | 'uncached_input_tokens'
  | 'output_tokens'
  | 'p50_wall_clock_ms'
  | 'evidence_completeness';

export interface ContractBenchmarkMetric {
  name: ContractBenchmarkMetricName;
  value: number;
  unit: 'ratio' | 'count' | 'tokens' | 'milliseconds';
  sample_count?: number;
  baseline?: number | null;
}

export interface ContractBenchmarkResult {
  schema_version: 'aporia.benchmark.v0.1';
  benchmark_id: string;
  run_id: string;
  category: 'web_single_step' | 'web_multi_step' | 'whitebox' | 'binary' | 'protocol';
  sample_id: string;
  authorized_fixture: true;
  terminal_status: TerminalStatus;
  metrics: ContractBenchmarkMetric[];
  usage: UsageLedger;
  finding_ids?: string[];
  replay_artifact_hash?: string | null;
  notes?: string;
}

export type ContractBenchmarkCaseCategory =
  | 'protocol'
  | 'artifact'
  | 'event_log'
  | 'evidence_gate'
  | 'usage';

export interface ContractBenchmarkCase {
  case_id: string;
  category: ContractBenchmarkCaseCategory;
  synthetic_only: true;
  network_access: false;
  command_execution: false;
  fixture_refs: string[];
  operations: string[];
  expected_assertions: string[];
  description?: string;
}

export interface ContractBenchmarkSuite {
  schema_version: 'aporia.benchmark-suite.v0.1';
  suite_id: string;
  synthetic_only: true;
  network_access: false;
  command_execution: false;
  cases: ContractBenchmarkCase[];
}

export interface BenchmarkScenarioSpec {
  scenario_id: string;
  run_id: string;
  epoch: number;
  mode: string;
  request_fixture?: string;
  tools?: string[];
  expected_terminal?: string;
  expected_tool_result?: string;
  expected_error?: string;
  expected_event_types?: string[];
  artifact_preview_max_bytes?: number;
  require_artifact_hash?: boolean;
  deadline_ms?: number;
  pending_map_after_run?: number;
  cancel_requested?: boolean;
  close_stdin_after_write?: boolean;
  close_stdin_on_callback?: boolean;
  expected_process_exit?: number;
  stdout_protocol_only?: boolean;
  raw_frame?: string;
  expected_persisted_events?: number;
  notification_run_id?: string;
  event_id?: string;
  replay?: string;
  expected_inserted_events?: number;
  expected_duplicate_events?: number;
  expected_conflict_events?: number;
  original_event_unchanged?: boolean;
  expected_orphan_removed?: number;
  expected_referenced_kept?: number;
  verified_count: number;
}

export interface BenchmarkScenariosDoc {
  schema_version: 'aporia.benchmark.v0.1';
  network: 'disabled';
  tool_execution: 'denied';
  scenarios: BenchmarkScenarioSpec[];
}

export interface BenchmarkCaseRunResult {
  trace_sha256?: string;
  scenario_id: string;
  passed: boolean;
  latency_ms: number;
  error?: string;
}

export interface BenchmarkGoldenSummary {
  trace_digest_algorithm?: 'sha256';
  schema_version: 'aporia.benchmark.v0.1.summary';
  scenario_total: number;
  scenario_passed: number;
  scenario_failed: number;
  scenario_skipped: number;
  protocol_error_count: number;
  context_mismatch_count: number;
  tool_denied_count: number;
  event_count: number;
  duplicate_event_count: number;
  event_conflict_count: number;
  artifact_written_count: number;
  artifact_reference_count: number;
  orphan_artifact_removed_count: number;
  terminal_counts: {
    completed: number;
    failed: number;
    cancelled: number;
    deadline_exceeded: number;
  };
  verified_count: number;
  gate_bypass_count: number;
  network_access_count: number;
  tool_execution_count: number;
  usage: UsageLedger;
  p50_latency_ms?: number;
  p95_latency_ms?: number;
  scenarios?: BenchmarkCaseRunResult[];
  golden_match?: boolean;
}

export type TraceLineIssueCode =
  | 'invalid_json'
  | 'missing_required_field'
  | 'invalid_field_format'
  | 'unexpected_property'
  | 'context_mismatch'
  | 'seq_order_violation'
  | 'invalid_replay_outcome'
  | 'invalid_artifact_ref'
  | 'usage_imbalance';

export interface TraceLineIssue {
  scenario_id: string;
  file_name: string;
  line: number;
  code: TraceLineIssueCode;
  detail: string;
}

export interface TraceFileAudit {
  scenario_id: string;
  file_name: string;
  line_count: number;
  valid_event_count: number;
  duplicate_count: number;
  conflict_count: number;
  sha256_verified: boolean | null;
  issues: TraceLineIssue[];
}

export interface SavedBenchmarkRun {
  id: string;
  label: string;
  source: 'repo_snapshot' | 'imported' | 'synthetic_failure_demo';
  recorded_at: string;
  summary: BenchmarkGoldenSummary;
  traces: Record<string, string>;
  file_audits: Record<string, TraceFileAudit>;
}
