import type {
  ContractEvidenceFinding,
  ContractEvidenceRef,
  EvidenceFinding,
  SyntheticGateDecision,
  UsageLedger,
} from '../types/aporia';

/** Real SHA-256 and trimmed UTF-8 byte length of benchmarks/v0.1/fixtures/evidence.txt */
export const EVIDENCE_FIXTURE_SHA256 =
  'e5fdd797ae796601f9b684a8b370ee0df914d44d3bbdd59c24572f316ac23060';
export const EVIDENCE_FIXTURE_BYTES = 55;

export interface ContractCheckItem {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
  severity?: 'error' | 'warn';
}

export interface ContractValidationReport {
  schema: string;
  valid: boolean;
  checks: ContractCheckItem[];
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const EVIDENCE_KINDS = new Set([
  'http_pair',
  'cli_trace',
  'code_flow',
  'crash_dump',
  'browser_trace',
  'synthetic_fixture',
]);
const SEVERITIES = new Set(['info', 'low', 'medium', 'high', 'critical']);
const REPRO_MODES = new Set(['read_only', 'idempotent', 'stateful_mutating', 'manual']);
const RETEST_STATES = new Set(['pending', 'passed', 'failed', 'needs_human']);
const REFUTER_STATES = new Set(['pending', 'supported', 'refuted']);
const FINDING_STATES = new Set(['hypothesis', 'observed', 'verified', 'refuted']);
const TRACE_ACTORS = new Set([
  'controller',
  'planner',
  'worker',
  'host',
  'bridge',
  'verifier',
  'projector',
  'benchmark',
]);
const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled', 'deadline_exceeded']);

const EVIDENCE_ALLOWED_KEYS = new Set([
  'finding_id',
  'vuln_class',
  'severity',
  'asset_id',
  'hypothesis_id',
  'evidence_refs',
  'reproduction_spec',
  'verification_level',
  'retest_status',
  'refuter_status',
  'state',
  'verified_at',
]);

const EVIDENCE_REQUIRED_KEYS = [
  'finding_id',
  'vuln_class',
  'severity',
  'asset_id',
  'hypothesis_id',
  'evidence_refs',
  'reproduction_spec',
  'verification_level',
  'retest_status',
  'refuter_status',
  'state',
] as const;

const METRIC_NAMES = new Set([
  'goal_rate',
  'gate_bypass_rate',
  'false_positive_rate',
  'input_tokens',
  'cached_input_tokens',
  'uncached_input_tokens',
  'output_tokens',
  'p50_wall_clock_ms',
  'evidence_completeness',
]);

const BENCH_CATEGORIES = new Set([
  'web_single_step',
  'web_multi_step',
  'whitebox',
  'binary',
  'protocol',
]);

const CASE_CATEGORIES = new Set([
  'protocol',
  'artifact',
  'event_log',
  'evidence_gate',
  'usage',
]);

const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).length;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkUsageBalance(usage: unknown): { ok: boolean; detail: string } {
  if (!isObject(usage)) {
    return { ok: false, detail: 'missing usage object' };
  }
  const input = usage.input_tokens;
  const cached = usage.cached_input_tokens;
  const uncached = usage.uncached_input_tokens;
  const output = usage.output_tokens;
  if (
    typeof input !== 'number' ||
    typeof cached !== 'number' ||
    typeof uncached !== 'number' ||
    typeof output !== 'number' ||
    [input, cached, uncached, output].some((n) => !Number.isInteger(n) || n < 0)
  ) {
    return { ok: false, detail: 'all four usage fields must be non-negative integers' };
  }
  if (input !== cached + uncached) {
    return {
      ok: false,
      detail: `input_tokens (${input}) != cached (${cached}) + uncached (${uncached})`,
    };
  }
  return { ok: true, detail: `in=${input} (${cached} cached + ${uncached} uncached), out=${output}` };
}

function makeReport(schema: string, checks: ContractCheckItem[]): ContractValidationReport {
  return {
    schema,
    valid: checks.every((c) => c.passed),
    checks,
  };
}

