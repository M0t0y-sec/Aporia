import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Cpu,
  Download,
  Maximize2,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { fetchMissionReportMarkdown } from '@/api/client';
import { useRunEventsQuery } from '@/api/queries';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { MissionActions } from '@/components/ui/MissionActions';
import {
  Badge,
  CoverageRing,
  formatTokens,
  getMissionFailureReason,
  MissionStatusIndicator,
  SeverityBadge,
  StatusDot,
  VerificationBadge,
} from '@/components/ui/Primitives';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { Mission } from '@/types/aporia';

const EVENT_SOURCES = ['all', 'planner', 'worker', 'verifier', 'guard', 'bridge'] as const;

function eventCategory(
  eventType: string,
): { label: string; tone: 'accent' | 'verified' | 'warning' | 'danger' | 'muted' } {
  if (eventType.startsWith('verifier.')) return { label: 'Verifier', tone: 'verified' };
  if (eventType.startsWith('guard.')) return { label: 'Guard', tone: 'warning' };
  if (eventType.startsWith('planner.')) return { label: 'Planner', tone: 'accent' };
  if (eventType.startsWith('controller.')) return { label: 'Controller', tone: 'danger' };
  if (eventType.startsWith('bridge.')) return { label: 'Bridge', tone: 'muted' };
  return { label: 'System', tone: 'muted' };
}

