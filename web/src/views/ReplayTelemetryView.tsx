import { useEffect, useMemo, useRef, useState } from 'react';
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
import { toast } from 'sonner';
import { useMissionsQuery, useRunEventsQuery } from '@/api/queries';
import { parseAporiaTrace, REPO_CONTRACT_FIXTURE_JSONL } from '@/api/traceParser';
import { ReplayArchivePanel } from '@/components/benchmarks/ReplayArchivePanel';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge, cacheHitRate, formatTokens } from '@/components/ui/Primitives';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
  REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
  REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
  REPO_CONTRACT_REPLAY_TRACE_JSON,
  REPO_LATEST_RUN_ID,
} from '@/data/benchmarkFixtures';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type {
  Mission,
  StorageEvent,
  TurnUsageSample,
  UsageLedger,
} from '@/types/aporia';

type TelemetryTurn = Pick<
  TurnUsageSample,
  'seq' | 'turn' | 'usage' | 'cache_break_reason'
> & {
  role?: string;
  model?: string;
  latency_ms?: number;
};

function eventUsageTurns(events: StorageEvent[]): TelemetryTurn[] {
  const turns: TelemetryTurn[] = [];
  for (const ev of events) {
    if (ev.event_type !== 'usage' && ev.event_type !== 'bridge.usage') continue;
    const p = ev.payload;
    const usage = p.usage as UsageLedger | undefined;
    if (
      !usage ||
      typeof usage.input_tokens !== 'number' ||
      typeof usage.output_tokens !== 'number'
    ) {
      continue;
    }
    turns.push({
      seq: ev.sequence,
      turn: typeof p.turn === 'number' ? p.turn : turns.length + 1,
      usage,
      role: typeof p.role === 'string' ? p.role : undefined,
      model: typeof p.model === 'string' ? p.model : undefined,
      latency_ms: typeof p.latency_ms === 'number' ? p.latency_ms : undefined,
      cache_break_reason:
        typeof p.cache_break_reason === 'string' ? p.cache_break_reason : undefined,
    });
  }
  return turns;
}

