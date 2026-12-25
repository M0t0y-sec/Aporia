import { useEffect, useMemo, useState } from 'react';
import {
  Eye,
  EyeOff,
  FastForward,
  Pause,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  EvidenceFinding,
  FactNode,
  HypothesisNode,
  Mission,
  MissionAsset,
  TaskIntent,
} from '../types/aporia';
import {
  Badge,
  CoverageRing,
  SeverityBadge,
  StatusDot,
  VerificationBadge,
} from '../components/ui/Primitives';

type GraphMode = 'reasoning' | 'asset' | 'frontier';
type SelectedItem =
  | { kind: 'fact'; data: FactNode }
  | { kind: 'hypothesis'; data: HypothesisNode }
  | { kind: 'finding'; data: EvidenceFinding }
  | { kind: 'asset'; data: MissionAsset }
  | { kind: 'task'; data: TaskIntent };

export function GraphView({ mission }: { mission: Mission }) {
  const [mode, setMode] = useState<GraphMode>('reasoning');
  const [showDeadEnds, setShowDeadEnds] = useState(true);
  const [selected, setSelected] = useState<SelectedItem | null>(() =>
    mission.hypotheses[0] ? { kind: 'hypothesis', data: mission.hypotheses[0] } : null,
  );

  // Timeline Scrubber along EventLog seq
  const maxSeq = Math.max(mission.current_seq, 1);
  const [scrubSeq, setScrubSeq] = useState(maxSeq);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 4>(1);

  useEffect(() => {
    setScrubSeq(Math.max(mission.current_seq, 1));
    setPlaying(false);
  }, [mission.mission_id, mission.current_seq]);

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
      mission.facts.filter(
        (f) => f.seq <= scrubSeq && (showDeadEnds || f.state === 'active'),
      ),
    [mission.facts, scrubSeq, showDeadEnds],
  );

  const visibleHypotheses = useMemo(
    () =>
      mission.hypotheses.filter(
        (h) =>
          h.seq <= scrubSeq &&
          (showDeadEnds || (h.state !== 'refuted' && h.state !== 'parked')),
      ),
    [mission.hypotheses, scrubSeq, showDeadEnds],
  );

  const visibleFindings = useMemo(
    () =>
      mission.findings.filter(
        (f) => f.seq <= scrubSeq && (showDeadEnds || f.state !== 'refuted'),
      ),
    [mission.findings, scrubSeq, showDeadEnds],
  );

  const visibleTasks = useMemo(
    () =>
      mission.tasks.filter(
        (t) => t.seq <= scrubSeq && (showDeadEnds || t.status !== 'dead_end'),
      ),
    [mission.tasks, scrubSeq, showDeadEnds],
  );

  // Compute deterministic compact coordinates so all 3 swimlanes fit cleanly beside Inspector on 1440px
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
      ...mission.facts.map((f) => f.seq),
      ...mission.hypotheses.map((h) => h.seq),
      ...mission.findings.map((f) => f.seq),
    ];
    return Array.from(new Set(seqs)).sort((a, b) => a - b);
  }, [mission]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Top Graph Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-center gap-3">
          <div
            className="flex items-center p-1 ui-radius"
            style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
          >
            {(
              [
                ['reasoning', '推理图 Reasoning DAG'],
                ['asset', '资产图 Asset Topology'],
                ['frontier', '任务依赖图 Task Frontier'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setMode(val)}
                className="px-3 py-1 text-[12px] font-medium ui-radius interactive-surface"
                style={{
                  backgroundColor: mode === val ? 'var(--bg-surface)' : 'transparent',
                  color: mode === val ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="hidden lg:flex items-center gap-4 pl-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4" style={{ backgroundColor: 'var(--accent-primary)' }} />
              supporting
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-0.5 w-4 border-t border-dashed"
                style={{ borderColor: 'var(--sem-danger)' }}
              />
              against (反证)
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowDeadEnds((v) => !v)}
          className="flex h-8 items-center gap-2 px-3 text-[12px] font-medium ui-radius interactive-surface"
          style={{
            backgroundColor: showDeadEnds ? 'var(--bg-elevated)' : 'transparent',
            border: '1px solid var(--border-hairline)',
            color: showDeadEnds ? 'var(--text-primary)' : 'var(--text-muted)',
          }}
        >
          {showDeadEnds ? <Eye size={13} /> : <EyeOff size={13} />}
          显示已排除死路
        </button>
      </div>

      {/* Main Split: Canvas + Right Slide-Over Inspector */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Interactive Canvas (supports both X and Y scroll cleanly with theme-matched scrollbar) */}
        <div className="graph-canvas-bg pane-scroll-both flex-1 p-5">
          {mode === 'reasoning' && (
            <div className="relative mx-auto min-w-[796px] max-w-[820px]" style={{ height: canvasHeight }}>
              {/* Swimlane Headers */}
              <div className="pointer-events-none absolute left-3 top-2 label-meta">
                1 · Typed Facts ({visibleFacts.length})
              </div>
              <div className="pointer-events-none absolute left-[268px] top-2 label-meta">
                2 · Hypotheses ({visibleHypotheses.length})
              </div>
              <div className="pointer-events-none absolute left-[544px] top-2 label-meta">
                3 · Evidence Findings ({visibleFindings.length})
              </div>

              {/* SVG Edges Layer */}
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

              {/* Column 1: Fact Nodes */}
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
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: 218,
                      backgroundColor: 'var(--bg-surface)',
                      border: `1px solid ${isSelected ? 'var(--accent-primary)' : 'var(--border-hover)'}`,
                      opacity: dead ? 0.56 : 1,
                    }}
                    className="absolute p-3 text-left ui-radius interactive-surface"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone={dead ? 'neutral' : f.source === 'human' ? 'accent' : 'neutral'} mono>
                        {dead ? f.state : f.kind}
                      </Badge>
                      <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {f.id} · #{f.seq}
                      </span>
                    </div>
                    <div
                      className="mt-2 line-clamp-1 text-[12px] font-medium"
                      style={{ color: dead ? 'var(--text-muted)' : 'var(--text-primary)' }}
                    >
                      {f.title}
                    </div>
                  </button>
                );
              })}

              {/* Column 2: Hypothesis Nodes (dashed border) */}
              {visibleHypotheses.map((h) => {
                const pos = hypPositions.get(h.id);
                if (!pos) return null;
                const isSelected = selected?.kind === 'hypothesis' && selected.data.id === h.id;
                const dead = h.state === 'refuted' || h.state === 'parked';
                const borderColor = isSelected
                  ? 'var(--accent-primary)'
                  : h.state === 'confirmed'
                    ? 'var(--sem-verified)'
                    : h.state === 'refuted'
                      ? 'var(--sem-danger)'
                      : 'var(--border-strong)';
                return (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setSelected({ kind: 'hypothesis', data: h })}
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: 236,
                      backgroundColor: 'var(--bg-elevated)',
                      border: `1.5px dashed ${borderColor}`,
                      opacity: dead ? 0.62 : 1,
                    }}
                    className="absolute p-3 text-left ui-radius interactive-surface"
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
                      <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {h.id} · #{h.seq}
                      </span>
                    </div>
                    <p
                      className="mt-2 line-clamp-2 text-[12px] leading-[1.45]"
                      style={{ color: dead ? 'var(--text-muted)' : 'var(--text-primary)' }}
                    >
                      {h.statement}
                    </p>
                  </button>
                );
              })}

              {/* Column 3: EvidenceFinding Nodes */}
              {visibleFindings.map((fd) => {
                const pos = findPositions.get(fd.finding_id);
                if (!pos) return null;
                const isSelected = selected?.kind === 'finding' && selected.data.finding_id === fd.finding_id;
                const borderColor = isSelected
                  ? 'var(--accent-primary)'
                  : fd.verification_level >= 3
                    ? 'var(--sem-verified)'
                    : fd.verification_level >= 1
                      ? 'var(--sem-warning)'
                      : 'var(--border-hover)';
                return (
                  <button
                    key={fd.finding_id}
                    type="button"
                    onClick={() => setSelected({ kind: 'finding', data: fd })}
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: 244,
                      backgroundColor: 'var(--bg-surface)',
                      border: `1.5px solid ${borderColor}`,
                    }}
                    className="absolute p-3 text-left ui-radius interactive-surface"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <SeverityBadge severity={fd.severity} />
                        <VerificationBadge level={fd.verification_level} />
                      </div>
                      <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {fd.finding_id}
                      </span>
                    </div>
                    <p className="mt-2 line-clamp-2 text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      {fd.title}
                    </p>
                  </button>
                );
              })}
            </div>
          )}

          {mode === 'asset' && (
            <div className="mx-auto max-w-5xl space-y-6">
              <div className="label-meta">Asset Topology &amp; Coverage Ledger</div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {mission.assets.map((asset) => {
                  const isSel = selected?.kind === 'asset' && selected.data.asset_id === asset.asset_id;
                  return (
                    <button
                      key={asset.asset_id}
                      type="button"
                      onClick={() => setSelected({ kind: 'asset', data: asset })}
                      className="p-5 text-left surface-panel interactive-surface"
                      style={{
                        borderColor: isSel ? 'var(--accent-primary)' : undefined,
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <Badge tone="neutral" mono>
                          {asset.kind}
                        </Badge>
                        <CoverageRing pct={asset.coverage_pct} size={28} stroke={2.6} />
                      </div>
                      <div className="mt-3 font-mono-num text-[14px] font-semibold">{asset.label}</div>
                      <div className="mt-1 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {asset.address}
                      </div>
                      <div className="mt-4 flex flex-wrap gap-1.5">
                        {asset.anchors.map((a) => (
                          <span
                            key={a}
                            className="px-2 py-0.5 font-mono-num text-[11px] ui-radius"
                            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {mode === 'frontier' && (
            <div className="mx-auto max-w-4xl space-y-4">
              <div className="label-meta">Task Intent Dependency Frontier (seq ≤ {scrubSeq})</div>
              <div className="space-y-3">
                {visibleTasks.map((t) => {
                  const isSel = selected?.kind === 'task' && selected.data.id === t.id;
                  const tone =
                    t.status === 'completed'
                      ? 'verified'
                      : t.status === 'leased'
                        ? 'accent'
                        : t.status === 'dead_end' || t.status === 'failed'
                          ? 'danger'
                          : 'muted';
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelected({ kind: 'task', data: t })}
                      className="flex w-full items-center justify-between gap-4 p-4 text-left surface-panel interactive-surface"
                      style={{
                        borderColor: isSel ? 'var(--accent-primary)' : undefined,
                        opacity: t.status === 'dead_end' ? 0.55 : 1,
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <StatusDot tone={tone} pulse={t.status === 'leased'} />
                          <span className="font-mono-num text-[12px] font-semibold">{t.id}</span>
                          <span
                            className={`truncate text-[13px] font-medium ${t.status === 'dead_end' ? 'line-through' : ''}`}
                          >
                            {t.title}
                          </span>
                        </div>
                        <div className="mt-1.5 pl-4 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          deps: {t.dependencies.length > 0 ? t.dependencies.join(', ') : 'none'} · attempt{' '}
                          {t.attempt_count}/{t.max_attempts}
                          {t.lease_owner ? ` · lease: ${t.lease_owner}` : ''}
                        </div>
                      </div>
                      <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                        {t.status}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Slide-Over Inspector (360px) */}
        {selected && (
          <aside
            className="animate-drawer-in flex h-full w-[360px] shrink-0 flex-col border-l"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
          >
            <div
              className="flex items-center justify-between border-b px-5 py-3.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <span className="label-meta">Node Inspector · {selected.kind}</span>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X size={15} />
              </button>
            </div>

            <div className="pane-scroll flex-1 space-y-5 p-5">
              {selected.kind === 'fact' && (
                <>
                  <div>
                    <div className="flex items-center gap-2">
                      <Badge tone="accent" mono>{selected.data.kind}</Badge>
                      <Badge tone={selected.data.state === 'active' ? 'verified' : 'danger'} mono>
                        {selected.data.state}
                      </Badge>
                    </div>
                    <h3 className="mt-3 text-[15px] font-semibold">{selected.data.title}</h3>
                    <p className="mt-2 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                      {selected.data.description}
                    </p>
                  </div>
                  <InspectorKeyVal label="Canonical Key" value={selected.data.canonical_key} mono />
                  <InspectorKeyVal label="Source / Confidence" value={`${selected.data.source} (${Math.round(selected.data.confidence * 100)}%)`} mono />
                  <div>
                    <div className="mb-2 label-meta">Scalar Payload</div>
                    <pre
                      className="overflow-x-auto p-3 font-mono-num text-[11px] surface-elevated"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {JSON.stringify(selected.data.data, null, 2)}
                    </pre>
                  </div>
                </>
              )}

              {selected.kind === 'hypothesis' && (
                <>
                  <div>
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
                    <h3 className="mt-3 text-[14px] font-semibold leading-[1.45]">{selected.data.statement}</h3>
                  </div>
                  <div className="p-3.5 surface-elevated">
                    <div className="label-meta">成立与证伪判据 (Criteria)</div>
                    <p className="mt-1.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      {selected.data.criteria}
                    </p>
                  </div>
                  {selected.data.parked_reason && (
                    <div
                      className="p-3.5 text-[12px] ui-radius"
                      style={{ backgroundColor: 'var(--sem-warning-soft)', color: 'var(--sem-warning)' }}
                    >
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

              {selected.kind === 'finding' && (
                <>
                  <div className="flex items-center gap-2">
                    <SeverityBadge severity={selected.data.severity} />
                    <VerificationBadge level={selected.data.verification_level} />
                  </div>
                  <h3 className="text-[15px] font-semibold">{selected.data.title}</h3>
                  <p className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    {selected.data.summary}
                  </p>
                  <InspectorKeyVal label="Provenance" value={selected.data.provenance} mono />
                  <InspectorKeyVal label="Retest Mode / Status" value={`${selected.data.reproduction_spec.mode} · ${selected.data.retest_status}`} mono />
                  <InspectorKeyVal label="Refuter Status" value={selected.data.refuter_status} mono />
                </>
              )}

              {selected.kind === 'asset' && (
                <>
                  <h3 className="font-mono-num text-[15px] font-semibold">{selected.data.label}</h3>
                  <InspectorKeyVal label="Address" value={selected.data.address} mono />
                  <InspectorKeyVal
                    label="Coverage Ledger"
                    value={`${selected.data.coverage_pct}% (${selected.data.tested_endpoints}/${selected.data.total_endpoints} endpoints)`}
                    mono
                  />
                  <InspectorKeyVal label="Anchors" value={selected.data.anchors.join(', ')} mono />
                </>
              )}

              {selected.kind === 'task' && (
                <>
                  <h3 className="text-[14px] font-semibold">{selected.data.title}</h3>
                  <InspectorKeyVal label="Intent ID" value={selected.data.id} mono />
                  <InspectorKeyVal label="Status" value={selected.data.status} mono />
                  <InspectorKeyVal label="Lease Owner" value={selected.data.lease_owner ?? 'unassigned'} mono />
                  <InspectorKeyVal
                    label="Attempts"
                    value={`${selected.data.attempt_count} / ${selected.data.max_attempts}`}
                    mono
                  />
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Timeline Scrubber (EventLog seq Axis) */}
      <footer
        className="flex items-center gap-4 border-t px-5 py-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (scrubSeq >= maxSeq) setScrubSeq(1);
              setPlaying((p) => !p);
            }}
            className="flex h-8 w-8 items-center justify-center ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
            style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
            title={playing ? '暂停时间轴回放' : '播放认知图演进'}
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
          </button>

          <button
            type="button"
            onClick={() => setSpeed((s) => (s === 1 ? 4 : 1))}
            className="flex h-8 items-center gap-1 px-2 font-mono-num text-[11px] font-medium ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
            style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            <FastForward size={12} />
            {speed}x
          </button>

          <button
            type="button"
            onClick={() => {
              setPlaying(false);
              setScrubSeq(maxSeq);
            }}
            className="flex h-8 w-8 items-center justify-center ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
            style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
            title="跳回最新 seq"
          >
            <RotateCcw size={13} />
          </button>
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
            className="h-1.5 w-full cursor-pointer accent-[var(--accent-primary)]"
          />
          <div className="pointer-events-none relative mt-1 h-2 w-full">
            {milestones.map((ms) => (
              <span
                key={ms}
                title={`Milestone seq #${ms}`}
                className="absolute top-0 h-1.5 w-1 -translate-x-1/2 rounded-full"
                style={{
                  left: `${(ms / maxSeq) * 100}%`,
                  backgroundColor: ms <= scrubSeq ? 'var(--accent-primary)' : 'var(--border-hover)',
                }}
              />
            ))}
          </div>
        </div>

        <div className="shrink-0 text-right font-mono-num text-[12px]">
          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            seq #{scrubSeq}
          </span>
          <span style={{ color: 'var(--text-muted)' }}> / #{maxSeq}</span>
        </div>
      </footer>
    </div>
  );
}

function InspectorKeyVal({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
      <div className="label-meta">{label}</div>
      <div
        className={`mt-1 break-all text-[12px] ${mono ? 'font-mono-num' : ''}`}
        style={{ color: 'var(--text-primary)' }}
      >
        {value}
      </div>
    </div>
  );
}
