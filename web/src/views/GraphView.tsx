import { useEffect, useMemo, useState } from 'react';
import {
  Eye,
  EyeOff,
  FastForward,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useCognitiveGraphQuery } from '@/api/queries';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Badge,
  CoverageRing,
  isTerminalMissionStatus,
  SeverityBadge,
  StatusDot,
  VerificationBadge,
} from '@/components/ui/Primitives';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import type {
  EvidenceFinding,
  FactNode,
  HypothesisNode,
  Mission,
  MissionAsset,
  TaskIntent,
} from '@/types/aporia';

type GraphMode = 'reasoning' | 'asset' | 'frontier';
type SelectedItem =
  | { kind: 'fact'; data: FactNode }
  | { kind: 'hypothesis'; data: HypothesisNode }
  | { kind: 'finding'; data: EvidenceFinding }
  | { kind: 'asset'; data: MissionAsset }
  | { kind: 'task'; data: TaskIntent };

export function GraphView({ mission }: { mission: Mission }) {
  const { graph, source, isLive, isFetching, refetch } = useCognitiveGraphQuery(mission);
  const [mode, setMode] = useState<GraphMode>('reasoning');
  const [showDeadEnds, setShowDeadEnds] = useState(true);
  const [selected, setSelected] = useState<SelectedItem | null>(null);

  // Timeline Scrubber along EventLog seq
  const maxSeq = Math.max(graph.current_seq, 1);
  const [scrubSeq, setScrubSeq] = useState(maxSeq);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 4>(1);

  useEffect(() => {
    setScrubSeq(Math.max(graph.current_seq, 1));
    setPlaying(false);
  }, [mission.mission_id, graph.current_seq]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setScrubSeq((prev) => {
        if (prev >= maxSeq) {
          setPlaying(false);
          return maxSeq;
        }
        return Math.min(maxSeq, prev + (speed === 4 ? 8 : 2));
      });
    }, 180);
    return () => window.clearInterval(id);
  }, [playing, speed, maxSeq]);

  const visibleFacts = useMemo(
    () =>
      graph.facts.filter(
        (f) => f.seq <= scrubSeq && (showDeadEnds || f.state === 'active'),
      ),
    [graph.facts, scrubSeq, showDeadEnds],
  );

  const visibleHypotheses = useMemo(
    () =>
      graph.hypotheses.filter(
        (h) =>
          h.seq <= scrubSeq &&
          (showDeadEnds || (h.state !== 'refuted' && h.state !== 'parked')),
      ),
    [graph.hypotheses, scrubSeq, showDeadEnds],
  );

  const visibleFindings = useMemo(
    () =>
      graph.findings.filter(
        (f) => f.seq <= scrubSeq && (showDeadEnds || f.state !== 'refuted'),
      ),
    [graph.findings, scrubSeq, showDeadEnds],
  );

  const visibleTasks = useMemo(
    () =>
      graph.tasks.filter(
        (t) => t.seq <= scrubSeq && (showDeadEnds || t.status !== 'dead_end'),
      ),
    [graph.tasks, scrubSeq, showDeadEnds],
  );

  const factPositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    visibleFacts.forEach((f, idx) => map.set(f.id, { x: 12, y: 52 + idx * 84 }));
    return map;
  }, [visibleFacts]);

  const hypPositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    visibleHypotheses.forEach((h, idx) => map.set(h.id, { x: 268, y: 60 + idx * 112 }));
    return map;
  }, [visibleHypotheses]);

  const findPositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    visibleFindings.forEach((f, idx) => map.set(f.finding_id, { x: 544, y: 60 + idx * 112 }));
    return map;
  }, [visibleFindings]);

  const canvasHeight = Math.max(
    460,
    visibleFacts.length * 84 + 80,
    visibleHypotheses.length * 112 + 88,
    visibleFindings.length * 112 + 88,
  );

  const milestones = useMemo(() => {
    const seqs = [
      ...graph.facts.map((f) => f.seq),
      ...graph.hypotheses.map((h) => h.seq),
      ...graph.findings.map((f) => f.seq),
    ];
    return Array.from(new Set(seqs)).sort((a, b) => a - b);
  }, [graph.facts, graph.hypotheses, graph.findings]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-background px-4 py-2.5 lg:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <Tabs value={mode} onValueChange={(v) => setMode(v as GraphMode)}>
            <TabsList className="h-8">
              <TabsTrigger value="reasoning" className="h-6 px-3 text-xs">
                推理图
              </TabsTrigger>
              <TabsTrigger value="asset" className="h-6 px-3 text-xs">
                资产拓扑
              </TabsTrigger>
              <TabsTrigger value="frontier" className="h-6 px-3 text-xs">
                任务探索路线
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="hidden items-center gap-3 pl-1 text-[11px] text-muted-foreground lg:flex">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-emerald-500" />
              supporting
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 border-t border-dashed border-rose-500" />
              against (反证)
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={source === 'live_api' ? 'verified' : 'neutral'} mono>
            <StatusDot tone={source === 'live_api' ? 'verified' : 'muted'} />
            {source === 'live_api' ? 'Live REST + SSE' : 'Fixture 本地状态'}
          </Badge>
          {isLive && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void refetch()}
              className="gap-1.5"
            >
              <RefreshCw className={cn('size-3', isFetching && 'animate-spin')} />
              刷新
            </Button>
          )}
          <Button
            type="button"
            variant={showDeadEnds ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => setShowDeadEnds((v) => !v)}
            className="gap-1.5"
          >
            {showDeadEnds ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            显示已排除死路
          </Button>
        </div>
      </div>

      {/* Main Interactive Canvas */}
      <div className="graph-canvas-bg pane-scroll-both min-h-0 flex-1 p-5">
        {mode === 'reasoning' && (
          <div
            className="relative mx-auto min-w-[796px] max-w-[820px]"
            style={{ height: canvasHeight }}
          >
            <div className="pointer-events-none absolute left-3 top-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              1 · Typed Facts ({visibleFacts.length})
            </div>
            <div className="pointer-events-none absolute left-[268px] top-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              2 · Hypotheses ({visibleHypotheses.length})
            </div>
            <div className="pointer-events-none absolute left-[544px] top-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              3 · Evidence Findings ({visibleFindings.length})
            </div>

            <svg
              className="pointer-events-none absolute inset-0 h-full w-full"
              viewBox={`0 0 800 ${canvasHeight}`}
            >
              {visibleHypotheses.map((h) => {
                const hPos = hypPositions.get(h.id);
                if (!hPos) return null;
                return (
                  <g key={h.id}>
                    {h.supporting.map((fid) => {
                      const fPos = factPositions.get(fid);
                      if (!fPos) return null;
                      const x1 = fPos.x + 218;
                      const y1 = fPos.y + 34;
                      const x2 = hPos.x;
                      const y2 = hPos.y + 42;
                      const mx = (x1 + x2) / 2;
                      return (
                        <path
                          key={`${fid}-${h.id}-sup`}
                          d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke="var(--accent-primary)"
                          strokeWidth="1.6"
                          strokeOpacity={h.state === 'refuted' || h.state === 'parked' ? 0.35 : 0.85}
                        />
                      );
                    })}
                    {h.against.map((fid) => {
                      const fPos = factPositions.get(fid);
                      if (!fPos) return null;
                      const x1 = fPos.x + 218;
                      const y1 = fPos.y + 34;
                      const x2 = hPos.x;
                      const y2 = hPos.y + 42;
                      const mx = (x1 + x2) / 2;
                      return (
                        <path
                          key={`${fid}-${h.id}-ag`}
                          d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke="var(--sem-danger)"
                          strokeWidth="1.8"
                          strokeDasharray="5 4"
                        />
                      );
                    })}
                  </g>
                );
              })}

              {visibleFindings.map((fd) => {
                const fdPos = findPositions.get(fd.finding_id);
                const hPos = hypPositions.get(fd.hypothesis_id);
                if (!fdPos || !hPos) return null;
                const x1 = hPos.x + 236;
                const y1 = hPos.y + 42;
                const x2 = fdPos.x;
                const y2 = fdPos.y + 42;
                const mx = (x1 + x2) / 2;
                const color =
                  fd.verification_level >= 3
                    ? 'var(--sem-verified)'
                    : fd.verification_level >= 1
                      ? 'var(--sem-warning)'
                      : 'var(--text-muted)';
                return (
                  <path
                    key={`${fd.hypothesis_id}-${fd.finding_id}`}
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke={color}
                    strokeWidth="1.8"
                    strokeDasharray={fd.verification_level === 0 ? '4 4' : undefined}
                  />
                );
              })}
            </svg>

            {/* Fact Nodes */}
            {visibleFacts.map((f) => {
              const pos = factPositions.get(f.id);
              if (!pos) return null;
              const isSelected = selected?.kind === 'fact' && selected.data.id === f.id;
              const dead = f.state !== 'active';
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelected({ kind: 'fact', data: f })}
                  style={{ left: pos.x, top: pos.y, width: 218 }}
                  className={cn(
                    'absolute rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent cursor-pointer',
                    isSelected ? 'border-emerald-500 ring-1 ring-emerald-500/40' : 'border-border',
                    dead && 'opacity-55',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone={dead ? 'neutral' : f.source === 'human' ? 'accent' : 'neutral'} mono>
                      {dead ? f.state : f.kind}
                    </Badge>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {f.id} · #{f.seq}
                    </span>
                  </div>
                  <div className={cn('mt-2 line-clamp-1 text-xs font-medium', dead ? 'text-muted-foreground' : 'text-foreground')}>
                    {f.title}
                  </div>
                </button>
              );
            })}

            {/* Hypothesis Nodes */}
            {visibleHypotheses.map((h) => {
              const pos = hypPositions.get(h.id);
              if (!pos) return null;
              const isSelected = selected?.kind === 'hypothesis' && selected.data.id === h.id;
              const dead = h.state === 'refuted' || h.state === 'parked';
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => setSelected({ kind: 'hypothesis', data: h })}
                  style={{ left: pos.x, top: pos.y, width: 236 }}
                  className={cn(
                    'absolute rounded-lg border border-dashed bg-muted/40 p-3 text-left transition-colors hover:bg-accent cursor-pointer',
                    isSelected
                      ? 'border-emerald-500 ring-1 ring-emerald-500/40'
                      : h.state === 'confirmed'
                        ? 'border-emerald-500/60'
                        : h.state === 'refuted'
                          ? 'border-rose-500/60'
                          : 'border-zinc-500/60',
                    dead && 'opacity-60',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge
                      tone={
                        h.state === 'confirmed'
                          ? 'verified'
                          : h.state === 'refuted'
                            ? 'danger'
                            : h.state === 'parked'
                              ? 'warning'
                              : 'accent'
                      }
                      mono
                    >
                      {h.state.toUpperCase()}
                    </Badge>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {h.id} · #{h.seq}
                    </span>
                  </div>
                  <p className={cn('mt-2 line-clamp-2 text-xs leading-snug', dead ? 'text-muted-foreground' : 'text-foreground')}>
                    {h.statement}
                  </p>
                </button>
              );
            })}

            {/* Finding Nodes */}
            {visibleFindings.map((fd) => {
              const pos = findPositions.get(fd.finding_id);
              if (!pos) return null;
              const isSelected = selected?.kind === 'finding' && selected.data.finding_id === fd.finding_id;
              return (
                <button
                  key={fd.finding_id}
                  type="button"
                  onClick={() => setSelected({ kind: 'finding', data: fd })}
                  style={{ left: pos.x, top: pos.y, width: 244 }}
                  className={cn(
                    'absolute rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent cursor-pointer',
                    isSelected
                      ? 'border-emerald-500 ring-1 ring-emerald-500/40'
                      : fd.verification_level >= 3
                        ? 'border-emerald-500/60'
                        : fd.verification_level >= 1
                          ? 'border-amber-500/60'
                          : 'border-border',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <SeverityBadge severity={fd.severity} />
                      <VerificationBadge level={fd.verification_level} />
                    </div>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {fd.finding_id}
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs font-medium text-foreground">
                    {fd.title}
                  </p>
                </button>
              );
            })}
          </div>
        )}

        {mode === 'asset' && (
          <div className="mx-auto max-w-5xl space-y-4">
            <div className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              Asset Topology &amp; Coverage Ledger
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {graph.assets.map((asset) => {
                const isSel = selected?.kind === 'asset' && selected.data.asset_id === asset.asset_id;
                return (
                  <Card
                    key={asset.asset_id}
                    onClick={() => setSelected({ kind: 'asset', data: asset })}
                    className={cn(
                      'cursor-pointer transition-colors hover:bg-accent/50',
                      isSel && 'border-emerald-500 ring-1 ring-emerald-500/40',
                    )}
                  >
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-center justify-between">
                        <Badge tone="neutral" mono>
                          {asset.kind}
                        </Badge>
                        <CoverageRing pct={asset.coverage_pct} size={28} stroke={2.6} />
                      </div>
                      <div>
                        <div className="font-mono text-sm font-semibold text-foreground">
                          {asset.label}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          {asset.address}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {asset.anchors.map((a) => (
                          <span
                            key={a}
                            className="rounded border border-border bg-muted/50 px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </div>
        )}

        {mode === 'frontier' && (
          <div className="mx-auto max-w-4xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                Task Intent Exploration Route (seq ≤ {scrubSeq})
              </span>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                <Badge tone="accent" mono>
                  探索中 {visibleTasks.filter((t) => t.status === 'leased').length}
                </Badge>
                <Badge tone="neutral" mono>
                  排队 {visibleTasks.filter((t) => t.status === 'queued').length}
                </Badge>
                <Badge tone="verified" mono>
                  已完成 {visibleTasks.filter((t) => t.status === 'completed').length}
                </Badge>
                <Badge tone="danger" mono>
                  死胡同 {visibleTasks.filter((t) => t.status === 'dead_end' || t.status === 'failed').length}
                </Badge>
              </div>
            </div>

            {visibleTasks.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-xs text-muted-foreground">
                  {graph.tasks.length
                    ? '当前筛选条件下没有探索路线。'
                    : isTerminalMissionStatus(mission.status)
                      ? '该任务未记录探索路线'
                      : '当前任务暂无探索路线记录，等待 Planner 派发任务。'}
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-2.5">
                {visibleTasks.map((t) => {
                  const isSel = selected?.kind === 'task' && selected.data.id === t.id;
                  const isLeased = t.status === 'leased';
                  const isDeadEnd = t.status === 'dead_end';
                  const tone =
                    t.status === 'completed'
                      ? 'verified'
                      : isLeased
                        ? 'accent'
                        : isDeadEnd || t.status === 'failed'
                          ? 'danger'
                          : 'muted';
                  const statusLabel = isLeased
                    ? '探索中'
                    : isDeadEnd
                      ? '死胡同'
                      : t.status === 'failed'
                        ? '失败'
                        : t.status === 'completed'
                          ? '已完成'
                          : t.status === 'queued'
                            ? '排队'
                            : t.status;
                  return (
                    <Card
                      key={t.id}
                      onClick={() => setSelected({ kind: 'task', data: t })}
                      className={cn(
                        'cursor-pointer transition-colors hover:bg-accent/50',
                        isSel && 'border-emerald-500 ring-1 ring-emerald-500/40',
                        isLeased && 'border-emerald-500/40 bg-emerald-500/5',
                        isDeadEnd && 'border-rose-500/40 opacity-65',
                      )}
                    >
                      <CardContent className="flex items-center justify-between gap-4 p-4">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <StatusDot tone={tone} pulse={isLeased} />
                            <span className="font-mono text-xs font-medium text-foreground">
                              {t.id}
                            </span>
                            <span
                              className={cn(
                                'truncate text-xs font-medium text-foreground',
                                isDeadEnd && 'line-through',
                              )}
                            >
                              {t.title}
                            </span>
                          </div>
                          <div className="mt-1 pl-4 font-mono text-[11px] text-muted-foreground">
                            deps: {t.dependencies.length > 0 ? t.dependencies.join(', ') : 'none'} · attempt{' '}
                            {t.attempt_count}/{t.max_attempts}
                            {t.lease_owner ? ` · lease: ${t.lease_owner}` : ''}
                          </div>
                        </div>
                        <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                          {statusLabel}
                        </Badge>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Timeline Scrubber */}
      <footer className="flex shrink-0 items-center gap-3 border-t border-border bg-background px-4 py-2.5 lg:px-5">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-7"
            onClick={() => {
              if (scrubSeq >= maxSeq) setScrubSeq(1);
              setPlaying((p) => !p);
            }}
            title={playing ? '暂停时间轴回放' : '播放认知图演进'}
          >
            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setSpeed((s) => (s === 1 ? 4 : 1))}
            className="gap-1 font-mono"
          >
            <FastForward className="size-3" />
            {speed}x
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-7"
            onClick={() => {
              setPlaying(false);
              setScrubSeq(maxSeq);
            }}
            title="跳回最新 seq"
          >
            <RotateCcw className="size-3.5" />
          </Button>
        </div>

        <div className="relative flex flex-1 flex-col justify-center">
          <input
            type="range"
            min={1}
            max={maxSeq}
            value={scrubSeq}
            onChange={(e) => {
              setPlaying(false);
              setScrubSeq(Number(e.target.value));
            }}
            className="h-1.5 w-full cursor-pointer accent-emerald-500"
          />
          <div className="pointer-events-none relative mt-1 h-1.5 w-full">
            {milestones.map((ms) => (
              <span
                key={ms}
                title={`Milestone seq #${ms}`}
                className="absolute top-0 h-1.5 w-0.5 bg-emerald-500/70"
                style={{ left: `${Math.min(100, (ms / maxSeq) * 100)}%` }}
              />
            ))}
          </div>
        </div>

        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          seq #{scrubSeq} / #{maxSeq}
        </span>
      </footer>

      {/* Node Inspector Sheet Drawer */}
      <Sheet open={Boolean(selected)} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
            <SheetTitle className="text-sm font-semibold">
              节点详情 · {selected?.kind}
            </SheetTitle>
            <SheetDescription className="font-mono text-[11px]">
              认知图只读快照与溯源属性
            </SheetDescription>
          </SheetHeader>

          <div className="pane-scroll min-h-0 flex-1 space-y-4 p-5">
            {selected?.kind === 'fact' && (
              <>
                <div className="flex items-center gap-2">
                  <Badge tone="accent" mono>{selected.data.kind}</Badge>
                  <Badge tone={selected.data.state === 'active' ? 'verified' : 'danger'} mono>
                    {selected.data.state}
                  </Badge>
                </div>
                <h3 className="text-sm font-semibold text-foreground">{selected.data.title}</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {selected.data.description}
                </p>
                <InspectorKeyVal label="Canonical Key" value={selected.data.canonical_key} mono />
                <InspectorKeyVal
                  label="Source / Confidence"
                  value={`${selected.data.source} (${Math.round(selected.data.confidence * 100)}%)`}
                  mono
                />
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    Scalar Payload
                  </div>
                  <pre className="overflow-x-auto rounded-md border border-border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-100">
                    {JSON.stringify(selected.data.data, null, 2)}
                  </pre>
                </div>
              </>
            )}

            {selected?.kind === 'hypothesis' && (
              <>
                <Badge
                  tone={
                    selected.data.state === 'confirmed'
                      ? 'verified'
                      : selected.data.state === 'refuted'
                        ? 'danger'
                        : 'accent'
                  }
                  mono
                >
                  {selected.data.id} · {selected.data.state.toUpperCase()}
                </Badge>
                <h3 className="text-sm font-semibold leading-relaxed text-foreground">
                  {selected.data.statement}
                </h3>
                <div className="rounded-md border border-border bg-muted/40 p-3">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    成立与证伪判据 (Criteria)
                  </div>
                  <p className="mt-1 text-xs text-foreground/90">{selected.data.criteria}</p>
                </div>
                {selected.data.parked_reason && (
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                    <strong>挂起原因：</strong>
                    {selected.data.parked_reason}
                  </div>
                )}
                <InspectorKeyVal
                  label="Supporting Facts"
                  value={selected.data.supporting.join(', ') || 'none'}
                  mono
                />
                <InspectorKeyVal
                  label="Against (Refutation) Facts"
                  value={selected.data.against.join(', ') || 'none'}
                  mono
                />
                <InspectorKeyVal
                  label="Knowledge Provenance"
                  value={selected.data.knowledge_refs.join(', ') || 'none'}
                  mono
                />
              </>
            )}

            {selected?.kind === 'finding' && (
              <>
                <div className="flex items-center gap-2">
                  <SeverityBadge severity={selected.data.severity} />
                  <VerificationBadge level={selected.data.verification_level} />
                </div>
                <h3 className="text-sm font-semibold text-foreground">{selected.data.title}</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {selected.data.summary}
                </p>
                <InspectorKeyVal label="Provenance" value={selected.data.provenance} mono />
                <InspectorKeyVal
                  label="Retest Mode / Status"
                  value={`${selected.data.reproduction_spec.mode} · ${selected.data.retest_status}`}
                  mono
                />
                <InspectorKeyVal label="Refuter Status" value={selected.data.refuter_status} mono />
              </>
            )}

            {selected?.kind === 'asset' && (
              <>
                <h3 className="font-mono text-sm font-semibold text-foreground">
                  {selected.data.label}
                </h3>
                <InspectorKeyVal label="Address" value={selected.data.address} mono />
                <InspectorKeyVal
                  label="Coverage Ledger"
                  value={`${selected.data.coverage_pct}% (${selected.data.tested_endpoints}/${selected.data.total_endpoints} endpoints)`}
                  mono
                />
                <InspectorKeyVal label="Anchors" value={selected.data.anchors.join(', ')} mono />
              </>
            )}

            {selected?.kind === 'task' && (
              <>
                <h3 className="text-sm font-semibold text-foreground">{selected.data.title}</h3>
                <InspectorKeyVal label="Intent ID" value={selected.data.id} mono />
                <InspectorKeyVal label="Status" value={selected.data.status} mono />
                <InspectorKeyVal
                  label="Lease Owner"
                  value={selected.data.lease_owner ?? 'unassigned'}
                  mono
                />
                <InspectorKeyVal
                  label="Attempts"
                  value={`${selected.data.attempt_count} / ${selected.data.max_attempts}`}
                  mono
                />
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function InspectorKeyVal({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="space-y-1 border-t border-border pt-3">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div
        className={cn(
          'break-words text-xs text-foreground',
          mono && 'font-mono text-[11px]',
        )}
      >
        {value}
      </div>
    </div>
  );
}
