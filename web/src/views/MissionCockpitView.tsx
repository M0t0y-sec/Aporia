import { useState } from 'react';
import {
  Activity,
  Brain,
  Check,
  Copy,
  Cpu,
  Download,
  FileCheck2,
  GitBranch,
  History,
  LayoutDashboard,
  MessageSquareCode,
  MoreHorizontal,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { fetchMissionReportMarkdown } from '@/api/client';
import {
  useApprovalsQuery,
  useCognitiveGraphQuery,
  useFindingsQuery,
  useMissionSessionsQuery,
  useRunEventStream,
  useTrafficQuery,
} from '@/api/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MissionActions } from '@/components/ui/MissionActions';
import {
  formatTokens,
  MissionStatusIndicator,
  SandboxOfflineBanner,
  StatusDot,
} from '@/components/ui/Primitives';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useAporiaStore, type MissionSubView } from '@/store/useAporiaStore';
import type { AgentSession, Mission } from '@/types/aporia';
import { ApprovalsView } from './ApprovalsView';
import { FindingsView } from './FindingsView';
import { GraphView } from './GraphView';
import { MissionOverviewView } from './MissionOverviewView';
import { ReplayTelemetryView } from './ReplayTelemetryView';
import { RoeIdentitiesView } from './RoeIdentitiesView';
import { SessionsWorkbenchView } from './SessionsWorkbenchView';
import { TrafficInspectorView } from './TrafficInspectorView';

const TABS: { id: MissionSubView; label: string; icon: typeof MessageSquareCode }[] = [
  { id: 'sessions', label: '会话', icon: MessageSquareCode },
  { id: 'overview', label: '总览', icon: LayoutDashboard },
  { id: 'graph', label: '认知图', icon: GitBranch },
  { id: 'findings', label: '漏洞', icon: FileCheck2 },
  { id: 'traffic', label: '流量', icon: Activity },
  { id: 'approvals', label: '审批', icon: ShieldAlert },
  { id: 'replay', label: '回放', icon: History },
  { id: 'roe', label: '边界', icon: Shield },
];

function sessionLabel(session: AgentSession | null | undefined) {
  if (!session) return '无会话';
  return (
    {
      running: '',
      done: '已结束',
      blocked: '受阻',
      paused: '已暂停',
      pending: '待启动',
      backoff_429: '限流退避',
    }[session.status] ?? session.status
  );
}

