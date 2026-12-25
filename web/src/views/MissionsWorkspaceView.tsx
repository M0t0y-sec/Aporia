import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  LayoutGrid,
  List,
  Pause,
  Play,
  Plus,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import {
  Badge,
  formatTokens,
  MissionKindLabel,
  MissionStatusIndicator,
} from '../components/ui/Primitives';
import type { Mission } from '../types/aporia';

export function MissionsWorkspaceView() {
  const {
    missions,
    approvals,
    enterMission,
    toggleMissionPause,
    setNewMissionWizardOpen,
    setGlobalRoute,
  } = useAporiaStore();

  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'awaiting_approval' | 'paused'>('all');

  const stats = useMemo(() => {
    const runningMissions = missions.filter((m) => m.status === 'running').length;
    const activeWorkers = missions.reduce(
      (acc, m) => acc + m.workers.filter((w) => w.status === 'active' || w.status === 'backoff_429').length,
      0,
    );
    const totalWorkers = missions.reduce((acc, m) => acc + m.workers.length, 0);
    const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;
    const verifiedFindings = missions.reduce(
      (acc, m) => acc + m.findings.filter((f) => f.verification_level >= 3).length,
      0,
    );
    const totalTokens = missions.reduce(
      (acc, m) => acc + m.usage.input_tokens + m.usage.output_tokens,
      0,
    );
    return { runningMissions, activeWorkers, totalWorkers, pendingApprovals, verifiedFindings, totalTokens };
  }, [approvals, missions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return missions.filter((m) => {
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.goal.toLowerCase().includes(q) ||
        m.run_id.toLowerCase().includes(q)
      );
    });
  }, [missions, search, statusFilter]);

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1440px] space-y-8 p-6 lg:p-8">
        {/* Page Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">Workspace · Multi-Mission Control</div>
            <h1 className="title-page mt-1.5">授权安全研究任务群</h1>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setGlobalRoute('replay')}
              className="h-9 rounded-full px-4 text-[13px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
            >
              离线 Trace 回放
            </button>
            <button
              type="button"
              onClick={() => setNewMissionWizardOpen(true)}
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-medium"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <Plus size={15} strokeWidth={1.7} />
              新建任务
            </button>
          </div>
        </div>

        {/* Top KPI Stat Strip */}
        <section className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          <KpiCard label="运行中任务" value={`${stats.runningMissions}`} sub={`共 ${missions.length} 个任务`} />
          <KpiCard
            label="活跃 Worker 容器"
            value={`${stats.activeWorkers} / ${Math.max(stats.totalWorkers, 8)}`}
            sub="独立沙箱隔离"
          />
          <button
            type="button"
            onClick={() => setGlobalRoute('approvals')}
            className="text-left surface-panel p-4 interactive-surface"
          >
            <div className="label-meta">全局待审批</div>
            <div
              className="mt-2 font-mono-num text-[24px] font-semibold leading-none"
              style={{ color: stats.pendingApprovals > 0 ? 'var(--sem-danger)' : 'var(--text-primary)' }}
            >
              {stats.pendingApprovals}
            </div>
            <div className="mt-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              Fail-Closed 超时自动拒绝
            </div>
          </button>
          <KpiCard
            label="实锤漏洞 (L3/L4)"
            value={`${stats.verifiedFindings}`}
            sub="零误报门禁核验"
            accentColor="var(--sem-verified)"
          />
          <KpiCard
            label="累计 Token 账本"
            value={formatTokens(stats.totalTokens)}
            sub="含 Prefix Cache 计量"
          />
        </section>

        {/* Toolbar */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索任务名、run_id 或目标..."
                  className="h-9 w-64 pl-9 pr-3 text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>

              <div
                className="flex items-center rounded-full p-1"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              >
                {(
                  [
                    ['all', '全部'],
                    ['running', '运行中'],
                    ['awaiting_approval', '待审批'],
                    ['paused', '已暂停'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setStatusFilter(val)}
                    className="rounded-full px-3 py-1 text-[12px] font-medium"
                    style={{
                      backgroundColor: statusFilter === val ? 'var(--bg-surface)' : 'transparent',
                      color: statusFilter === val ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="flex items-center p-1 ui-radius"
              style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className="flex h-7 w-7 items-center justify-center ui-radius"
                style={{
                  backgroundColor: viewMode === 'grid' ? 'var(--bg-elevated)' : 'transparent',
                  color: viewMode === 'grid' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
                aria-label="卡片视图"
              >
                <LayoutGrid size={14} />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className="flex h-7 w-7 items-center justify-center ui-radius"
                style={{
                  backgroundColor: viewMode === 'table' ? 'var(--bg-elevated)' : 'transparent',
                  color: viewMode === 'table' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
                aria-label="列表视图"
              >
                <List size={14} />
              </button>
            </div>
          </div>

          {/* Mission Cards or Table */}
          {viewMode === 'grid' ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
              {filtered.map((mission) => (
                <MissionCard
                  key={mission.mission_id}
                  mission={mission}
                  onEnter={() => enterMission(mission.mission_id, 'sessions')}
                  onTogglePause={() => toggleMissionPause(mission.mission_id)}
                />
              ))}
            </div>
          ) : (
            <div className="overflow-hidden surface-panel">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr
                    className="border-b label-meta"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <th className="px-4 py-3">任务</th>
                    <th className="px-4 py-3">状态</th>
                    <th className="px-4 py-3">验证漏斗 (H / O / V)</th>
                    <th className="px-4 py-3">资产覆盖</th>
                    <th className="px-4 py-3">预算消耗</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((m) => {
                    const avgCov =
                      m.assets.length > 0
                        ? Math.round(m.assets.reduce((a, b) => a + b.coverage_pct, 0) / m.assets.length)
                        : 0;
                    const hyp = m.findings.filter((f) => f.verification_level === 0).length;
                    const obs = m.findings.filter(
                      (f) => f.verification_level === 1 || f.verification_level === 2,
                    ).length;
                    const ver = m.findings.filter((f) => f.verification_level >= 3).length;
                    return (
                      <tr
                        key={m.mission_id}
                        className="border-b last:border-b-0 interactive-surface hover:bg-[var(--bg-elevated)]"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <td className="px-4 py-3.5">
                          <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                            {m.name}
                          </div>
                          <div className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {m.run_id} · {MissionKindLabel(m.kind)}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <MissionStatusIndicator status={m.status} />
                        </td>
                        <td className="px-4 py-3.5 font-mono-num text-[12px]">
                          <span style={{ color: 'var(--text-muted)' }}>{hyp}</span>
                          <span className="mx-1.5" style={{ color: 'var(--border-strong)' }}>:</span>
                          <span style={{ color: 'var(--sem-warning)' }}>{obs}</span>
                          <span className="mx-1.5" style={{ color: 'var(--border-strong)' }}>:</span>
                          <span style={{ color: 'var(--sem-verified)' }}>{ver}</span>
                        </td>
                        <td className="px-4 py-3.5 font-mono-num text-[12px]">{avgCov}%</td>
                        <td className="px-4 py-3.5 font-mono-num text-[12px]">
                          ${m.roe.spent_usd.toFixed(2)} / ${m.roe.max_budget_usd}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => enterMission(m.mission_id, 'overview')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-medium ui-radius"
                            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                          >
                            进入作战室
                            <ArrowUpRight size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Engineering Charter & Runtime Invariants Strip */}
        <section className="surface-panel p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="label-meta">Aporia v0.1 确定性控制面不变量</div>
            <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Go Control Plane · TS pi-bridge · SQLite WAL
            </span>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            <InvariantItem
              title="Scope Fail-Closed"
              detail="未命中白名单的工具调用一律默认拒绝；目标级并发与 429 Retry-After 退避全程留痕。"
            />
            <InvariantItem
              title="零误报四级验证门"
              detail="model-only 提案停留在 L0 并物理禁用导出；高危结论必须经过 L1–L4 收据、复测与证伪。"
            />
            <InvariantItem
              title="大输出 SHA-256 落盘"
              detail="原始流量与工具回显写入内容寻址 ArtifactStore，JSON-RPC 管道仅传 ≤4096B 预览引用。"
            />
            <InvariantItem
              title="不可变单写者账本"
              detail="SQLite WAL 串行提交幂等 EventLog，支持任意历史 seq 时光倒流与 0 后端离线复盘。"
            />
          </div>
        </section>
      </div>
    </div>
  );
}

function InvariantItem({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="p-3.5 surface-elevated">
      <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
        {title}
      </div>
      <p className="mt-1.5 text-[12px] leading-[1.5]" style={{ color: 'var(--text-secondary)' }}>
        {detail}
      </p>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  accentColor,
}: {
  label: string;
  value: string;
  sub: string;
  accentColor?: string;
}) {
  return (
    <div className="surface-panel p-4">
      <div className="label-meta">{label}</div>
      <div
        className="mt-2 font-mono-num text-[24px] font-semibold leading-none"
        style={{ color: accentColor ?? 'var(--text-primary)' }}
      >
        {value}
      </div>
      <div className="mt-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
        {sub}
      </div>
    </div>
  );
}

function MissionCard({
  mission,
  onEnter,
  onTogglePause,
}: {
  mission: Mission;
  onEnter: () => void;
  onTogglePause: () => void;
}) {
  const avgCoverage =
    mission.assets.length > 0
      ? Math.round(mission.assets.reduce((acc, a) => acc + a.coverage_pct, 0) / mission.assets.length)
      : 0;
  const hypCount = mission.findings.filter((f) => f.verification_level === 0).length;
  const obsCount = mission.findings.filter(
    (f) => f.verification_level === 1 || f.verification_level === 2,
  ).length;
  const verCount = mission.findings.filter((f) => f.verification_level >= 3).length;
  const totalF = Math.max(1, hypCount + obsCount + verCount);
  const budgetPct = Math.min(100, Math.round((mission.roe.spent_usd / mission.roe.max_budget_usd) * 100));

  return (
    <article className="flex flex-col justify-between surface-panel p-5 interactive-surface">
      <div>
        {/* Card Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {mission.name}
              </h2>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <Badge tone="neutral">{MissionKindLabel(mission.kind)}</Badge>
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                epoch {mission.epoch} · seq {mission.current_seq}
              </span>
            </div>
          </div>
          <MissionStatusIndicator status={mission.status} />
        </div>

        {/* Goal Statement */}
        <p
          className="mt-3.5 line-clamp-2 text-[13px] leading-[1.5]"
          style={{ color: 'var(--text-secondary)' }}
        >
          {mission.goal}
        </p>

        {/* Mini Verification Funnel Bar */}
        <div className="mt-5">
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="label-meta">验证漏斗 (Hyp : Obs : Ver)</span>
            <span className="font-mono-num">
              <span style={{ color: 'var(--text-muted)' }}>{hypCount}</span>
              <span className="mx-1" style={{ color: 'var(--border-strong)' }}>:</span>
              <span style={{ color: 'var(--sem-warning)' }}>{obsCount}</span>
              <span className="mx-1" style={{ color: 'var(--border-strong)' }}>:</span>
              <span className="font-semibold" style={{ color: 'var(--sem-verified)' }}>{verCount}</span>
            </span>
          </div>
          <div
            className="flex h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div style={{ width: `${(hypCount / totalF) * 100}%`, backgroundColor: 'var(--text-muted)' }} />
            <div style={{ width: `${(obsCount / totalF) * 100}%`, backgroundColor: 'var(--sem-warning)' }} />
            <div style={{ width: `${(verCount / totalF) * 100}%`, backgroundColor: 'var(--sem-verified)' }} />
          </div>
        </div>

        {/* Metrics Row */}
        <div
          className="mt-4 grid grid-cols-3 gap-3 border-t pt-4"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div>
            <div className="label-meta">资产覆盖</div>
            <div className="mt-1 font-mono-num text-[13px] font-semibold">{avgCoverage}%</div>
          </div>
          <div>
            <div className="label-meta">活跃 Worker</div>
            <div className="mt-1 font-mono-num text-[13px] font-semibold">{mission.workers.length}</div>
          </div>
          <div>
            <div className="label-meta">预算 ({budgetPct}%)</div>
            <div className="mt-1 font-mono-num text-[13px] font-semibold">
              ${mission.roe.spent_usd.toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      {/* Footer Actions */}
      <div
        className="mt-5 flex items-center justify-between border-t pt-4"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <span className="inline-flex items-center gap-1.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <ShieldCheck size={13} style={{ color: 'var(--sem-verified)' }} />
          {mission.roe.mode}
        </span>

        <div className="flex items-center gap-2">
          {mission.status !== 'aborted' && (
            <button
              type="button"
              onClick={onTogglePause}
              className="flex h-8 w-8 items-center justify-center ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
              style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
              title={mission.status === 'paused' ? '恢复任务' : '暂停任务'}
            >
              {mission.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
            </button>
          )}
          <button
            type="button"
            onClick={onEnter}
            className="flex h-8 items-center gap-1.5 px-3 text-[12px] font-medium ui-radius interactive-surface"
            style={{
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent-primary)',
              border: '1px solid var(--accent-border)',
            }}
          >
            进入作战室
            <ArrowUpRight size={13} />
          </button>
        </div>
      </div>
    </article>
  );
}