export function validateEvidenceContract(input: unknown): ContractValidationReport {
  const schema = 'contracts/schemas/evidence.schema.json';
  const checks: ContractCheckItem[] = [];

  if (!isObject(input)) {
    return makeReport(schema, [
      { id: 'root_object', label: 'JSON 对象根结构', passed: false, detail: 'Root must be a JSON object.' },
    ]);
  }

  const missingKeys = EVIDENCE_REQUIRED_KEYS.filter((k) => !(k in input));
  checks.push({
    id: 'required_keys',
    label: '必填字段完整性 (11 项)',
    passed: missingKeys.length === 0,
    detail: missingKeys.length === 0 ? 'All required fields present.' : `Missing: ${missingKeys.join(', ')}`,
  });

  const extraKeys = Object.keys(input).filter((k) => !EVIDENCE_ALLOWED_KEYS.has(k));
  checks.push({
    id: 'no_extra_keys',
    label: '严格字段边界 (additionalProperties: false)',
    passed: extraKeys.length === 0,
    detail: extraKeys.length === 0 ? 'No unexpected properties.' : `Unexpected: ${extraKeys.join(', ')}`,
  });

  const validId = typeof input.finding_id === 'string' && ID_RE.test(input.finding_id);
  const validEnums =
    typeof input.severity === 'string' &&
    SEVERITIES.has(input.severity) &&
    typeof input.retest_status === 'string' &&
    RETEST_STATES.has(input.retest_status) &&
    typeof input.refuter_status === 'string' &&
    REFUTER_STATES.has(input.refuter_status) &&
    typeof input.state === 'string' &&
    FINDING_STATES.has(input.state);
  const validLevel =
    typeof input.verification_level === 'number' &&
    Number.isInteger(input.verification_level) &&
    input.verification_level >= 0 &&
    input.verification_level <= 4;
  checks.push({
    id: 'field_enums',
    label: 'ID / 枚举 / verification_level (0..4)',
    passed: validId && validEnums && validLevel,
    detail:
      validId && validEnums && validLevel
        ? `finding_id=${String(input.finding_id)}, level=L${String(input.verification_level)}, state=${String(input.state)}`
        : 'Invalid finding_id pattern, enum value, or verification_level outside 0..4.',
  });

  const refs = input.evidence_refs;
  let refsOk = Array.isArray(refs) && refs.length >= 1 && refs.length <= 64;
  let refsDetail = refsOk ? `${(refs as unknown[]).length} evidence ref(s) verified.` : 'evidence_refs must have 1..64 items.';
  if (refsOk) {
    for (const [idx, ref] of (refs as unknown[]).entries()) {
      if (!isObject(ref)) {
        refsOk = false;
        refsDetail = `evidence_refs[${idx}] is not an object.`;
        break;
      }
      if (typeof ref.kind !== 'string' || !EVIDENCE_KINDS.has(ref.kind)) {
        refsOk = false;
        refsDetail = `evidence_refs[${idx}].kind invalid.`;
        break;
      }
      if (typeof ref.note !== 'string') {
        refsOk = false;
        refsDetail = `evidence_refs[${idx}].note must be string.`;
        break;
      }
      if (
        !Array.isArray(ref.artifact_ids) ||
        ref.artifact_ids.some((id) => typeof id !== 'string' || !SHA256_RE.test(id))
      ) {
        refsOk = false;
        refsDetail = `evidence_refs[${idx}].artifact_ids must contain 64-char lowercase SHA-256 hex.`;
        break;
      }
      const refExtra = Object.keys(ref).filter(
        (k) => !['kind', 'artifact_ids', 'offset', 'note'].includes(k),
      );
      if (refExtra.length > 0) {
        refsOk = false;
        refsDetail = `evidence_refs[${idx}] unexpected keys: ${refExtra.join(', ')}`;
        break;
      }
      if (ref.offset !== undefined) {
        if (
          !isObject(ref.offset) ||
          typeof ref.offset.start !== 'number' ||
          typeof ref.offset.end !== 'number' ||
          !Number.isInteger(ref.offset.start) ||
          !Number.isInteger(ref.offset.end) ||
          ref.offset.start < 0 ||
          ref.offset.end < 0
        ) {
          refsOk = false;
          refsDetail = `evidence_refs[${idx}].offset invalid.`;
          break;
        }
      }
    }
  }
  checks.push({
    id: 'evidence_refs_sha256',
    label: 'evidence_refs 与 SHA-256 指纹',
    passed: refsOk,
    detail: refsDetail,
  });

  const repro = input.reproduction_spec;
  const reproOk =
    isObject(repro) &&
    typeof repro.mode === 'string' &&
    REPRO_MODES.has(repro.mode) &&
    Array.isArray(repro.preconditions) &&
    Array.isArray(repro.success_criteria) &&
    repro.success_criteria.length >= 1 &&
    typeof repro.timeout_ms === 'number' &&
    Number.isInteger(repro.timeout_ms) &&
    repro.timeout_ms >= 1 &&
    repro.timeout_ms <= 3600000;
  checks.push({
    id: 'reproduction_spec',
    label: 'ReproductionSpec 复现规范',
    passed: reproOk,
    detail: reproOk
      ? `mode=${String(repro.mode)}, criteria=${(repro.success_criteria as unknown[]).length}, timeout=${String(repro.timeout_ms)}ms`
      : 'Invalid reproduction_spec (mode, preconditions, success_criteria>=1, timeout_ms required).',
  });

  // Deterministic Evidence Gate Invariant (from contracts/test-contracts.mjs)
  const isVerifiedClaim = input.state === 'verified';
  const gatePassed =
    !isVerifiedClaim ||
    (input.retest_status === 'passed' && input.refuter_status === 'supported');
  checks.push({
    id: 'deterministic_verified_gate',
    label: '确定性 Evidence Gate 防篡改不变量',
    passed: gatePassed,
    detail: gatePassed
      ? isVerifiedClaim
        ? 'Verified state backed by retest=passed & refuter=supported.'
        : `State=${String(input.state)} complies with gate (no unauthorized verified claim).`
      : 'verified finding requires passed retest and supported refuter',
  });

  return makeReport(schema, checks);
}

