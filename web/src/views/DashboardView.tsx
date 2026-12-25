import { useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Check,
  Copy,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import {
  Badge,
  cacheHitRate,
  formatTokens,
  MissionStatusIndicator,
  RiskBadge,
} from '../components/ui/Primitives';

const CLI_SNIPPET = `cd Aporia
go run ./cmd/aporia benchmark -out benchmarks/out
go run ./cmd/aporia replay -trace benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node contracts/test-contracts.mjs $report.DirectoryName`;

export function DashboardView() {
  const {
    missions,
    traffic,
    approvals,
    enterMission,
    setGlobalRoute,
    setNewMissionWizardOpen,
    createMission,
    decideApproval,
  } = useAporiaStore();

  const [quickTarget, setQuickTarget] = useState('');
  const [modelTab, setModelTab] = useState<'all' | 'pi/claude-sonnet-4' | 'pi/gpt-4.1-mini'>('all');
  const [copiedCli, setCopiedCli] = useState(false);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals],
  );

  const findingStats = useMemo(() => {
    const all = missions.flatMap((m) => m.findings);
    return {
      total: all.length,
      l0: all.filter((f) => f.verification_level === 0).length,
      l1: all.filter((f) => f.verification_level >= 1).length,
      l2: all.filter((f) => f.verification_level >= 2).length,
      l3: all.filter((f) => f.verification_level >= 3).length,
      l4: all.filter((f) => f.verification_level >= 4).length,
      verified: all.filter((f) => f.verification_level >= 3).length,
      critical: all.filter((f) => f.severity === 'critical').length,
      high: all.filter((f) => f.severity === 'high').length,
      medium: all.filter((f) => f.severity === 'medium').length,
    };
  }, [missions]);

  const tokenTurns = useMemo(() => {
    const all = missions.flatMap((m) => m.turn_usage);
    return modelTab === 'all' ? all : all.filter((t) => t.model === modelTab);
  }, [missions, modelTab]);

  const tokenTotals = useMemo(() => {
    return tokenTurns.reduce(
      (acc, t) => ({
        input: acc.input + t.usage.input_tokens,
        cached: acc.cached + t.usage.cached_input_tokens,
        uncached: acc.uncached + t.usage.uncached_input_tokens,
        output: acc.output + t.usage.output_tokens,
      }),
      { input: 0, cached: 0, uncached: 0, output: 0 },
    );
  }, [tokenTurns]);

  const maxBarTokens = useMemo(
    () => Math.max(1, ...tokenTurns.map((t) => t.usage.input_tokens + t.usage.output_tokens)),
    [tokenTurns],
  );

  const recentEvents = useMemo(() => {
    return missions
      .flatMap((m) =>
        m.events.map((ev) => ({ ...ev, missionId: m.mission_id, missionName: m.name })),
      )
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 6);
  }, [missions]);

  const handleQuickLaunch = (e: React.FormEvent) => {
    e.preventDefault();
    const t = quickTarget.trim();
    if (!t) {
      setNewMissionWizardOpen(true);
      return;
    }
    const cleanName = t.replace(/^https?:\/\//, '').split('/')[0] || 'New-Target';
    createMission({
      name: cleanName,
      kind: 'web_blackbox',
      goal: `对授权目标 ${t} 开展边界探测与多租户/鉴权核验，所有结论须过 L1–L4 零误报门禁。`,
      target: cleanName,
      budgetUsd: 20,
      deadlineMinutes: 90,
      maxConcurrency: 4,
    });
    setQuickTarget('');
  };

  const handleCopyCli = () => {
    navigator.clipboard?.writeText(CLI_SNIPPET);
    setCopiedCli(true);
    window.setTimeout(() => setCopiedCli(false), 1600);
  };

  const runningCount = missions.filter((m) => m.status === 'running').length;
  const pausedCount = missions.filter((m) => m.status === 'paused').length;
  const hitPct = cacheHitRate(tokenTotals.cached, tokenTotals.input);
  const totalAllTokens = Math.max(1, tokenTotals.input + tokenTotals.output);

  return (
    <div className="pane-scroll h-full w-full" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      <div className="mx-auto max-w-[1160px] space-y-10 p-8 lg:p-10">
        {/* 1. Hero Quick-Dispatch Band — OpenAI editorial restraint on true white */}
        <section className="mx-auto max-w-[780px] space-y-5 pt-2 text-center">
          <div className="flex items-center justify-center gap-2">
            <Badge tone="verified">
              <ShieldCheck size={12} strokeWidth={1.7} />
              Scope: Fail-Closed
            </Badge>
            <Badge tone="neutral" mono>
              aporia.v0.1
            </Badge>
          </div>

          <h1 className="title-display">以可证伪证据链驱动安全研究</h1>
          <p className="mx-auto max-w-[560px] text-[14px]" style={{ color: 'var(--text-secondary)' }}>
            下发授权目标并即时调度受管 Worker，每一条漏洞结论均经过四级零误报验证门与 SHA-256 收据核验。
          </p>

          <form
            onSubmit={handleQuickLaunch}
            className="mx-auto mt-6 flex max-w-[680px] items-center gap-2 ui-card-radius p-2 pl-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              boxShadow: 'var(--shadow-composer)',
            }}
          >
            <input
              value={quickTarget}
              onChange={(e) => setQuickTarget(e.target.value)}
              placeholder="输入授权域名、URL 或仓库路径（如 api.staging.lab）"
              className="h-9 flex-1 bg-transparent text-[14px] outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
            <button
              type="button"
              onClick={() => setNewMissionWizardOpen(true)}
              className="hidden sm:inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              高级向导
            </button>
            <button
              type="submit"
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium interactive-surface"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <span>启动作战</span>
              <ArrowUp size={14} strokeWidth={1.8} />
            </button>
          </form>
        </section>

        {/* 2. L0–L4 Proof Pipeline Ribbon — Borderless quiet #fafafa surface */}
        <section className="surface-quiet p-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck size={15} strokeWidth={1.65} style={{ color: 'var(--accent-primary)' }} />
              <h2 className="title-section">四级零误报验证门（L0–L4 Proof Pipeline）</h2>
            </div>
            <button
              type="button"
              onClick={() => setGlobalRoute('findings')}
              className="inline-flex items-center gap-1 text-[12px] font-medium hover:underline"
              style={{ color: 'var(--accent-primary)' }}
            >
              进入证据裁决台 <ArrowRight size={12} strokeWidth={1.7} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-5 md:grid-cols-5">
            <ProofStageColumn
              stage="L0"
              title="模型假设锁定"
              count={findingStats.l0}
              note="无工具收据 · 禁用导出"
              color="var(--text-muted)"
              locked
              onClick={() => setGlobalRoute('findings')}
            />
            <ProofStageColumn
              stage="L1"
              title="Provenance 溯源"
              count={findingStats.l1}
              note="绑定受控工具来源"
              color="var(--text-secondary)"
              onClick={() => setGlobalRoute('findings')}
            />
            <ProofStageColumn
              stage="L2"
              title="SHA-256 收据"
              count={findingStats.l2}
              note="原始流量 / 偏移核对"
              color="var(--sem-warning)"
              onClick={() => setGlobalRoute('findings')}
            />
            <ProofStageColumn
              stage="L3"
              title="PoC 隔离复测"
              count={findingStats.l3}
              note="独立容器哈希一致"
              color="var(--text-primary)"
              onClick={() => setGlobalRoute('findings')}
            />
            <ProofStageColumn
              stage="L4"
              title="Refuter 独立证伪"
              count={findingStats.l4}
              note="通过反证 · 零误报交付"
              color="var(--accent-primary)"
              onClick={() => setGlobalRoute('findings')}
            />
          </div>
        </section>

        {/* 3. Editorial KPI Strip — Single top/bottom hairline, whitespace dividers */}
        <section
          className="grid grid-cols-2 gap-6 border-y py-6 md:grid-cols-3 xl:grid-cols-5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <EditorialMetric
            label="活跃任务"
            value={`${runningCount}`}
            suffix={`/ ${missions.length}`}
            sub={`探索 ${runningCount} · 暂停 ${pausedCount}`}
            onClick={() => setGlobalRoute('missions')}
          />
          <EditorialMetric
            label="实锤漏洞 (L3+)"
            value={`${findingStats.verified}`}
            suffix={`/ ${findingStats.total}`}
            sub={`严重 ${findingStats.critical} · 高危 ${findingStats.high}`}
            valueColor="var(--accent-primary)"
            onClick={() => setGlobalRoute('findings')}
          />
          <EditorialMetric
            label="MITM 流量收据"
            value={`${traffic.length}`}
            sub="受管代理已录制"
            onClick={() => setGlobalRoute('traffic')}
          />
          <EditorialMetric
            label="待人工审批"
            value={`${pendingApprovals.length}`}
            sub="Fail-Closed 超时拒绝"
            valueColor={pendingApprovals.length > 0 ? 'var(--sem-danger)' : 'var(--text-primary)'}
            onClick={() => setGlobalRoute('approvals')}
          />
          <EditorialMetric
            label="累计 Token"
            value={formatTokens(tokenTotals.input + tokenTotals.output)}
            sub={`Prefix Cache ${hitPct}%`}
            onClick={() => setGlobalRoute('replay')}
          />
        </section>

        {/* 4. Active Missions + Inline Approval Action Queue */}
        <section className="grid grid-cols-1 gap-8 xl:grid-cols-12">
          {/* Left 7 cols */}
          <div className="space-y-8 xl:col-span-7">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="title-section">活跃作战室</h2>
                <button
                  type="button"
                  onClick={() => setGlobalRoute('missions')}
                  className="inline-flex items-center gap-1 text-[12px] font-medium hover:underline"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  全部任务 <ArrowRight size={12} strokeWidth={1.7} />
                </button>
              </div>

              <div className="space-y-2.5">
                {missions.map((m) => {
                  const ver = m.findings.filter((f) => f.verification_level >= 3).length;
                  return (
                    <button
                      key={m.mission_id}
                      type="button"
                      onClick={() => enterMission(m.mission_id, 'sessions')}
                      className="flex w-full items-center justify-between gap-4 ui-card-radius px-5 py-4 text-left interactive-surface hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid transparent',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {m.name}
                          </span>
                          <MissionStatusIndicator status={m.status} />
                        </div>
                        <div className="mt-1 line-clamp-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                          {m.goal}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-4">
                        <div className="text-right font-mono-num text-[11px]">
                          <div style={{ color: 'var(--accent-primary)' }}>{ver} Verified</div>
                          <div style={{ color: 'var(--text-muted)' }}>
                            E{m.epoch} · #{m.current_seq}
                          </div>
                        </div>
                        <ArrowUpRight size={15} strokeWidth={1.6} style={{ color: 'var(--text-muted)' }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quiet EventLog Feed */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="title-section">不可变 EventLog 动态</h2>
                <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  SQLite WAL Single-Writer
                </span>
              </div>
              <div className="divide-y border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                {recentEvents.map((ev) => (
                  <button
                    key={ev.event_id}
                    type="button"
                    onClick={() => enterMission(ev.missionId, 'sessions')}
                    className="flex w-full items-center justify-between gap-3 px-2 py-3 text-left transition-colors hover:bg-[var(--bg-elevated)]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        #{ev.sequence}
                      </span>
                      <Badge tone="neutral">{ev.missionName}</Badge>
                      <span className="truncate font-mono-num text-[12px]" style={{ color: 'var(--text-primary)' }}>
                        {ev.event_type}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      E{ev.epoch}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right 5 cols: Inline Approval Action Queue */}
          <div className="space-y-4 xl:col-span-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert size={15} strokeWidth={1.65} style={{ color: 'var(--sem-danger)' }} />
                <h2 className="title-section">即时拦截审批焦点</h2>
              </div>
              <button
                type="button"
                onClick={() => setGlobalRoute('approvals')}
                className="inline-flex items-center gap-1 text-[12px] font-medium hover:underline"
                style={{ color: 'var(--accent-primary)' }}
              >
                审批中心 <ArrowRight size={12} strokeWidth={1.7} />
              </button>
            </div>

            {pendingApprovals.length === 0 ? (
              <div className="surface-quiet py-12 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                当前无待审批操作，所有 Worker 均在 RoE 白名单内执行。
              </div>
            ) : (
              <div className="space-y-3">
                {pendingApprovals.map((item) => (
                  <div key={item.approval_id} className="surface-panel space-y-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <RiskBadge risk={item.risk} />
                        <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {item.mission_name} · {item.worker_id}
                        </span>
                      </div>
                      <span
                        className="font-mono-num text-[11px] font-medium"
                        style={{ color: item.remaining_seconds <= 60 ? 'var(--sem-danger)' : 'var(--sem-warning)' }}
                      >
                        {item.remaining_seconds}s
                      </span>
                    </div>

                    <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      {item.action_summary}
                    </div>

                    <pre
                      className="whitespace-pre-wrap break-words p-3 font-mono-num text-[11px] ui-radius"
                      style={{ backgroundColor: 'var(--bg-code)', color: '#f5f5f5' }}
                    >
                      {item.proposed_command}
                    </pre>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span
                        className="text-[12px] font-medium"
                        style={{
                          color: item.scope_check.passed ? 'var(--accent-primary)' : 'var(--sem-danger)',
                        }}
                      >
                        {item.scope_check.passed ? '✓ Scope 允许' : '✕ Scope 规则禁止'}
                      </span>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => decideApproval(item.approval_id, 'denied', 'dashboard_quick_deny')}
                          className="flex h-7 items-center gap-1 rounded-full px-3 text-[11px] font-medium interactive-surface"
                          style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
                        >
                          <X size={12} strokeWidth={1.7} /> 拒绝
                        </button>
                        <button
                          type="button"
                          disabled={!item.scope_check.passed}
                          onClick={() => decideApproval(item.approval_id, 'approved', 'dashboard_quick_approve')}
                          className="flex h-7 items-center gap-1 rounded-full px-3.5 text-[11px] font-medium interactive-surface disabled:opacity-30"
                          style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                        >
                          <Check size={12} strokeWidth={1.7} /> 放行
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 5. Token Consumption & Prefix Cache Chart — Restrained monochrome + #10a37f */}
        <section className="surface-panel p-6">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="title-section">四列 Token 账本与 Prefix Cache 趋势</h2>
              <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                aporia.v0.1 usage ledger · 琥珀细框标示前缀缓存击穿轮次
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              {(['all', 'pi/claude-sonnet-4', 'pi/gpt-4.1-mini'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModelTab(m)}
                  className="rounded-full px-3 py-1 text-[11px] font-medium interactive-surface"
                  style={{
                    backgroundColor: modelTab === m ? 'var(--cta-bg)' : 'var(--bg-elevated)',
                    color: modelTab === m ? 'var(--cta-fg)' : 'var(--text-secondary)',
                  }}
                >
                  {m === 'all' ? '全部模型' : m}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[240px_1fr]">
            <div
              className="flex flex-col justify-between gap-5 border-b pb-5 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-6"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="label-meta">合计（输入 + 输出）</div>
                <div className="font-editorial mt-1 text-[30px] font-normal leading-none num-tabular">
                  {formatTokens(tokenTotals.input + tokenTotals.output)}
                </div>
                <div className="mt-1.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  {tokenTurns.length} 次结构化与工具轮次
                </div>
              </div>

              <div className="space-y-3">
                <SegmentRow
                  label="缓存命中 (cached)"
                  value={tokenTotals.cached}
                  total={totalAllTokens}
                  color="var(--accent-primary)"
                />
                <SegmentRow
                  label="未命中输入 (uncached)"
                  value={tokenTotals.uncached}
                  total={totalAllTokens}
                  color="var(--text-primary)"
                />
                <SegmentRow
                  label="模型输出 (output)"
                  value={tokenTotals.output}
                  total={totalAllTokens}
                  color="var(--border-strong)"
                />
              </div>
            </div>

            <div className="flex flex-col justify-between">
              <div className="flex h-44 items-end gap-2.5 overflow-x-auto pb-2 pt-4">
                {tokenTurns.map((t, idx) => {
                  const total = t.usage.input_tokens + t.usage.output_tokens;
                  const heightPct = Math.max(12, Math.round((total / maxBarTokens) * 100));
                  const cachedPct = (t.usage.cached_input_tokens / Math.max(1, total)) * 100;
                  const uncachedPct = (t.usage.uncached_input_tokens / Math.max(1, total)) * 100;
                  const outPct = 100 - cachedPct - uncachedPct;

                  return (
                    <div
                      key={`${t.seq}-${idx}`}
                      title={`#${t.seq} (${t.role}) · In ${formatTokens(t.usage.input_tokens)} / Cache ${formatTokens(t.usage.cached_input_tokens)} / Out ${formatTokens(t.usage.output_tokens)}`}
                      className="flex h-full min-w-[32px] max-w-[50px] flex-1 flex-col items-center justify-end gap-1.5"
                    >
                      <div
                        className="flex w-full flex-col overflow-hidden rounded-md"
                        style={{
                          height: `${heightPct}%`,
                          outline: t.cache_break_reason ? '1.5px solid var(--sem-warning)' : 'none',
                          outlineOffset: '2px',
                        }}
                      >
                        <div style={{ height: `${outPct}%`, backgroundColor: 'var(--border-strong)' }} />
                        <div style={{ height: `${uncachedPct}%`, backgroundColor: 'var(--text-primary)' }} />
                        <div style={{ height: `${cachedPct}%`, backgroundColor: 'var(--accent-primary)' }} />
                      </div>
                      <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        #{t.seq}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center justify-between text-[12px]" style={{ color: 'var(--text-muted)' }}>
                <span>按 EventLog seq 顺序采样</span>
                <button
                  type="button"
                  onClick={() => setGlobalRoute('replay')}
                  className="inline-flex items-center gap-1 font-medium hover:underline"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  打开完整缓存火焰图 <ArrowRight size={12} strokeWidth={1.7} />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 6. Aporia v0.1 Dual-Core Reality & Local CLI Strip */}
        <section className="surface-quiet p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="title-section">Aporia v0.1 本地双核实况与离线联调</h2>
              <Badge tone="neutral">Go Control Plane ⇄ JSON-RPC 2.0 ⇄ TS pi-bridge</Badge>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyCli}
                className="flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                {copiedCli ? <Check size={13} style={{ color: 'var(--accent-primary)' }} /> : <Copy size={13} strokeWidth={1.6} />}
                {copiedCli ? '已复制命令' : '复制 PowerShell 命令'}
              </button>
              <button
                type="button"
                onClick={() => setGlobalRoute('benchmarks')}
                className="flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                <ShieldCheck size={13} strokeWidth={1.6} style={{ color: 'var(--accent-primary)' }} />
                查看 12 场景评测基准
              </button>
              <button
                type="button"
                onClick={() => setGlobalRoute('replay')}
                className="flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium interactive-surface"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
              >
                <Terminal size={13} strokeWidth={1.6} /> 拖入 trace.json 复盘
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-7">
              <ArchNodeCard
                badge="v0.1 已落地"
                badgeTone="verified"
                title="Go 控制面 + TS pi-bridge"
                detail="SQLite WAL 单写者 EventLog · SHA-256 ArtifactStore · 全双工 JSON-RPC 2.0 · Host 默认拒绝工具执行"
              />
              <ArchNodeCard
                badge="v0.1 已实测"
                badgeTone="verified"
                title="Go Benchmark & Replay CLI"
                detail="10 组共享 Schema · aporia benchmark/replay 可运行 · run-818084534: 12/12 PASS · golden_match=true · P50 47ms"
              />
              <ArchNodeCard
                badge="v0.2+ 演进中"
                badgeTone="warning"
                title="沙箱 / Provider / HTTP API"
                detail="真实 Pi/Provider、Docker 执行器、ScopeGate、MITM 与 HTTP/SSE API 随后端迭代接入"
              />
            </div>

            <pre
              className="whitespace-pre-wrap break-words p-4 font-mono-num text-[11px] leading-[1.65] ui-card-radius lg:col-span-5"
              style={{ backgroundColor: 'var(--bg-code)', color: '#e5e5e5' }}
            >
              {CLI_SNIPPET}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}

function ProofStageColumn({
  stage,
  title,
  count,
  note,
  color,
  locked = false,
  onClick,
}: {
  stage: string;
  title: string;
  count: number;
  note: string;
  color: string;
  locked?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="ui-radius p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
    >
      <div className="flex items-center justify-between">
        <span className="font-mono-num text-[11px] font-medium" style={{ color }}>
          {stage}
        </span>
        {locked && <Lock size={12} strokeWidth={1.6} style={{ color: 'var(--text-muted)' }} />}
      </div>
      <div
        className="font-editorial mt-2 text-[28px] font-normal leading-none num-tabular"
        style={{ color: count > 0 ? color : 'var(--text-muted)' }}
      >
        {count}
      </div>
      <div className="mt-2 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
        {title}
      </div>
      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {note}
      </div>
    </button>
  );
}

function EditorialMetric({
  label,
  value,
  suffix,
  sub,
  valueColor,
  onClick,
}: {
  label: string;
  value: string;
  suffix?: string;
  sub: string;
  valueColor?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-left transition-opacity hover:opacity-75"
    >
      <div className="label-meta">{label}</div>
      <div className="mt-2 flex items-baseline gap-1.5 num-tabular">
        <span
          className="font-editorial text-[28px] font-normal leading-none"
          style={{ color: valueColor ?? 'var(--text-primary)' }}
        >
          {value}
        </span>
        {suffix && (
          <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            {suffix}
          </span>
        )}
      </div>
      <div className="mt-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
        {sub}
      </div>
    </button>
  );
}

function ArchNodeCard({
  badge,
  badgeTone,
  title,
  detail,
}: {
  badge: string;
  badgeTone: 'verified' | 'warning';
  title: string;
  detail: string;
}) {
  return (
    <div
      className="ui-card-radius space-y-2 p-4"
      style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
    >
      <Badge tone={badgeTone}>{badge}</Badge>
      <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
        {title}
      </div>
      <p className="text-[12px] leading-[1.55]" style={{ color: 'var(--text-secondary)' }}>
        {detail}
      </p>
    </div>
  );
}

function SegmentRow({
  label,
  value,
  total,
  color,
}: {
  label: string;
  value: number;
  total: number;
  color: string;
}) {
  const pct = Math.round((value / Math.max(1, total)) * 100);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[12px]">
        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
        <span className="font-mono-num text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
          {formatTokens(value)} ({pct}%)
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}