export function ReplayTelemetryView({ mission }: { mission?: Mission }) {
  const { loadedReplay: imported, setLoadedReplay, blueTeamRules } = useAporiaStore();
  const { missions, isLive } = useMissionsQuery();
  const boundToRun = isLive && Boolean(mission);
  const loadedReplay = boundToRun ? null : imported;
  const liveEvents = useRunEventsQuery(boundToRun ? mission!.run_id : null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const EVENT_PAGE_SIZE = 100;
  const [eventQuery, setEventQuery] = useState('');
  const [eventPage, setEventPage] = useState(1);
  const [copiedLedger, setCopiedLedger] = useState(false);

  const fallbackMission = mission ?? missions[0];

  const activeEvents: StorageEvent[] = boundToRun
    ? liveEvents.data ?? []
    : loadedReplay?.events ?? fallbackMission?.events ?? [];

  const activeUsage = loadedReplay
    ? loadedReplay.usage_total
    : fallbackMission?.usage ?? {
        input_tokens: 0,
        cached_input_tokens: 0,
        uncached_input_tokens: 0,
        output_tokens: 0,
      };

  const activeTurns: TelemetryTurn[] = useMemo(() => {
    if (loadedReplay) return loadedReplay.turn_usage;
    if (boundToRun && !mission?.turn_usage.length) {
      return eventUsageTurns(liveEvents.data ?? []);
    }
    return fallbackMission?.turn_usage ?? [];
  }, [boundToRun, fallbackMission, liveEvents.data, loadedReplay, mission]);

  const selectedTurn = activeTurns.find((t) => t.seq === selectedSeq);
  const hitPct = cacheHitRate(
    activeUsage.cached_input_tokens,
    activeUsage.input_tokens,
  );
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

  useEffect(() => {
    setEventPage(1);
  }, [eventQuery, mission?.run_id, loadedReplay?.source_name]);

  const totalEventPages = Math.max(
    1,
    Math.ceil(filteredEvents.length / EVENT_PAGE_SIZE),
  );
  const safeEventPage = Math.min(eventPage, totalEventPages);
  const pagedEvents = useMemo(
    () =>
      filteredEvents.slice(
        (safeEventPage - 1) * EVENT_PAGE_SIZE,
        safeEventPage * EVENT_PAGE_SIZE,
      ),
    [filteredEvents, safeEventPage],
  );

  const handleFile = async (file: File) => {
    const text = await file.text();
    const parsed = parseAporiaTrace(text, file.name);
    setLoadedReplay(parsed);
    setSelectedSeq(parsed.turn_usage[0]?.seq ?? null);
    toast.success(`已载入轨迹：${file.name}（${parsed.events.length} 条事件）`);
  };

  const handleLoadFixture = (content: string, sourceName: string) => {
    const parsed = parseAporiaTrace(content, sourceName);
    setLoadedReplay(parsed);
    setSelectedSeq(parsed.turn_usage[0]?.seq ?? null);
    toast.success(`已载入样本：${sourceName.split('/').pop()}`);
  };

  const handleCopyLedger = async () => {
    if (!loadedReplay?.replay_ledger) return;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(loadedReplay.replay_ledger, null, 2),
      );
      setCopiedLedger(true);
      toast.success('已复制 Replay Ledger JSON');
      window.setTimeout(() => setCopiedLedger(false), 1600);
    } catch {
      toast.error('复制失败');
    }
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1380px] space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              轨迹回放与前缀缓存诊断
            </h1>
            <p className="font-mono text-[11px] text-muted-foreground">
              {boundToRun
                ? mission!.run_id
                : 'Offline Trace Replay · Prefix Cache Telemetry'}
            </p>
          </div>

          {!boundToRun && (
            <div className="flex flex-wrap items-center gap-1.5">
              {!isLive &&
                (
                  [
                    [
                      'worker_tool_artifact.jsonl',
                      REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
                      `benchmarks/out/${REPO_LATEST_RUN_ID}/traces/worker_tool_artifact.jsonl`,
                    ],
                    [
                      'worker-tool-denied.jsonl',
                      REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
                      'benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl',
                    ],
                    [
                      'idempotent-replay.jsonl',
                      REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
                      'benchmarks/v0.1/fixtures/traces/idempotent-replay.jsonl',
                    ],
                    [
                      'replay-trace.json',
                      REPO_CONTRACT_REPLAY_TRACE_JSON,
                      'contracts/fixtures/replay-trace.json',
                    ],
                    [
                      'worker-events.jsonl',
                      REPO_CONTRACT_FIXTURE_JSONL,
                      'contracts/fixtures/worker-events.jsonl',
                    ],
                  ] as const
                ).map(([label, content, source]) => (
                  <Button
                    key={label}
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => handleLoadFixture(content, source)}
                    className="gap-1 font-mono text-[11px]"
                  >
                    <FileJson className="size-3 text-emerald-500" />
                    {label}
                  </Button>
                ))}

              {loadedReplay && (
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => setLoadedReplay(null)}
                  className="gap-1"
                >
                  <X className="size-3" />
                  退出离线文件
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Replay Mode Archive Panel */}
        {!boundToRun && <ReplayArchivePanel />}

        {/* Zero-Backend Drag & Drop Zone */}
        {!boundToRun && (
          <Card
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
            className={cn(
              'border-dashed transition-colors',
              dragging && 'border-emerald-500 bg-emerald-500/5',
            )}
          >
            <CardContent className="space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-emerald-500">
                    <Upload className="size-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-foreground">
                      {loadedReplay
                        ? `已载入离线轨迹：${loadedReplay.source_name}`
                        : '拖入本地 trace.jsonl 或 aporia inspect JSON 导出文件（0 后端依赖离线复盘）'}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                      {loadedReplay
                        ? `格式: ${loadedReplay.format} · ${loadedReplay.events.length} 条事件 · ${loadedReplay.artifacts.length} 个 Artifact 引用 · runs: ${loadedReplay.run_ids.join(', ')}`
                        : '兼容 Aporia Go storage.Event[] 与 pi-bridge JSON-RPC 2.0 事件帧'}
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
                    e.target.value = '';
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择本地文件
                </Button>
              </div>

              {loadedReplay && loadedReplay.errors.length > 0 && (
                <Alert variant="destructive">
                  <AlertDescription className="font-mono text-[11px]">
                    解析告警 ({loadedReplay.errors.length})：
                    {loadedReplay.errors.slice(0, 2).join(' | ')}
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>
        )}

        {/* Deterministic Replay Invariants */}
        {loadedReplay && loadedReplay.invariants.length > 0 && (
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm font-semibold">
                  回放不变量核验 (Replay Invariants)
                </CardTitle>
                <Badge tone="neutral" mono>
                  {loadedReplay.format}
                </Badge>
                {loadedReplay.terminal_status && (
                  <Badge
                    tone={
                      loadedReplay.terminal_status === 'completed'
                        ? 'verified'
                        : 'warning'
                    }
                    mono
                  >
                    terminal: {loadedReplay.terminal_status}
                  </Badge>
                )}
              </div>
              {(loadedReplay.duplicate_count > 0 || loadedReplay.conflict_count > 0) && (
                <div className="flex items-center gap-2">
                  {loadedReplay.duplicate_count > 0 && (
                    <Badge tone="warning" mono>
                      duplicate: {loadedReplay.duplicate_count}
                    </Badge>
                  )}
                  {loadedReplay.conflict_count > 0 && (
                    <Badge tone="danger" mono>
                      conflict: {loadedReplay.conflict_count}
                    </Badge>
                  )}
                </div>
              )}
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-4">
              {loadedReplay.invariants.map((inv) => {
                const isWarn = inv.severity === 'warn';
                return (
                  <div
                    key={inv.id}
                    className={cn(
                      'rounded-lg border bg-muted/20 p-3',
                      !inv.passed
                        ? 'border-rose-500/50'
                        : isWarn
                          ? 'border-amber-500/40'
                          : 'border-border',
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      {!inv.passed ? (
                        <XCircle className="size-3.5 shrink-0 text-rose-500" />
                      ) : isWarn ? (
                        <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />
                      ) : (
                        <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                      )}
                      <span className="truncate">{inv.label}</span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                      {inv.detail}
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {/* Canonical Replay Ledger */}
        {loadedReplay?.replay_ledger && (
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm font-semibold">
                  Replay Ledger（对齐 aporia replay -trace 输出）
                </CardTitle>
                <Badge tone="verified" mono>
                  replay-ledger.schema.json
                </Badge>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void handleCopyLedger()}
                className="gap-1.5"
              >
                {copiedLedger ? (
                  <Check className="size-3 text-emerald-500" />
                ) : (
                  <Copy className="size-3" />
                )}
                {copiedLedger ? '已复制' : '复制 Ledger JSON'}
              </Button>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-2.5 font-mono text-[11px] sm:grid-cols-4 lg:grid-cols-7">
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
                label="bypass/net/exec"
                value={`${loadedReplay.replay_ledger.gate_bypass_count}/${loadedReplay.replay_ledger.network_access_count}/${loadedReplay.replay_ledger.tool_execution_count}`}
                accent={
                  loadedReplay.replay_ledger.gate_bypass_count === 0 &&
                  loadedReplay.replay_ledger.network_access_count === 0 &&
                  loadedReplay.replay_ledger.tool_execution_count === 0
                }
              />
            </CardContent>
          </Card>
        )}

        {/* 5-Column Token Ledger + Prefix Cache Flame Bar */}
        <section className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <MetricCard label="总输入 input" value={formatTokens(activeUsage.input_tokens)} />
            <MetricCard
              label="缓存命中 cached"
              value={formatTokens(activeUsage.cached_input_tokens)}
              tone="emerald"
            />
            <MetricCard
              label="未命中 uncached"
              value={formatTokens(activeUsage.uncached_input_tokens)}
              tone="amber"
            />
            <MetricCard label="模型输出 output" value={formatTokens(activeUsage.output_tokens)} />
            <MetricCard
              label="Prefix Cache 命中率"
              value={`${hitPct}%`}
              tone={hitPct >= 65 ? 'emerald' : 'amber'}
            />
          </div>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
              <div>
                <CardTitle className="text-sm font-semibold">
                  Prefix Cache 逐轮诊断火焰条
                </CardTitle>
                <CardDescription className="mt-0.5 text-xs">
                  点击任意柱体查看该轮缓存击穿原因；翡翠绿为 cached_input，深灰为 uncached_input。
                </CardDescription>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-full bg-emerald-500" />
                  cached_input
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-full bg-zinc-400 dark:bg-zinc-600" />
                  uncached_input
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {activeTurns.length === 0 ? (
                <div className="rounded-md border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
                  当前轨迹无逐轮 usage 采样数据。
                </div>
              ) : (
                <div className="flex h-44 items-end justify-start gap-2.5 overflow-x-auto border-b border-border pb-3 pt-4">
                  {activeTurns.map((sample) => {
                    const totalH = Math.max(
                      14,
                      Math.round((sample.usage.input_tokens / maxTurnInput) * 100),
                    );
                    const cachedShare =
                      sample.usage.input_tokens > 0
                        ? (sample.usage.cached_input_tokens / sample.usage.input_tokens) * 100
                        : 0;
                    const uncachedShare = 100 - cachedShare;
                    const isSelected = selectedSeq === sample.seq;
                    const hasBreak = Boolean(sample.cache_break_reason);

                    return (
                      <button
                        key={`${sample.turn}-${sample.seq}`}
                        type="button"
                        onClick={() => setSelectedSeq(sample.seq)}
                        className="flex h-full w-12 shrink-0 flex-col items-center justify-end gap-1.5 cursor-pointer"
                      >
                        <div className="relative flex w-full flex-1 items-end">
                          <div
                            className={cn(
                              'flex w-full flex-col overflow-hidden rounded-sm transition-all',
                              isSelected
                                ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
                                : hasBreak
                                  ? 'ring-1 ring-amber-500 ring-offset-1 ring-offset-background'
                                  : '',
                            )}
                            style={{ height: `${totalH}%` }}
                          >
                            <div
                              className="bg-zinc-400 dark:bg-zinc-600"
                              style={{ height: `${uncachedShare}%` }}
                            />
                            <div
                              className="bg-emerald-500"
                              style={{ height: `${cachedShare}%` }}
                            />
                          </div>
                        </div>
                        <span
                          className={cn(
                            'font-mono text-[10px] tabular-nums',
                            hasBreak
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-muted-foreground',
                          )}
                        >
                          T{sample.turn}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedTurn && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3.5 text-xs">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono">
                      <span className="font-semibold text-foreground">
                        Turn {selectedTurn.turn}
                      </span>
                      {selectedTurn.role && (
                        <Badge tone="neutral" mono>
                          {selectedTurn.role}
                        </Badge>
                      )}
                      <span className="text-muted-foreground">
                        seq #{selectedTurn.seq}
                        {selectedTurn.model && ` · ${selectedTurn.model}`}
                        {selectedTurn.latency_ms !== undefined &&
                          ` · ${selectedTurn.latency_ms}ms`}
                      </span>
                    </div>
                    {selectedTurn.cache_break_reason && (
                      <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                        <AlertTriangle className="size-3.5" />
                        <span>缓存前缀破坏告警：{selectedTurn.cache_break_reason}</span>
                      </div>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    cached {formatTokens(selectedTurn.usage.cached_input_tokens)} / uncached{' '}
                    {formatTokens(selectedTurn.usage.uncached_input_tokens)} / out{' '}
                    {formatTokens(selectedTurn.usage.output_tokens)}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        {/* Paginated EventLog Ledger */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-foreground">
              EventLog 账本明细 ({filteredEvents.length})
            </h2>
            <Input
              value={eventQuery}
              onChange={(e) => setEventQuery(e.target.value)}
              placeholder="过滤 event_type / event_id…"
              className="h-8 w-full text-xs sm:w-72"
            />
          </div>

          <Card className="overflow-hidden">
            {boundToRun && liveEvents.isLoading ? (
              <div className="space-y-2 p-4">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-3/4" />
              </div>
            ) : (
              <div className="divide-y divide-border">
                {filteredEvents.length === 0 && (
                  <p className="p-8 text-center text-xs text-muted-foreground">
                    {boundToRun && liveEvents.isError
                      ? '读取任务事件失败'
                      : '暂无匹配的事件记录'}
                  </p>
                )}
                {pagedEvents.map((ev, idx) => {
                  const rowKey = `${(safeEventPage - 1) * EVENT_PAGE_SIZE + idx}-${ev.sequence}-${ev.event_id}`;
                  const open = expandedEventId === rowKey;
                  return (
                    <div key={rowKey}>
                      <button
                        type="button"
                        onClick={() => setExpandedEventId(open ? null : rowKey)}
                        className="flex w-full items-center justify-between gap-4 px-4 py-2.5 text-left transition-colors hover:bg-muted/40 cursor-pointer"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono text-xs">
                          <span className="w-10 shrink-0 text-muted-foreground tabular-nums">
                            #{ev.sequence}
                          </span>
                          <span className="font-medium text-foreground">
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
                            <Badge tone="neutral" mono>
                              {ev.payload.actor}
                            </Badge>
                          )}
                          {typeof ev.payload.replay_outcome === 'string' && (
                            <Badge
                              tone={
                                ev.payload.replay_outcome === 'conflict'
                                  ? 'danger'
                                  : 'warning'
                              }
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
                                ev.payload.status === 'conflict' ||
                                ev.payload.status === 'failed'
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
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                          E{ev.epoch} · {ev.event_id}
                        </span>
                      </button>

                      {open && (
                        <div className="space-y-3 border-t border-border bg-muted/20 p-4">
                          <pre className="overflow-x-auto rounded-md border border-border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-100">
                            {JSON.stringify(ev.payload, null, 2)}
                          </pre>
                          {ev.artifact_refs?.map((ref) => (
                            <div
                              key={ref.artifact_hash}
                              className="space-y-2 rounded-md border border-border bg-card p-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  sha256:{ref.artifact_hash}
                                </span>
                                <span className="text-muted-foreground">
                                  {ref.byte_size} B · {ref.media_type ?? 'octet-stream'} ·{' '}
                                  {ref.redaction_state ?? 'raw'}
                                </span>
                              </div>
                              <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-foreground">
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
            )}

            {filteredEvents.length > EVENT_PAGE_SIZE && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
                <span className="font-mono text-[11px] tabular-nums">
                  第 {safeEventPage} / {totalEventPages} 页 · 共 {filteredEvents.length} 条
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={safeEventPage <= 1}
                    onClick={() => setEventPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={safeEventPage >= totalEventPages}
                    onClick={() => setEventPage((p) => Math.min(totalEventPages, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </section>

        {/* Blue-Team Detection Regression Panel (non-live preview only) */}
        {!isLive && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="size-4 text-emerald-500" />
                <h2 className="text-sm font-semibold text-foreground">
                  蓝队检测规则回归自检矩阵
                </h2>
                <Badge tone="neutral" mono>
                  v0.3 Preview
                </Badge>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <RefreshCw className="size-3" />
                完整遥测与误报/漏报归因
              </span>
            </div>

            <Card className="overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>规则 ID</TableHead>
                    <TableHead>引擎</TableHead>
                    <TableHead>规则说明</TableHead>
                    <TableHead>召回率</TableHead>
                    <TableHead>误报 / 漏报</TableHead>
                    <TableHead>数据源状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {blueTeamRules.map((r) => (
                    <TableRow key={r.rule_id}>
                      <TableCell className="font-mono text-xs font-medium">
                        {r.rule_id}
                      </TableCell>
                      <TableCell>
                        <Badge tone="neutral" mono>
                          {r.engine}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {r.title}
                      </TableCell>
                      <TableCell className="font-mono text-xs font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                        {r.recall_pct.toFixed(1)}%
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        FP {r.false_positives} / FN {r.false_negatives}
                      </TableCell>
                      <TableCell>
                        <Badge
                          tone={r.datasource_status === 'connected' ? 'verified' : 'warning'}
                          mono
                        >
                          {r.datasource_status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          </section>
        )}
      </div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'emerald' | 'amber';
}) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
        <div
          className={cn(
            'font-mono text-xl font-semibold tabular-nums',
            tone === 'emerald'
              ? 'text-emerald-600 dark:text-emerald-400'
              : tone === 'amber'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-foreground',
          )}
        >
          {value}
        </div>
      </CardContent>
    </Card>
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
    <div className="rounded-md border border-border bg-muted/30 p-2.5">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div
        className={cn(
          'mt-1 text-sm font-semibold tabular-nums',
          accent ? 'text-emerald-600 dark:text-emerald-400' : 'text-foreground',
        )}
      >
        {value}
      </div>
    </div>
  );
}