export function MissionOverviewView({ mission }: { mission: Mission }) {
  const { setMissionView, health, settings } = useAporiaStore();
  const liveEventsQuery = useRunEventsQuery(mission.run_id);
  const isLive = health.mode === 'live';

  const [eventFilter, setEventFilter] = useState<(typeof EVENT_SOURCES)[number]>('all');
  const [eventQuery, setEventQuery] = useState('');
  const [visibleEventLimit, setVisibleEventLimit] = useState(100);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setVisibleEventLimit(100);
  }, [mission.run_id, eventFilter, eventQuery]);

  const highRisk = mission.findings.filter(
    (f) => f.severity === 'critical' || f.severity === 'high',
  );

  const avgCoverage =
    mission.assets.length > 0
      ? Math.round(
          mission.assets.reduce((a, b) => a + b.coverage_pct, 0) / mission.assets.length,
        )
      : 0;
  const verifiedFindingsCount = mission.findings.filter(
    (f) => f.verification_level >= 3,
  ).length;
  const pendingHypothesesCount = mission.hypotheses.filter(
    (h) => h.state === 'open' || h.state === 'parked',
  ).length;

  const funnel = useMemo(
    () => [
      {
        level: 'L0',
        label: 'Hypothesis',
        count: mission.findings.filter((f) => f.verification_level >= 0).length,
        barClass: 'bg-zinc-500',
        textClass: 'text-muted-foreground',
      },
      {
        level: 'L1',
        label: 'Provenance',
        count: mission.findings.filter((f) => f.verification_level >= 1).length,
        barClass: 'bg-zinc-400',
        textClass: 'text-foreground/80',
      },
      {
        level: 'L2',
        label: 'Receipt',
        count: mission.findings.filter((f) => f.verification_level >= 2).length,
        barClass: 'bg-amber-500',
        textClass: 'text-amber-600 dark:text-amber-400',
      },
      {
        level: 'L3',
        label: 'Retest',
        count: mission.findings.filter((f) => f.verification_level >= 3).length,
        barClass: 'bg-emerald-500/80',
        textClass: 'text-emerald-600 dark:text-emerald-400',
      },
      {
        level: 'L4',
        label: 'Refuter',
        count: mission.findings.filter((f) => f.verification_level >= 4).length,
        barClass: 'bg-emerald-500',
        textClass: 'text-emerald-600 dark:text-emerald-400',
      },
    ],
    [mission.findings],
  );

  const sourceEvents = isLive && liveEventsQuery.data ? liveEventsQuery.data : mission.events;

  const filteredEvents = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    return sourceEvents
      .filter((e) => {
        if (eventFilter !== 'all' && !e.event_type.startsWith(`${eventFilter}.`)) {
          return false;
        }
        if (!q) return true;
        return (
          e.event_type.toLowerCase().includes(q) ||
          JSON.stringify(e.payload).toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.sequence ?? 0) - (a.sequence ?? 0));
  }, [eventFilter, eventQuery, sourceEvents]);

  const visibleEvents = useMemo(
    () => filteredEvents.slice(0, visibleEventLimit),
    [filteredEvents, visibleEventLimit],
  );

  const handleExportReport = async () => {
    if (!isLive) return;
    setExporting(true);
    try {
      const md = await fetchMissionReportMarkdown(mission.mission_id, settings.api_base_url);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${mission.name}-pentest-report.md`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`已导出 Markdown 报告（${mission.name}-pentest-report.md）`);
    } catch (err) {
      toast.error(`导出渗透报告失败：${(err as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1440px] space-y-6 p-6">
        {/* Top Situation Card */}
        <Card>
          <CardContent className="space-y-4 p-5">
            <div className="flex flex-col justify-between gap-5 xl:flex-row xl:items-center">
              <div className="max-w-3xl space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                    Mission Goal
                  </span>
                  <MissionStatusIndicator status={mission.status} />
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {mission.run_id}
                  </span>
                </div>
                <p className="text-sm font-medium leading-relaxed text-foreground">
                  {mission.goal}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-5">
                <div className="flex items-center gap-2.5">
                  <CoverageRing pct={avgCoverage} size={36} stroke={3} />
                  <div>
                    <div className="text-[11px] text-muted-foreground">资产覆盖</div>
                    <div className="font-mono text-sm font-semibold tabular-nums">
                      {avgCoverage}%
                    </div>
                  </div>
                </div>

                <div className="border-l border-border pl-5">
                  <div className="text-[11px] text-muted-foreground">已验证 / 总发现</div>
                  <div className="font-mono text-sm font-semibold tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {verifiedFindingsCount}
                    </span>
                    <span className="mx-1 font-normal text-muted-foreground">/</span>
                    {mission.findings.length}
                  </div>
                </div>

                <div className="border-l border-border pl-5">
                  <div className="text-[11px] text-muted-foreground">待复核假设</div>
                  <div className="font-mono text-sm font-semibold tabular-nums">
                    {pendingHypothesesCount}
                  </div>
                </div>

                <div className="border-l border-border pl-5">
                  <div className="text-[11px] text-muted-foreground">剩余预算 / 墙钟</div>
                  <div className="font-mono text-sm font-semibold tabular-nums">
                    ${(mission.roe.max_budget_usd - mission.roe.spent_usd).toFixed(2)}
                    <span className="mx-1.5 font-normal text-muted-foreground">·</span>
                    {mission.roe.deadline_minutes - mission.roe.elapsed_minutes}m
                  </div>
                </div>

                <div className="border-l border-border pl-5">
                  <div className="text-[11px] text-muted-foreground">Epoch / Seq</div>
                  <div className="font-mono text-sm font-semibold tabular-nums">
                    E{mission.epoch}{' '}
                    <span className="font-normal text-muted-foreground">/</span> #
                    {mission.current_seq}
                  </div>
                </div>
              </div>
            </div>

            {mission.status === 'failed' && (
              <Alert variant="destructive">
                <AlertTitle>任务执行失败</AlertTitle>
                <AlertDescription className="break-words font-mono text-xs">
                  {getMissionFailureReason(mission, sourceEvents) ??
                    '后端未返回详细原因，请检查下方 EventLog。'}
                </AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3.5">
              <p className="text-[11px] text-muted-foreground">
                {isLive
                  ? 'Live 控制面已就绪：可实时控制任务运行并导出服务端 Markdown 渗透报告。'
                  : health.mode === 'replay'
                    ? 'Replay 只读归档模式：任务控制与报告导出已禁用。'
                    : 'Fixture 本地演示模式：任务控制与服务端报告导出需连接 Live 控制面。'}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <MissionActions mission={mission} />
                <Button
                  type="button"
                  size="sm"
                  disabled={!isLive || exporting}
                  onClick={() => void handleExportReport()}
                  title={
                    isLive
                      ? '调用 GET /api/v1/missions/{id}/report?format=markdown'
                      : '仅 Live 控制面模式支持导出真实渗透报告'
                  }
                  className="h-8 gap-1.5 text-xs"
                >
                  <Download className="size-3.5" />
                  {exporting ? '正在导出…' : '导出渗透报告'}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Main 3-Column Bento Grid */}
        <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left 4 cols: Verification Funnel + High-Risk Findings */}
          <div className="flex flex-col gap-5 xl:col-span-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-sm font-semibold">四级验证门漏斗</CardTitle>
                <span className="font-mono text-[10px] text-muted-foreground">
                  Zero-FP Gate
                </span>
              </CardHeader>
              <CardContent className="space-y-3">
                {funnel.map((row) => {
                  const maxVal = Math.max(1, funnel[0].count);
                  const pct = Math.round((row.count / maxVal) * 100);
                  return (
                    <div key={row.level} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-2">
                          <span className={cn('font-mono font-semibold', row.textClass)}>
                            {row.level}
                          </span>
                          <span className="text-muted-foreground">{row.label}</span>
                        </span>
                        <span className="font-mono font-medium text-foreground tabular-nums">
                          {row.count}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn('h-full rounded-full', row.barClass)}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            <Card className="flex-1">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-sm font-semibold">高危证据队列</CardTitle>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setMissionView('findings')}
                  className="gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  全部裁决
                  <ArrowRight className="size-3" />
                </Button>
              </CardHeader>
              <CardContent className="space-y-2">
                {highRisk.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    该任务尚无高危或严重级别的证据记录。
                  </p>
                ) : (
                  highRisk.map((f) => (
                    <button
                      key={f.finding_id}
                      type="button"
                      onClick={() => setMissionView('findings')}
                      className="w-full rounded-lg border border-border bg-muted/30 p-3 text-left transition-colors hover:bg-accent cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <SeverityBadge severity={f.severity} />
                          <VerificationBadge level={f.verification_level} />
                        </div>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {f.finding_id}
                        </span>
                      </div>
                      <div className="mt-2 line-clamp-2 text-xs font-medium text-foreground">
                        {f.title}
                      </div>
                    </button>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* Center 4 cols: Live Cognitive DAG Projection */}
          <Card className="flex flex-col xl:col-span-4">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <div>
                <CardTitle className="text-sm font-semibold">活态作战图投影</CardTitle>
                <CardDescription className="mt-0.5 font-mono text-[11px]">
                  {mission.facts.length} Facts · {mission.hypotheses.length} Hypotheses ·{' '}
                  {mission.findings.length} Findings
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setMissionView('graph')}
                className="gap-1.5"
              >
                <Maximize2 className="size-3" />
                全屏
              </Button>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col">
              <div className="graph-canvas-bg relative min-h-[320px] flex-1 overflow-hidden rounded-lg border border-border p-4">
                <svg viewBox="0 0 380 290" className="h-full w-full">
                  <text x="16" y="18" fill="var(--text-muted)" fontSize="10" fontFamily="JetBrains Mono">
                    FACTS
                  </text>
                  <text x="148" y="18" fill="var(--text-muted)" fontSize="10" fontFamily="JetBrains Mono">
                    HYPOTHESES
                  </text>
                  <text x="292" y="18" fill="var(--text-muted)" fontSize="10" fontFamily="JetBrains Mono">
                    FINDINGS
                  </text>

                  <path d="M 110 56 C 128 56, 128 66, 146 66" stroke="var(--accent-primary)" strokeWidth="1.5" fill="none" />
                  <path d="M 110 112 C 128 112, 128 72, 146 72" stroke="var(--accent-primary)" strokeWidth="1.5" fill="none" />
                  <path d="M 110 168 C 128 168, 128 144, 146 144" stroke="var(--accent-primary)" strokeWidth="1.5" fill="none" />
                  <path d="M 110 224 C 128 224, 128 216, 146 216" stroke="var(--sem-danger)" strokeDasharray="4 3" strokeWidth="1.5" fill="none" />
                  <path d="M 262 66 C 276 66, 276 66, 290 66" stroke="var(--sem-verified)" strokeWidth="1.8" fill="none" />
                  <path d="M 262 144 C 276 144, 276 144, 290 144" stroke="var(--sem-warning)" strokeWidth="1.5" fill="none" />

                  {mission.facts.slice(0, 4).map((f, i) => (
                    <g key={f.id} transform={`translate(14, ${36 + i * 56})`}>
                      <rect width="96" height="38" rx="6" fill="var(--bg-surface)" stroke="var(--border-hover)" />
                      <text x="8" y="16" fill="var(--text-muted)" fontSize="9" fontFamily="JetBrains Mono">
                        {f.kind.toUpperCase()}
                      </text>
                      <text x="8" y="30" fill="var(--text-primary)" fontSize="10">
                        {f.id}
                      </text>
                    </g>
                  ))}

                  {mission.hypotheses.slice(0, 3).map((h, i) => {
                    const stroke =
                      h.state === 'confirmed'
                        ? 'var(--sem-verified)'
                        : h.state === 'refuted'
                          ? 'var(--sem-danger)'
                          : 'var(--accent-primary)';
                    return (
                      <g key={h.id} transform={`translate(146, ${46 + i * 74})`}>
                        <rect
                          width="116"
                          height="42"
                          rx="6"
                          fill="var(--bg-elevated)"
                          stroke={stroke}
                          strokeDasharray="4 3"
                        />
                        <text x="8" y="17" fill={stroke} fontSize="9" fontFamily="JetBrains Mono">
                          {h.state.toUpperCase()}
                        </text>
                        <text x="8" y="33" fill="var(--text-primary)" fontSize="10">
                          {h.id}
                        </text>
                      </g>
                    );
                  })}

                  {mission.findings.slice(0, 2).map((fd, i) => {
                    const badgeColor =
                      fd.verification_level >= 3 ? 'var(--sem-verified)' : 'var(--sem-warning)';
                    return (
                      <g key={fd.finding_id} transform={`translate(290, ${46 + i * 74})`}>
                        <rect
                          width="78"
                          height="42"
                          rx="6"
                          fill="var(--bg-surface)"
                          stroke={badgeColor}
                          strokeWidth="1.5"
                        />
                        <text x="8" y="17" fill={badgeColor} fontSize="9" fontFamily="JetBrains Mono">
                          L{fd.verification_level} {fd.severity.slice(0, 4).toUpperCase()}
                        </text>
                        <text x="8" y="33" fill="var(--text-primary)" fontSize="10" fontFamily="JetBrains Mono">
                          {fd.finding_id}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </CardContent>
          </Card>

          {/* Right 4 cols: Read-Only EventLog Ledger Stream (capped to 100 rows) */}
          <Card className="flex flex-col xl:col-span-4">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle className="text-sm font-semibold">只读事件账本流</CardTitle>
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                SQLite WAL · #{mission.current_seq}
              </span>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col space-y-2.5">
              <div className="flex flex-wrap items-center gap-1">
                {EVENT_SOURCES.map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setEventFilter(src)}
                    className={cn(
                      'rounded-md px-2 py-0.5 font-mono text-[11px] transition-colors cursor-pointer',
                      eventFilter === src
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {src}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={eventQuery}
                  onChange={(e) => setEventQuery(e.target.value)}
                  placeholder="过滤 event_type 或 payload…"
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <div className="pane-scroll max-h-[300px] space-y-1.5 pr-1">
                {visibleEvents.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    暂无匹配的事件记录
                  </div>
                ) : (
                  visibleEvents.map((ev) => {
                    const cat = eventCategory(ev.event_type);
                    return (
                      <div
                        key={ev.event_id}
                        className="rounded-md border border-border bg-muted/30 px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-medium">
                            <StatusDot tone={cat.tone} />
                            <span className="truncate text-foreground">{ev.event_type}</span>
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            #{ev.sequence} · E{ev.epoch}
                          </span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                          {JSON.stringify(ev.payload)}
                        </div>
                      </div>
                    );
                  })
                )}

                {filteredEvents.length > visibleEvents.length && (
                  <div className="flex items-center justify-between gap-2 pt-1.5 text-[11px] text-muted-foreground">
                    <span className="font-mono tabular-nums">
                      显示最新 {visibleEvents.length} / {filteredEvents.length} 条事件
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setVisibleEventLimit((n) => n + 100)}
                    >
                      加载更早 100 条
                    </Button>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </section>

        {/* Bottom: Worker Fleet Strip */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">
              绑定 Worker 算力池 (Fleet Strip)
            </h2>
            <span className="text-[11px] text-muted-foreground">
              单 Worker 单隔离容器 · 租约心跳监控
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {mission.workers.length === 0 ? (
              <Card className="col-span-full">
                <CardContent className="py-8 text-center text-xs text-muted-foreground">
                  当前任务尚未挂载活跃 Worker 容器。
                </CardContent>
              </Card>
            ) : (
              mission.workers.map((w) => {
                const tone =
                  w.status === 'active'
                    ? 'verified'
                    : w.status === 'backoff_429'
                      ? 'warning'
                      : w.status === 'stalled' || w.status === 'terminated'
                        ? 'danger'
                        : 'muted';
                return (
                  <Card key={w.worker_id}>
                    <CardContent className="space-y-2.5 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Cpu className="size-3.5 text-muted-foreground" />
                          <span className="font-mono text-xs font-medium text-foreground">
                            {w.worker_id}
                          </span>
                        </div>
                        <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                          <StatusDot tone={tone} pulse={w.status === 'active'} />
                          {w.status}
                        </Badge>
                      </div>
                      <p className="line-clamp-1 text-xs text-muted-foreground">
                        {w.intent_summary}
                      </p>
                      <div className="flex items-center justify-between border-t border-border pt-2.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                        <span>租约 {w.lease_expires_in_sec}s</span>
                        <span>心跳 {w.heartbeat_ms}ms</span>
                        <span className="text-foreground">
                          {formatTokens(w.usage.input_tokens + w.usage.output_tokens)} tok
                        </span>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
