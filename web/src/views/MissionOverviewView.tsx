import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Cpu,
  Maximize2,
  Search,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type { Mission } from '../types/aporia';
import {
  Badge,
  CoverageRing,
  formatTokens,
  SeverityBadge,
  StatusDot,
  VerificationBadge,
} from '../components/ui/Primitives';

const EVENT_SOURCES = ['all', 'planner', 'worker', 'verifier', 'guard', 'bridge'] as const;

function eventCategory(eventType: string): { label: string; tone: 'accent' | 'verified' | 'warning' | 'danger' | 'muted' } {
  if (eventType.startsWith('verifier.')) return { label: 'Verifier', tone: 'verified' };
  if (eventType.startsWith('guard.')) return { label: 'Guard', tone: 'warning' };
  if (eventType.startsWith('planner.')) return { label: 'Planner', tone: 'accent' };
  if (eventType.startsWith('controller.')) return { label: 'Controller', tone: 'danger' };
  if (eventType.startsWith('bridge.')) return { label: 'Bridge', tone: 'muted' };
  return { label: 'System', tone: 'muted' };
}

export function MissionOverviewView({ mission }: { mission: Mission }) {
  const { setMissionView } = useAporiaStore();
  const [eventFilter, setEventFilter] = useState<(typeof EVENT_SOURCES)[number]>('all');
  const [eventQuery, setEventQuery] = useState('');

  const avgCoverage =
    mission.assets.length > 0
      ? Math.round(mission.assets.reduce((a, b) => a + b.coverage_pct, 0) / mission.assets.length)
      : 0;

  const funnel = useMemo(() => {
    const levels = [
      { level: 'L0', label: 'Hypothesis', count: mission.findings.filter((f) => f.verification_level >= 0).length, color: 'var(--text-muted)' },
      { level: 'L1', label: 'Provenance', count: mission.findings.filter((f) => f.verification_level >= 1).length, color: 'var(--text-secondary)' },
      { level: 'L2', label: 'Receipt', count: mission.findings.filter((f) => f.verification_level >= 2).length, color: 'var(--sem-warning)' },
      { level: 'L3', label: 'Retest', count: mission.findings.filter((f) => f.verification_level >= 3).length, color: 'var(--accent-primary)' },
      { level: 'L4', label: 'Refuter', count: mission.findings.filter((f) => f.verification_level >= 4).length, color: 'var(--sem-verified)' },
    ];
    return levels;
  }, [mission.findings]);

  const filteredEvents = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    return mission.events.filter((e) => {
      if (eventFilter !== 'all' && !e.event_type.startsWith(`${eventFilter}.`)) return false;
      if (!q) return true;
      return (
        e.event_type.toLowerCase().includes(q) ||
        JSON.stringify(e.payload).toLowerCase().includes(q)
      );
    });
  }, [eventFilter, eventQuery, mission.events]);

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1480px] space-y-8 p-6">
        {/* Top Situation Strip */}
        <section className="surface-panel p-5">
          <div className="flex flex-col justify-between gap-6 xl:flex-row xl:items-center">
            <div className="max-w-3xl">
              <div className="flex items-center gap-2.5">
                <span className="label-meta">Mission Goal</span>
                <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {mission.run_id}
                </span>
              </div>
              <p className="mt-2 text-[14px] font-medium leading-[1.5]" style={{ color: 'var(--text-primary)' }}>
                {mission.goal}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-3">
                <CoverageRing pct={avgCoverage} size={36} stroke={3} />
                <div>
                  <div className="label-meta">资产覆盖</div>
                  <div className="font-mono-num text-[15px] font-semibold">{avgCoverage}%</div>
                </div>
              </div>

              <div className="border-l pl-6" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="label-meta">剩余预算 / 墙钟</div>
                <div className="font-mono-num text-[14px] font-semibold">
                  ${(mission.roe.max_budget_usd - mission.roe.spent_usd).toFixed(2)}
                  <span className="mx-1.5 font-normal" style={{ color: 'var(--text-muted)' }}>·</span>
                  {mission.roe.deadline_minutes - mission.roe.elapsed_minutes}m
                </div>
              </div>

              <div className="border-l pl-6" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="label-meta">Epoch / Seq</div>
                <div className="font-mono-num text-[14px] font-semibold">
                  E{mission.epoch} <span style={{ color: 'var(--text-muted)' }}>/</span> #{mission.current_seq}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Main 3-Column Bento Grid */}
        <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left Column: Verification Funnel + Priority Findings */}
          <div className="flex flex-col gap-6 xl:col-span-4">
            <div className="surface-panel p-5">
              <div className="flex items-center justify-between">
                <h2 className="title-section">四级验证门漏斗</h2>
                <span className="label-meta">Zero-FP Gate</span>
              </div>

              <div className="mt-4 space-y-3">
                {funnel.map((row) => {
                  const maxVal = Math.max(1, funnel[0].count);
                  const pct = Math.round((row.count / maxVal) * 100);
                  return (
                    <div key={row.level} className="space-y-1">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="flex items-center gap-2">
                          <span className="font-mono-num font-semibold" style={{ color: row.color }}>
                            {row.level}
                          </span>
                          <span style={{ color: 'var(--text-secondary)' }}>{row.label}</span>
                        </span>
                        <span className="font-mono-num font-medium">{row.count}</span>
                      </div>
                      <div
                        className="h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full"
                          style={{ width: `${pct}%`, backgroundColor: row.color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Priority Findings Quick List */}
            <div className="flex-1 surface-panel p-5">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="title-section">高危证据队列</h2>
                <button
                  type="button"
                  onClick={() => setMissionView('findings')}
                  className="inline-flex items-center gap-1 text-[12px] font-medium"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  全部裁决
                  <ArrowRight size={13} />
                </button>
              </div>
              <div className="space-y-2.5">
                {mission.findings.map((f) => (
                  <button
                    key={f.finding_id}
                    type="button"
                    onClick={() => setMissionView('findings')}
                    className="w-full p-3 text-left surface-elevated interactive-surface"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <SeverityBadge severity={f.severity} />
                        <VerificationBadge level={f.verification_level} />
                      </div>
                      <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {f.finding_id}
                      </span>
                    </div>
                    <div
                      className="mt-2 line-clamp-2 text-[12px] font-medium leading-[1.45]"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {f.title}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Center Column: Live Reasoning Graph Projection */}
          <div className="flex flex-col surface-panel p-5 xl:col-span-4">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="title-section">活态作战图投影</h2>
                <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {mission.facts.length} Facts · {mission.hypotheses.length} Hypotheses · {mission.findings.length} Findings
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMissionView('graph')}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
                style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
              >
                <Maximize2 size={12} />
                全屏作战图
              </button>
            </div>

            {/* Clean SVG Cognitive DAG Preview */}
            <div
              className="graph-canvas-bg relative flex-1 min-h-[320px] overflow-hidden ui-radius border p-4"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <svg viewBox="0 0 380 290" className="h-full w-full">
                {/* Swimlane Labels */}
                <text x="16" y="18" fill="var(--text-muted)" fontSize="10" fontFamily="JetBrains Mono">
                  FACTS
                </text>
                <text x="148" y="18" fill="var(--text-muted)" fontSize="10" fontFamily="JetBrains Mono">
                  HYPOTHESES
                </text>
                <text x="292" y="18" fill="var(--text-muted)" fontSize="10" fontFamily="JetBrains Mono">
                  FINDINGS
                </text>

                {/* Supporting & Against Edges */}
                <path d="M 110 56 C 128 56, 128 66, 146 66" stroke="var(--accent-primary)" strokeWidth="1.5" fill="none" />
                <path d="M 110 112 C 128 112, 128 72, 146 72" stroke="var(--accent-primary)" strokeWidth="1.5" fill="none" />
                <path d="M 110 168 C 128 168, 128 144, 146 144" stroke="var(--accent-primary)" strokeWidth="1.5" fill="none" />
                <path d="M 110 224 C 128 224, 128 216, 146 216" stroke="var(--sem-danger)" strokeDasharray="4 3" strokeWidth="1.5" fill="none" />

                <path d="M 262 66 C 276 66, 276 66, 290 66" stroke="var(--sem-verified)" strokeWidth="1.8" fill="none" />
                <path d="M 262 144 C 276 144, 276 144, 290 144" stroke="var(--sem-warning)" strokeWidth="1.5" fill="none" />

                {/* Fact Nodes */}
                {mission.facts.slice(0, 4).map((f, i) => (
                  <g key={f.id} transform={`translate(14, ${36 + i * 56})`}>
                    <rect
                      width="96"
                      height="38"
                      rx="6"
                      fill="var(--bg-surface)"
                      stroke="var(--border-hover)"
                    />
                    <text x="8" y="16" fill="var(--text-muted)" fontSize="9" fontFamily="JetBrains Mono">
                      {f.kind.toUpperCase()}
                    </text>
                    <text x="8" y="30" fill="var(--text-primary)" fontSize="10">
                      {f.id}
                    </text>
                  </g>
                ))}

                {/* Hypothesis Nodes */}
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

                {/* Finding Nodes */}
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
          </div>

          {/* Right Column: Read-Only EventLog Ledger Stream */}
          <div className="flex flex-col surface-panel p-5 xl:col-span-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="title-section">只读事件账本流</h2>
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                SQLite WAL · seq #{mission.current_seq}
              </span>
            </div>

            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {EVENT_SOURCES.map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setEventFilter(src)}
                  className="px-2 py-1 font-mono-num text-[11px] ui-radius"
                  style={{
                    backgroundColor: eventFilter === src ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    color: eventFilter === src ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  {src}
                </button>
              ))}
            </div>

            <div className="relative mb-3">
              <Search
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                value={eventQuery}
                onChange={(e) => setEventQuery(e.target.value)}
                placeholder="过滤 event_type 或 payload..."
                className="h-8 w-full pl-8 pr-3 text-[12px] ui-radius"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-hairline)',
                }}
              />
            </div>

            {/* Zero-animation 60fps ledger stream */}
            <div className="pane-scroll max-h-[300px] space-y-2 pr-1">
              {filteredEvents.map((ev) => {
                const cat = eventCategory(ev.event_type);
                return (
                  <div
                    key={ev.event_id}
                    className="p-2.5 surface-elevated"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 font-mono-num text-[11px] font-medium">
                        <StatusDot tone={cat.tone} />
                        <span style={{ color: 'var(--text-primary)' }}>{ev.event_type}</span>
                      </span>
                      <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        #{ev.sequence} · E{ev.epoch}
                      </span>
                    </div>
                    <div
                      className="mt-1.5 truncate font-mono-num text-[11px]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {JSON.stringify(ev.payload)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Bottom: Worker Fleet Strip */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="title-section">绑定 Worker 算力池 (Fleet Strip)</h2>
            <span className="label-meta">单 Worker 单隔离容器 · 租约心跳监控</span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {mission.workers.length === 0 ? (
              <div className="col-span-full surface-panel p-6 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                当前任务尚未挂载活跃 Worker 容器。
              </div>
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
                  <div key={w.worker_id} className="surface-panel p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Cpu size={14} style={{ color: 'var(--text-muted)' }} />
                        <span className="font-mono-num text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {w.worker_id}
                        </span>
                      </div>
                      <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                        <StatusDot tone={tone} pulse={w.status === 'active'} />
                        {w.status}
                      </Badge>
                    </div>

                    <p className="mt-2.5 line-clamp-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      {w.intent_summary}
                    </p>

                    <div
                      className="mt-3.5 flex items-center justify-between border-t pt-3 font-mono-num text-[11px]"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
                    >
                      <span>租约 {w.lease_expires_in_sec}s</span>
                      <span>心跳 {w.heartbeat_ms}ms</span>
                      <span>{formatTokens(w.usage.input_tokens + w.usage.output_tokens)} tok</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
