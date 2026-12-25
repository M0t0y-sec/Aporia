import { useState } from 'react';
import {
  ArrowLeft,
  Command,
  Pause,
  Play,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { useAporiaStore } from '../../store/useAporiaStore';
import { Badge, cacheHitRate, formatTokens, StatusDot } from '../ui/Primitives';

const ROUTE_TITLES = {
  dashboard: '全局总览',
  console: 'MainAgent 对话指挥',
  missions: '作战任务矩阵',
  findings: '漏洞证据总库',
  traffic: 'MITM HTTP 流量监测',
  approvals: 'Fail-Closed 审批中心',
  knowledge: '专家知识与溯源库',
  fleet: '模型配置与算力调度池',
  benchmarks: '合成评测基准与契约门禁',
  replay: '离线回放与前缀缓存诊断',
  settings: '系统设置与自定义扩展',
};

export function TopBar() {
  const {
    globalRoute,
    activeMissionId,
    missions,
    liveSimActive,
    exitMission,
    setMissionView,
    setCommandPaletteOpen,
    toggleLiveSim,
    toggleMissionPause,
    killMission,
  } = useAporiaStore();

  const [killConfirmOpen, setKillConfirmOpen] = useState(false);
  const activeMission = missions.find((m) => m.mission_id === activeMissionId) ?? null;

  const hitPct = activeMission
    ? cacheHitRate(activeMission.usage.cached_input_tokens, activeMission.usage.input_tokens)
    : 0;

  return (
    <header
      className="relative z-20 flex h-[52px] shrink-0 items-center justify-between gap-4 border-b px-6 surface-glass select-none"
      style={{ borderColor: 'var(--border-hairline)' }}
    >
      {/* Left: Breadcrumb / Mission Header */}
      <div className="flex min-w-0 items-center gap-3">
        {activeMission ? (
          <>
            <button
              type="button"
              onClick={exitMission}
              className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ArrowLeft size={13} strokeWidth={1.6} />
              任务
            </button>
            <span style={{ color: 'var(--border-hover)' }}>/</span>
            <div className="flex min-w-0 items-center gap-2">
              <StatusDot
                tone={
                  activeMission.status === 'running'
                    ? 'accent'
                    : activeMission.status === 'awaiting_approval'
                      ? 'warning'
                      : activeMission.status === 'aborted'
                        ? 'danger'
                        : 'muted'
                }
                pulse={activeMission.status === 'running'}
              />
              <span className="truncate text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
                {activeMission.name}
              </span>
            </div>
            <Badge tone="verified" mono>
              <ShieldCheck size={12} strokeWidth={1.7} />
              Scope: {activeMission.roe.mode}
            </Badge>
          </>
        ) : (
          <div className="flex items-center gap-2.5">
            <span className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {ROUTE_TITLES[globalRoute]}
            </span>
          </div>
        )}
      </div>

      {/* Center: Compact 4-Column Token Ledger pill (in mission) */}
      {activeMission && (
        <button
          type="button"
          onClick={() => setMissionView('replay')}
          title="点击查看 Prefix Cache 逐轮诊断"
          className="hidden xl:flex items-center gap-3 rounded-full px-3.5 py-1 interactive-surface hover:bg-[var(--bg-hover)]"
          style={{ border: '1px solid var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            IN <strong className="font-medium" style={{ color: 'var(--text-primary)' }}>{formatTokens(activeMission.usage.input_tokens)}</strong>
          </span>
          <span className="font-mono-num text-[11px]" style={{ color: 'var(--accent-primary)' }}>
            CACHE {hitPct}%
          </span>
          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            OUT <strong className="font-medium" style={{ color: 'var(--text-primary)' }}>{formatTokens(activeMission.usage.output_tokens)}</strong>
          </span>
          <span
            className="border-l pl-3 font-mono-num text-[11px]"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
          >
            ${activeMission.roe.spent_usd.toFixed(2)} / ${activeMission.roe.max_budget_usd}
          </span>
        </button>
      )}

      {/* Right: Live Telemetry Sim + Command Palette + Mission Controls (9999px pills) */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={toggleLiveSim}
          title="在离线演示模式下实时推送模拟 Worker 探测与 MITM 流量事件"
          className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium interactive-surface"
          style={{
            backgroundColor: liveSimActive ? 'var(--accent-soft)' : 'var(--bg-surface)',
            border: `1px solid ${liveSimActive ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
            color: liveSimActive ? 'var(--accent-primary)' : 'var(--text-secondary)',
          }}
        >
          <Radio size={13} strokeWidth={1.6} className={liveSimActive ? 'animate-pulse' : ''} />
          <span className="hidden md:inline">{liveSimActive ? '实时流运行中' : '开启实时模拟流'}</span>
        </button>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] interactive-surface hover:bg-[var(--bg-hover)]"
          style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
        >
          <Command size={13} strokeWidth={1.6} />
          <kbd className="font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            ⌘K
          </kbd>
        </button>

        {activeMission && activeMission.status !== 'aborted' && (
          <div className="flex items-center gap-1.5 border-l pl-2" style={{ borderColor: 'var(--border-hairline)' }}>
            <button
              type="button"
              onClick={() => toggleMissionPause(activeMission.mission_id)}
              className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
            >
              {activeMission.status === 'paused' ? <Play size={13} strokeWidth={1.6} /> : <Pause size={13} strokeWidth={1.6} />}
              <span>{activeMission.status === 'paused' ? '恢复' : '暂停'}</span>
            </button>
            <button
              type="button"
              onClick={() => setKillConfirmOpen(true)}
              className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium interactive-surface"
              style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
            >
              <Zap size={13} strokeWidth={1.6} />
              <span>熔断</span>
            </button>
          </div>
        )}
      </div>

      {/* Emergency Kill Modal */}
      {killConfirmOpen && activeMission && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            className="animate-overlay-in w-full max-w-md p-6 surface-panel"
            style={{ boxShadow: 'var(--shadow-overlay)' }}
          >
            <div className="flex items-start gap-3">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
              >
                <ShieldAlert size={18} strokeWidth={1.6} />
              </div>
              <div>
                <h3 className="text-[15px] font-semibold">确认触发 Fail-Closed 紧急熔断？</h3>
                <p className="mt-1.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                  将立即收回 <span className="font-mono-num font-medium">{activeMission.name}</span> 全部 Worker
                  租约并终止子进程树，EventLog 账本保持完整可回放。
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setKillConfirmOpen(false)}
                className="rounded-full px-4 py-2 text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  killMission(activeMission.mission_id);
                  setKillConfirmOpen(false);
                }}
                className="rounded-full px-4 py-2 text-[12px] font-medium text-white"
                style={{ backgroundColor: 'var(--sem-danger)' }}
              >
                确认熔断
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
