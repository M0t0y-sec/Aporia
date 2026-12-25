import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Link2,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type { ApprovalRequest } from '../types/aporia';
import { Badge, RiskBadge } from '../components/ui/Primitives';

export function ApprovalsView({ missionId }: { missionId?: string }) {
  const { approvals, auditChain, decideApproval } = useAporiaStore();

  const scoped = useMemo(
    () => (missionId ? approvals.filter((a) => a.mission_id === missionId) : approvals),
    [approvals, missionId],
  );
  const pending = useMemo(() => scoped.filter((a) => a.status === 'pending'), [scoped]);
  const resolved = useMemo(() => scoped.filter((a) => a.status !== 'pending'), [scoped]);

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [criticalConfirm, setCriticalConfirm] = useState<ApprovalRequest | null>(null);

  const clampedIdx = Math.min(selectedIdx, Math.max(0, pending.length - 1));
  const currentItem = pending[clampedIdx] ?? null;

  const triggerApprove = (item: ApprovalRequest) => {
    if (!item.scope_check.passed) return; // Fail-Closed: scope violation cannot be approved here
    if (item.risk === 'CRITICAL') {
      setCriticalConfirm(item);
    } else {
      decideApproval(item.approval_id, 'approved');
    }
  };

  // Full keyboard flow: J/K navigate, A approve, D deny, Enter expand context
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (criticalConfirm) {
        if (e.key === 'Escape') setCriticalConfirm(null);
        return;
      }
      if (!currentItem) return;

      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(pending.length - 1, i + 1));
      } else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        triggerApprove(currentItem);
      } else if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        decideApproval(currentItem.approval_id, 'denied', 'operator_keyboard_deny_dead_end');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        setExpandedId((prev) => (prev === currentItem.approval_id ? null : currentItem.approval_id));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [criticalConfirm, currentItem, decideApproval, pending.length]);

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1280px] space-y-8 p-6 lg:p-8">
        {/* Header & Keyboard Legend */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">
              {missionId ? 'Mission Approval Gate' : 'Global Fail-Closed Approval Center'}
            </div>
            <h1 className="title-page mt-1.5">高危动作人工裁决队列</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <KeyCap k="J / K" label="切换" />
            <KeyCap k="A" label="批准" />
            <KeyCap k="D" label="拒绝并标死路" />
            <KeyCap k="Enter" label="展开上下文" />
          </div>
        </div>

        {/* Pending Queue */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="title-section">待裁决请求 ({pending.length})</h2>
            <span className="font-mono-num text-[11px]" style={{ color: 'var(--sem-danger)' }}>
              Fail-Closed · 超时自动拒绝
            </span>
          </div>

          {pending.length === 0 ? (
            <div className="surface-panel p-8 text-center">
              <CheckCircle2 size={22} className="mx-auto" style={{ color: 'var(--sem-verified)' }} />
              <div className="mt-2.5 text-[14px] font-medium">当前无待审批高危操作</div>
              <div className="mt-1 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                所有受管 Worker 正处于 RoE 白名单安全边界内运行。
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {pending.map((item, idx) => {
                const selected = idx === clampedIdx;
                const expanded = expandedId === item.approval_id;
                return (
                  <article
                    key={item.approval_id}
                    onClick={() => setSelectedIdx(idx)}
                    className="surface-panel p-5 interactive-surface"
                    style={{
                      borderColor: selected ? 'var(--accent-primary)' : 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
                      {/* Left Diff Details */}
                      <div className="min-w-0 flex-1 space-y-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <RiskBadge risk={item.risk} />
                          <Badge tone="neutral" mono>{item.mission_name}</Badge>
                          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {item.worker_id} · tool:{item.tool_name}
                          </span>
                        </div>

                        <div className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {item.action_summary}
                        </div>

                        <pre className="overflow-x-auto p-3 font-mono-num text-[12px] surface-elevated">
                          {item.proposed_command}
                        </pre>

                        {/* Scope Whitelist Verification Result */}
                        <div className="flex flex-wrap items-center gap-3 text-[12px]">
                          {item.scope_check.passed ? (
                            <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--sem-verified)' }}>
                              <ShieldCheck size={14} />
                              Scope 白名单核对通过
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--sem-danger)' }}>
                              <XCircle size={14} />
                              Scope 规则拒绝（禁止放行）
                            </span>
                          )}
                          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {item.scope_check.matched_rule}
                          </span>
                        </div>
                      </div>

                      {/* Right Countdown Ring + Action Buttons */}
                      <div className="flex shrink-0 items-center gap-5 border-t pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0" style={{ borderColor: 'var(--border-hairline)' }}>
                        <CountdownRing
                          remaining={item.remaining_seconds}
                          total={item.timeout_seconds}
                        />

                        <div className="flex flex-col gap-2">
                          <button
                            type="button"
                            disabled={!item.scope_check.passed}
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerApprove(item);
                            }}
                            className="h-8 rounded-full px-4 text-[12px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-35"
                            style={{
                              backgroundColor: item.scope_check.passed
                                ? 'var(--cta-bg)'
                                : 'var(--bg-subtle)',
                              color: item.scope_check.passed ? 'var(--cta-fg)' : 'var(--text-muted)',
                            }}
                          >
                            批准 (A)
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              decideApproval(item.approval_id, 'denied', 'marked_dead_end');
                            }}
                            className="h-8 rounded-full px-4 text-[12px] font-medium interactive-surface"
                            style={{
                              backgroundColor: 'var(--sem-danger-soft)',
                              color: 'var(--sem-danger)',
                            }}
                          >
                            拒绝并标死路 (D)
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedId(expanded ? null : item.approval_id);
                            }}
                            className="flex items-center justify-center gap-1 text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            完整参数
                          </button>
                        </div>
                      </div>
                    </div>

                    {expanded && (
                      <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
                        <div className="mb-2 label-meta">JSON-RPC tool_call arguments</div>
                        <pre className="overflow-x-auto p-3.5 font-mono-num text-[12px] surface-elevated">
                          {JSON.stringify(item.arguments, null, 2)}
                        </pre>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Resolved Decisions & Immutable Audit Hash Chain */}
        <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="space-y-3 xl:col-span-5">
            <h2 className="title-section">近期已裁决 ({resolved.length})</h2>
            <div className="surface-panel p-4 space-y-2.5">
              {resolved.length === 0 ? (
                <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  本会话尚未产生人工裁决记录。
                </div>
              ) : (
                resolved.map((r) => (
                  <div key={r.approval_id} className="p-3 surface-elevated">
                    <div className="flex items-center justify-between">
                      <span className="font-mono-num text-[12px] font-semibold">{r.approval_id}</span>
                      <Badge tone={r.status === 'approved' ? 'verified' : 'danger'} mono>
                        {r.status}
                      </Badge>
                    </div>
                    <div className="mt-1 line-clamp-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      {r.action_summary}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-3 xl:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="title-section">不可篡改审批审计哈希链</h2>
              <span className="inline-flex items-center gap-1 label-meta">
                <Link2 size={12} />
                SHA-256 Chained
              </span>
            </div>

            <div className="overflow-hidden surface-panel">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr
                    className="border-b label-meta"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <th className="px-4 py-2.5">#</th>
                    <th className="px-4 py-2.5">审批单</th>
                    <th className="px-4 py-2.5">裁决</th>
                    <th className="px-4 py-2.5">Entry Hash</th>
                  </tr>
                </thead>
                <tbody>
                  {auditChain.map((entry) => (
                    <tr
                      key={entry.entry_hash}
                      className="border-b last:border-b-0 font-mono-num text-[11px]"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-4 py-2.5" style={{ color: 'var(--text-muted)' }}>
                        {entry.index}
                      </td>
                      <td className="px-4 py-2.5">{entry.approval_id}</td>
                      <td className="px-4 py-2.5">
                        <Badge tone={entry.action === 'approved' ? 'verified' : 'danger'} mono>
                          {entry.action}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5" style={{ color: 'var(--text-secondary)' }}>
                        {entry.entry_hash.slice(0, 20)}…
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>

      {/* CRITICAL Secondary Confirmation Modal */}
      {criticalConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div
            className="animate-overlay-in w-full max-w-md p-6 surface-panel"
            style={{ boxShadow: 'var(--shadow-overlay)' }}
          >
            <div className="flex items-start gap-3">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center ui-radius"
                style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
              >
                <ShieldAlert size={18} />
              </div>
              <div>
                <h3 className="text-[15px] font-semibold">CRITICAL 级操作二次确认</h3>
                <p className="mt-1.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                  即将放行 <span className="font-mono-num font-semibold">{criticalConfirm.approval_id}</span>：
                  {criticalConfirm.action_summary}。本次批准将永久写入审计哈希链。
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCriticalConfirm(null)}
                className="px-3.5 py-2 text-[12px] font-medium ui-radius hover:bg-[var(--bg-elevated)]"
                style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  decideApproval(criticalConfirm.approval_id, 'approved', 'critical_confirmed');
                  setCriticalConfirm(null);
                }}
                className="px-3.5 py-2 text-[12px] font-semibold text-white ui-radius"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                确认放行并签名落账
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CountdownRing({ remaining, total }: { remaining: number; total: number }) {
  const size = 56;
  const stroke = 3.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const pct = total > 0 ? remaining / total : 0;
  const offset = circumference - pct * circumference;
  const urgent = remaining <= 60;

  return (
    <div className="flex flex-col items-center gap-1">
      <div className="relative flex items-center justify-center">
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--border-hover)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={urgent ? 'var(--sem-danger)' : 'var(--sem-warning)'}
            strokeWidth={stroke}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            strokeLinecap="round"
          />
        </svg>
        <span
          className="absolute font-mono-num text-[12px] font-semibold"
          style={{ color: urgent ? 'var(--sem-danger)' : 'var(--text-primary)' }}
        >
          {remaining}s
        </span>
      </div>
      <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
        超时自动拒绝
      </span>
    </div>
  );
}

function KeyCap({ k, label }: { k: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd
        className="px-1.5 py-0.5 ui-radius"
        style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
      >
        {k}
      </kbd>
      <span>{label}</span>
    </span>
  );
}
