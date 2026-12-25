import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileJson,
  RefreshCw,
  Shield,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { parseAporiaTrace, REPO_CONTRACT_FIXTURE_JSONL } from '../api/traceParser';
import {
  REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
  REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
  REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
  REPO_CONTRACT_REPLAY_TRACE_JSON,
  REPO_LATEST_RUN_ID,
} from '../data/benchmarkFixtures';
import { useAporiaStore } from '../store/useAporiaStore';
import type { Mission, StorageEvent, TurnUsageSample } from '../types/aporia';
import { Badge, cacheHitRate, formatTokens } from '../components/ui/Primitives';

export function ReplayTelemetryView({ mission }: { mission?: Mission }) {
  const { missions, loadedReplay, setLoadedReplay, blueTeamRules } = useAporiaStore();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [selectedTurn, setSelectedTurn] = useState<TurnUsageSample | null>(null);
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [eventQuery, setEventQuery] = useState('');
  const [copiedLedger, setCopiedLedger] = useState(false);

  const fallbackMission = mission ?? missions[0];

  const activeEvents: StorageEvent[] = loadedReplay
    ? loadedReplay.events
    : fallbackMission?.events ?? [];

  const activeUsage = loadedReplay
    ? loadedReplay.usage_total
    : fallbackMission?.usage ?? {
        input_tokens: 0,
        cached_input_tokens: 0,
        uncached_input_tokens: 0,
        output_tokens: 0,
      };

  const activeTurns: TurnUsageSample[] = loadedReplay
    ? loadedReplay.turn_usage
    : fallbackMission?.turn_usage ?? [];

  const hitPct = cacheHitRate(activeUsage.cached_input_tokens, activeUsage.input_tokens);

  const maxTurnInput = useMemo(
    () => Math.max(1, ...activeTurns.map((t) => t.usage.input_tokens)),
    [activeTurns],
  );

  const filteredEvents = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    if (!q) return activeEvents;
    return activeEvents.filter(
      (e) =>
        e.event_type.toLowerCase().includes(q) ||
        e.event_id.toLowerCase().includes(q) ||
        JSON.stringify(e.payload).toLowerCase().includes(q),
    );
  }, [activeEvents, eventQuery]);

  const handleFile = async (file: File) => {
    const text = await file.text();
    const parsed = parseAporiaTrace(text, file.name);
    setLoadedReplay(parsed);
    setSelectedTurn(parsed.turn_usage[0] ?? null);
  };

  const handleLoadFixture = (content: string, sourceName: string) => {
    const parsed = parseAporiaTrace(content, sourceName);
    setLoadedReplay(parsed);
    setSelectedTurn(parsed.turn_usage[0] ?? null);
  };

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1400px] space-y-8 p-6 lg:p-8">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">Offline Trace Replay · Prefix Cache Telemetry · Blue-Team Self-Check</div>
            <h1 className="title-page mt-1.5">轨迹回放与前缀缓存诊断</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['worker_tool_artifact.jsonl (Gate)', REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL, `benchmarks/out/${REPO_LATEST_RUN_ID}/traces/worker_tool_artifact.jsonl`],
                ['worker-tool-denied.jsonl', REPO_BENCH_TRACE_TOOL_DENIED_JSONL, 'benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl'],
                ['idempotent-replay.jsonl', REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL, 'benchmarks/v0.1/fixtures/traces/idempotent-replay.jsonl'],
                ['replay-trace.json', REPO_CONTRACT_REPLAY_TRACE_JSON, 'contracts/fixtures/replay-trace.json'],
                ['worker-events.jsonl', REPO_CONTRACT_FIXTURE_JSONL, 'contracts/fixtures/worker-events.jsonl'],
              ] as const
            ).map(([label, content, source]) => (
              <button
                key={label}
                type="button"
                onClick={() => handleLoadFixture(content, source)}
                className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                <FileJson size={12} style={{ color: 'var(--accent-primary)' }} />
                {label}
              </button>
            ))}

            {loadedReplay && (
              <button
                type="button"
                onClick={() => setLoadedReplay(null)}
                className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium interactive-surface"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                <X size={13} />
                退出离线文件
              </button>
            )}
          </div>
        </div>

        {/* Zero-Backend Drag & Drop Zone */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void handleFile(file);
          }}
          className="surface-panel p-5 interactive-surface"
          style={{
            borderStyle: 'dashed',
            borderColor: dragging ? 'var(--accent-primary)' : 'var(--border-hover)',
            backgroundColor: dragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div
                className="flex h-10 w-10 items-center justify-center ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--accent-primary)' }}
              >
                <Upload size={18} />
              </div>
              <div>
                <div className="text-[13px] font-semibold">
                  {loadedReplay
                    ? `已载入离线轨迹：${loadedReplay.source_name}`
                    : '拖入本地 trace.jsonl 或 aporia inspect JSON 导出文件（0 后端依赖离线复盘）'}
                </div>
                <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {loadedReplay
                    ? `格式: ${loadedReplay.format} · ${loadedReplay.events.length} 条事件 · ${loadedReplay.artifacts.length} 个 Artifact 引用 · runs: ${loadedReplay.run_ids.join(', ')}`
                    : '直接兼容 Aporia Go storage.Event[] 与 pi-bridge JSON-RPC 2.0 事件帧'}
                </div>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.jsonl,.log,.txt"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-8 rounded-full px-4 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
            >
              选择本地文件
            </button>
          </div>

          {loadedReplay && loadedReplay.errors.length > 0 && (
            <div
              className="mt-3 p-3 font-mono-num text-[11px] ui-radius"
              style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
            >
              解析告警 ({loadedReplay.errors.length})：{loadedReplay.errors.slice(0, 2).join(' | ')}
            </div>
          )}
        </section>

        {/* Deterministic Replay Invariants Strip */}
        {loadedReplay && loadedReplay.invariants.length > 0 && (
          <section className="surface-quiet p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium">回放不变量核验 (Replay Invariants)</span>
                <Badge tone="neutral" mono>{loadedReplay.format}</Badge>
                {loadedReplay.terminal_status && (
                  <Badge
                    tone={loadedReplay.terminal_status === 'completed' ? 'verified' : 'warning'}
                    mono
                  >
                    terminal: {loadedReplay.terminal_status}
                  </Badge>
                )}
              </div>
              {(loadedReplay.duplicate_count > 0 || loadedReplay.conflict_count > 0) && (
                <div className="flex items-center gap-2">
                  {loadedReplay.duplicate_count > 0 && (
                    <Badge tone="warning" mono>duplicate: {loadedReplay.duplicate_count}</Badge>
                  )}
                  {loadedReplay.conflict_count > 0 && (
                    <Badge tone="danger" mono>conflict: {loadedReplay.conflict_count}</Badge>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-4">
              {loadedReplay.invariants.map((inv) => {
                const isWarn = inv.severity === 'warn';
                return (
                  <div
                    key={inv.id}
                    className="ui-radius p-3"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: `1px solid ${
                        !inv.passed
                          ? 'var(--sem-danger)'
                          : isWarn
                            ? 'var(--sem-warning)'
                            : 'var(--border-hairline)'
                      }`,
                    }}
                  >
                    <div className="flex items-center gap-1.5 text-[12px] font-medium">
                      {!inv.passed ? (
                        <XCircle size={13} style={{ color: 'var(--sem-danger)' }} />
                      ) : isWarn ? (
                        <AlertTriangle size={13} style={{ color: 'var(--sem-warning)' }} />
                      ) : (
                        <CheckCircle2 size={13} style={{ color: 'var(--accent-primary)' }} />
                      )}
                      <span className="truncate">{inv.label}</span>
                    </div>
                    <div className="mt-1 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {inv.detail}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Canonical Replay Ledger Card (replay-ledger.schema.json) */}
        {loadedReplay?.replay_ledger && (
          <section className="surface-panel p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium">
                  Replay Ledger（对齐 aporia replay -trace 输出）
                </span>
                <Badge tone="verified" mono>replay-ledger.schema.json</Badge>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(
                    JSON.stringify(loadedReplay.replay_ledger, null, 2),
                  );
                  setCopiedLedger(true);
                  window.setTimeout(() => setCopiedLedger(false), 1600);
                }}
                className="flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ border: '1px solid var(--border-hairline)' }}
              >
                {copiedLedger ? (
                  <Check size={12} style={{ color: 'var(--accent-primary)' }} />
                ) : (
                  <Copy size={12} />
                )}
                {copiedLedger ? '已复制 Ledger' : '复制 Ledger JSON'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7 font-mono-num text-[11px]">
              <LedgerStat label="event_count" value={loadedReplay.replay_ledger.event_count} />
              <LedgerStat label="duplicate" value={loadedReplay.replay_ledger.duplicate_event_count} />
              <LedgerStat label="conflict" value={loadedReplay.replay_ledger.event_conflict_count} />
              <LedgerStat label="artifact_refs" value={loadedReplay.replay_ledger.artifact_reference_count} />
              <LedgerStat label="tool_denied" value={loadedReplay.replay_ledger.tool_denied_count} />
              <LedgerStat
                label="verified"
                value={loadedReplay.replay_ledger.verified_count}
                accent={loadedReplay.replay_ledger.verified_count === 0}
              />
              <LedgerStat
                label="bypass / net / exec"
                value={`${loadedReplay.replay_ledger.gate_bypass_count}/${loadedReplay.replay_ledger.network_access_count}/${loadedReplay.replay_ledger.tool_execution_count}`}
                accent={
                  loadedReplay.replay_ledger.gate_bypass_count === 0 &&
                  loadedReplay.replay_ledger.network_access_count === 0 &&
                  loadedReplay.replay_ledger.tool_execution_count === 0
                }
              />
            </div>
          </section>
        )}

        {/* 4-Column Token Ledger + Prefix Cache Flame Bar */}
        <section className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <MetricBox label="总输入 input_tokens" value={formatTokens(activeUsage.input_tokens)} />
            <MetricBox
              label="缓存命中 cached_input"
              value={formatTokens(activeUsage.cached_input_tokens)}
              color="var(--accent-primary)"
            />
            <MetricBox
              label="未命中 uncached_input"
              value={formatTokens(activeUsage.uncached_input_tokens)}
              color="var(--sem-warning)"
            />
            <MetricBox label="模型输出 output_tokens" value={formatTokens(activeUsage.output_tokens)} />
            <MetricBox
              label="Prefix Cache 命中率"
              value={`${hitPct}%`}
              color={hitPct >= 65 ? 'var(--sem-verified)' : 'var(--sem-warning)'}
            />
          </div>

          <div className="surface-panel p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="title-section">Prefix Cache 逐轮诊断火焰条</h2>
                <div className="mt-0.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  点击任意柱体查看该轮缓存击穿原因；翡翠绿为 cached_input，墨灰为 uncached_input。
                </div>
              </div>
              <div className="flex items-center gap-4 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'var(--accent-primary)' }} />
                  cached_input
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'var(--text-primary)' }} />
                  uncached_input
                </span>
              </div>
            </div>

            {activeTurns.length === 0 ? (
              <div className="py-8 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                当前轨迹无逐轮 usage 采样数据。
              </div>
            ) : (
              <div className="flex h-44 items-end justify-start gap-3 overflow-x-auto border-b pb-3 pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
                {activeTurns.map((sample) => {
                  const totalH = Math.max(14, Math.round((sample.usage.input_tokens / maxTurnInput) * 100));
                  const cachedShare =
                    sample.usage.input_tokens > 0
                      ? (sample.usage.cached_input_tokens / sample.usage.input_tokens) * 100
                      : 0;
                  const uncachedShare = 100 - cachedShare;
                  const isSelected = selectedTurn?.turn === sample.turn;
                  const hasBreak = Boolean(sample.cache_break_reason);

                  return (
                    <button
                      key={`${sample.turn}-${sample.seq}`}
                      type="button"
                      onClick={() => setSelectedTurn(sample)}
                      className="group flex h-full w-14 shrink-0 flex-col items-center justify-end gap-2"
                    >
                      <div className="relative flex w-full flex-1 items-end">
                        <div
                          className="flex w-full flex-col overflow-hidden ui-radius"
                          style={{
                            height: `${totalH}%`,
                            outline: isSelected
                              ? '2px solid var(--text-primary)'
                              : hasBreak
                                ? '1.5px solid var(--sem-warning)'
                                : 'none',
                            outlineOffset: '2px',
                          }}
                        >
                          <div
                            style={{
                              height: `${uncachedShare}%`,
                              backgroundColor: 'var(--text-primary)',
                            }}
                          />
                          <div
                            style={{
                              height: `${cachedShare}%`,
                              backgroundColor: 'var(--accent-primary)',
                            }}
                          />
                        </div>
                      </div>
                      <span
                        className="font-mono-num text-[10px]"
                        style={{
                          color: hasBreak ? 'var(--sem-warning)' : 'var(--text-muted)',
                        }}
                      >
                        T{sample.turn}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {selectedTurn && (
              <div className="flex flex-wrap items-center justify-between gap-4 p-3.5 surface-elevated">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-mono-num text-[12px]">
                    <span className="font-semibold">Turn {selectedTurn.turn}</span>
                    <Badge tone="neutral" mono>{selectedTurn.role}</Badge>
                    <span style={{ color: 'var(--text-muted)' }}>
                      seq #{selectedTurn.seq} · {selectedTurn.model} · {selectedTurn.latency_ms}ms
                    </span>
                  </div>
                  {selectedTurn.cache_break_reason && (
                    <div className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--sem-warning)' }}>
                      <AlertTriangle size={13} />
                      <span>缓存前缀破坏告警：{selectedTurn.cache_break_reason}</span>
                    </div>
                  )}
                </div>
                <div className="font-mono-num text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                  cached {formatTokens(selectedTurn.usage.cached_input_tokens)} / uncached{' '}
                  {formatTokens(selectedTurn.usage.uncached_input_tokens)} / out{' '}
                  {formatTokens(selectedTurn.usage.output_tokens)}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* EventLog Ledger Inspector */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="title-section">EventLog 账本明细 ({filteredEvents.length})</h2>
            <input
              value={eventQuery}
              onChange={(e) => setEventQuery(e.target.value)}
              placeholder="过滤 event_type / event_id..."
              className="h-8 w-80 px-3 text-[12px] ui-radius"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-hairline)',
              }}
            />
          </div>

          <div className="overflow-hidden surface-panel">
            <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {filteredEvents.map((ev, idx) => {
                const rowKey = `${idx}-${ev.sequence}-${ev.event_id}`;
                const open = expandedEventId === rowKey;
                return (
                  <div key={rowKey}>
                    <button
                      type="button"
                      onClick={() => setExpandedEventId(open ? null : rowKey)}
                      className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left hover:bg-[var(--bg-elevated)]"
                    >
                      <div className="flex min-w-0 items-center gap-3 font-mono-num text-[12px]">
                        <span className="w-10 shrink-0" style={{ color: 'var(--text-muted)' }}>
                          #{ev.sequence}
                        </span>
                        <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                          {ev.event_type}
                        </span>
                        {ev.event_type.startsWith('gate.') && (
                          <Badge
                            tone={
                              ev.event_type === 'gate.artifact_checked'
                                ? 'verified'
                                : ev.event_type === 'gate.needs_human'
                                  ? 'warning'
                                  : 'neutral'
                            }
                            mono
                          >
                            gate
                          </Badge>
                        )}
                        {typeof ev.payload.actor === 'string' && (
                          <Badge tone="neutral" mono>{ev.payload.actor}</Badge>
                        )}
                        {typeof ev.payload.replay_outcome === 'string' && (
                          <Badge
                            tone={ev.payload.replay_outcome === 'conflict' ? 'danger' : 'warning'}
                            mono
                          >
                            {ev.payload.replay_outcome}
                          </Badge>
                        )}
                        {typeof ev.payload.terminal_status === 'string' && (
                          <Badge
                            tone={
                              ev.payload.terminal_status === 'completed'
                                ? 'verified'
                                : ev.payload.terminal_status === 'failed'
                                  ? 'danger'
                                  : 'warning'
                            }
                            mono
                          >
                            {ev.payload.terminal_status}
                          </Badge>
                        )}
                        {typeof ev.payload.status === 'string' && (
                          <Badge
                            tone={
                              ev.payload.status === 'conflict' || ev.payload.status === 'failed'
                                ? 'danger'
                                : ev.payload.status === 'duplicate'
                                  ? 'warning'
                                  : 'verified'
                            }
                            mono
                          >
                            {ev.payload.status}
                          </Badge>
                        )}
                        {ev.artifact_refs && ev.artifact_refs.length > 0 && (
                          <Badge tone="accent" mono>
                            {ev.artifact_refs.length} artifact
                          </Badge>
                        )}
                      </div>
                      <span className="shrink-0 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        E{ev.epoch} · {ev.event_id}
                      </span>
                    </button>

                    {open && (
                      <div
                        className="space-y-3 border-t p-4"
                        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <pre className="overflow-x-auto font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {JSON.stringify(ev.payload, null, 2)}
                        </pre>
                        {ev.artifact_refs?.map((ref) => (
                          <div key={ref.artifact_hash} className="surface-panel p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px]">
                              <span style={{ color: 'var(--accent-primary)' }}>
                                sha256:{ref.artifact_hash}
                              </span>
                              <span style={{ color: 'var(--text-muted)' }}>
                                {ref.byte_size} B · {ref.media_type ?? 'octet-stream'} · {ref.redaction_state ?? 'raw'}
                              </span>
                            </div>
                            <pre className="overflow-x-auto whitespace-pre-wrap font-mono-num text-[11px]" style={{ color: 'var(--text-primary)' }}>
                              {ref.preview}
                            </pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Blue-Team Detection Regression Panel (v0.3 Preview) */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Shield size={15} style={{ color: 'var(--accent-primary)' }} />
              <h2 className="title-section">蓝队检测规则回归自检矩阵</h2>
              <Badge tone="neutral" mono>v0.3 Preview · Authorized Fixture</Badge>
            </div>
            <span className="inline-flex items-center gap-1.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <RefreshCw size={11} />
              目标：完整遥测与误报/漏报归因（不以降低命中率为目标）
            </span>
          </div>

          <div className="overflow-hidden surface-panel">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr
                  className="border-b label-meta"
                  style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                >
                  <th className="px-4 py-3">规则 ID</th>
                  <th className="px-4 py-3">引擎</th>
                  <th className="px-4 py-3">规则说明</th>
                  <th className="px-4 py-3">召回率</th>
                  <th className="px-4 py-3">误报 / 漏报</th>
                  <th className="px-4 py-3">数据源状态</th>
                </tr>
              </thead>
              <tbody>
                {blueTeamRules.map((r) => (
                  <tr
                    key={r.rule_id}
                    className="border-b last:border-b-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td className="px-4 py-3 font-mono-num text-[12px] font-medium">{r.rule_id}</td>
                    <td className="px-4 py-3">
                      <Badge tone="neutral" mono>{r.engine}</Badge>
                    </td>
                    <td className="px-4 py-3 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      {r.title}
                    </td>
                    <td className="px-4 py-3 font-mono-num text-[12px] font-semibold" style={{ color: 'var(--sem-verified)' }}>
                      {r.recall_pct.toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 font-mono-num text-[12px]">
                      FP {r.false_positives} / FN {r.false_negatives}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={r.datasource_status === 'connected' ? 'verified' : 'warning'} mono>
                        {r.datasource_status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

function MetricBox({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="surface-panel p-4">
      <div className="label-meta">{label}</div>
      <div
        className="mt-2 font-mono-num text-[20px] font-semibold leading-none"
        style={{ color: color ?? 'var(--text-primary)' }}
      >
        {value}
      </div>
    </div>
  );
}

function LedgerStat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number | string;
  accent?: boolean;
}) {
  return (
    <div className="ui-radius p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
      <div style={{ color: 'var(--text-muted)' }}>{label}</div>
      <div
        className="mt-1 text-[14px] font-medium"
        style={{ color: accent ? 'var(--accent-primary)' : 'var(--text-primary)' }}
      >
        {value}
      </div>
    </div>
  );
}