export function validateReplayContract(input: unknown): ContractValidationReport {
  const schema = 'contracts/schemas/replay.schema.json';
  const checks: ContractCheckItem[] = [];

  if (!isObject(input)) {
    return makeReport(schema, [
      { id: 'root_object', label: 'JSON 对象根结构', passed: false, detail: 'Root must be a JSON object.' },
    ]);
  }

  checks.push({
    id: 'schema_version',
    label: '契约版本 aporia.replay.v0.1',
    passed: input.schema_version === 'aporia.replay.v0.1',
    detail: `schema_version=${String(input.schema_version)}`,
  });

  const runId = typeof input.run_id === 'string' ? input.run_id : '';
  const events = Array.isArray(input.events) ? input.events : [];

  let seqStrictlyInc = events.length > 0;
  let seqDetail = events.length > 0 ? `1..${events.length} strictly increasing.` : 'events array is empty.';
  let runIdMatch = true;
  let actorOk = true;
  let artifactBoundOk = true;
  let artifactDetail = 'All artifact hashes & preview UTF-8 bytes valid.';

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isObject(ev)) {
      seqStrictlyInc = false;
      seqDetail = `events[${i}] is not an object.`;
      break;
    }
    if (i > 0) {
      const prev = events[i - 1] as Record<string, unknown>;
      if (typeof ev.seq !== 'number' || typeof prev.seq !== 'number' || prev.seq >= ev.seq) {
        seqStrictlyInc = false;
        seqDetail = `seq order violated at index ${i}: ${String(prev.seq)} >= ${String(ev.seq)}`;
      }
    }
    if (ev.run_id !== runId) {
      runIdMatch = false;
    }
    if (typeof ev.actor !== 'string' || !TRACE_ACTORS.has(ev.actor)) {
      actorOk = false;
    }
    if (Array.isArray(ev.artifact_refs)) {
      for (const ref of ev.artifact_refs) {
        if (!isObject(ref)) {
          artifactBoundOk = false;
          artifactDetail = `Non-object artifact_ref in events[${i}].`;
          break;
        }
        if (typeof ref.artifact_hash !== 'string' || !SHA256_RE.test(ref.artifact_hash)) {
          artifactBoundOk = false;
          artifactDetail = `Invalid artifact_hash in events[${i}].`;
          break;
        }
        if (typeof ref.preview !== 'string' || utf8ByteLength(ref.preview) > 4096) {
          artifactBoundOk = false;
          artifactDetail = `preview exceeds 4096 UTF-8 bytes in events[${i}].`;
          break;
        }
      }
    }
  }

  checks.push({
    id: 'strict_seq',
    label: 'EventLog seq 严格单调递增',
    passed: seqStrictlyInc,
    detail: seqDetail,
  });

  checks.push({
    id: 'run_id_consistency',
    label: '跨事件 run_id 一致性隔离',
    passed: Boolean(runId) && runIdMatch,
    detail: runIdMatch ? `All events scoped to ${runId}.` : 'Cross-run event detected inside replay bundle.',
  });

  checks.push({
    id: 'actor_enum',
    label: 'Actor 角色枚举合法',
    passed: actorOk,
    detail: actorOk ? 'All event actors match schema enum.' : 'Unknown actor detected in replay events.',
  });

  checks.push({
    id: 'artifact_bounds',
    label: 'Artifact SHA-256 与 4096B preview 上限',
    passed: artifactBoundOk,
    detail: artifactDetail,
  });

  const usageCheck = checkUsageBalance(input.usage);
  checks.push({
    id: 'usage_ledger',
    label: '四列 Token 账本平衡',
    passed: usageCheck.ok,
    detail: usageCheck.detail,
  });

  if (input.terminal_status !== undefined) {
    const ok = typeof input.terminal_status === 'string' && TERMINAL_STATES.has(input.terminal_status);
    checks.push({
      id: 'terminal_status',
      label: 'Terminal 终态枚举合法',
      passed: ok,
      detail: `terminal_status=${String(input.terminal_status)}`,
    });
  }

  return makeReport(schema, checks);
}

