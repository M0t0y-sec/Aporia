import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  FileCode2,
  Loader2,
  Minimize2,
  Pause,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type { AgentSession, Mission, SessionRunStatus, TranscriptStep } from '../types/aporia';
import { Badge, cacheHitRate, CoverageRing, formatTokens, StatusDot } from '../components/ui/Primitives';

function SessionStatusIcon({ status }: { status: SessionRunStatus }) {
  switch (status) {
    case 'running':
      return <Loader2 size={14} className="animate-spin shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'done':
      return <CheckCircle2 size={14} className="shrink-0" style={{ color: 'var(--sem-verified)' }} />;
    case 'backoff_429':
    case 'paused':
      return <Pause size={14} className="shrink-0" style={{ color: 'var(--sem-warning)' }} />;
    case 'blocked':
      return <XCircle size={14} className="shrink-0" style={{ color: 'var(--sem-danger)' }} />;
    default:
      return <Clock size={14} className="shrink-0" style={{ color: 'var(--text-muted)' }} />;
  }
}

export function SessionsWorkbenchView({ mission }: { mission: Mission }) {
  const {
    sessions,
    approvals,
    llmProfiles,
    settings,
    sendSessionSteer,
    compactSessionContext,
    markSessionRead,
    decideApproval,
    setMissionView,
  } = useAporiaStore();

  const missionSessions = useMemo(
    () => sessions.filter((s) => s.mission_id === mission.mission_id),
    [mission.mission_id, sessions],
  );

  const [activeSessionId, setActiveSessionId] = useState<string>(
    missionSessions[0]?.session_id ?? '',
  );
  const [composerText, setComposerText] = useState('');
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!missionSessions.some((s) => s.session_id === activeSessionId)) {
      setActiveSessionId(missionSessions[0]?.session_id ?? '');
    }
  }, [activeSessionId, missionSessions]);

  const activeSession: AgentSession | null =
    missionSessions.find((s) => s.session_id === activeSessionId) ?? missionSessions[0] ?? null;

  const matchedProfile =
    llmProfiles.find((p) => activeSession?.model.includes(p.model.split('-202')[0])) ??
    llmProfiles.find((p) => p.is_default) ??
    llmProfiles[0];
  const ctxLimit = matchedProfile?.context_window ?? 200000;
  const ctxThreshold = matchedProfile?.auto_compact_threshold_pct ?? settings.default_compact_threshold_pct;
  const ctxUsed = activeSession?.usage.input_tokens ?? 0;
  const ctxPct = Math.min(100, Math.round((ctxUsed / Math.max(1, ctxLimit)) * 100));
  const ctxNearLimit = ctxPct >= ctxThreshold;

  useEffect(() => {
    if (activeSession && activeSession.unread > 0) {
      markSessionRead(activeSession.session_id);
    }
  }, [activeSession, markSessionRead]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.steps.length, activeSession?.session_id]);

  const controlSessions = missionSessions.filter((s) => s.role === 'main' || s.role === 'planner');
  const workerSessions = missionSessions.filter((s) => s.role !== 'main' && s.role !== 'planner');

  const handleSend = () => {
    if (!activeSession || !composerText.trim()) return;
    sendSessionSteer(activeSession.session_id, composerText);
    setComposerText('');
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left: Live Agent Sessions Rail (ARTEX style) */}
      <aside
        className="pane-scroll flex h-full w-[264px] shrink-0 flex-col border-r p-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        {/* MainAgent & Planner */}
        {controlSessions.length > 0 && (
          <div className="mb-5">
            <div className="mb-2 px-2 label-meta">指挥与编排</div>
            <div className="space-y-1">
              {controlSessions.map((s) => (
                <SessionRow
                  key={s.session_id}
                  session={s}
                  active={s.session_id === activeSession?.session_id}
                  onSelect={() => setActiveSessionId(s.session_id)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Worker Intents */}
        <div>
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="label-meta">Worker 会话 ({workerSessions.length})</span>
            <Cpu size={12} style={{ color: 'var(--text-muted)' }} />
          </div>
          {workerSessions.length === 0 ? (
            <div className="px-2 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              尚未派发 Worker 会话，可通过上方或下方输入框下达探测目标。
            </div>
          ) : (
            <div className="space-y-1">
              {workerSessions.map((s) => (
                <SessionRow
                  key={s.session_id}
                  session={s}
                  active={s.session_id === activeSession?.session_id}
                  onSelect={() => setActiveSessionId(s.session_id)}
                />
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* Center: Structured Live Transcript + Steering Composer */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
        {activeSession ? (
          <>
            {/* Session Header Bar */}
            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <SessionStatusIcon status={activeSession.status} />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-semibold">{activeSession.name}</span>
                    {activeSession.status === 'running' && (
                      <Badge tone="accent" mono>
                        <span className="h-1.5 w-1.5 rounded-full animate-pulse" style={{ backgroundColor: 'var(--accent-primary)' }} />
                        实时
                      </Badge>
                    )}
                  </div>
                  <div className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {activeSession.subtitle} · {activeSession.model}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                {/* Live Context Window Occupancy Meter */}
                <div
                  className="flex items-center gap-2 px-2.5 py-1 ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: `1px solid ${ctxNearLimit ? 'var(--sem-warning)' : 'var(--border-hairline)'}`,
                  }}
                  title={`上下文窗口占用：${ctxUsed.toLocaleString()} / ${ctxLimit.toLocaleString()} tokens（自动压缩阈值 ${ctxThreshold}%）`}
                >
                  <span style={{ color: ctxNearLimit ? 'var(--sem-warning)' : 'var(--text-muted)' }}>
                    CTX {formatTokens(ctxUsed)}/{formatTokens(ctxLimit)}
                  </span>
                  <div className="h-1.5 w-14 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                    <div
                      className="h-full"
                      style={{
                        width: `${ctxPct}%`,
                        backgroundColor: ctxNearLimit ? 'var(--sem-warning)' : 'var(--accent-primary)',
                      }}
                    />
                  </div>
                  <span style={{ color: ctxNearLimit ? 'var(--sem-warning)' : 'var(--text-primary)' }}>
                    {ctxPct}%
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => compactSessionContext(activeSession.session_id)}
                  title="立即触发上下文压缩（归档历史轮次至 SHA-256 Artifact 摘要，保留固定前缀）"
                  className="flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                  style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
                >
                  <Minimize2 size={12} style={{ color: 'var(--accent-primary)' }} />
                  压缩上下文
                </button>

                <span className="hidden 2xl:inline" style={{ color: 'var(--sem-verified)' }}>
                  CACHE {cacheHitRate(activeSession.usage.cached_input_tokens, activeSession.usage.input_tokens)}%
                </span>
              </div>
            </div>

            {/* Structured Transcript Stream */}
            <div className="pane-scroll flex-1 px-6 py-5">
              <div className="mx-auto max-w-4xl space-y-4">
                {activeSession.steps.map((step) => (
                  <TranscriptStepCard
                    key={step.id}
                    step={step}
                    approvals={approvals}
                    onDecideApproval={decideApproval}
                    onInspectFinding={() => setMissionView('findings')}
                  />
                ))}
                <div ref={transcriptEndRef} />
              </div>
            </div>

            {/* Bottom Steering Composer */}
            <div
              className="shrink-0 border-t px-6 py-3.5"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="mx-auto max-w-4xl space-y-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="label-meta mr-1">快捷指令:</span>
                  {[
                    '优先验证跨租户账本导出接口',
                    '解释当前假设为什么被挂起',
                    '降低对 billing.fincore.lab 的请求并发',
                  ].map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => sendSessionSteer(activeSession.session_id, chip)}
                      className="rounded-full px-3 py-1 text-[11px] interactive-surface hover:bg-[var(--bg-hover)]"
                      style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
                    >
                      {chip}
                    </button>
                  ))}
                </div>

                <div
                  className="flex items-end gap-2 p-2 ui-radius"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-hover)',
                  }}
                >
                  <textarea
                    rows={1}
                    value={composerText}
                    onChange={(e) => setComposerText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    placeholder={
                      activeSession.role === 'worker'
                        ? `向 ${activeSession.name} 发送人工纠偏指令（Enter 发送）`
                        : '向 MainAgent 下发目标或追问证据链（Enter 发送）'
                    }
                    className="max-h-32 min-h-[34px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  <button
                    type="button"
                    disabled={!composerText.trim()}
                    onClick={handleSend}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:opacity-30"
                    style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                    title="发送指令"
                  >
                    <ArrowUp size={15} />
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            选择左侧 Agent 会话以查看实时执行轨迹。
          </div>
        )}
      </main>

      {/* Right Context Rail: Aporia Live Proof & Refutation Rail (visible from xl/1280px+) */}
      <aside
        className="pane-scroll hidden h-full w-[276px] shrink-0 flex-col space-y-5 border-l p-4 xl:flex"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        {/* 1. Live L0-L4 Findings Proof Gates */}
        <div>
          <div className="mb-2.5 flex items-center justify-between">
            <span className="label-meta">证据门禁实况 (L0–L4)</span>
            <button
              type="button"
              onClick={() => setMissionView('findings')}
              className="text-[11px] font-medium"
              style={{ color: 'var(--accent-primary)' }}
            >
              裁决台
            </button>
          </div>
          <div className="space-y-2">
            {mission.findings.map((f) => (
              <button
                key={f.finding_id}
                type="button"
                onClick={() => setMissionView('findings')}
                className="w-full p-2.5 text-left surface-elevated interactive-surface"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-num text-[11px] font-semibold">{f.finding_id}</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4].map((lvl) => (
                      <span
                        key={lvl}
                        className="h-1.5 w-3.5 rounded-full"
                        style={{
                          backgroundColor:
                            f.verification_level >= lvl
                              ? lvl >= 3
                                ? 'var(--sem-verified)'
                                : 'var(--accent-primary)'
                              : 'var(--bg-subtle)',
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div className="mt-1 line-clamp-1 text-[12px] font-medium">{f.title}</div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {f.verification_level === 0
                    ? 'L0 模型假设 · 锁定导出'
                    : f.retest_status === 'needs_human'
                      ? 'L2 收据 · 待人工核验'
                      : `L${f.verification_level} · ${f.state}`}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* 2. Active Hypotheses & Refutation Snapshot */}
        <div>
          <div className="mb-2.5 flex items-center justify-between">
            <span className="label-meta">推理与反证快照</span>
            <button
              type="button"
              onClick={() => setMissionView('graph')}
              className="text-[11px] font-medium"
              style={{ color: 'var(--accent-primary)' }}
            >
              推理图
            </button>
          </div>
          <div className="space-y-1.5">
            {mission.hypotheses.map((h) => {
              const tone =
                h.state === 'confirmed'
                  ? 'verified'
                  : h.state === 'refuted'
                    ? 'danger'
                    : h.state === 'parked'
                      ? 'warning'
                      : 'accent';
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => setMissionView('graph')}
                  className="w-full p-2 text-left surface-elevated interactive-surface"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono-num text-[11px] font-semibold">{h.id}</span>
                    <Badge tone={tone} mono>{h.state}</Badge>
                  </div>
                  <div className="mt-1 line-clamp-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {h.statement}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Asset Coverage & Identity Health */}
        <div>
          <div className="mb-2.5 flex items-center justify-between">
            <span className="label-meta">资产与身份健康</span>
            <button
              type="button"
              onClick={() => setMissionView('roe')}
              className="text-[11px] font-medium"
              style={{ color: 'var(--accent-primary)' }}
            >
              RoE
            </button>
          </div>
          <div className="space-y-1.5">
            {mission.assets.map((a) => (
              <div key={a.asset_id} className="flex items-center justify-between gap-2 px-2.5 py-2 surface-elevated">
                <div className="flex min-w-0 items-center gap-2">
                  <CoverageRing pct={a.coverage_pct} size={20} stroke={2.4} />
                  <span className="truncate font-mono-num text-[11px] font-medium">{a.label}</span>
                </div>
                <span className="font-mono-num text-[11px] font-semibold">{a.coverage_pct}%</span>
              </div>
            ))}
            {mission.identities.map((id) => (
              <div key={id.id} className="flex items-center justify-between px-2.5 py-1.5 surface-elevated">
                <span className="inline-flex items-center gap-2 font-mono-num text-[11px] font-medium">
                  <StatusDot tone={id.health === 'healthy' ? 'verified' : 'warning'} />
                  {id.role}
                </span>
                <span className="text-[11px]" style={{ color: id.health === 'expiring' ? 'var(--sem-warning)' : 'var(--text-muted)' }}>
                  {id.health === 'expiring' ? '即将过期' : '正常'}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="p-3 surface-elevated space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--sem-verified)' }}>
            <ShieldCheck size={13} />
            Go 控制面 Fail-Closed
          </div>
          <p className="text-[11px] leading-[1.5]" style={{ color: 'var(--text-muted)' }}>
            所有工具回调经 Go Host 授权，大输出走 SHA-256 ArtifactStore 落盘。
          </p>
        </div>
      </aside>
    </div>
  );
}

function SessionRow({
  session,
  active,
  onSelect,
}: {
  session: AgentSession;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="w-full p-2.5 text-left ui-radius interactive-surface"
      style={{
        backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
        border: `1px solid ${active ? 'var(--border-hover)' : 'transparent'}`,
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SessionStatusIcon status={session.status} />
          <span
            className="truncate text-[12px] font-medium"
            style={{ color: active ? 'var(--text-primary)' : 'var(--text-secondary)' }}
          >
            {session.name}
          </span>
        </div>
        {session.unread > 0 && (
          <span
            className="rounded-full px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-white"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          >
            {session.unread}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-center justify-between pl-5 font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
        <span className="truncate">{session.target_asset ?? session.role}</span>
        <span>{formatTokens(session.usage.input_tokens + session.usage.output_tokens)}</span>
      </div>
    </button>
  );
}

function TranscriptStepCard({
  step,
  approvals,
  onDecideApproval,
  onInspectFinding,
}: {
  step: TranscriptStep;
  approvals: ReturnType<typeof useAporiaStore.getState>['approvals'];
  onDecideApproval: (id: string, decision: 'approved' | 'denied', note?: string) => void;
  onInspectFinding: () => void;
}) {
  const [expanded, setExpanded] = useState(step.kind === 'tool_call');

  if (step.kind === 'round') {
    return (
      <div className="flex items-center gap-3 py-2">
        <div className="h-px flex-1" style={{ backgroundColor: 'var(--border-hairline)' }} />
        <span
          className="px-2.5 py-1 font-mono-num text-[11px] ui-radius"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)', color: 'var(--text-muted)' }}
        >
          #{step.seq} · {step.content}
        </span>
        <div className="h-px flex-1" style={{ backgroundColor: 'var(--border-hairline)' }} />
      </div>
    );
  }

  if (step.kind === 'human') {
    return (
      <div className="flex justify-end">
        <div
          className="max-w-[82%] p-3.5 ui-radius"
          style={{
            backgroundColor: 'var(--cta-bg)',
            color: 'var(--cta-fg)',
          }}
        >
          <div className="mb-1 flex items-center justify-between gap-4 text-[10px] opacity-70">
            <span className="inline-flex items-center gap-1 font-semibold uppercase">
              <User size={11} /> Operator
            </span>
            <span className="font-mono-num">{step.timestamp}</span>
          </div>
          <p className="text-[13px] leading-[1.55]">{step.content}</p>
        </div>
      </div>
    );
  }

  if (step.kind === 'thinking') {
    return (
      <div className="surface-panel overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-[var(--bg-elevated)]"
        >
          <span className="flex min-w-0 items-center gap-2 text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Brain size={13} style={{ color: 'var(--accent-primary)' }} />
            <span className="truncate">{step.title ?? '推理思考链'}</span>
          </span>
          <span className="shrink-0 font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
            #{step.seq} · {step.timestamp}
          </span>
        </button>
        {expanded && (
          <div
            className="border-t px-4 py-3 text-[12px] leading-[1.6]"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-elevated)' }}
          >
            {step.content}
          </div>
        )}
      </div>
    );
  }

  if (step.kind === 'tool_call') {
    const statusTone =
      step.tool_status === 'ok'
        ? 'verified'
        : step.tool_status === 'denied'
          ? 'danger'
          : 'warning';
    return (
      <div className="surface-panel overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-[var(--bg-elevated)]"
        >
          <span className="flex min-w-0 items-center gap-2">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Terminal size={13} style={{ color: 'var(--text-muted)' }} />
            <span className="font-mono-num text-[12px] font-semibold">{step.tool_name}</span>
            <Badge tone={statusTone} mono>
              {step.tool_status ?? 'ok'}
            </Badge>
            {step.duration_ms !== undefined && (
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {step.duration_ms}ms
              </span>
            )}
          </span>
          <span className="shrink-0 font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
            #{step.seq} · {step.timestamp}
          </span>
        </button>

        {expanded && (
          <div className="space-y-3 border-t p-4" style={{ borderColor: 'var(--border-hairline)' }}>
            {step.tool_command && (
              <pre
                className="overflow-x-auto whitespace-pre-wrap p-3 font-mono-num text-[11px] leading-[1.55] ui-radius"
                style={{ backgroundColor: 'var(--bg-code)', color: '#e4e4e7' }}
              >
                {step.tool_command}
              </pre>
            )}
            {step.tool_output && (
              <pre
                className="overflow-x-auto whitespace-pre-wrap p-3 font-mono-num text-[11px] leading-[1.55] ui-radius"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: step.tool_status === 'denied' ? 'var(--sem-danger)' : 'var(--text-secondary)',
                }}
              >
                {step.tool_output}
              </pre>
            )}
            {step.artifact_ref && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 font-mono-num text-[11px] surface-elevated">
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--sem-verified)' }}>
                  <FileCode2 size={13} />
                  Artifact sha256:{step.artifact_ref.artifact_hash.slice(0, 16)}…
                </span>
                <span style={{ color: 'var(--text-muted)' }}>
                  {step.artifact_ref.byte_size} B · {step.artifact_ref.redaction_state ?? 'raw'}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (step.kind === 'intercept') {
    const approval = approvals.find((a) => a.approval_id === step.approval_id);
    const pending = approval?.status === 'pending';
    return (
      <div
        className="surface-panel p-4 space-y-3"
        style={{
          borderColor: pending ? 'var(--sem-danger)' : 'var(--border-hover)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert size={15} style={{ color: pending ? 'var(--sem-danger)' : 'var(--text-muted)' }} />
            <span className="text-[13px] font-semibold">{step.title}</span>
          </div>
          {approval && (
            <Badge
              tone={
                approval.status === 'pending'
                  ? 'danger'
                  : approval.status === 'approved'
                    ? 'verified'
                    : 'neutral'
              }
              mono
            >
              {approval.status === 'pending'
                ? `FAIL-CLOSED · ${approval.remaining_seconds}s`
                : approval.status.toUpperCase()}
            </Badge>
          )}
        </div>

        <pre
          className="overflow-x-auto p-3 font-mono-num text-[12px] ui-radius"
          style={{ backgroundColor: 'var(--bg-code)', color: '#fafafa' }}
        >
          {step.content}
        </pre>

        {approval && pending && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span
              className="font-mono-num text-[11px]"
              style={{ color: approval.scope_check.passed ? 'var(--sem-verified)' : 'var(--sem-danger)' }}
            >
              {approval.scope_check.passed
                ? `✓ ${approval.scope_check.matched_rule}`
                : `✕ ${approval.scope_check.matched_rule}`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onDecideApproval(approval.approval_id, 'denied', 'inline_transcript_deny')}
                className="flex h-8 items-center gap-1.5 px-3 text-[12px] font-medium ui-radius"
                style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
              >
                <X size={13} /> 拒绝并标死路
              </button>
              <button
                type="button"
                disabled={!approval.scope_check.passed}
                onClick={() => onDecideApproval(approval.approval_id, 'approved', 'inline_transcript_approve')}
                className="flex h-8 items-center gap-1.5 px-3.5 text-[12px] font-semibold ui-radius disabled:opacity-30"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                <Check size={13} /> 批准执行
              </button>
            </div>
          </div>
        )}

        {approval && !pending && approval.audit_hash && (
          <div className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
            已写入不可篡改审计链 · sha256:{approval.audit_hash.slice(0, 24)}…
          </div>
        )}
      </div>
    );
  }

  if (step.kind === 'finding_event') {
    return (
      <div
        className="surface-panel p-4"
        style={{ borderColor: 'var(--sem-verified)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={15} style={{ color: 'var(--sem-verified)' }} />
            <span className="text-[13px] font-semibold" style={{ color: 'var(--sem-verified)' }}>
              {step.title}
            </span>
          </div>
          <button
            type="button"
            onClick={onInspectFinding}
            className="inline-flex items-center gap-1 text-[12px] font-medium"
            style={{ color: 'var(--accent-primary)' }}
          >
            查看四级证据收据 <ArrowRight size={13} />
          </button>
        </div>
        <p className="mt-2 text-[12px] leading-[1.55]" style={{ color: 'var(--text-secondary)' }}>
          {step.content}
        </p>
      </div>
    );
  }

  // Default: Agent Message
  return (
    <div className="surface-panel p-4">
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
          <Bot size={13} style={{ color: 'var(--accent-primary)' }} />
          {step.actor}
        </span>
        <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
          #{step.seq} · {step.timestamp}
        </span>
      </div>
      <div className="whitespace-pre-line text-[13px] leading-[1.65]" style={{ color: 'var(--text-primary)' }}>
        <InlineRichText text={step.content ?? ''} />
      </div>
    </div>
  );
}

function InlineRichText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={idx} className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          return (
            <code
              key={idx}
              className="mx-0.5 px-1.5 py-0.5 font-mono-num text-[12px] ui-radius"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--accent-primary)' }}
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}
