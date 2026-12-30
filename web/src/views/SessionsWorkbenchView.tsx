import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  formatEventTs,
  useApprovalsQuery,
  useCognitiveGraphQuery,
  useContinueRunMutation,
  useDecideApprovalMutation,
  useMissionSessionsQuery,
  useProvidersQuery,
  useSessionSteerMutation,
} from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  ArtifactPreviewSheet,
  type PreviewableArtifact,
} from '@/components/ui/ArtifactPreviewSheet';
import { Badge as ShadBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import {
  Badge,
  cacheHitRate,
  CoverageRing,
  formatTokens,
  isTerminalMissionStatus,
  StatusDot,
} from '@/components/ui/Primitives';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type {
  AgentSession,
  ArtifactRef,
  Mission,
  SessionRunStatus,
  TranscriptStep,
} from '@/types/aporia';

function SessionStatusIcon({ status }: { status: SessionRunStatus }) {
  switch (status) {
    case 'running':
      return <Loader2 className="size-3.5 shrink-0 animate-spin text-emerald-500" />;
    case 'done':
      return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />;
    case 'backoff_429':
    case 'paused':
      return <Pause className="size-3.5 shrink-0 text-amber-500" />;
    case 'blocked':
      return <XCircle className="size-3.5 shrink-0 text-rose-500" />;
    default:
      return <Clock className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

function RoleIcon({ role }: { role: AgentSession['role'] }) {
  if (role === 'planner' || role === 'main') {
    return <Brain className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (role === 'verifier') {
    return <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return <Cpu className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function SessionsWorkbenchView({
  mission,
  preferredSessionId,
}: {
  mission: Mission;
  preferredSessionId?: string | null;
}) {
  const {
    health,
    settings,
    sendSessionSteer,
    compactSessionContext,
    markSessionRead,
    decideApproval,
    setMissionView,
  } = useAporiaStore();
  const {
    sessions: missionSessions,
    isLive,
    isLoading,
    error: sessionsError,
  } = useMissionSessionsQuery(mission.mission_id, mission.run_id);
  const { approvals } = useApprovalsQuery(mission.mission_id);
  const { graph } = useCognitiveGraphQuery(mission);
  const { providers: llmProfiles } = useProvidersQuery();
  const steerMutation = useSessionSteerMutation();
  const continueMutation = useContinueRunMutation();
  const decideApprovalMutation = useDecideApprovalMutation();
  const isReplay = health.mode === 'replay';
  const terminal = isTerminalMissionStatus(mission.status);

  const [railOpen, setRailOpen] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string>(
    preferredSessionId || missionSessions[0]?.session_id || '',
  );
  const [composerText, setComposerText] = useState('');
  const [continueGuidance, setContinueGuidance] = useState('');
  const [continueSteps, setContinueSteps] = useState('');
  const [allThinkingExpanded, setAllThinkingExpanded] = useState<boolean | null>(null);
  const [previewArtifact, setPreviewArtifact] = useState<PreviewableArtifact | null>(null);
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (
      preferredSessionId &&
      missionSessions.some((s) => s.session_id === preferredSessionId)
    ) {
      setActiveSessionId(preferredSessionId);
    }
  }, [preferredSessionId, missionSessions]);

  const approvalsById = useMemo(() => {
    const map = new Map<string, (typeof approvals)[number]>();
    for (const a of approvals) map.set(a.approval_id, a);
    return map;
  }, [approvals]);

  useEffect(() => {
    if (!missionSessions.some((s) => s.session_id === activeSessionId)) {
      setActiveSessionId(missionSessions[0]?.session_id ?? '');
    }
  }, [activeSessionId, missionSessions]);

  const activeSession: AgentSession | null =
    missionSessions.find((s) => s.session_id === activeSessionId) ??
    missionSessions[0] ??
    null;

  const matchedProfile =
    llmProfiles.find((p) => activeSession?.model.includes(p.model.split('-202')[0])) ??
    llmProfiles.find((p) => p.is_default) ??
    llmProfiles[0];
  const ctxLimit = matchedProfile?.context_window ?? 200000;
  const ctxThreshold =
    matchedProfile?.auto_compact_threshold_pct ?? settings.default_compact_threshold_pct;
  const ctxUsed = activeSession?.usage.input_tokens ?? 0;
  const ctxPct = Math.min(100, Math.round((ctxUsed / Math.max(1, ctxLimit)) * 100));
  const ctxNearLimit = ctxPct >= ctxThreshold;

  useEffect(() => {
    if (activeSession && (activeSession.unread ?? 0) > 0 && !isLive) {
      markSessionRead(activeSession.session_id);
    }
  }, [activeSession, isLive, markSessionRead]);

  useEffect(() => {
    stickToBottomRef.current = true;
  }, [activeSession?.session_id]);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    transcriptEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [activeSession?.steps?.length, activeSession?.session_id]);

  const handleTranscriptScroll = useCallback(() => {
    const el = transcriptScrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 120;
  }, []);

  const handleInspectArtifact = useCallback((ref: ArtifactRef) => {
    setPreviewArtifact(ref);
  }, []);

  const handleInspectFinding = useCallback(() => {
    setMissionView('findings');
  }, [setMissionView]);

  const plannerSessions = missionSessions.filter(
    (s) => s.role === 'main' || s.role === 'planner',
  );
  const workerSessions = missionSessions.filter((s) => s.role === 'worker');
  const verifierSessions = missionSessions.filter((s) => s.role === 'verifier');
  const activeSteps = activeSession?.steps ?? [];
  const thinkingSteps = activeSteps.filter((st) => st.kind === 'thinking');
  const latestThinkingId = thinkingSteps[thinkingSteps.length - 1]?.id ?? null;

  const sortedTasks = [...graph.tasks].sort((a, b) => {
    const rank = (status: string) =>
      status === 'leased'
        ? 0
        : status === 'queued'
          ? 1
          : status === 'completed'
            ? 2
            : status === 'failed'
              ? 3
              : 4;
    return rank(a.status) - rank(b.status) || b.seq - a.seq;
  });

  // Never repeat activeSession.model inside the center header (already displayed in left SessionRow)
  const headerSubtitle = useMemo(() => {
    if (!activeSession) return '';
    if (activeSession.subtitle && !activeSession.subtitle.includes(activeSession.model)) {
      return activeSession.subtitle;
    }
    return activeSession.target_asset ?? '';
  }, [activeSession]);

  const submitSteer = async (text: string) => {
    const trimmed = text.trim();
    if (!activeSession || !trimmed || isReplay || terminal) return;

    if (isLive) {
      try {
        await steerMutation.mutateAsync({
          runId: mission.run_id,
          sessionId: activeSession.session_id,
          text: trimmed,
        });
        setComposerText('');
        toast.success(`已向 ${activeSession.name} 下发人工纠偏指令`);
      } catch (err) {
        toast.error(`指令发送失败：${(err as Error).message}`);
      }
      return;
    }

    sendSessionSteer(activeSession.session_id, trimmed);
    setComposerText('');
    toast.success('已在本地演示会话追加指令');
  };

  const handleSend = () => {
    void submitSteer(composerText);
  };

  const handleApprovalDecision = useCallback(
    (approvalId: string, decision: 'approved' | 'denied', note?: string) => {
      if (isLive) {
        void decideApprovalMutation
          .mutateAsync({ approvalId, decision, note })
          .then(() => {
            toast.success(decision === 'approved' ? '已批准执行' : '已拒绝并标记死路');
          })
          .catch((err) => {
            toast.error(`审批提交失败：${(err as Error).message}`);
          });
        return;
      }
      if (!isReplay) {
        decideApproval(approvalId, decision, note);
        toast.success(decision === 'approved' ? '已在演示模式批准' : '已在演示模式拒绝');
      }
    },
    [decideApproval, decideApprovalMutation, isLive, isReplay],
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-background">
      {/* Left: Collapsible 248px Grouped Sessions Rail */}
      {railOpen && (
        <aside className="pane-scroll flex h-full w-[248px] shrink-0 flex-col gap-5 border-r border-border bg-sidebar p-3 select-none">
          {plannerSessions.length > 0 && (
            <section className="space-y-1.5">
              <div className="px-2 text-[11px] font-medium text-muted-foreground">
                控制面：Planner
              </div>
              <div className="space-y-0.5">
                {plannerSessions.map((s) => (
                  <SessionRow
                    key={s.session_id}
                    session={s}
                    missionRunning={mission.status === 'running'}
                    active={s.session_id === activeSession?.session_id}
                    onSelect={() => setActiveSessionId(s.session_id)}
                  />
                ))}
              </div>
            </section>
          )}

          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                执行：Worker ({workerSessions.length})
              </span>
            </div>
            {workerSessions.length === 0 ? (
              <div className="rounded-md border border-dashed border-border px-2.5 py-3 text-[11px] leading-relaxed text-muted-foreground">
                尚未派发 Worker 会话，可通过下方输入框下达探测目标。
              </div>
            ) : (
              <div className="space-y-0.5">
                {workerSessions.map((s) => (
                  <SessionRow
                    key={s.session_id}
                    session={s}
                    missionRunning={mission.status === 'running'}
                    active={s.session_id === activeSession?.session_id}
                    onSelect={() => setActiveSessionId(s.session_id)}
                  />
                ))}
              </div>
            )}
          </section>

          {verifierSessions.length > 0 && (
            <section className="space-y-1.5">
              <div className="px-2 text-[11px] font-medium text-muted-foreground">
                核验：Verifier ({verifierSessions.length})
              </div>
              <div className="space-y-0.5">
                {verifierSessions.map((s) => (
                  <SessionRow
                    key={s.session_id}
                    session={s}
                    missionRunning={mission.status === 'running'}
                    active={s.session_id === activeSession?.session_id}
                    onSelect={() => setActiveSessionId(s.session_id)}
                  />
                ))}
              </div>
            </section>
          )}
        </aside>
      )}

      {/* Center: High-Signal Vertical Timeline + Floating Composer */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {activeSession ? (
          <>
            {/* Compact Session Header Bar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-background px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setRailOpen((v) => !v)}
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={railOpen ? '收起会话栏' : '展开会话栏'}
                >
                  {railOpen ? (
                    <PanelLeftClose className="size-4" />
                  ) : (
                    <PanelLeftOpen className="size-4" />
                  )}
                </Button>
                <SessionStatusIcon
                  status={
                    mission.status === 'running' ? activeSession.status : activeSession.status === 'running' ? 'paused' : activeSession.status
                  }
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {activeSession.name}
                    </span>
                    {mission.status === 'running' && activeSession.status === 'running' && (
                      <Badge tone="accent" mono>
                        <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        实时
                      </Badge>
                    )}
                  </div>
                  {headerSubtitle && (
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {headerSubtitle}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                {/* Context Window Meter */}
                <div
                  className={cn(
                    'flex items-center gap-2 rounded-md border px-2 py-1 tabular-nums',
                    ctxNearLimit
                      ? 'border-amber-500/40 bg-amber-500/5 text-amber-600 dark:text-amber-400'
                      : 'border-border bg-muted/40',
                  )}
                  title={`上下文窗口占用：${ctxUsed.toLocaleString()} / ${ctxLimit.toLocaleString()} tokens（自动压缩阈值 ${ctxThreshold}%）`}
                >
                  <span>
                    CTX {formatTokens(ctxUsed)}/{formatTokens(ctxLimit)}
                  </span>
                  <div className="h-1 w-12 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        'h-full rounded-full',
                        ctxNearLimit ? 'bg-amber-500' : 'bg-emerald-500',
                      )}
                      style={{ width: `${ctxPct}%` }}
                    />
                  </div>
                  <span className={ctxNearLimit ? '' : 'text-foreground'}>{ctxPct}%</span>
                </div>

                {thinkingSteps.length > 0 && (
                  <Button
                    type="button"
                    variant={allThinkingExpanded ? 'secondary' : 'outline'}
                    size="xs"
                    onClick={() => setAllThinkingExpanded((prev) => (prev === true ? false : true))}
                    className="gap-1.5 text-[11px]"
                  >
                    <Brain className="size-3" />
                    {allThinkingExpanded ? '折叠全部思考' : `展开思考 (${thinkingSteps.length})`}
                  </Button>
                )}

                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isLive || isReplay}
                  onClick={() => {
                    compactSessionContext(activeSession.session_id);
                    toast.success('已触发上下文压缩（本地演示）');
                  }}
                  title={
                    isLive || isReplay
                      ? '仅本地演示模式支持模拟压缩；Live 模式由控制面按策略自动压缩'
                      : '立即触发上下文压缩'
                  }
                  className="gap-1 text-[11px]"
                >
                  <Minimize2 className="size-3" />
                  压缩
                </Button>

                <span className="hidden text-emerald-600 tabular-nums dark:text-emerald-400 2xl:inline">
                  CACHE {cacheHitRate(activeSession.usage.cached_input_tokens, activeSession.usage.input_tokens)}%
                </span>
              </div>
            </div>

            {/* Vertical Timeline Transcript Stream */}
            <div
              ref={transcriptScrollRef}
              onScroll={handleTranscriptScroll}
              className="pane-scroll flex-1 px-5 py-5 lg:px-8"
            >
              <div className="mx-auto max-w-4xl">
                {activeSteps.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
                    {isLive
                      ? '当前会话尚未收到 EventLog 推理/工具事件，连接 SSE 后将实时刷新。'
                      : '当前会话暂无执行轨迹。'}
                  </div>
                ) : (
                  <div className="relative pl-7">
                    {/* Continuous Hairline Timeline Rail */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-3 left-[10px] top-3 w-px bg-border"
                    />
                    <div className="space-y-3.5">
                      {activeSteps.map((step) => {
                        const runningNow =
                          mission.status === 'running' && activeSession.status === 'running';
                        return (
                          <TimelineNodeRow
                            key={step.id}
                            step={step}
                            isSessionRunning={runningNow}
                          >
                            <TranscriptStepCard
                              step={step}
                              isLatestThinking={step.id === latestThinkingId}
                              isSessionRunning={runningNow}
                              forceThinkingExpanded={allThinkingExpanded}
                              approval={
                                step.approval_id
                                  ? approvalsById.get(step.approval_id)
                                  : undefined
                              }
                              canDecideApproval={!isReplay}
                              onDecideApproval={handleApprovalDecision}
                              onInspectArtifact={handleInspectArtifact}
                              onInspectFinding={handleInspectFinding}
                            />
                          </TimelineNodeRow>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div ref={transcriptEndRef} />
              </div>
            </div>

            {/* Bottom Floating Steering Composer / Terminal Continue Form */}
            <div className="shrink-0 border-t border-border bg-background/95 px-5 py-3 lg:px-8">
              <div className="mx-auto max-w-4xl space-y-2">
                {isReplay && (
                  <Alert variant="warning" className="py-2">
                    <AlertDescription className="text-xs">
                      Replay 只读归档模式禁止向会话发送人工纠偏指令。
                    </AlertDescription>
                  </Alert>
                )}

                {terminal ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!isLive || continueMutation.isPending) return;
                      const stepsNum = Number(continueSteps.trim());
                      void continueMutation
                        .mutateAsync({
                          runId: mission.run_id,
                          missionId: mission.mission_id,
                          payload: {
                            ...(continueGuidance.trim()
                              ? { guidance: continueGuidance.trim() }
                              : {}),
                            ...(continueSteps.trim() &&
                            Number.isInteger(stepsNum) &&
                            stepsNum > 0
                              ? { additional_steps: stepsNum }
                              : {}),
                          },
                        })
                        .then(() => {
                          setContinueGuidance('');
                          setContinueSteps('');
                          toast.success('已从断点续跑任务');
                        })
                        .catch((err) => {
                          toast.error(`断点继续失败：${(err as Error).message}`);
                        });
                    }}
                    className="space-y-2 rounded-xl border border-border bg-card p-3"
                  >
                    <p className="text-xs text-muted-foreground">
                      任务已结束，可查看会话记录与用量账本，或输入补充指导词并断点继续任务（保留当前认知图与证据）。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        type="text"
                        disabled={!isLive || continueMutation.isPending}
                        value={continueGuidance}
                        onChange={(e) => setContinueGuidance(e.target.value)}
                        placeholder={
                          isLive
                            ? '输入补充指导词（可选），继续探索剩余攻击面…'
                            : '输入补充指导词（断点继续任务需要 Live 控制面）'
                        }
                        className="h-9 min-w-[220px] flex-1 text-xs"
                      />
                      <Input
                        type="number"
                        min={1}
                        max={500}
                        disabled={!isLive || continueMutation.isPending}
                        value={continueSteps}
                        onChange={(e) => setContinueSteps(e.target.value)}
                        placeholder="+步数"
                        aria-label="追加步数"
                        className="h-9 w-24 font-mono text-xs tabular-nums"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={!isLive || continueMutation.isPending}
                        className="h-9 shrink-0 px-4"
                      >
                        {continueMutation.isPending ? '续跑中…' : '断点继续'}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="mr-1 text-[11px] font-medium text-muted-foreground">
                        快捷提示
                      </span>
                      {[
                        '汇总当前已记录的证据',
                        '说明尚待人工复核的结论',
                        '列出本次任务的范围限制',
                      ].map((chip) => (
                        <Button
                          key={chip}
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={isReplay || steerMutation.isPending}
                          onClick={() => setComposerText(chip)}
                          className="h-6 rounded-full px-2.5 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          {chip}
                        </Button>
                      ))}
                    </div>

                    <div className="flex items-end gap-2 rounded-xl border border-border bg-card p-2 shadow-xs transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
                      <Textarea
                        rows={1}
                        disabled={isReplay || steerMutation.isPending}
                        value={composerText}
                        onChange={(e) => setComposerText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSend();
                          }
                        }}
                        placeholder={
                          isReplay
                            ? 'Replay 只读归档模式禁止发送纠偏指令…'
                            : activeSession.role === 'worker'
                              ? `向 ${activeSession.name} 发送人工纠偏指令（Enter 发送）`
                              : '向 MainAgent 下发目标或追问证据链（Enter 发送）'
                        }
                        className="max-h-32 min-h-[34px] flex-1 resize-none border-0 bg-transparent px-2 py-1.5 text-xs shadow-none focus-visible:ring-0"
                      />
                      <Button
                        type="button"
                        size="icon"
                        disabled={
                          isReplay || steerMutation.isPending || !composerText.trim()
                        }
                        onClick={handleSend}
                        className="size-8 shrink-0 rounded-lg"
                        title="发送指令"
                        aria-label="发送指令"
                      >
                        <ArrowUp className="size-4" />
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
            <div>
              {isLoading
                ? '正在加载后端实时会话列表…'
                : sessionsError
                  ? `会话列表读取失败：${(sessionsError as Error).message}`
                  : terminal
                    ? '该任务未记录会话。'
                    : isLive
                      ? '当前任务暂无会话记录。'
                      : '选择左侧 Agent 会话以查看实时执行轨迹。'}
            </div>
          </div>
        )}
      </main>

      {/* Right Context Rail: Exploration Route, Proof Gates & Assets (xl+) */}
      <aside className="pane-scroll hidden h-full w-[268px] shrink-0 flex-col space-y-5 border-l border-border bg-sidebar p-4 xl:flex">
        {/* Exploration Route */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              探索路线 ({sortedTasks.length})
            </span>
            <button
              type="button"
              onClick={() => setMissionView('graph')}
              className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              依赖图
            </button>
          </div>
          {sortedTasks.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-2.5 text-[11px] text-muted-foreground">
              {terminal ? '该任务未记录探索路线' : '暂无探索任务，等待 Planner 下发 TaskIntent。'}
            </div>
          ) : (
            <div className="space-y-1.5">
              {sortedTasks.slice(0, 8).map((t) => {
                const isActive = t.status === 'leased';
                const isDeadEnd = t.status === 'dead_end' || t.status === 'failed';
                const tone =
                  t.status === 'completed'
                    ? 'verified'
                    : isActive
                      ? 'accent'
                      : isDeadEnd
                        ? 'danger'
                        : 'muted';
                const label = isActive
                  ? '探索中'
                  : t.status === 'dead_end'
                    ? '死胡同'
                    : t.status === 'failed'
                      ? '失败'
                      : t.status === 'completed'
                        ? '已完成'
                        : t.status === 'queued'
                          ? '排队'
                          : t.status;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMissionView('graph')}
                    className={cn(
                      'w-full rounded-md border bg-card p-2 text-left transition-colors hover:bg-accent cursor-pointer',
                      isActive ? 'border-emerald-500/40' : 'border-border',
                      t.status === 'dead_end' && 'opacity-60',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <StatusDot tone={tone} pulse={isActive} />
                        <span className="truncate font-mono text-[10px] font-medium text-foreground">
                          {t.id}
                        </span>
                      </span>
                      <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                        {label}
                      </Badge>
                    </div>
                    <div
                      className={cn(
                        'mt-1 line-clamp-1 text-[11px] text-muted-foreground',
                        t.status === 'dead_end' && 'line-through',
                      )}
                    >
                      {t.title}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* L0-L4 Proof Gates */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              证据门禁 (L0–L4)
            </span>
            <button
              type="button"
              onClick={() => setMissionView('findings')}
              className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              裁决台
            </button>
          </div>
          {graph.findings.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-2.5 text-[11px] text-muted-foreground">
              暂无漏洞证据记录
            </div>
          ) : (
            <div className="space-y-1.5">
              {graph.findings.map((f) => (
                <button
                  key={f.finding_id}
                  type="button"
                  onClick={() => setMissionView('findings')}
                  className="w-full rounded-md border border-border bg-card p-2.5 text-left transition-colors hover:bg-accent cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-medium text-foreground">
                      {f.finding_id}
                    </span>
                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3, 4].map((lvl) => (
                        <span
                          key={lvl}
                          className={cn(
                            'h-1.5 w-3 rounded-full',
                            f.verification_level >= lvl
                              ? lvl >= 3
                                ? 'bg-emerald-500'
                                : 'bg-amber-500'
                              : 'bg-muted',
                          )}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="mt-1 line-clamp-1 text-[11px] font-medium text-foreground">
                    {f.title}
                  </div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                    {f.verification_level === 0
                      ? 'L0 模型假设 · 锁定导出'
                      : f.retest_status === 'needs_human'
                        ? 'L2 收据 · 待人工核验'
                        : `L${f.verification_level} · ${f.state}`}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Hypotheses Snapshot */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              推理与反证快照
            </span>
            <button
              type="button"
              onClick={() => setMissionView('graph')}
              className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              推理图
            </button>
          </div>
          {graph.hypotheses.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-2.5 text-[11px] text-muted-foreground">
              暂无推理假设
            </div>
          ) : (
            <div className="space-y-1.5">
              {graph.hypotheses.map((h) => {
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
                    className="w-full rounded-md border border-border bg-card p-2 text-left transition-colors hover:bg-accent cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] font-medium text-foreground">
                        {h.id}
                      </span>
                      <Badge tone={tone} mono>
                        {h.state}
                      </Badge>
                    </div>
                    <div className="mt-1 line-clamp-1 text-[11px] text-muted-foreground">
                      {h.statement}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Assets & Identities */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              资产与身份健康
            </span>
            <button
              type="button"
              onClick={() => setMissionView('roe')}
              className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              RoE
            </button>
          </div>
          <div className="space-y-1.5">
            {mission.assets.map((a) => (
              <div
                key={a.asset_id}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <CoverageRing pct={a.coverage_pct} size={18} stroke={2.4} />
                  <span className="truncate font-mono text-[11px] text-foreground">
                    {a.label}
                  </span>
                </div>
                <span className="font-mono text-[11px] font-medium text-foreground tabular-nums">
                  {a.coverage_pct}%
                </span>
              </div>
            ))}
            {mission.identities.map((id) => (
              <div
                key={id.id}
                className="flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-1.5"
              >
                <span className="inline-flex items-center gap-2 font-mono text-[11px] text-foreground">
                  <StatusDot tone={id.health === 'healthy' ? 'verified' : 'warning'} />
                  {id.role}
                </span>
                <span
                  className={cn(
                    'text-[10px]',
                    id.health === 'expiring'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-muted-foreground',
                  )}
                >
                  {id.health === 'expiring' ? '即将过期' : '正常'}
                </span>
              </div>
            ))}
          </div>
        </section>

        <div className="space-y-1 rounded-lg border border-border bg-card p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="size-3.5" />
            Go 控制面 Fail-Closed
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            所有工具回调经 Go Host 授权，大输出走 SHA-256 ArtifactStore 落盘。
          </p>
        </div>
      </aside>

      {/* Right-Sliding Controlled Artifact Preview Drawer */}
      <ArtifactPreviewSheet
        artifact={previewArtifact}
        onClose={() => setPreviewArtifact(null)}
      />
    </div>
  );
}

function SessionRow({
  session,
  missionRunning,
  active,
  onSelect,
}: {
  session: AgentSession;
  missionRunning: boolean;
  active: boolean;
  onSelect: () => void;
}) {
  const dotTone =
    missionRunning && session.status === 'running'
      ? 'verified'
      : session.status === 'blocked'
        ? 'danger'
        : session.status === 'paused' || session.status === 'backoff_429'
          ? 'warning'
          : 'muted';

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'w-full rounded-md px-2.5 py-2 text-left transition-colors cursor-pointer',
        active
          ? 'bg-accent text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <RoleIcon role={session.role} />
          <StatusDot tone={dotTone} pulse={missionRunning && session.status === 'running'} />
          <span
            className={cn(
              'truncate text-xs font-medium',
              active ? 'text-foreground' : 'text-foreground/85',
            )}
          >
            {session.name}
          </span>
        </div>
        {(session.unread ?? 0) > 0 && (
          <ShadBadge variant="success" className="h-4 min-w-4 px-1 font-mono text-[10px] tabular-nums">
            {session.unread}
          </ShadBadge>
        )}
      </div>
      <div className="mt-1 flex min-w-0 items-center justify-between gap-2 pl-5 font-mono text-[10px] text-muted-foreground">
        <span className="truncate">{session.model || session.target_asset || session.role}</span>
        <span className="shrink-0 whitespace-nowrap tabular-nums">
          {formatTokens(session.usage.input_tokens + session.usage.output_tokens)} tok
        </span>
      </div>
    </button>
  );
}

function LiveElapsedTimer({ startTimestamp }: { startTimestamp: string }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const startMs = Date.now();
    const id = window.setInterval(() => {
      setElapsed(Math.max(0.1, (Date.now() - startMs) / 1000));
    }, 200);
    return () => window.clearInterval(id);
  }, [startTimestamp]);

  return (
    <span className="font-mono text-[11px] text-emerald-600 tabular-nums dark:text-emerald-400">
      {elapsed.toFixed(1)}s
    </span>
  );
}

const TimelineNodeRow = memo(function TimelineNodeRow({
  step,
  isSessionRunning,
  children,
}: {
  step: TranscriptStep;
  isSessionRunning: boolean;
  children: React.ReactNode;
}) {
  const { cls, icon } = (() => {
    switch (step.kind) {
      case 'thinking':
        return {
          cls: 'border-border bg-background text-muted-foreground',
          icon: <Brain className="size-3" />,
        };
      case 'tool_call':
        if (step.tool_status === 'running') {
          return {
            cls: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-500',
            icon: <Loader2 className="size-3 animate-spin" />,
          };
        }
        if (step.tool_status === 'denied' || step.tool_status === 'error') {
          return {
            cls: 'border-rose-500/40 bg-rose-500/10 text-rose-500',
            icon: <XCircle className="size-3" />,
          };
        }
        return {
          cls: 'border-border bg-card text-emerald-500',
          icon: <Terminal className="size-3" />,
        };
      case 'finding_event':
        return {
          cls: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-500',
          icon: <CheckCircle2 className="size-3" />,
        };
      case 'intercept':
        return {
          cls: 'border-amber-500/50 bg-amber-500/10 text-amber-500',
          icon: <ShieldAlert className="size-3" />,
        };
      case 'human':
        return {
          cls: 'border-primary bg-primary text-primary-foreground',
          icon: <User className="size-3" />,
        };
      case 'round':
        return {
          cls: 'border-border bg-muted text-muted-foreground',
          icon: <Clock className="size-2.5" />,
        };
      default:
        return {
          cls: cn(
            'border-border bg-card',
            isSessionRunning ? 'text-emerald-500' : 'text-muted-foreground',
          ),
          icon: <Bot className="size-3" />,
        };
    }
  })();

  return (
    <div className="relative">
      <div
        aria-hidden="true"
        className={cn(
          'absolute -left-7 top-2 flex size-[21px] items-center justify-center rounded-full border',
          cls,
        )}
      >
        {icon}
      </div>
      {children}
    </div>
  );
});

const TranscriptStepCard = memo(function TranscriptStepCard({
  step,
  isLatestThinking,
  isSessionRunning,
  forceThinkingExpanded,
  approval,
  canDecideApproval,
  onDecideApproval,
  onInspectArtifact,
  onInspectFinding,
}: {
  step: TranscriptStep;
  isLatestThinking: boolean;
  isSessionRunning: boolean;
  forceThinkingExpanded: boolean | null;
  approval?: ReturnType<typeof useAporiaStore.getState>['approvals'][number];
  canDecideApproval: boolean;
  onDecideApproval: (id: string, decision: 'approved' | 'denied', note?: string) => void;
  onInspectArtifact: (ref: ArtifactRef) => void;
  onInspectFinding: () => void;
}) {
  const output = step.tool_output ?? '';
  const wrapperMatch = output.match(/^\s*<untrusted_data(?:\s+[^>]*)?>\r?\n?/);
  const visibleOutput = wrapperMatch
    ? output.slice(wrapperMatch[0].length).replace(/\r?\n?<\/untrusted_data>\s*$/, '')
    : output;
  const isLongOutput =
    step.kind === 'tool_call' &&
    (visibleOutput.length > 280 || visibleOutput.split('\n').length > 6);

  const [expanded, setExpanded] = useState(
    step.kind === 'tool_call'
      ? !isLongOutput
      : step.kind === 'thinking' && isLatestThinking,
  );

  useEffect(() => {
    if (step.kind === 'thinking' && forceThinkingExpanded !== null) {
      setExpanded(forceThinkingExpanded);
    }
  }, [forceThinkingExpanded, step.kind]);

  useEffect(() => {
    if (
      step.kind === 'thinking' &&
      isLatestThinking &&
      isSessionRunning &&
      forceThinkingExpanded !== false
    ) {
      setExpanded(true);
    }
  }, [forceThinkingExpanded, isLatestThinking, isSessionRunning, step.kind]);

  if (step.kind === 'round') {
    return (
      <div className="flex items-center gap-3 py-1">
        <span className="inline-flex items-center gap-2 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
          <span className="font-semibold text-foreground tabular-nums">#{step.seq}</span>
          <span>{step.content}</span>
        </span>
        <div className="h-px flex-1 bg-border" />
      </div>
    );
  }

  if (step.kind === 'human') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[82%] rounded-xl bg-primary px-3.5 py-2.5 text-primary-foreground shadow-xs">
          <div className="mb-1 flex items-center justify-between gap-4 text-[10px] opacity-75">
            <span className="inline-flex items-center gap-1 font-medium uppercase">
              <User className="size-3" /> Operator
            </span>
            <span className="font-mono tabular-nums">{formatEventTs(step.timestamp)}</span>
          </div>
          <p className="text-xs leading-relaxed">{step.content}</p>
        </div>
      </div>
    );
  }

  if (step.kind === 'thinking') {
    const liveStreaming = isLatestThinking && isSessionRunning;
    return (
      <Collapsible
        open={expanded}
        onOpenChange={setExpanded}
        className={cn(
          'rounded-r-md border-l-2 pl-3.5 py-0.5',
          liveStreaming ? 'border-emerald-500/80' : 'border-border',
        )}
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 py-1 text-left transition-colors hover:text-foreground cursor-pointer">
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {expanded ? (
              <ChevronDown className="size-3.5 shrink-0" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" />
            )}
            <span className="font-medium text-foreground/80">深度思考</span>
            <span className="truncate italic">{step.title ?? '模型推理思考过程'}</span>
            {liveStreaming && (
              <span className="shrink-0 font-mono text-[10px] text-emerald-500">
                流式思考中…
              </span>
            )}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
            #{step.seq} · {formatEventTs(step.timestamp)}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-1.5 pb-1">
          <div className="whitespace-pre-wrap text-xs italic leading-relaxed text-muted-foreground">
            {step.content}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (step.kind === 'tool_call') {
    const isRunning = step.tool_status === 'running' && isSessionRunning;
    const statusTone =
      step.tool_status === 'ok'
        ? 'verified'
        : step.tool_status === 'denied' || step.tool_status === 'error'
          ? 'danger'
          : isRunning
            ? 'accent'
            : 'warning';
    const artifacts =
      step.artifact_refs && step.artifact_refs.length > 0
        ? step.artifact_refs
        : step.artifact_ref
          ? [step.artifact_ref]
          : [];
    const cmdSummary = step.tool_command?.split('\n')[0] ?? '';

    return (
      <div
        className={cn(
          'overflow-hidden rounded-lg border bg-card',
          isRunning ? 'border-emerald-500/40' : 'border-border',
        )}
      >
        {/* Single-line IDE-style tool bar */}
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
          >
            {expanded ? (
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {isRunning ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-emerald-500" />
            ) : (
              <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="shrink-0 font-mono text-xs font-medium text-foreground">
              {step.tool_name}
            </span>
            {cmdSummary && (
              <span className="hidden truncate font-mono text-[11px] text-muted-foreground sm:inline">
                {cmdSummary}
              </span>
            )}
            <Badge tone={statusTone} mono>
              {isRunning ? '执行中' : step.tool_status ?? 'ok'}
            </Badge>
            {wrapperMatch && (
              <ShadBadge variant="outline" className="shrink-0 text-[10px] font-normal text-amber-600 border-amber-500/30 dark:text-amber-400">
                不可信外部数据
              </ShadBadge>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-2">
            {artifacts.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onInspectArtifact(artifacts[0])}
                className="h-6 gap-1 px-2 font-mono text-[10px]"
              >
                <FileCode2 className="size-3 text-emerald-500" />
                Artifact{artifacts.length > 1 ? ` (${artifacts.length})` : ''}
              </Button>
            )}
            {isRunning ? (
              <LiveElapsedTimer startTimestamp={step.timestamp} />
            ) : step.duration_ms !== undefined ? (
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                {step.duration_ms}ms
              </span>
            ) : null}
            <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
              #{step.seq} · {formatEventTs(step.timestamp)}
            </span>
          </div>
        </div>

        {expanded && (step.tool_command || step.tool_output || artifacts.length > 0) && (
          <div className="space-y-2 border-t border-border bg-muted/20 p-3">
            {step.tool_command && (
              <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-muted/60 p-2.5 font-mono text-[11px] leading-relaxed text-foreground dark:bg-zinc-950 dark:text-zinc-100">
                {step.tool_command}
              </pre>
            )}
            {step.tool_output && (
              <pre
                className={cn(
                  'max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-2.5 font-mono text-[11px] leading-relaxed',
                  step.tool_status === 'denied' || step.tool_status === 'error'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-foreground/85',
                )}
              >
                {visibleOutput}
              </pre>
            )}
            {artifacts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {artifacts.map((ref) => (
                  <button
                    key={ref.artifact_hash}
                    type="button"
                    onClick={() => onInspectArtifact(ref)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                  >
                    <FileCode2 className="size-3 text-emerald-500" />
                    <span>sha256:{ref.artifact_hash.slice(0, 14)}…</span>
                    <span className="text-[10px] opacity-75">
                      {ref.byte_size} B · {ref.redaction_state ?? 'raw'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (step.kind === 'intercept') {
    const pending = approval?.status === 'pending';
    return (
      <div
        className={cn(
          'space-y-3 rounded-lg border border-l-4 bg-card p-3.5',
          pending ? 'border-border border-l-rose-500' : 'border-border border-l-muted-foreground/40',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert
              className={cn('size-4', pending ? 'text-rose-500' : 'text-muted-foreground')}
            />
            <span className="text-xs font-semibold text-foreground">{step.title}</span>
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

        <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-100">
          {step.content}
        </pre>

        {approval && pending && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={cn(
                'font-mono text-[11px]',
                approval.scope_check.passed
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400',
              )}
            >
              {approval.scope_check.passed
                ? `✓ ${approval.scope_check.matched_rule}`
                : `✕ ${approval.scope_check.matched_rule}`}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!canDecideApproval}
                onClick={() =>
                  onDecideApproval(approval.approval_id, 'denied', 'inline_transcript_deny')
                }
                className="gap-1 text-rose-600 dark:text-rose-400"
              >
                <X className="size-3" /> 拒绝并标死路
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={!canDecideApproval || !approval.scope_check.passed}
                onClick={() =>
                  onDecideApproval(approval.approval_id, 'approved', 'inline_transcript_approve')
                }
                className="gap-1"
              >
                <Check className="size-3" /> 批准执行
              </Button>
            </div>
          </div>
        )}

        {approval && !pending && approval.audit_hash && (
          <div className="font-mono text-[10px] text-muted-foreground">
            已写入不可篡改审计链 · sha256:{approval.audit_hash.slice(0, 24)}…
          </div>
        )}
      </div>
    );
  }

  if (step.kind === 'finding_event') {
    return (
      <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-emerald-500" />
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              {step.title}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onInspectFinding}
            className="gap-1 text-[11px] text-emerald-600 hover:text-emerald-600 dark:text-emerald-400"
          >
            查看四级证据收据 <ArrowRight className="size-3" />
          </Button>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          {step.content}
        </p>
      </div>
    );
  }

  // Default: Agent Message (minimal borderless prose aligned to the timeline rail)
  return (
    <div className="py-1">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase text-muted-foreground">
          <Bot className="size-3 text-emerald-500" />
          {step.actor}
        </span>
        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
          #{step.seq} · {formatEventTs(step.timestamp)}
        </span>
      </div>
      <div className="whitespace-pre-line text-[13px] leading-relaxed text-foreground">
        <InlineRichText text={step.content ?? ''} />
      </div>
    </div>
  );
});

function InlineRichText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={idx} className="font-semibold text-foreground">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          return (
            <code
              key={idx}
              className="mx-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-emerald-600 dark:text-emerald-400"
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