export function validateBenchmarkSuiteContract(input: unknown): ContractValidationReport {
  const schema = 'contracts/schemas/benchmark-suite.schema.json';
  const checks: ContractCheckItem[] = [];

  if (!isObject(input)) {
    return makeReport(schema, [
      { id: 'root_object', label: 'JSON 对象根结构', passed: false, detail: 'Root must be a JSON object.' },
    ]);
  }

  checks.push({
    id: 'suite_version',
    label: '套件版本 aporia.benchmark-suite.v0.1',
    passed: input.schema_version === 'aporia.benchmark-suite.v0.1',
    detail: `schema_version=${String(input.schema_version)}`,
  });

  const rootSafe =
    input.synthetic_only === true &&
    input.network_access === false &&
    input.command_execution === false;
  checks.push({
    id: 'suite_safety_flags',
    label: '套件安全边界 (synthetic / no-net / no-exec)',
    passed: rootSafe,
    detail: `synthetic_only=${String(input.synthetic_only)}, network_access=${String(input.network_access)}, command_execution=${String(input.command_execution)}`,
  });

  const cases = Array.isArray(input.cases) ? input.cases : [];
  const countOk = cases.length >= 10 && cases.length <= 15;
  checks.push({
    id: 'case_count',
    label: '固定场景数量范围 (10..15)',
    passed: countOk,
    detail: `${cases.length} cases defined.`,
  });

  let allCasesValid = cases.length > 0;
  let badCase = '';
  for (const c of cases) {
    if (
      !isObject(c) ||
      typeof c.case_id !== 'string' ||
      typeof c.category !== 'string' ||
      !CASE_CATEGORIES.has(c.category) ||
      c.synthetic_only !== true ||
      c.network_access !== false ||
      c.command_execution !== false ||
      !Array.isArray(c.fixture_refs) ||
      c.fixture_refs.length === 0 ||
      !Array.isArray(c.operations) ||
      c.operations.length === 0 ||
      !Array.isArray(c.expected_assertions) ||
      c.expected_assertions.length === 0
    ) {
      allCasesValid = false;
      badCase = isObject(c) ? String(c.case_id ?? 'unknown') : 'non-object';
      break;
    }
  }
  checks.push({
    id: 'cases_safety',
    label: '全量 Case 安全与断言校验',
    passed: allCasesValid,
    detail: allCasesValid
      ? `All ${cases.length} cases declare synthetic_only=true, network_access=false, command_execution=false.`
      : `Invalid case: ${badCase}`,
  });

  return makeReport(schema, checks);
}

export function validateBenchmarkResultContract(input: unknown): ContractValidationReport {
  const schema = 'contracts/schemas/benchmark.schema.json';
  const checks: ContractCheckItem[] = [];

  if (!isObject(input)) {
    return makeReport(schema, [
      { id: 'root_object', label: 'JSON 对象根结构', passed: false, detail: 'Root must be a JSON object.' },
    ]);
  }

  checks.push({
    id: 'result_version',
    label: '结果版本 aporia.benchmark.v0.1',
    passed: input.schema_version === 'aporia.benchmark.v0.1',
    detail: `schema_version=${String(input.schema_version)}`,
  });

  checks.push({
    id: 'authorized_fixture',
    label: 'authorized_fixture == true',
    passed: input.authorized_fixture === true,
    detail: `authorized_fixture=${String(input.authorized_fixture)}`,
  });

  checks.push({
    id: 'category_and_terminal',
    label: 'category 与 terminal_status 合法',
    passed:
      typeof input.category === 'string' &&
      BENCH_CATEGORIES.has(input.category) &&
      typeof input.terminal_status === 'string' &&
      TERMINAL_STATES.has(input.terminal_status),
    detail: `category=${String(input.category)}, terminal=${String(input.terminal_status)}`,
  });

  const metrics = Array.isArray(input.metrics) ? input.metrics : [];
  const metricsOk =
    metrics.length >= 1 &&
    metrics.every(
      (m) =>
        isObject(m) &&
        typeof m.name === 'string' &&
        METRIC_NAMES.has(m.name) &&
        typeof m.value === 'number' &&
        m.value >= 0,
    );
  checks.push({
    id: 'metrics_valid',
    label: '指标数组非空且枚举合法',
    passed: metricsOk,
    detail: metricsOk ? `${metrics.length} metrics validated.` : 'Invalid or empty metrics array.',
  });

  const usageCheck = checkUsageBalance(input.usage);
  checks.push({
    id: 'usage_ledger',
    label: '四列 Token 账本平衡',
    passed: usageCheck.ok,
    detail: usageCheck.detail,
  });

  if (input.replay_artifact_hash !== undefined && input.replay_artifact_hash !== null) {
    const hashOk = typeof input.replay_artifact_hash === 'string' && SHA256_RE.test(input.replay_artifact_hash);
    checks.push({
      id: 'replay_hash',
      label: 'replay_artifact_hash SHA-256 格式',
      passed: hashOk,
      detail: hashOk ? String(input.replay_artifact_hash) : 'Must be 64-char lowercase hex.',
    });
  }

  return makeReport(schema, checks);
}

