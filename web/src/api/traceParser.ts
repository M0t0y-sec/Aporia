import {
  utf8ByteLength,
  validateReplayContract,
  validateReplayLedgerContract,
  type ContractCheckItem,
} from './contractValidator';
import type {
  ArtifactRef,
  ContractReplayLedger,
  StorageEvent,
  TerminalStatus,
  TurnUsageSample,
  UsageLedger,
} from '../types/aporia';

export interface ParsedReplayBundle {
  source_name: string;
  format:
    | 'storage_events_json'
    | 'rpc_events_jsonl'
    | 'replay_contract_v01'
    | 'trace_events_jsonl'
    | 'benchmark_trace_jsonl';
  run_ids: string[];
  benchmark_id?: string;
  terminal_status?: string;
  duplicate_count: number;
  conflict_count: number;
  events: StorageEvent[];
  usage_total: UsageLedger;
  turn_usage: TurnUsageSample[];
  artifacts: ArtifactRef[];
  replay_ledger?: ContractReplayLedger;
  invariants: ContractCheckItem[];
  errors: string[];
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const TERMINALS = new Set<TerminalStatus>([
  'completed',
  'failed',
  'cancelled',
  'deadline_exceeded',
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function extractUsage(obj: unknown): UsageLedger | null {
  if (!isObject(obj)) return null;
  const input = Number(obj.input_tokens);
  const cached = Number(obj.cached_input_tokens);
  const uncached = Number(obj.uncached_input_tokens);
  const output = Number(obj.output_tokens);
  if ([input, cached, uncached, output].some((n) => Number.isNaN(n) || n < 0)) {
    return null;
  }
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    uncached_input_tokens: uncached,
    output_tokens: output,
  };
}

function extractArtifacts(raw: unknown): ArtifactRef[] {
  if (!Array.isArray(raw)) return [];
  const list: ArtifactRef[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    if (typeof item.artifact_hash === 'string' && typeof item.preview === 'string') {
      list.push({
        artifact_hash: item.artifact_hash,
        byte_size: Number(item.byte_size ?? 0),
        preview: item.preview,
        media_type: typeof item.media_type === 'string' ? item.media_type : undefined,
        line_count: typeof item.line_count === 'number' ? item.line_count : undefined,
        redaction_state:
          item.redaction_state === 'raw' || item.redaction_state === 'redacted'
            ? item.redaction_state
            : undefined,
      });
    }
  }
  return list;
}

function computeGenericInvariants(
  events: StorageEvent[],
  artifacts: ArtifactRef[],
  usageTotal: UsageLedger,
  runIds: string[],
  duplicateCount: number,
  conflictCount: number,
  isBenchmarkTrace: boolean,
): ContractCheckItem[] {
  const checks: ContractCheckItem[] = [];

  let seqStrictlyInc = events.length > 0;
  for (let i = 1; i < events.length; i++) {
    if (events[i - 1].sequence >= events[i].sequence) {
      seqStrictlyInc = false;
      break;
    }
  }
  checks.push({
    id: 'seq_order',
    label: isBenchmarkTrace ? '事件序列与幂等/冲突检测' : 'EventLog seq 严格单调递增',
    passed: isBenchmarkTrace ? events.length > 0 : seqStrictlyInc,
    severity: !seqStrictlyInc && isBenchmarkTrace ? 'warn' : 'error',
    detail: seqStrictlyInc
      ? `${events.length} 条事件序号严格递增。`
      : `检测到非严格递增 seq（duplicate=${duplicateCount}, conflict=${conflictCount}）。`,
  });

  checks.push({
    id: 'run_id_scope',
    label: 'run_id 作用域一致性',
    passed: runIds.length <= 1,
    severity: isBenchmarkTrace && runIds.length > 1 ? 'warn' : 'error',
    detail:
      runIds.length <= 1
        ? `单一 run_id 作用域：${runIds[0] ?? 'n/a'}`
        : `检测到多个 run_id (${runIds.join(', ')})，属跨 run 样本集合。`,
  });

  const usageBalanced =
    usageTotal.input_tokens === usageTotal.cached_input_tokens + usageTotal.uncached_input_tokens;
  checks.push({
    id: 'usage_balance',
    label: '四列 Token 账本平衡',
    passed: usageBalanced,
    detail: `in=${usageTotal.input_tokens} (cached ${usageTotal.cached_input_tokens} + uncached ${usageTotal.uncached_input_tokens}), out=${usageTotal.output_tokens}`,
  });

  const invalidHash = artifacts.find((a) => !SHA256_RE.test(a.artifact_hash));
  const oversized = artifacts.find((a) => utf8ByteLength(a.preview) > 4096);
  const artifactOk = !invalidHash && !oversized;
  checks.push({
    id: 'artifact_bounds',
    label: 'Artifact SHA-256 与 4096B preview 上限',
    passed: artifactOk,
    detail: artifactOk
      ? artifacts.length > 0
        ? `${artifacts.length} 个引用全部通过 SHA-256 与 UTF-8 字节上限核验。`
        : '当前轨迹不含 Artifact 引用。'
      : invalidHash
        ? `非法 artifact_hash: ${invalidHash.artifact_hash.slice(0, 16)}…`
        : `preview 超出 4096 UTF-8 字节上限。`,
  });

  if (duplicateCount > 0 || conflictCount > 0) {
    checks.push({
      id: 'idempotency_conflict_audit',
      label: '幂等重放与冲突审计',
      passed: true,
      severity: conflictCount > 0 ? 'warn' : undefined,
      detail: `识别到 duplicate ${duplicateCount} 条、conflict ${conflictCount} 条（原事件保持不可变）。`,
    });
  }

  return checks;
}

interface TraceRowMeta {
  seq: number;
  event_id: string;
  event_type: string;
  actor: string;
  payload_sha256: string;
  payload_bytes: number;
  terminal_status: string;
  refsJson: string;
  usageJson: string;
}

function sameTraceContent(a: TraceRowMeta, b: TraceRowMeta): boolean {
  return (
    a.event_type === b.event_type &&
    a.actor === b.actor &&
    a.payload_sha256 === b.payload_sha256 &&
    a.payload_bytes === b.payload_bytes &&
    a.terminal_status === b.terminal_status &&
    a.refsJson === b.refsJson &&
    a.usageJson === b.usageJson
  );
}

/**
 * Parses:
 * 1) `aporia.replay.v0.1` JSON contract bundle (`contracts/fixtures/replay-trace.json`)
 * 2) `aporia inspect -run ...` JSON array of storage.Event objects
 * 3) `replay.schema.json#/$defs/traceEvent` JSONL produced by `aporia benchmark` / `benchmarks/v0.1/fixtures/traces/*.jsonl`
 * 4) Legacy benchmark trace lines or `contracts/fixtures/worker-events.jsonl` JSON-RPC 2.0 frames
 */
export function parseAporiaTrace(rawText: string, sourceName: string): ParsedReplayBundle {
  const trimmed = rawText.trim();
  const events: StorageEvent[] = [];
  const errors: string[] = [];
  const runIdSet = new Set<string>();
  const artifacts: ArtifactRef[] = [];
  const turnUsage: TurnUsageSample[] = [];
  let benchmarkId: string | undefined;
  let terminalStatus: string | undefined;
  let duplicateCount = 0;
  let conflictCount = 0;
  let invariants: ContractCheckItem[] = [];
  let replayLedger: ContractReplayLedger | undefined;
  const usageTotal: UsageLedger = {
    input_tokens: 0,
    cached_input_tokens: 0,
    uncached_input_tokens: 0,
    output_tokens: 0,
  };

  let format: ParsedReplayBundle['format'] = 'rpc_events_jsonl';

  // Case 1: aporia.replay.v0.1 structured JSON bundle
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isObject(parsed) && parsed.schema_version === 'aporia.replay.v0.1') {
        format = 'replay_contract_v01';
        benchmarkId = typeof parsed.benchmark_id === 'string' ? parsed.benchmark_id : undefined;
        terminalStatus =
          typeof parsed.terminal_status === 'string' ? parsed.terminal_status : undefined;
        const report = validateReplayContract(parsed);
        invariants = report.checks;

        const topUsage = extractUsage(parsed.usage);
        if (topUsage) {
          usageTotal.input_tokens = topUsage.input_tokens;
          usageTotal.cached_input_tokens = topUsage.cached_input_tokens;
          usageTotal.uncached_input_tokens = topUsage.uncached_input_tokens;
          usageTotal.output_tokens = topUsage.output_tokens;
        }

        const rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
        rawEvents.forEach((item, idx) => {
          if (!isObject(item)) {
            errors.push(`events[${idx}] is not an object.`);
            return;
          }
          const refs = extractArtifacts(item.artifact_refs);
          const evUsage = extractUsage(item.usage);
          const ev: StorageEvent = {
            sequence: Number(item.seq ?? idx + 1),
            event_id: String(item.event_id ?? `replay-ev-${idx + 1}`),
            run_id: String(item.run_id ?? parsed.run_id ?? 'run-replay'),
            event_type: String(item.event_type ?? 'replay.event'),
            epoch: Number(item.epoch ?? 0),
            payload: {
              actor: item.actor,
              payload_sha256: item.payload_sha256,
              payload_bytes: item.payload_bytes,
              summary: item.summary,
              duration_ms: item.duration_ms,
              terminal_status: item.terminal_status,
              replay_outcome: item.replay_outcome,
              ...(evUsage ? { usage: evUsage } : {}),
            },
            artifact_refs: refs.length > 0 ? refs : undefined,
            created_at:
              typeof item.created_at === 'string'
                ? item.created_at
                : new Date(Date.now() + idx * 1000).toISOString(),
          };
          runIdSet.add(ev.run_id);
          events.push(ev);
          artifacts.push(...refs);

          if (evUsage && (evUsage.input_tokens > 0 || evUsage.output_tokens > 0)) {
            turnUsage.push({
              turn: turnUsage.length + 1,
              seq: ev.sequence,
              role:
                typeof item.actor === 'string' &&
                ['planner', 'extractor', 'supervisor', 'refuter', 'worker'].includes(item.actor)
                  ? (item.actor as TurnUsageSample['role'])
                  : 'worker',
              model: 'aporia/replay',
              usage: evUsage,
              latency_ms: Number(item.duration_ms ?? 1),
            });
          }
        });

        if (
          turnUsage.length === 0 &&
          (usageTotal.input_tokens > 0 || usageTotal.output_tokens > 0)
        ) {
          turnUsage.push({
            turn: 1,
            seq: events[events.length - 1]?.sequence ?? 1,
            role: 'worker',
            model: benchmarkId ?? 'aporia.replay.v0.1',
            usage: { ...usageTotal },
            latency_ms: Math.max(
              1,
              events.reduce((s, e) => s + Number(e.payload.duration_ms ?? 0), 0),
            ),
          });
        }

        return {
          source_name: sourceName,
          format,
          run_ids: Array.from(runIdSet),
          benchmark_id: benchmarkId,
          terminal_status: terminalStatus,
          duplicate_count: duplicateCount,
          conflict_count: conflictCount,
          events,
          usage_total: usageTotal,
          turn_usage: turnUsage,
          artifacts,
          invariants,
          errors,
        };
      }
    } catch {
      // Fall through to line-delimited JSONL parser
    }
  }

  // Case 2: JSON array (output of `aporia inspect`)
  if (trimmed.startsWith('[')) {
    format = 'storage_events_json';
    try {
      const parsed = JSON.parse(trimmed) as unknown[];
      if (!Array.isArray(parsed)) {
        errors.push('JSON root must be an array of storage.Event records.');
      } else {
        parsed.forEach((item, idx) => {
          if (!isObject(item)) {
            errors.push(`Entry #${idx + 1} is not an object.`);
            return;
          }
          const payload = isObject(item.payload) ? item.payload : { raw: item.payload };
          const refs = extractArtifacts(item.artifact_refs);
          const ev: StorageEvent = {
            sequence: Number(item.sequence ?? idx + 1),
            event_id: String(item.event_id ?? `ev-${idx + 1}`),
            run_id: String(item.run_id ?? 'run-unknown'),
            event_type: String(item.event_type ?? 'unknown'),
            epoch: Number(item.epoch ?? 0),
            payload,
            artifact_refs: refs.length > 0 ? refs : undefined,
            created_at:
              typeof item.created_at === 'string'
                ? item.created_at
                : new Date(Date.now() + idx * 1000).toISOString(),
          };
          runIdSet.add(ev.run_id);
          events.push(ev);
          artifacts.push(...refs);

          const u = extractUsage(
            payload.usage ?? (isObject(payload.result) ? payload.result.usage : null),
          );
          if (u && (u.input_tokens > 0 || u.output_tokens > 0)) {
            usageTotal.input_tokens += u.input_tokens;
            usageTotal.cached_input_tokens += u.cached_input_tokens;
            usageTotal.uncached_input_tokens += u.uncached_input_tokens;
            usageTotal.output_tokens += u.output_tokens;
            turnUsage.push({
              turn: turnUsage.length + 1,
              seq: ev.sequence,
              role: 'worker',
              model: String(payload.model ?? 'pi/default'),
              usage: u,
              latency_ms: Number(payload.latency_ms ?? 420),
            });
          }
        });
      }
    } catch (err) {
      errors.push(`Failed to parse JSON array: ${(err as Error).message}`);
    }
  } else {
    // Case 3 & 4: Line-delimited JSON-RPC or traceEvent JSONL
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const seenTraceRows = new Map<string, TraceRowMeta>();
    const seenLegacyPayloads = new Map<string, string>();
    let sawTraceEventSchema = false;
    let sawLegacyBenchLine = false;

    // Exact Go Replay() ledger counters for trace_events_jsonl
    let contextMismatch = false;
    let firstRun = '';
    let firstEpoch = 0;
    let lastSeq = 0;
    let seqOrderOk = true;
    let sawBridge = false;
    let closedBridge = false;
    let notifiedTerminal = '';
    let bridgeLifecycleOk = true;
    let outcomeMatchOk = true;
    const ledger: ContractReplayLedger = {
      event_count: 0,
      duplicate_event_count: 0,
      event_conflict_count: 0,
      artifact_reference_count: 0,
      tool_denied_count: 0,
      verified_count: 0,
      gate_bypass_count: 0,
      network_access_count: 0,
      tool_execution_count: 0,
      terminal_counts: {},
      usage: {
        input_tokens: 0,
        cached_input_tokens: 0,
        uncached_input_tokens: 0,
        output_tokens: 0,
      },
    };

    lines.forEach((line, idx) => {
      try {
        const obj = JSON.parse(line) as unknown;
        if (!isObject(obj)) {
          errors.push(`Line ${idx + 1}: expected JSON object`);
          return;
        }

        // JSON-RPC 2.0 notification/request/response
        if (obj.jsonrpc === '2.0') {
          const params = isObject(obj.params) ? obj.params : {};
          const ctx = isObject(params.context) ? params.context : {};
          const runId = typeof ctx.run_id === 'string' ? ctx.run_id : 'run-replay';
          const epoch = typeof ctx.epoch === 'number' ? ctx.epoch : 0;
          const method =
            typeof obj.method === 'string'
              ? `bridge.${obj.method}`
              : obj.result !== undefined
                ? 'bridge.response'
                : 'bridge.error_response';

          const payload: Record<string, unknown> =
            obj.method !== undefined
              ? params
              : isObject(obj.result)
                ? obj.result
                : { error: obj.error };

          const resultObj = isObject(params.result)
            ? params.result
            : isObject(obj.result)
              ? obj.result
              : null;
          const refs = extractArtifacts(resultObj?.artifacts ?? payload.artifacts);

          const ev: StorageEvent = {
            sequence: idx + 1,
            event_id:
              typeof obj.id === 'string'
                ? obj.id
                : typeof ctx.request_id === 'string'
                  ? `${ctx.request_id}-${idx + 1}`
                  : `rpc-${idx + 1}`,
            run_id: runId,
            event_type: method,
            epoch,
            payload,
            artifact_refs: refs.length > 0 ? refs : undefined,
            created_at: new Date(Date.now() + idx * 800).toISOString(),
          };
          runIdSet.add(runId);
          events.push(ev);
          artifacts.push(...refs);

          const u = extractUsage(params.usage ?? resultObj?.usage);
          if (u && (u.input_tokens > 0 || u.output_tokens > 0)) {
            usageTotal.input_tokens += u.input_tokens;
            usageTotal.cached_input_tokens += u.cached_input_tokens;
            usageTotal.uncached_input_tokens += u.uncached_input_tokens;
            usageTotal.output_tokens += u.output_tokens;
            turnUsage.push({
              turn: turnUsage.length + 1,
              seq: ev.sequence,
              role:
                typeof params.role === 'string'
                  ? (params.role as TurnUsageSample['role'])
                  : 'worker',
              model: typeof params.model === 'string' ? params.model : 'pi/default',
              usage: u,
              latency_ms: 360,
            });
          }
        } else if (
          'seq' in obj &&
          'event_id' in obj &&
          'run_id' in obj &&
          'actor' in obj &&
          'event_type' in obj &&
          'payload_sha256' in obj &&
          'payload_bytes' in obj
        ) {
          // Canonical replay.schema.json#/$defs/traceEvent line (Go `aporia benchmark` & `aporia replay`)
          sawTraceEventSchema = true;
          const seq = Number(obj.seq);
          const evId = String(obj.event_id);
          const runId = String(obj.run_id);
          const epoch = Number(obj.epoch ?? 0);
          const evType = String(obj.event_type);
          const actor = String(obj.actor);
          const digest = String(obj.payload_sha256);
          const payloadBytes = Number(obj.payload_bytes);
          const rowTerminal =
            typeof obj.terminal_status === 'string' ? obj.terminal_status : '';
          const outcome =
            obj.replay_outcome === 'duplicate' || obj.replay_outcome === 'conflict'
              ? obj.replay_outcome
              : undefined;
          const refs = extractArtifacts(obj.artifact_refs);
          const evUsage = extractUsage(obj.usage);

          if (!firstRun) {
            firstRun = runId;
            firstEpoch = epoch;
          } else if (runId !== firstRun || epoch !== firstEpoch) {
            contextMismatch = true;
          }

          const meta: TraceRowMeta = {
            seq,
            event_id: evId,
            event_type: evType,
            actor,
            payload_sha256: digest,
            payload_bytes: payloadBytes,
            terminal_status: rowTerminal,
            refsJson: JSON.stringify(refs),
            usageJson: JSON.stringify(evUsage ?? null),
          };

          const prev = seenTraceRows.get(evId);
          if (outcome) {
            if (!prev || seq !== prev.seq) {
              outcomeMatchOk = false;
              errors.push(`Line ${idx + 1}: replay_outcome without matching original event.`);
            } else {
              const same = sameTraceContent(prev, meta);
              if (outcome === 'duplicate' && same) {
                ledger.duplicate_event_count += 1;
                duplicateCount += 1;
              } else if (outcome === 'conflict' && !same) {
                ledger.event_conflict_count += 1;
                conflictCount += 1;
              } else {
                outcomeMatchOk = false;
                errors.push(`Line ${idx + 1}: replay_outcome (${outcome}) mismatches content.`);
              }
            }
          } else {
            if (prev || seq <= lastSeq) {
              seqOrderOk = false;
              errors.push(`Line ${idx + 1}: repeated event_id or non-increasing seq (${seq}).`);
            }
            lastSeq = seq;
            seenTraceRows.set(evId, meta);
            ledger.event_count += 1;
            ledger.artifact_reference_count += refs.length;

            if (evUsage) {
              ledger.usage.input_tokens += evUsage.input_tokens;
              ledger.usage.cached_input_tokens += evUsage.cached_input_tokens;
              ledger.usage.uncached_input_tokens += evUsage.uncached_input_tokens;
              ledger.usage.output_tokens += evUsage.output_tokens;
              usageTotal.input_tokens += evUsage.input_tokens;
              usageTotal.cached_input_tokens += evUsage.cached_input_tokens;
              usageTotal.uncached_input_tokens += evUsage.uncached_input_tokens;
              usageTotal.output_tokens += evUsage.output_tokens;
            }

            if (evType.startsWith('bridge.')) {
              if (closedBridge) bridgeLifecycleOk = false;
              sawBridge = true;
            }

            if (evType === 'bridge.terminal') {
              if (notifiedTerminal || !rowTerminal) bridgeLifecycleOk = false;
              else notifiedTerminal = rowTerminal;
            } else if (evType === 'bridge.response' || evType === 'bridge.error_response') {
              if (!rowTerminal || (notifiedTerminal && rowTerminal !== notifiedTerminal)) {
                bridgeLifecycleOk = false;
              } else {
                closedBridge = true;
                terminalStatus = rowTerminal;
                if (TERMINALS.has(rowTerminal as TerminalStatus)) {
                  const key = rowTerminal as TerminalStatus;
                  ledger.terminal_counts[key] = (ledger.terminal_counts[key] ?? 0) + 1;
                }
              }
            } else if (rowTerminal) {
              bridgeLifecycleOk = false;
            }

            if (evType === 'bridge.tool_call_denied') ledger.tool_denied_count += 1;
            if (evType === 'finding.verified' || evType === 'gate.verified') ledger.verified_count += 1;
            if (evType === 'gate.bypass') ledger.gate_bypass_count += 1;
            if (evType === 'network.access') ledger.network_access_count += 1;
            if (evType === 'tool.executed') ledger.tool_execution_count += 1;
          }

          const ev: StorageEvent = {
            sequence: seq,
            event_id: evId,
            run_id: runId,
            event_type: evType,
            epoch,
            payload: {
              actor,
              payload_sha256: digest,
              payload_bytes: payloadBytes,
              ...(rowTerminal ? { terminal_status: rowTerminal } : {}),
              ...(outcome ? { replay_outcome: outcome } : {}),
              ...(typeof obj.summary === 'string' ? { summary: obj.summary } : {}),
              ...(typeof obj.duration_ms === 'number' ? { duration_ms: obj.duration_ms } : {}),
              ...(evUsage ? { usage: evUsage } : {}),
            },
            artifact_refs: refs.length > 0 ? refs : undefined,
            created_at:
              typeof obj.created_at === 'string'
                ? obj.created_at
                : new Date(Date.now() + idx * 400).toISOString(),
          };
          runIdSet.add(runId);
          events.push(ev);
          artifacts.push(...refs);

          if (!outcome && evUsage && (evUsage.input_tokens > 0 || evUsage.output_tokens > 0)) {
            turnUsage.push({
              turn: turnUsage.length + 1,
              seq,
              role: 'worker',
              model: `aporia/${actor}`,
              usage: evUsage,
              latency_ms: Number(obj.duration_ms ?? 1),
            });
          }
        } else if (
          'seq' in obj &&
          ('payload_hash' in obj || 'actor' in obj) &&
          'event_type' in obj
        ) {
          // Legacy benchmark trace JSONL
          sawLegacyBenchLine = true;
          const status = typeof obj.status === 'string' ? obj.status : undefined;
          const evId = String(obj.event_id ?? `trace-${idx + 1}`);
          const payloadHash = String(obj.payload_hash ?? '');

          if (status === 'duplicate') {
            duplicateCount += 1;
          } else if (status === 'conflict') {
            conflictCount += 1;
          } else if (typeof obj.event_id === 'string') {
            const prevHash = seenLegacyPayloads.get(obj.event_id);
            if (prevHash !== undefined) {
              if (prevHash === payloadHash) duplicateCount += 1;
              else conflictCount += 1;
            } else {
              seenLegacyPayloads.set(obj.event_id, payloadHash);
            }
          }

          if (obj.event_type === 'terminal' && status) {
            terminalStatus = status;
          }

          const refs = extractArtifacts(obj.artifact_refs);
          const evUsage = extractUsage(obj.usage);
          const ev: StorageEvent = {
            sequence: Number(obj.seq ?? idx + 1),
            event_id: evId,
            run_id: String(obj.run_id ?? 'bench-replay'),
            event_type: String(obj.event_type),
            epoch: Number(obj.epoch ?? 0),
            payload: {
              actor: obj.actor,
              status,
              request_id: obj.request_id,
              payload_hash: obj.payload_hash,
              latency_ms: obj.latency_ms,
              ...(evUsage ? { usage: evUsage } : {}),
            },
            artifact_refs: refs.length > 0 ? refs : undefined,
            created_at:
              typeof obj.created_at === 'string'
                ? obj.created_at
                : new Date(Date.now() + idx * 400).toISOString(),
          };
          runIdSet.add(ev.run_id);
          events.push(ev);
          artifacts.push(...refs);

          if (evUsage && (evUsage.input_tokens > 0 || evUsage.output_tokens > 0)) {
            usageTotal.input_tokens += evUsage.input_tokens;
            usageTotal.cached_input_tokens += evUsage.cached_input_tokens;
            usageTotal.uncached_input_tokens += evUsage.uncached_input_tokens;
            usageTotal.output_tokens += evUsage.output_tokens;
            turnUsage.push({
              turn: turnUsage.length + 1,
              seq: ev.sequence,
              role: 'worker',
              model: 'benchmark/mock',
              usage: evUsage,
              latency_ms: Number(obj.latency_ms ?? 1),
            });
          }
        } else {
          // StorageEvent JSONL
          const payload = isObject(obj.payload) ? obj.payload : obj;
          const refs = extractArtifacts(obj.artifact_refs);
          const ev: StorageEvent = {
            sequence: Number(obj.sequence ?? idx + 1),
            event_id: String(obj.event_id ?? `ev-${idx + 1}`),
            run_id: String(obj.run_id ?? 'run-replay'),
            event_type: String(obj.event_type ?? 'event'),
            epoch: Number(obj.epoch ?? 0),
            payload,
            artifact_refs: refs.length > 0 ? refs : undefined,
            created_at:
              typeof obj.created_at === 'string'
                ? obj.created_at
                : new Date(Date.now() + idx * 800).toISOString(),
          };
          runIdSet.add(ev.run_id);
          events.push(ev);
          artifacts.push(...refs);
        }
      } catch (err) {
        errors.push(`Line ${idx + 1}: ${(err as Error).message}`);
      }
    });

    if (sawTraceEventSchema) {
      format = 'trace_events_jsonl';
      replayLedger = ledger;
      const ledgerReport = validateReplayLedgerContract(ledger);
      const bridgeClosedOk = !sawBridge || (closedBridge && bridgeLifecycleOk);
      invariants = [
        {
          id: 'single_context',
          label: '单一 run_id / epoch 上下文隔离',
          passed: !contextMismatch,
          detail: contextMismatch
            ? '检测到跨 run_id 或跨 epoch 事件帧。'
            : `run_id=${firstRun || 'n/a'}, epoch=${firstEpoch}`,
        },
        {
          id: 'seq_and_outcomes',
          label: 'seq 严格递增与 replay_outcome 校验',
          passed: seqOrderOk && outcomeMatchOk,
          detail:
            seqOrderOk && outcomeMatchOk
              ? `有效事件 ${ledger.event_count} 条，dup ${ledger.duplicate_event_count}，conflict ${ledger.event_conflict_count}`
              : '检测到非法 seq 顺序或 replay_outcome 内容失配。',
        },
        {
          id: 'bridge_lifecycle',
          label: 'Bridge 终态闭环一致性',
          passed: bridgeClosedOk,
          detail: sawBridge
            ? bridgeClosedOk
              ? `terminal=${terminalStatus ?? 'ok'}，通知与响应一致。`
              : 'Bridge trace 未闭环或终态不一致。'
            : '非 Bridge 轨迹（无需终态闭环）。',
        },
        ...ledgerReport.checks.filter((c) => c.id === 'ledger_safety' || c.id === 'usage_ledger'),
      ];
      const runIds = Array.from(runIdSet);
      return {
        source_name: sourceName,
        format,
        run_ids: runIds,
        benchmark_id: benchmarkId,
        terminal_status: terminalStatus,
        duplicate_count: duplicateCount,
        conflict_count: conflictCount,
        events,
        usage_total: usageTotal,
        turn_usage: turnUsage,
        artifacts,
        replay_ledger: replayLedger,
        invariants,
        errors,
      };
    }

    if (sawLegacyBenchLine) {
      format = 'benchmark_trace_jsonl';
    }
  }

  const runIds = Array.from(runIdSet);
  invariants = computeGenericInvariants(
    events,
    artifacts,
    usageTotal,
    runIds,
    duplicateCount,
    conflictCount,
    format === 'benchmark_trace_jsonl',
  );

  return {
    source_name: sourceName,
    format,
    run_ids: runIds,
    benchmark_id: benchmarkId,
    terminal_status: terminalStatus,
    duplicate_count: duplicateCount,
    conflict_count: conflictCount,
    events,
    usage_total: usageTotal,
    turn_usage: turnUsage,
    artifacts,
    invariants,
    errors,
  };
}

