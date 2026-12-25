import { useState } from 'react';
import { KeyRound, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type { Mission, MissionIdentity, ScopeRule } from '../types/aporia';
import { Badge, StatusDot } from '../components/ui/Primitives';

export function RoeIdentitiesView({ mission }: { mission: Mission }) {
  const {
    addMissionScopeRule,
    deleteMissionScopeRule,
    upsertMissionHeader,
    deleteMissionHeader,
    addMissionIdentity,
  } = useAporiaStore();

  // Add scope rule form
  const [effect, setEffect] = useState<ScopeRule['effect']>('allow');
  const [kind, setKind] = useState<ScopeRule['kind']>('domain');
  const [pattern, setPattern] = useState('');
  const [note, setNote] = useState('');

  // Add header form
  const [hdrKey, setHdrKey] = useState('');
  const [hdrVal, setHdrVal] = useState('');

  // Add identity form
  const [idRole, setIdRole] = useState<MissionIdentity['role']>('user_b');
  const [idLabel, setIdLabel] = useState('');
  const [idExpires, setIdExpires] = useState('2026-12-25T12:00:00Z');

  const handleAddScope = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pattern.trim()) return;
    addMissionScopeRule(mission.mission_id, {
      effect,
      kind,
      pattern: pattern.trim(),
      note: note.trim() || '操作员动态添加',
    });
    setPattern('');
    setNote('');
  };

  const handleAddHeader = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hdrKey.trim() || !hdrVal.trim()) return;
    upsertMissionHeader(mission.mission_id, hdrKey.trim(), hdrVal.trim());
    setHdrKey('');
    setHdrVal('');
  };

  const handleAddIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    if (!idLabel.trim()) return;
    addMissionIdentity(mission.mission_id, {
      role: idRole,
      label: idLabel.trim(),
      expiresAt: idExpires.trim(),
    });
    setIdLabel('');
  };

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1320px] space-y-8 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="label-meta">Rules of Engagement &amp; Identity Vault</div>
            <h1 className="title-page mt-1">授权边界与多身份凭据池（实时可编辑）</h1>
          </div>
          <Badge tone="verified" mono>
            <ShieldCheck size={13} />
            Fail-Closed · {mission.roe.mode}
          </Badge>
        </div>

        {/* Policy Guardrails Summary */}
        <section className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <PolicyCard label="默认策略" value="Fail-Closed" sub="未命中白名单一律拒绝" />
          <PolicyCard
            label="单目标并发上限"
            value={`${mission.roe.max_concurrency_per_target} req`}
            sub="防止目标服务过载"
          />
          <PolicyCard
            label="429 / 503 退避"
            value={mission.roe.respect_retry_after_429 ? '强制遵守' : '关闭'}
            sub="遵守 Retry-After 并留痕"
          />
          <PolicyCard
            label="预算 / 墙钟上限"
            value={`$${mission.roe.max_budget_usd} / ${mission.roe.deadline_minutes}m`}
            sub={`已用 $${mission.roe.spent_usd.toFixed(2)} · ${mission.roe.elapsed_minutes}m`}
          />
        </section>

        {/* Scope Rules Table + Inline Add Form */}
        <section className="space-y-3">
          <h2 className="title-section">Scope 规则集（Go 控制面机械执行）</h2>
          <div className="overflow-hidden surface-panel">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr
                  className="border-b label-meta"
                  style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                >
                  <th className="px-4 py-3">规则 ID</th>
                  <th className="px-4 py-3">动作</th>
                  <th className="px-4 py-3">维度</th>
                  <th className="px-4 py-3">匹配模式</th>
                  <th className="px-4 py-3">说明</th>
                  <th className="px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {mission.roe.rules.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b last:border-b-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td className="px-4 py-3 font-mono-num text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      {r.id}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={r.effect === 'allow' ? 'verified' : 'danger'} mono>
                        {r.effect.toUpperCase()}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 font-mono-num text-[12px]">{r.kind}</td>
                    <td className="px-4 py-3 font-mono-num text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      {r.pattern}
                    </td>
                    <td className="px-4 py-3 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      {r.note}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => deleteMissionScopeRule(mission.mission_id, r.id)}
                        className="inline-flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
                        style={{ color: 'var(--sem-danger)' }}
                        title="移除规则"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Add Scope Rule Bar */}
            <form
              onSubmit={handleAddScope}
              className="flex flex-wrap items-center gap-2 border-t p-3"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
            >
              <select
                value={effect}
                onChange={(e) => setEffect(e.target.value as ScopeRule['effect'])}
                className="h-8 px-2 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
              >
                <option value="allow">ALLOW</option>
                <option value="deny">DENY</option>
              </select>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ScopeRule['kind'])}
                className="h-8 px-2 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
              >
                <option value="domain">domain</option>
                <option value="url_prefix">url_prefix</option>
                <option value="cidr">cidr</option>
                <option value="tool">tool</option>
              </select>
              <input
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="匹配模式（如 *.api.lab 或 10.0.0.0/8）"
                className="h-8 min-w-[220px] flex-1 px-2.5 font-mono-num text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
              />
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="备注说明"
                className="h-8 w-44 px-2.5 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
              />
              <button
                type="submit"
                className="flex h-8 items-center gap-1 px-3 text-[12px] font-semibold ui-radius"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                <Plus size={13} /> 添加规则
              </button>
            </form>
          </div>
        </section>

        {/* Header Profile + Identity Sessions (Both Editable) */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="surface-panel p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="title-section">出网请求 Header Profile</h2>
              <span className="label-meta">自定义请求头 · 如实标识</span>
            </div>

            <div className="space-y-2">
              {Object.entries(mission.roe.header_profile).map(([k, v]) => (
                <div
                  key={k}
                  className="flex items-center justify-between gap-3 p-2.5 font-mono-num text-[12px] surface-elevated"
                >
                  <div className="min-w-0 flex-1 truncate">
                    <span style={{ color: 'var(--accent-primary)' }}>{k}: </span>
                    <span style={{ color: 'var(--text-primary)' }}>{v}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteMissionHeader(mission.mission_id, k)}
                    className="shrink-0 p-1 hover:opacity-75"
                    style={{ color: 'var(--sem-danger)' }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>

            <form onSubmit={handleAddHeader} className="flex items-center gap-2 pt-1">
              <input
                value={hdrKey}
                onChange={(e) => setHdrKey(e.target.value)}
                placeholder="Header 键名"
                className="h-8 w-36 px-2.5 font-mono-num text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
              <input
                value={hdrVal}
                onChange={(e) => setHdrVal(e.target.value)}
                placeholder="Header 值"
                className="h-8 flex-1 px-2.5 font-mono-num text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
              <button
                type="submit"
                className="h-8 px-3 text-[12px] font-semibold ui-radius"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                添加
              </button>
            </form>
          </div>

          <div className="surface-panel p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="title-section">多身份凭据池（受控 Artifact 引用）</h2>
              <KeyRound size={14} style={{ color: 'var(--text-muted)' }} />
            </div>

            <div className="space-y-2.5">
              {mission.identities.map((id) => (
                <div key={id.id} className="p-3 surface-elevated">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 font-mono-num text-[12px] font-semibold">
                      <StatusDot
                        tone={
                          id.health === 'healthy'
                            ? 'verified'
                            : id.health === 'expiring'
                              ? 'warning'
                              : 'danger'
                        }
                      />
                      {id.role} · {id.label}
                    </span>
                    <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      过期: {id.expires_at}
                    </span>
                  </div>
                  <div className="mt-1.5 truncate font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    auth_artifact: sha256:{id.auth_artifact_id.slice(0, 24)}…
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={handleAddIdentity} className="flex flex-wrap items-center gap-2 pt-1">
              <select
                value={idRole}
                onChange={(e) => setIdRole(e.target.value as MissionIdentity['role'])}
                className="h-8 px-2 font-mono-num text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              >
                <option value="unauth">unauth</option>
                <option value="user_a">user_a</option>
                <option value="user_b">user_b</option>
                <option value="admin">admin</option>
                <option value="service">service</option>
              </select>
              <input
                value={idLabel}
                onChange={(e) => setIdLabel(e.target.value)}
                placeholder="测试账号标签（如 tenant_beta_user）"
                className="h-8 flex-1 px-2.5 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
              <input
                value={idExpires}
                onChange={(e) => setIdExpires(e.target.value)}
                placeholder="过期时间"
                className="h-8 w-36 px-2 font-mono-num text-[11px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
              <button
                type="submit"
                className="h-8 px-3 text-[12px] font-semibold ui-radius"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                注入凭据
              </button>
            </form>

            <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <ShieldAlert size={13} />
              <span>凭据由 Go 控制面加密保管并按引用注入，绝不以明文复制进普通 Prompt 或日志。</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function PolicyCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="surface-panel p-4">
      <div className="label-meta">{label}</div>
      <div className="mt-2 font-mono-num text-[16px] font-semibold">{value}</div>
      <div className="mt-1.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
        {sub}
      </div>
    </div>
  );
}