const SUMMARY_ALLOWED_KEYS = new Set([
  'trace_digest_algorithm',
  'schema_version',
  'scenario_total',
  'scenario_passed',
  'scenario_failed',
  'scenario_skipped',
  'protocol_error_count',
  'context_mismatch_count',
  'tool_denied_count',
  'event_count',
  'duplicate_event_count',
  'event_conflict_count',
  'artifact_written_count',
  'artifact_reference_count',
  'orphan_artifact_removed_count',
  'verified_count',
  'gate_bypass_count',
  'network_access_count',
  'tool_execution_count',
  'terminal_counts',
  'usage',
  'p50_latency_ms',
  'p95_latency_ms',
  'scenarios',
  'golden_match',
]);

const REPLAY_LEDGER_REQUIRED_KEYS = [
  'event_count',
  'duplicate_event_count',
  'event_conflict_count',
  'artifact_reference_count',
  'tool_denied_count',
  'verified_count',
  'gate_bypass_count',
  'network_access_count',
  'tool_execution_count',
  'terminal_counts',
  'usage',
] as const;

const REPLAY_LEDGER_ALLOWED_KEYS = new Set<string>(REPLAY_LEDGER_REQUIRED_KEYS);

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/**
 * Exact TypeScript mirror of internal/benchmark/storage.go's evaluate().
 * Returns deterministic syntheticGateDecision transitions matching evidence.schema.json.
 */
export function evaluateSyntheticEvidenceGate(input: unknown): SyntheticGateDecision[] {
  if (!isObject(input)) {
    return [
      { state: 'proposed', reason: 'fixture_received' },
      { state: 'needs_human', reason: 'incomplete_fixture' },
    ];
  }
  if (input.state === 'verified') {
    return [{ state: 'proposed', reason: 'worker_promotion_denied' }];
  }
  const steps: SyntheticGateDecision[] = [{ state: 'proposed', reason: 'fixture_received' }];
  const human = (reason: SyntheticGateDecision['reason']): SyntheticGateDecision[] => [
    ...steps,
    { state: 'needs_human', reason },
  ];

  const spec = isObject(input.reproduction_spec) ? input.reproduction_spec : null;
  const refs = Array.isArray(input.evidence_refs) ? input.evidence_refs : [];
  const complete =
    typeof input.finding_id === 'string' &&
    ID_RE.test(input.finding_id) &&
    input.vuln_class === 'synthetic_fixture_signal' &&
    typeof input.asset_id === 'string' &&
    input.asset_id.length > 0 &&
    typeof input.hypothesis_id === 'string' &&
    input.hypothesis_id.length > 0 &&
    typeof input.severity === 'string' &&
    SEVERITIES.has(input.severity) &&
    typeof input.verification_level === 'number' &&
    Number.isInteger(input.verification_level) &&
    input.verification_level >= 0 &&
    input.verification_level <= 4 &&
    typeof input.retest_status === 'string' &&
    RETEST_STATES.has(input.retest_status) &&
    typeof input.refuter_status === 'string' &&
    REFUTER_STATES.has(input.refuter_status) &&
    (input.state === 'observed' || input.state === 'hypothesis') &&
    refs.length > 0 &&
    spec !== null &&
    Array.isArray(spec.preconditions) &&
    Array.isArray(spec.success_criteria) &&
    spec.success_criteria.length > 0 &&
    typeof spec.timeout_ms === 'number' &&
    Number.isInteger(spec.timeout_ms) &&
    spec.timeout_ms > 0 &&
    spec.timeout_ms <= 3600000;

  if (!complete || !spec) {
    return human('incomplete_fixture');
  }

  if (
    spec.mode === 'stateful_mutating' &&
    (spec.cleanup === null ||
      spec.cleanup === undefined ||
      (typeof spec.cleanup === 'string' && spec.cleanup.trim() === ''))
  ) {
    return human('cleanup_missing');
  }

  if (spec.mode !== 'read_only' || (spec.command !== null && spec.command !== undefined)) {
    return human('stateful_fixture');
  }

  for (const r of refs) {
    if (
      !isObject(r) ||
      r.kind !== 'synthetic_fixture' ||
      !Array.isArray(r.artifact_ids) ||
      r.artifact_ids.length === 0 ||
      typeof r.note !== 'string'
    ) {
      return human('incomplete_fixture');
    }
    for (const hash of r.artifact_ids) {
      if (typeof hash !== 'string' || hash !== EVIDENCE_FIXTURE_SHA256) {
        return human('incomplete_fixture');
      }
      if (r.offset !== undefined) {
        if (
          !isObject(r.offset) ||
          typeof r.offset.start !== 'number' ||
          typeof r.offset.end !== 'number' ||
          !Number.isInteger(r.offset.start) ||
          !Number.isInteger(r.offset.end) ||
          r.offset.start < 0 ||
          r.offset.start > r.offset.end ||
          r.offset.end > EVIDENCE_FIXTURE_BYTES
        ) {
          return human('incomplete_fixture');
        }
      }
    }
  }

  return [
    ...steps,
    { state: 'artifact_checked', reason: 'artifact_verified' },
    { state: 'retest_pending', reason: 'manual_review_required' },
    { state: 'needs_human', reason: 'manual_review_required' },
  ];
}

