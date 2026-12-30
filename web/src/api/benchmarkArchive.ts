import type {
  BenchmarkGoldenSummary,
  TraceFileAudit,
  TraceLineIssue,
  TraceLineIssueCode,
} from '../types/aporia';

const SHA256_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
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
const TERMINALS = new Set(['completed', 'failed', 'cancelled', 'deadline_exceeded']);
const REQUIRED_KEYS = [
  'seq',
  'event_id',
  'run_id',
  'epoch',
  'actor',
  'event_type',
  'created_at',
  'payload_sha256',
  'payload_bytes',
] as const;
const ALLOWED_KEYS = new Set<string>([
  ...REQUIRED_KEYS,
  'summary',
  'artifact_refs',
  'usage',
  'duration_ms',
  'terminal_status',
  'replay_outcome',
]);

const textEncoder = new TextEncoder();

function utf8Bytes(str: string): number {
  return textEncoder.encode(str).length;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

interface SeenRow {
  seq: number;
  event_type: string;
  actor: string;
  payload_sha256: string;
  payload_bytes: number;
  terminal_status: string;
  refsJson: string;
  usageJson: string;
}

function sameRowContent(a: SeenRow, b: SeenRow): boolean {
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
 * Unconditional line-level trace validator mirroring replay.schema.json#/$defs/traceEvent
 * and internal/benchmark/trace.go Replay() rules.
 * Always validates EVERY line even for failed benchmark reports.
 */
export function validateTraceText(
  scenarioId: string,
  fileName: string,
  text: string,
  sha256Verified: boolean | null = null,
): TraceFileAudit {
  const trimmed = text.trimEnd();
  const lines = trimmed.length === 0 ? [] : trimmed.split(/\r?\n/);
  const issues: TraceLineIssue[] = [];
  const push = (line: number, code: TraceLineIssueCode, detail: string) => {
    issues.push({ scenario_id: scenarioId, file_name: fileName, line, code, detail });
  };

  let firstRunId: string | null = null;
  let firstEpoch: number | null = null;
  let lastSeq = 0;
  let validEvents = 0;
  let duplicateCount = 0;
  let conflictCount = 0;
  const seen = new Map<string, SeenRow>();

  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    let obj: unknown;
    try {
      obj = JSON.parse(rawLine);
    } catch (err) {
      push(lineNo, 'invalid_json', `JSON 解析失败：${(err as Error).message}`);
      return;
    }
    if (!isObject(obj)) {
      push(lineNo, 'invalid_json', '每行必须是 JSON 对象');
      return;
    }

    // Check required fields
    const missing = REQUIRED_KEYS.filter((k) => !(k in obj) || obj[k] === null || obj[k] === undefined);
    if (missing.length > 0) {
      push(lineNo, 'missing_required_field', `缺少必填字段：${missing.join(', ')}`);
      return;
    }

    // Check additionalProperties: false
    const extras = Object.keys(obj).filter((k) => !ALLOWED_KEYS.has(k));
    if (extras.length > 0) {
      push(lineNo, 'unexpected_property', `存在未定义字段：${extras.join(', ')}`);
    }

    // Format checks
    const seq = obj.seq;
    const eventId = obj.event_id;
    const runId = obj.run_id;
    const epoch = obj.epoch;
    const actor = obj.actor;
    const eventType = obj.event_type;
    const createdAt = obj.created_at;
    const digest = obj.payload_sha256;
    const payloadBytes = obj.payload_bytes;

    let formatFailed = false;
    if (!Number.isInteger(seq) || (seq as number) < 1) {
      push(lineNo, 'invalid_field_format', `seq 必须为 >= 1 的整数，收到 ${String(seq)}`);
      formatFailed = true;
    }
    if (typeof eventId !== 'string' || !ID_RE.test(eventId)) {
      push(lineNo, 'invalid_field_format', `event_id 格式非法：${String(eventId)}`);
      formatFailed = true;
    }
    if (typeof runId !== 'string' || !ID_RE.test(runId)) {
      push(lineNo, 'invalid_field_format', `run_id 格式非法：${String(runId)}`);
      formatFailed = true;
    }
    if (!Number.isInteger(epoch) || (epoch as number) < 0) {
      push(lineNo, 'invalid_field_format', `epoch 必须为 >= 0 的整数，收到 ${String(epoch)}`);
      formatFailed = true;
    }
    if (typeof actor !== 'string' || !TRACE_ACTORS.has(actor)) {
      push(lineNo, 'invalid_field_format', `actor 枚举非法：${String(actor)}`);
      formatFailed = true;
    }
    if (typeof eventType !== 'string' || eventType.length < 1 || eventType.length > 128) {
      push(lineNo, 'invalid_field_format', `event_type 长度须在 1..128 之间`);
      formatFailed = true;
    }
    if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
      push(lineNo, 'invalid_field_format', `created_at 不是有效 RFC3339 时间戳`);
      formatFailed = true;
    }
    if (typeof digest !== 'string' || !SHA256_RE.test(digest)) {
      push(lineNo, 'invalid_field_format', `payload_sha256 必须为 64 位小写 hex`);
      formatFailed = true;
    }
    if (!Number.isInteger(payloadBytes) || (payloadBytes as number) < 0) {
      push(lineNo, 'invalid_field_format', `payload_bytes 必须为非负整数`);
      formatFailed = true;
    }
    if (
      obj.terminal_status !== undefined &&
      (typeof obj.terminal_status !== 'string' || !TERMINALS.has(obj.terminal_status))
    ) {
      push(lineNo, 'invalid_field_format', `terminal_status 枚举非法：${String(obj.terminal_status)}`);
      formatFailed = true;
    }

    // Artifact ref bounds
    if (obj.artifact_refs !== undefined) {
      if (!Array.isArray(obj.artifact_refs) || obj.artifact_refs.length > 128) {
        push(lineNo, 'invalid_artifact_ref', 'artifact_refs 必须是长度 <= 128 的数组');
      } else {
        obj.artifact_refs.forEach((ref, rIdx) => {
          if (!isObject(ref)) {
            push(lineNo, 'invalid_artifact_ref', `artifact_refs[${rIdx}] 不是对象`);
            return;
          }
          if (typeof ref.artifact_hash !== 'string' || !SHA256_RE.test(ref.artifact_hash)) {
            push(lineNo, 'invalid_artifact_ref', `artifact_refs[${rIdx}].artifact_hash 非 64 位小写 hex`);
          }
          if (!Number.isInteger(ref.byte_size) || (ref.byte_size as number) < 0) {
            push(lineNo, 'invalid_artifact_ref', `artifact_refs[${rIdx}].byte_size 非法`);
          }
          if (typeof ref.preview !== 'string' || utf8Bytes(ref.preview) > 4096) {
            push(lineNo, 'invalid_artifact_ref', `artifact_refs[${rIdx}].preview 超过 4096 UTF-8 字节上限`);
          }
        });
      }
    }

    // Usage ledger balance
    if (obj.usage !== undefined) {
      if (!isObject(obj.usage)) {
        push(lineNo, 'usage_imbalance', 'usage 不是对象');
      } else {
        const inp = obj.usage.input_tokens;
        const cached = obj.usage.cached_input_tokens;
        const uncached = obj.usage.uncached_input_tokens;
        const out = obj.usage.output_tokens;
        if (
          !Number.isInteger(inp) ||
          !Number.isInteger(cached) ||
          !Number.isInteger(uncached) ||
          !Number.isInteger(out) ||
          (inp as number) < 0 ||
          (cached as number) < 0 ||
          (uncached as number) < 0 ||
          (out as number) < 0
        ) {
          push(lineNo, 'usage_imbalance', 'usage 四列必须为非负整数');
        } else if ((inp as number) !== (cached as number) + (uncached as number)) {
          push(
            lineNo,
            'usage_imbalance',
            `input_tokens (${String(inp)}) != cached (${String(cached)}) + uncached (${String(uncached)})`,
          );
        }
      }
    }

    if (formatFailed) return;

    const seqNum = seq as number;
    const evId = eventId as string;
    const rId = runId as string;
    const epNum = epoch as number;
    const evType = eventType as string;
    const act = actor as string;
    const sha = digest as string;
    const bytes = payloadBytes as number;
    const term = typeof obj.terminal_status === 'string' ? obj.terminal_status : '';

    // Context consistency (run_id / epoch)
    if (firstRunId === null) {
      firstRunId = rId;
      firstEpoch = epNum;
    } else if (rId !== firstRunId || epNum !== firstEpoch) {
      push(
        lineNo,
        'context_mismatch',
        `上下文不一致：期望 run_id=${firstRunId}, epoch=${firstEpoch}，收到 run_id=${rId}, epoch=${epNum}`,
      );
    }

    const rowMeta: SeenRow = {
      seq: seqNum,
      event_type: evType,
      actor: act,
      payload_sha256: sha,
      payload_bytes: bytes,
      terminal_status: term,
      refsJson: JSON.stringify(obj.artifact_refs ?? null),
      usageJson: JSON.stringify(obj.usage ?? null),
    };

    const outcome = obj.replay_outcome;
    const prev = seen.get(evId);

    if (outcome !== undefined) {
      if (outcome !== 'duplicate' && outcome !== 'conflict') {
        push(lineNo, 'invalid_replay_outcome', `未知的 replay_outcome：${String(outcome)}`);
        return;
      }
      if (!prev || prev.seq !== seqNum) {
        push(
          lineNo,
          'invalid_replay_outcome',
          `replay_outcome=${outcome} 未找到同 event_id(${evId})/seq(${seqNum}) 的原始事件`,
        );
        return;
      }
      const same = sameRowContent(prev, rowMeta);
      if (outcome === 'duplicate') {
        if (!same) {
          push(
            lineNo,
            'invalid_replay_outcome',
            `声明为 duplicate 但与原事件 ${evId} 内容/哈希不一致`,
          );
          return;
        }
        duplicateCount += 1;
      } else {
        if (same) {
          push(
            lineNo,
            'invalid_replay_outcome',
            `声明为 conflict 但与原事件 ${evId} 内容完全相同`,
          );
          return;
        }
        conflictCount += 1;
      }
      return;
    }

    if (prev) {
      push(
        lineNo,
        'seq_order_violation',
        `重复 event_id=${evId}（未标注 replay_outcome）`,
      );
      return;
    }
    if (seqNum <= lastSeq) {
      push(
        lineNo,
        'seq_order_violation',
        `seq 未严格递增：上一条 #${lastSeq}，当前 #${seqNum}`,
      );
      return;
    }

    lastSeq = seqNum;
    seen.set(evId, rowMeta);
    validEvents += 1;
  });

  return {
    scenario_id: scenarioId,
    file_name: fileName,
    line_count: lines.length,
    valid_event_count: validEvents,
    duplicate_count: duplicateCount,
    conflict_count: conflictCount,
    sha256_verified: sha256Verified,
    issues,
  };
}