export function MissionCockpitView({ mission }: { mission: Mission }) {
  const { missionView, setMissionView, setGlobalRoute, health, settings } = useAporiaStore();
  const sseStream = useRunEventStream(mission.run_id, mission.mission_id, mission.epoch);
  const { approvals } = useApprovalsQuery(mission.mission_id);
  const { flows: traffic } = useTrafficQuery(mission.mission_id);
  const { sessions } = useMissionSessionsQuery(mission.mission_id, mission.run_id);
  const { findings: missionFindings } = useFindingsQuery(mission.mission_id);
  const { graph } = useCognitiveGraphQuery(mission);

  const [preferredSessionId, setPreferredSessionId] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState(false);
  const [exportingReport, setExportingReport] = useState(false);

  const isLive = health.mode === 'live';
  const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;
  const missionFlows = traffic.length;
  const sessionUnread = sessions.reduce((acc, s) => acc + (s.unread ?? 0), 0);
  const verifiedFindings = missionFindings.filter((f) => f.verification_level >= 3).length;
  const pendingRetests = missionFindings.filter(
    (f) => f.retest_status === 'pending' || f.retest_status === 'needs_human',
  ).length;

  const plannerSession = sessions.find((s) => s.role === 'planner' || s.role === 'main') ?? null;
  const workerSessions = sessions.filter((s) => s.role === 'worker');
  const verifierSession = sessions.find((s) => s.role === 'verifier') ?? null;
  const leasedTasks = graph.tasks.filter((t) => t.status === 'leased');
  const queuedTasks = graph.tasks.filter((t) => t.status === 'queued');
  const activeWorkers = mission.workers.filter(
    (w) => w.status === 'active' || w.status === 'backoff_429',
  );
  const workerTokens =
    workerSessions.length > 0
      ? workerSessions.reduce((acc, s) => acc + s.usage.input_tokens + s.usage.output_tokens, 0)
      : mission.workers.reduce((acc, w) => acc + w.usage.input_tokens + w.usage.output_tokens, 0);
  const plannerTokens = plannerSession
    ? plannerSession.usage.input_tokens + plannerSession.usage.output_tokens
    : 0;
  const verifierTokens = verifierSession
    ? verifierSession.usage.input_tokens + verifierSession.usage.output_tokens
    : 0;

  const running = mission.status === 'running';
  const workerCount = running ? workerSessions.filter((s) => s.status === 'running').length : 0;
  const workerActive = workerCount > 0;
  const missionLabel = {
    failed: '执行失败',
    aborted: '已熔断',
    completed: '已完成',
    paused: '已暂停',
    awaiting_approval: '待审批',
    running: '',
  }[mission.status];
  const inactiveTone =
    mission.status === 'failed' || mission.status === 'aborted' ? 'danger' : 'muted';
  const plannerActive = running && plannerSession?.status === 'running';
  const verifierActive = running && verifierSession?.status === 'running';
  const plannerState = missionLabel || sessionLabel(plannerSession);
  const verifierState = missionLabel || sessionLabel(verifierSession);
  const workerState = workerActive
    ? leasedTasks[0]?.title ||
      activeWorkers[0]?.intent_summary ||
      `活跃会话 ${workerCount} · 任务 ${graph.tasks.length}`
    : missionLabel ||
      sessionLabel(workerSessions.find((s) => s.status === 'blocked') ?? workerSessions[0]);

  const sandboxOffline = health.mode === 'live' && health.docker_sandbox === 'offline';
  const targetAddress = mission.target || mission.assets[0]?.address || '';

  const sseDotTone: 'verified' | 'warning' | 'danger' | 'muted' =
    sseStream.status === 'connected' || sseStream.status === 'ended'
      ? 'verified'
      : sseStream.status === 'connecting'
        ? 'warning'
        : sseStream.status === 'error'
          ? 'danger'
          : 'muted';

  const sseLabel =
    sseStream.status === 'connected'
      ? `SSE Live · #${sseStream.lastSeq ?? mission.current_seq}`
      : sseStream.status === 'ended'
        ? `SSE 回放完成 · #${sseStream.lastSeq ?? mission.current_seq}`
        : sseStream.status === 'connecting'
          ? 'SSE 连接中'
          : sseStream.status === 'error'
            ? 'SSE 中断'
            : 'SSE 待连';

  const handleCopyTarget = async () => {
    if (!targetAddress) return;
    try {
      await navigator.clipboard.writeText(targetAddress);
      setCopiedTarget(true);
      toast.success('已复制目标地址');
      window.setTimeout(() => setCopiedTarget(false), 1500);
    } catch {
      toast.error('复制目标地址失败');
    }
  };

  const handleCopyRunId = async () => {
    try {
      await navigator.clipboard.writeText(mission.run_id);
      toast.success('已复制 Run ID');
    } catch {
      toast.error('复制 Run ID 失败');
    }
  };

  const handleExportReport = async () => {
    if (!isLive || exportingReport) {
      if (!isLive) toast.warning('导出服务端报告需要 Live 控制面');
      return;
    }
    setExportingReport(true);
    try {
      const md = await fetchMissionReportMarkdown(mission.mission_id, settings.api_base_url);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${mission.name}-pentest-report.md`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`已导出报告：${mission.name}-pentest-report.md`);
    } catch (err) {
      toast.error(`导出报告失败：${(err as Error).message}`);
    } finally {
      setExportingReport(false);
    }
  };

  const jumpToRoleSession = (role: 'planner' | 'worker' | 'verifier') => {
    if (role === 'planner') {
      if (plannerSession) {
        setPreferredSessionId(plannerSession.session_id);
        setMissionView('sessions');
      } else {
        setMissionView('graph');
      }
      return;
    }
    if (role === 'worker') {
      const target =
        workerSessions.find((s) => s.status === 'running') ?? workerSessions[0] ?? null;
      if (target) setPreferredSessionId(target.session_id);
      setMissionView('sessions');
      return;
    }
    if (verifierSession) {
      setPreferredSessionId(verifierSession.session_id);
      setMissionView('sessions');
    } else {
      setMissionView('findings');
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background">
      {/* Row 1: Compact Mission Identity & Unified Lifecycle Actions */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-background px-4 py-2 lg:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {mission.name}
          </h1>
          <MissionStatusIndicator status={mission.status} />
          {targetAddress && (
            <button
              type="button"
              onClick={() => void handleCopyTarget()}
              title="点击复制目标地址"
              className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <span className="truncate">{targetAddress}</span>
              {copiedTarget ? (
                <Check className="size-3 shrink-0 text-emerald-500" />
              ) : (
                <Copy className="size-3 shrink-0 opacity-70" />
              )}
            </button>
          )}
          <span
            title={
              sseStream.status === 'offline_fixture'
                ? '当前为离线 Fixture 模式，连接 Go 控制面后自动建立 SSE 流'
                : undefined
            }
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted/30 px-2 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums"
          >
            <StatusDot
              tone={sseDotTone}
              pulse={sseStream.status === 'connected'}
            />
            {sseLabel}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <MissionActions key={mission.mission_id} mission={mission} />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isLive || exportingReport}
            onClick={() => void handleExportReport()}
            className="h-8 gap-1.5 px-2.5 text-xs"
            title={isLive ? '导出服务端 Markdown 渗透报告' : '导出报告需要 Live 控制面'}
          >
            <Download className="size-3.5" />
            <span className="hidden xl:inline">{exportingReport ? '导出中…' : '导出报告'}</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-8"
                aria-label="更多任务操作"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onClick={() => void handleCopyRunId()}>
                <Copy />
                <span>复制 Run ID</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!isLive} onClick={() => void handleExportReport()}>
                <Download />
                <span>导出 Markdown 报告</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setMissionView('roe')}>
                <Shield />
                <span>查看授权边界</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setGlobalRoute('replay')}>
                <History />
                <span>打开离线回放</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Row 2: Underline Tabs + Compact Role Chips */}
      <div className="flex shrink-0 items-center justify-between gap-4 overflow-x-auto border-b border-border bg-background px-4 select-none lg:px-5">
        <Tabs
          value={missionView}
          onValueChange={(v) => setMissionView(v as MissionSubView)}
          className="gap-0"
        >
          <TabsList
            aria-label="作战室视图切换"
            className="h-9 w-auto justify-start gap-0.5 rounded-none border-0 bg-transparent p-0"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className="h-9 flex-none gap-1.5 rounded-none border-b-2 border-transparent px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
                >
                  <Icon className="size-3.5" />
                  <span>{tab.label}</span>
                  {tab.id === 'sessions' && sessionUnread > 0 && (
                    <Badge variant="success" className="h-4 min-w-4 px-1 font-mono text-[10px] tabular-nums">
                      {sessionUnread}
                    </Badge>
                  )}
                  {tab.id === 'findings' && missionFindings.length > 0 && (
                    <span
                      className={cn(
                        'font-mono text-[10px] tabular-nums',
                        verifiedFindings > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-muted-foreground',
                      )}
                    >
                      {verifiedFindings}/{missionFindings.length}
                    </span>
                  )}
                  {tab.id === 'traffic' && missionFlows > 0 && (
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {missionFlows}
                    </span>
                  )}
                  {tab.id === 'approvals' && pendingApprovals > 0 && (
                    <Badge variant="destructive" className="h-4 min-w-4 px-1 font-mono text-[10px] tabular-nums">
                      {pendingApprovals}
                    </Badge>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>

        <span className="hidden shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums lg:inline">
          E{mission.epoch} · #{mission.current_seq} · {mission.roe.mode}
        </span>
      </div>

      {/* Sandbox Offline Alert Banner */}
      {sandboxOffline && (
        <div className="shrink-0 border-b border-border bg-background px-4 py-2 lg:px-5">
          <SandboxOfflineBanner compact />
        </div>
      )}

      {/* Ultra-compact Single-Row Planner / Worker / Verifier Chips */}
      <div
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-muted/20 px-4 py-1.5 lg:px-5"
        aria-label="分工协作状态"
      >
        <button
          type="button"
          onClick={() => jumpToRoleSession('planner')}
          className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-[11px] transition-colors hover:bg-accent cursor-pointer"
        >
          <Brain className="size-3 shrink-0 text-emerald-500" />
          <span className="shrink-0 font-medium text-foreground">Planner</span>
          <StatusDot tone={plannerActive ? 'accent' : inactiveTone} pulse={plannerActive} />
          <span className="truncate font-mono text-[10px] text-muted-foreground">
            {plannerState ? `${plannerState} · ` : ''}假设 {graph.hypotheses.length} · 队列 {queuedTasks.length}
          </span>
          <span className="shrink-0 border-l border-border pl-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
            {formatTokens(plannerTokens)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => jumpToRoleSession('worker')}
          className={cn(
            'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-[11px] transition-colors hover:bg-accent cursor-pointer',
            workerActive ? 'border-emerald-500/40' : 'border-border',
          )}
        >
          <Cpu
            className={cn(
              'size-3 shrink-0',
              workerActive ? 'text-emerald-500' : 'text-muted-foreground',
            )}
          />
          <span className="shrink-0 font-medium text-foreground">Worker</span>
          <StatusDot tone={workerActive ? 'accent' : inactiveTone} pulse={workerActive} />
          <span className="max-w-[260px] truncate font-mono text-[10px] text-muted-foreground">
            {workerState}
          </span>
          <span className="shrink-0 border-l border-border pl-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
            {formatTokens(workerTokens)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => jumpToRoleSession('verifier')}
          className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-[11px] transition-colors hover:bg-accent cursor-pointer"
        >
          <ShieldCheck
            className={cn(
              'size-3 shrink-0',
              verifiedFindings > 0 ? 'text-emerald-500' : 'text-muted-foreground',
            )}
          />
          <span className="shrink-0 font-medium text-foreground">Verifier</span>
          <StatusDot tone={verifierActive ? 'accent' : inactiveTone} pulse={verifierActive} />
          <span className="truncate font-mono text-[10px] text-muted-foreground">
            {verifierState ? `${verifierState} · ` : ''}已验证 {verifiedFindings}/{missionFindings.length} · 待复核 {pendingRetests}
          </span>
          <span className="shrink-0 border-l border-border pl-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
            {formatTokens(verifierTokens)}
          </span>
        </button>
      </div>

      {/* Active Tab Content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {missionView === 'sessions' && (
          <SessionsWorkbenchView
            mission={mission}
            preferredSessionId={preferredSessionId}
          />
        )}
        {missionView === 'overview' && <MissionOverviewView mission={mission} />}
        {missionView === 'graph' && <GraphView mission={mission} />}
        {missionView === 'findings' && <FindingsView mission={mission} />}
        {missionView === 'traffic' && <TrafficInspectorView missionId={mission.mission_id} />}
        {missionView === 'approvals' && <ApprovalsView missionId={mission.mission_id} />}
        {missionView === 'replay' && <ReplayTelemetryView mission={mission} />}
        {missionView === 'roe' && <RoeIdentitiesView mission={mission} />}
      </div>
    </div>
  );
}