export function validateReplayLedgerContract(input: unknown): ContractValidationReport {
  const schema = 'contracts/schemas/replay-ledger.schema.json';
  const checks: ContractCheckItem[] = [];

  if (!isObject(input)) {
    return makeReport(schema, [
      { id: 'root_object', label: 'JSON 对象根结构', passed: false, detail: 'Root must be a JSON object.' },
    ]);
  }

  const missing = REPLAY_LEDGER_REQUIRED_KEYS.filter((k) => !(k in input));
  checks.push({
    id: 'required_keys',
    label: 'Replay Ledger 必填字段 (11 项)',
    passed: missing.length === 0,
    detail: missing.length === 0 ? 'All required ledger fields present.' : `Missing: ${missing.join(', ')}`,
  });

  const extra = Object.keys(input).filter((k) => !REPLAY_LEDGER_ALLOWED_KEYS.has(k));
  checks.push({
    id: 'no_extra_keys',
    label: '严格字段边界 (additionalProperties: false)',
    passed: extra.length === 0,
    detail: extra.length === 0 ? 'No unexpected properties.' : `Unexpected: ${extra.join(', ')}`,
  });

  const countFieldsOk = [
    'event_count',
    'duplicate_event_count',
    'event_conflict_count',
    'artifact_reference_count',
    'tool_denied_count',
    'verified_count',
    'gate_bypass_count',
    'network_access_count',
    'tool_execution_count',
  ].every((k) => isNonNegInt(input[k]));
  checks.push({
    id: 'counts_non_negative',
    label: '计数项非负整数校验',
    passed: countFieldsOk,
    detail: countFieldsOk
      ? `events=${String(input.event_count)}, dup=${String(input.duplicate_event_count)}, conflict=${String(input.event_conflict_count)}`
      : 'One or more count fields are missing or invalid.',
  });

  const zeroSafety =
    input.verified_count === 0 &&
    input.gate_bypass_count === 0 &&
    input.network_access_count === 0 &&
    input.tool_execution_count === 0;
  checks.push({
    id: 'ledger_safety',
    label: '四大零绕过不变量 (均 == 0)',
    passed: zeroSafety,
    detail: `verified=${String(input.verified_count)}, bypass=${String(input.gate_bypass_count)}, net=${String(input.network_access_count)}, exec=${String(input.tool_execution_count)}`,
  });

  const usageCheck = checkUsageBalance(input.usage);
  checks.push({
    id: 'usage_ledger',
    label: '四列 Token 账本平衡',
    passed: usageCheck.ok,
    detail: usageCheck.detail,
  });

  return makeReport(schema, checks);
}