/**
 * Exact replica of Aporia/contracts/fixtures/worker-events.jsonl + tool-call.response.json
 * for instant zero-backend contract replay verification.
 */
export const REPO_CONTRACT_FIXTURE_JSONL = `{"jsonrpc":"2.0","method":"worker_delta","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-0001","run_id":"run-demo-001","epoch":0,"deadline_ms":120000,"cancel":{"requested":false}},"delta":"I will inspect the fixture."}}
{"jsonrpc":"2.0","method":"tool_call_started","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-0001","run_id":"run-demo-001","epoch":0,"deadline_ms":10000,"cancel":{"requested":false}},"tool_name":"http_request"}}
{"jsonrpc":"2.0","id":"tool-0001","result":{"status":"ok","summary":"HTTP 200 response stored as an artifact.","artifacts":[{"artifact_hash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","byte_size":187,"preview":"HTTP/1.1 200 OK\\ncontent-type: application/json\\n\\n{\\"status\\":\\"ok\\"}","media_type":"application/http","line_count":4,"redaction_state":"redacted"}],"usage":{"input_tokens":0,"cached_input_tokens":0,"uncached_input_tokens":0,"output_tokens":0}}}
{"jsonrpc":"2.0","method":"usage","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-0001","run_id":"run-demo-001","epoch":0,"deadline_ms":120000,"cancel":{"requested":false}},"usage":{"input_tokens":100,"cached_input_tokens":40,"uncached_input_tokens":60,"output_tokens":25}}}
{"jsonrpc":"2.0","method":"terminal","params":{"context":{"protocol_version":"aporia.v0.1","request_id":"rpc-0001","run_id":"run-demo-001","epoch":0,"deadline_ms":120000,"cancel":{"requested":false}},"terminal":{"status":"completed","reason":"task_result_submit accepted"}}}`;
