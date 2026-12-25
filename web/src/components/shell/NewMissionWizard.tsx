import { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { useAporiaStore } from '../../store/useAporiaStore';
import type { MissionKind } from '../../types/aporia';

export function NewMissionWizard() {
  const {
    newMissionWizardOpen,
    setNewMissionWizardOpen,
    createMission,
    llmProfiles,
    settings,
    setGlobalRoute,
  } = useAporiaStore();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState('AuthCore-Staging-Audit');
  const [kind, setKind] = useState<MissionKind>('web_blackbox');
  const [target, setTarget] = useState('*.staging.authcore.lab');
  const [goal, setGoal] = useState('验证授权演练环境下的 OAuth 会话刷新与租户权限边界，高危结论须过 L3/L4 门禁。');
  const [budgetUsd, setBudgetUsd] = useState(20);
  const [deadlineMinutes, setDeadlineMinutes] = useState(90);
  const [maxConcurrency, setMaxConcurrency] = useState(settings.default_max_concurrency);
  const defaultProfile = llmProfiles.find((p) => p.is_default) ?? llmProfiles[0];
  const [modelProfileId, setModelProfileId] = useState(defaultProfile?.id ?? '');

  if (!newMissionWizardOpen) return null;

  const handleFinish = () => {
    if (!name.trim() || !target.trim()) return;
    createMission({
      name: name.trim(),
      kind,
      goal: goal.trim(),
      target: target.trim(),
      budgetUsd,
      deadlineMinutes,
      maxConcurrency,
      modelProfileId: modelProfileId || defaultProfile?.id,
    });
    setStep(1);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={() => setNewMissionWizardOpen(false)}
    >
      <div
        className="animate-overlay-in w-full max-w-xl surface-panel p-6"
        style={{ boxShadow: 'var(--shadow-overlay)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <span className="label-meta">Mission &amp; RoE 向导 · 步骤 {step} / 3</span>
            <h2 className="mt-1 text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {step === 1
                ? '1. 定义授权研究目标与任务类型'
                : step === 2
                  ? '2. 配置 Fail-Closed Scope 边界与限速'
                  : '3. 预算、截止时间与启动确认'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setNewMissionWizardOpen(false)}
            className="flex h-8 w-8 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="mt-5 grid grid-cols-3 gap-2">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-1 ui-radius"
              style={{
                backgroundColor: idx <= step ? 'var(--accent-primary)' : 'var(--bg-subtle)',
              }}
            />
          ))}
        </div>

        {/* Step Content */}
        <div className="mt-6 space-y-4">
          {step === 1 && (
            <>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  任务名称
                </label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-9 w-full px-3 text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  任务类型
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['web_blackbox', 'Web Blackbox'],
                      ['whitebox_audit', 'Whitebox Audit'],
                      ['binary_analysis', 'Binary Analysis'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setKind(val)}
                      className="px-3 py-2 text-[12px] font-medium ui-radius interactive-surface"
                      style={{
                        backgroundColor: kind === val ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        border: `1px solid ${kind === val ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
                        color: kind === val ? 'var(--accent-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  研究目标陈述 (Goal)
                </label>
                <textarea
                  rows={3}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  className="w-full p-3 text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Scope 白名单目标（域名 / 仓库 / 二进制路径）
                </label>
                <input
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className="h-9 w-full px-3 font-mono-num text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  单目标最大并发上限
                </label>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={maxConcurrency}
                  onChange={(e) => setMaxConcurrency(Number(e.target.value))}
                  className="h-9 w-36 px-3 font-mono-num text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>
              <div
                className="flex items-start gap-2.5 p-3 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--sem-verified-soft)', color: 'var(--sem-verified)' }}
              >
                <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                <span>
                  默认启用 <strong>Scope: STRICT (Fail-Closed)</strong> 与 429/503 Retry-After 退避策略；任何未列明资产或危险操作将自动拦截并转入人工审批队列。
                </span>
              </div>
            </>
          )}

          {step === 3 && (
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    主力模型 Provider
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setNewMissionWizardOpen(false);
                      setGlobalRoute('fleet');
                    }}
                    className="text-[11px] font-medium hover:underline"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    + 前往添加/管理模型 →
                  </button>
                </div>
                <select
                  value={modelProfileId || defaultProfile?.id || ''}
                  onChange={(e) => setModelProfileId(e.target.value)}
                  className="h-9 w-full px-3 text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                >
                  {llmProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.model}){p.is_default ? ' · 默认' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  预算上限 (USD)
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(Number(e.target.value))}
                  className="h-9 w-full px-3 font-mono-num text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  墙钟截止时长 (分钟)
                </label>
                <input
                  type="number"
                  min={10}
                  max={720}
                  value={deadlineMinutes}
                  onChange={(e) => setDeadlineMinutes(Number(e.target.value))}
                  className="h-9 w-full px-3 font-mono-num text-[13px] ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </div>
              <div
                className="col-span-2 space-y-1.5 p-4 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              >
                <div className="label-meta">任务契约核对</div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-secondary)' }}>名称 / 类型</span>
                  <span className="font-mono-num font-medium">{name} · {kind}</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-secondary)' }}>授权白名单</span>
                  <span className="font-mono-num font-medium">{target}</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-secondary)' }}>验证门禁</span>
                  <span className="font-mono-num" style={{ color: 'var(--sem-verified)' }}>L1–L4 Zero-FP Enforced</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="mt-6 flex items-center justify-between border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}
            className="rounded-full px-4 py-2 text-[12px] font-medium ui-radius disabled:opacity-30 hover:bg-[var(--bg-hover)]"
            style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            上一步
          </button>

          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s + 1) as 1 | 2 | 3)}
              className="rounded-full px-4 py-2 text-[12px] font-medium"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              下一步
            </button>
          ) : (
            <button
              type="button"
              onClick={handleFinish}
              className="rounded-full px-4 py-2 text-[12px] font-medium"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              创建并进入作战室
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