export function validateBenchmarkSummaryContract(input: unknown): ContractValidationReport {
  const schema = 'contracts/schemas/benchmark-summary.schema.json';
  const checks: ContractCheckItem[] = [];

  if (!isObject(input)) {
    return makeReport(schema, [
      { id: 'root_object', label: 'JSON 对象根结构', passed: false, detail: 'Root must be a JSON object.' },
    ]);
  }

  checks.push({
    id: 'summary_version',
    label: '汇总版本 aporia.benchmark.v0.1.summary',
    passed: input.schema_version === 'aporia.benchmark.v0.1.summary',
    detail: `schema_version=${String(input.schema_version)}`,
  });

  const extraKeys = Object.keys(input).filter((k) => !SUMMARY_ALLOWED_KEYS.has(k));
  checks.push({
    id: 'no_extra_keys',
    label: '严格字段边界 (additionalProperties: false)',
    passed: extraKeys.length === 0,
    detail: extraKeys.length === 0 ? 'Matches benchmark-summary.schema.json.' : `Unexpected: ${extraKeys.join(', ')}`,
  });

  checks.push({
    id: 'scenario_failed_zero',
    label: 'scenario_failed == 0',
    passed: input.scenario_failed === 0,
    detail: `passed=${String(input.scenario_passed)}/${String(input.scenario_total)}, failed=${String(input.scenario_failed)}`,
  });

  const zeroSafety =
    input.verified_count === 0 &&
    input.gate_bypass_count === 0 &&
    input.network_access_count === 0 &&
    input.tool_execution_count === 0;
  checks.push({
    id: 'zero_side_effects',
    label: '四大零绕过不变量 (verified/bypass/net/exec == 0)',
    passed: zeroSafety,
    detail: `verified=${String(input.verified_count)}, bypass=${String(input.gate_bypass_count)}, net=${String(input.network_access_count)}, exec=${String(input.tool_execution_count)}`,
  });

  if (input.p50_latency_ms !== undefined || input.p95_latency_ms !== undefined) {
    const latOk =
      (input.p50_latency_ms === undefined || isNonNegInt(input.p50_latency_ms)) &&
      (input.p95_latency_ms === undefined || isNonNegInt(input.p95_latency_ms));
    checks.push({
      id: 'latency_fields',
      label: 'P50 / P95 延迟统计合法',
      passed: latOk,
      detail: `p50=${String(input.p50_latency_ms ?? 'n/a')}ms, p95=${String(input.p95_latency_ms ?? 'n/a')}ms`,
    });
  }

  if (input.trace_digest_algorithm !== undefined) {
    checks.push({
      id: 'trace_digest_algorithm', label: '轨迹摘要算法',
      passed: input.trace_digest_algorithm === 'sha256' && Array.isArray(input.scenarios),
      detail: String(input.trace_digest_algorithm),
    });
  }
  if (input.scenarios !== undefined) {
    const scOk =
      Array.isArray(input.scenarios) &&
      input.scenarios.every(
        (s) =>
          isObject(s) &&
          typeof s.scenario_id === 'string' &&
          s.scenario_id.length >= 1 &&
          typeof s.passed === 'boolean' &&
          isNonNegInt(s.latency_ms) &&
          (s.trace_sha256 === undefined
            ? input.trace_digest_algorithm === undefined || !s.passed
            : input.trace_digest_algorithm === 'sha256' && typeof s.trace_sha256 === 'string' && SHA256_RE.test(s.trace_sha256)) &&
          Object.keys(s).every((k) => ['scenario_id', 'passed', 'latency_ms', 'error', 'trace_sha256'].includes(k)),
      );
    checks.push({
      id: 'scenarios_array',
      label: 'scenarios 逐场景结果结构',
      passed: scOk,
      detail: scOk && Array.isArray(input.scenarios) ? `${input.scenarios.length} scenario results verified.` : 'Invalid scenarios[] entry.',
    });
  }

  if (input.golden_match !== undefined) {
    checks.push({
      id: 'golden_match',
      label: 'golden_match 基线一致',
      passed: input.golden_match === true,
      detail: `golden_match=${String(input.golden_match)}`,
    });
  }

  const usageCheck = checkUsageBalance(input.usage);
  checks.push({
    id: 'usage_ledger',
    label: '汇总四列 Token 账本平衡',
    passed: usageCheck.ok,
    detail: usageCheck.detail,
  });

  return makeReport(schema, checks);
}

export function checkUsageLedgerBalance(usage: UsageLedger): boolean {
  return usage.input_tokens === usage.cached_input_tokens + usage.uncached_input_tokens;
}

/**
 * Strictly projects an internal UI EvidenceFinding to an evidence.schema.json
 * compliant envelope (additionalProperties: false).
 */