export interface BenchmarkArchiveAudit {
  traces: Record<string, string>;
  file_audits: Record<string, TraceFileAudit>;
  total_lines: number;
  total_valid_events: number;
  total_issues: number;
  issues: TraceLineIssue[];
  event_count_matches_summary: boolean;
  is_failed_report: boolean;
}

/**
 * Unconditionally audits every trace file in a benchmark run directory —
 * including failed reports (scenario_failed > 0 or any scenario passed === false).
 */
export async function auditBenchmarkTraces(
  summary: BenchmarkGoldenSummary,
  files: File[],
): Promise<BenchmarkArchiveAudit> {
  const cases = new Map((summary.scenarios ?? []).map((c) => [c.scenario_id, c]));
  const traces: Record<string, string> = Object.create(null);
  const fileAudits: Record<string, TraceFileAudit> = Object.create(null);
  const withDigests = summary.trace_digest_algorithm === 'sha256';
  if (summary.trace_digest_algorithm !== undefined && !withDigests) {
    throw new Error('无法识别轨迹摘要算法');
  }
  if (
    withDigests &&
    (!Array.isArray(summary.scenarios) ||
      summary.scenarios.length !== summary.scenario_total - summary.scenario_skipped)
  ) {
    throw new Error('报告的场景清单不完整');
  }
  if (cases.size !== (summary.scenarios?.length ?? 0)) {
    throw new Error('报告存在重复的场景 ID');
  }

  let totalLines = 0;
  let totalValidEvents = 0;
  const allIssues: TraceLineIssue[] = [];

  for (const file of files) {
    const id = file.name.replace(/\.jsonl$/i, '');
    if (Object.hasOwn(traces, id)) {
      throw new Error(file.name + ' 重复');
    }
    const bytes = await file.arrayBuffer();
    const scenarioCase = cases.get(id);
    let shaOk: boolean | null = null;
    if (withDigests && scenarioCase?.trace_sha256 !== undefined) {
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
      shaOk = hex === scenarioCase.trace_sha256;
      if (!shaOk) {
        throw new Error(file.name + ' 的 SHA-256 与报告不符');
      }
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    traces[id] = text;

    // Validate every line unconditionally (JSON syntax + seq + schema), even on failed reports!
    const audit = validateTraceText(id, file.name, text, shaOk);
    fileAudits[id] = audit;
    totalLines += audit.line_count;
    totalValidEvents += audit.valid_event_count;
    allIssues.push(...audit.issues);
  }

  for (const c of cases.values()) {
    if (!withDigests && c.trace_sha256 !== undefined) {
      throw new Error('报告缺少轨迹摘要算法');
    }
    if ((c.passed || c.trace_sha256 !== undefined) && !Object.hasOwn(traces, c.scenario_id)) {
      throw new Error('缺少轨迹文件 ' + c.scenario_id + '.jsonl');
    }
  }

  const isFailedReport =
    summary.scenario_failed > 0 ||
    (Array.isArray(summary.scenarios) && summary.scenarios.some((c) => !c.passed));

  return {
    traces,
    file_audits: fileAudits,
    total_lines: totalLines,
    total_valid_events: totalValidEvents,
    total_issues: allIssues.length,
    issues: allIssues,
    event_count_matches_summary: totalValidEvents === summary.event_count,
    is_failed_report: isFailedReport,
  };
}

// Backward-compatible throwing helper
export async function readBenchmarkTraces(
  summary: BenchmarkGoldenSummary,
  files: File[],
): Promise<Record<string, string>> {
  const audit = await auditBenchmarkTraces(summary, files);
  if (audit.total_issues > 0) {
    const first = audit.issues[0];
    throw new Error(`${first.file_name} 第 ${first.line} 行：${first.detail}`);
  }
  if (!audit.is_failed_report && !audit.event_count_matches_summary) {
    throw new Error('轨迹事件总数与汇总不符');
  }
  return audit.traces;
}