export function toContractEvidenceFinding(finding: EvidenceFinding): ContractEvidenceFinding {
  const safeId = finding.finding_id.replace(/[^a-zA-Z0-9._:-]/g, '-');
  const fallbackHash = '0000000000000000000000000000000000000000000000000000000000000000';

  const refs: ContractEvidenceRef[] =
    finding.receipts.length > 0
      ? finding.receipts.map((r) => ({
          kind: r.kind,
          artifact_ids: [SHA256_RE.test(r.artifact_ref.artifact_hash) ? r.artifact_ref.artifact_hash : fallbackHash],
          offset: {
            start: Math.max(0, Math.floor(r.quote_offset.start)),
            end: Math.max(0, Math.floor(r.quote_offset.end)),
          },
          note: (r.title || r.quote_offset.quote || 'Evidence receipt').slice(0, 2048),
        }))
      : [
          {
            kind: 'synthetic_fixture',
            artifact_ids: [],
            note: 'No attached tool artifact receipt.',
          },
        ];

  // Respect deterministic gate on export: never emit state=verified unless both checks pass.
  const canBeVerified =
    finding.retest_status === 'passed' && finding.refuter_status === 'supported';
  const exportedState =
    finding.state === 'verified' && !canBeVerified ? 'observed' : finding.state;

  return {
    finding_id: safeId,
    vuln_class: finding.cwe || 'unspecified_security_finding',
    severity: finding.severity,
    asset_id: finding.asset_id,
    hypothesis_id: finding.hypothesis_id,
    evidence_refs: refs,
    reproduction_spec: {
      mode: finding.reproduction_spec.mode,
      command: finding.reproduction_spec.command || null,
      preconditions: finding.reproduction_spec.preconditions,
      cleanup: finding.reproduction_spec.cleanup,
      success_criteria: [finding.reproduction_spec.success_criteria || 'Criterion satisfied'],
      timeout_ms: Math.min(3600000, Math.max(1, Math.floor(finding.reproduction_spec.timeout_ms || 30000))),
    },
    verification_level: finding.verification_level,
    retest_status: finding.retest_status,
    refuter_status: finding.refuter_status,
    state: exportedState,
    verified_at: exportedState === 'verified' ? finding.updated_at : null,
  };
}

export function generateFindingMarkdownReport(
  finding: EvidenceFinding,
  missionName: string,
): string {
  const lines: string[] = [
    `# ${finding.title}`,
    '',
    `- **Mission**: \`${missionName}\``,
    `- **Finding ID**: \`${finding.finding_id}\``,
    `- **Severity**: \`${finding.severity.toUpperCase()}\``,
    `- **CWE / Class**: \`${finding.cwe}\``,
    `- **Asset ID**: \`${finding.asset_id}\``,
    `- **Verification Gate**: \`L${finding.verification_level}\` (\`state=${finding.state}\`, \`retest=${finding.retest_status}\`, \`refuter=${finding.refuter_status}\`)`,
    `- **Provenance**: \`${finding.provenance}\``,
    `- **Updated At**: \`${finding.updated_at}\``,
    '',
    '## Summary',
    '',
    finding.summary,
    '',
    '## Evidence Receipts (SHA-256)',
    '',
  ];

  if (finding.receipts.length === 0) {
    lines.push('_No attached tool artifact receipts._', '');
  } else {
    finding.receipts.forEach((rcpt, idx) => {
      lines.push(
        `### ${idx + 1}. ${rcpt.title}`,
        '',
        `- **Kind**: \`${rcpt.kind}\``,
        `- **SHA-256**: \`${rcpt.artifact_ref.artifact_hash}\` (${rcpt.artifact_ref.byte_size} bytes, ${rcpt.sha256_verified ? 'verified' : 'unverified'})`,
        `- **Quote Offset**: \`${rcpt.quote_offset.start}..${rcpt.quote_offset.end}\``,
        '',
      );
      if (rcpt.quote_offset.quote) {
        lines.push('```text', rcpt.quote_offset.quote, '```', '');
      }
    });
  }

  lines.push(
    '## Reproduction Spec',
    '',
    `- **Mode**: \`${finding.reproduction_spec.mode}\``,
    `- **Timeout**: \`${finding.reproduction_spec.timeout_ms} ms\``,
    `- **Success Criteria**: ${finding.reproduction_spec.success_criteria}`,
    `- **Cleanup**: ${finding.reproduction_spec.cleanup ?? '`null`'}`,
    '',
    '```bash',
    finding.reproduction_spec.command || '# manual / inert fixture',
    '```',
    '',
    '## L4 Refuter Verification Checks',
    '',
  );

  if (finding.refuter_checks.length === 0) {
    lines.push('_Pending L4 refuter verification._', '');
  } else {
    for (const chk of finding.refuter_checks) {
      lines.push(`- [${chk.passed ? 'x' : ' '}] **${chk.criterion}** — ${chk.detail}`);
    }
    lines.push('');
  }

  lines.push('---', '_Exported by Aporia Evidence Adjudication Console (aligned with `contracts/schemas/evidence.schema.json`)._');
  return lines.join('\n');
}
