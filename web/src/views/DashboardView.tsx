import { useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Check,
  Cpu,
  Plus,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useApprovalsQuery,
  useCreateMissionMutation,
  useDecideApprovalMutation,
  useMissionsQuery,
  useProvidersQuery,
  useRunEventsQuery,
} from '@/api/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { MissionActions } from '@/components/ui/MissionActions';
import {
  cacheHitRate,
  formatTokens,
  getMissionFailureReason,
  MissionStatusIndicator,
  RiskBadge,
  StatusDot,
} from '@/components/ui/Primitives';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';

export function DashboardView() {
  const {
    health,
    enterMission,
    setGlobalRoute,
    setNewMissionWizardOpen,
  } = useAporiaStore();
  const { missions, isLive } = useMissionsQuery();
  const { providers } = useProvidersQuery();
  const latestMission = useMemo(
    () =>
      missions.reduce<(typeof missions)[number] | undefined>(
        (latest, m) => (!latest || m.current_seq > latest.current_seq ? m : latest),
        undefined,
      ),
    [missions],
  );
  const latestEvents = useRunEventsQuery(
    isLive ? (latestMission?.run_id ?? null) : null,
    { tail: 20, exclude: ['bridge.worker_delta'] },
  );
  const { approvals } = useApprovalsQuery();
  const createMissionMutation = useCreateMissionMutation();
  const decideMutation = useDecideApprovalMutation();

  const [quickTarget, setQuickTarget] = useState('');
  const [selectedModel, setSelectedModel] = useState('all');

  const models = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...missions.flatMap((m) => [
              ...m.turn_usage.map((t) => t.model),
              ...m.workers.map((w) => w.model),
            ]),
            ...providers.map((p) => p.model),
          ].filter(Boolean),
        ),
      ).sort(),
    [missions, providers],
  );
  const modelTab = models.includes(selectedModel) ? selectedModel : 'all';

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals],
  );

  const runningCount = missions.filter((m) => m.status === 'running').length;
  const pausedCount = missions.filter((m) => m.status === 'paused').length;

  const findingStats = useMemo(() => {
    const all = missions.flatMap((m) => m.findings);
    const allAssets = missions.flatMap((m) => m.assets);
    const avgCoverage =
      allAssets.length > 0
        ? Math.round(allAssets.reduce((acc, a) => acc + a.coverage_pct, 0) / allAssets.length)
        : 0;
    return {
      total: all.length,
      verified: all.filter((f) => f.verification_level >= 3).length,
      critical: all.filter((f) => f.severity === 'critical').length,
      high: all.filter((f) => f.severity === 'high').length,
      avgCoverage,
    };
  }, [missions]);

  const tokenTurns = useMemo(() => {
    const all = missions.flatMap((m) => m.turn_usage);
    return modelTab === 'all' ? all : all.filter((t) => t.model === modelTab);
  }, [missions, modelTab]);

  const tokenTotals = useMemo(() => {
    const ledgers = !isLive
      ? tokenTurns.map((t) => t.usage)
      : missions.flatMap((m) => {
          if (modelTab === 'all') return [m.usage];
          if (m.turn_usage.length) {
            return m.turn_usage.filter((t) => t.model === modelTab).map((t) => t.usage);
          }
          return m.workers.filter((w) => w.model === modelTab).map((w) => w.usage);
        });
    return ledgers.reduce(
      (acc, usage) => ({
        input: acc.input + usage.input_tokens,
        cached: acc.cached + usage.cached_input_tokens,
        uncached: acc.uncached + usage.uncached_input_tokens,
        output: acc.output + usage.output_tokens,
      }),
      { input: 0, cached: 0, uncached: 0, output: 0 },
    );
  }, [isLive, missions, modelTab, tokenTurns]);

  const hitPct = cacheHitRate(tokenTotals.cached, tokenTotals.input);

  const recentEvents = useMemo(() => {
    const sources = isLive
      ? latestMission
        ? [{ mission: latestMission, events: latestEvents.data ?? [] }]
        : []
      : missions.map((mission) => ({ mission, events: mission.events }));
    return sources
      .flatMap(({ mission, events }) =>
        events.map((ev) => ({
          ...ev,
          missionId: mission.mission_id,
          missionName: mission.name,
        })),
      )
      .sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.sequence - a.sequence,
      )
      .slice(0, 8);
  }, [isLive, latestEvents.data, latestMission, missions]);

  const handleQuickLaunch = async (e: FormEvent) => {
    e.preventDefault();
    const target = quickTarget.trim();
    if (!target || !isLive) {
      setNewMissionWizardOpen(true);
      return;
    }
    const cleanName = target.replace(/^https?:\/\//, '').split('/')[0] || 'New-Target';
    try {
      const created = await createMissionMutation.mutateAsync({
        name: cleanName,
        kind: 'web_blackbox',
        goal: `对授权目标 ${target} 开展边界探测与鉴权核验，高危结论须过 L1–L4 验证门。`,
        target: cleanName,
        budget_usd: 20,
        deadline_minutes: 90,
        max_concurrency: 4,
      });
      setQuickTarget('');
      toast.success(`已创建并启动任务：${created.name}`);
      enterMission(created.mission_id, 'sessions');
    } catch (err) {
      toast.error(`启动任务失败：${(err as Error).message}`);
    }
  };

  const handleApproval = (approvalId: string, decision: 'approved' | 'denied', note: string) => {
    if (!isLive) {
      toast.warning('仅 Live 控制面模式可提交审批裁决');
      return;
    }
    decideMutation.mutate(
      { approvalId, decision, note },
      {
        onSuccess: () =>
          toast.success(decision === 'approved' ? '已批准该高危操作' : '已拒绝并标记死路'),
        onError: (err) => toast.error(`审批提交失败：${err.message}`),
      },
    );
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1380px] space-y-6 p-6">
        {/* 1. Quick Launch Command Bar */}
        <Card className="bg-card">
          <CardContent className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-foreground">
                  开始新的安全研究任务
                </h1>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  输入授权目标 URL、域名或 IP 一键启动；所有高危操作默认 Fail-Closed 并进入人工审批。
                </p>
              </div>
              <Badge variant="outline" className="gap-1.5 font-mono text-[11px]">
                <ShieldCheck className="size-3 text-emerald-500" />
                Scope: STRICT
              </Badge>
            </div>

            <form
              onSubmit={(e) => void handleQuickLaunch(e)}
              className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
            >
              <div className="relative flex-1">
                <Rocket className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={quickTarget}
                  onChange={(e) => setQuickTarget(e.target.value)}
                  placeholder="https://api.staging.example.com 或 10.0.0.12"
                  className="h-10 pl-9 font-mono text-sm"
                />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="submit"
                  disabled={createMissionMutation.isPending}
                  className="h-10 px-4"
                >
                  {createMissionMutation.isPending
                    ? '启动中…'
                    : isLive
                      ? '立即启动'
                      : '打开向导'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setNewMissionWizardOpen(true)}
                  className="h-10 gap-1.5 px-3.5"
                >
                  <SlidersHorizontal className="size-3.5" />
                  高级配置
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* 2. 4 Compact KPI Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Card
            onClick={() => setGlobalRoute('missions')}
            className="cursor-pointer transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700"
          >
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardDescription>运行中任务</CardDescription>
                <Activity className="size-4 text-muted-foreground" />
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                {runningCount}
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                共 {missions.length} 个任务 · 暂停 {pausedCount} · 覆盖 {findingStats.avgCoverage}%
              </p>
            </CardContent>
          </Card>

          <Card
            onClick={() => setGlobalRoute('findings')}
            className="cursor-pointer transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700"
          >
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardDescription>已验证漏洞 (L3/L4)</CardDescription>
                <ShieldCheck className="size-4 text-emerald-500" />
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="flex items-baseline gap-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">
                  {findingStats.verified}
                </span>
                <span className="text-sm font-normal text-muted-foreground">
                  / {findingStats.total}
                </span>
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                严重 {findingStats.critical} · 高危 {findingStats.high}
              </p>
            </CardContent>
          </Card>

          <Card
            onClick={() => setGlobalRoute('approvals')}
            className="cursor-pointer transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700"
          >
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardDescription>待处理审批</CardDescription>
                <ShieldAlert
                  className={cn(
                    'size-4',
                    pendingApprovals.length > 0
                      ? 'text-amber-500'
                      : 'text-muted-foreground',
                  )}
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              <div
                className={cn(
                  'font-mono text-2xl font-semibold tracking-tight tabular-nums',
                  pendingApprovals.length > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-foreground',
                )}
              >
                {pendingApprovals.length}
              </div>
              <p className="text-xs text-muted-foreground">
                {pendingApprovals.length > 0
                  ? '需人工确认后放行'
                  : '当前无拦截等待'}
              </p>
            </CardContent>
          </Card>

          <Card className="transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardDescription>总 Token / 缓存命中</CardDescription>
                <Cpu className="size-4 text-muted-foreground" />
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <div className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                  {formatTokens(tokenTotals.input + tokenTotals.output)}
                </div>
                <Badge variant="success" className="font-mono text-[10px] tabular-nums">
                  Cache {hitPct}%
                </Badge>
              </div>
              {models.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  {['all', ...models.slice(0, 3)].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSelectedModel(m)}
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer',
                        modelTab === m
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {m === 'all' ? '全部' : m}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {tokenTurns.length === 0 ? '暂无逐轮用量记录' : `${tokenTurns.length} 次轮次`}
                </p>
              )}
              {models.length > 0 && tokenTurns.length === 0 && (
                <p className="text-[11px] text-muted-foreground">暂无逐轮用量记录</p>
              )}
            </CardContent>
          </Card>
        </section>

        {/* 3. Two-Column Bento: Recent Missions + Live Feed & Approvals */}
        <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left 7 cols: Recent Missions */}
          <Card className="xl:col-span-7">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b border-border py-4">
              <div>
                <CardTitle>作战室（运行中 {runningCount} / 共 {missions.length}）</CardTitle>
                <CardDescription className="mt-1">
                  点击任务进入会话作战室，或直接执行继续 / 重试 / 暂停操作
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setGlobalRoute('missions')}
                className="gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                全部任务
                <ArrowRight className="size-3.5" />
              </Button>
            </CardHeader>
            <CardContent className="p-4">
              {missions.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border py-12 text-center">
                  <p className="text-xs text-muted-foreground">
                    {isLive ? 'Live 控制面暂无任务。' : '当前暂无任务。'}
                  </p>
                  <Button size="sm" onClick={() => setNewMissionWizardOpen(true)}>
                    <Plus className="size-3.5" />
                    新建授权作战任务
                  </Button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {missions.map((m) => {
                    const ver = m.findings.filter((f) => f.verification_level >= 3).length;
                    const reason = getMissionFailureReason(m);
                    return (
                      <article
                        key={m.mission_id}
                        className="flex flex-col gap-3 rounded-lg border border-border bg-background/50 p-3.5 transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => enterMission(m.mission_id, 'sessions')}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-medium text-foreground">
                                {m.name}
                              </span>
                              <MissionStatusIndicator status={m.status} />
                            </div>
                            <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                              {m.target ? `${m.target} · ` : ''}
                              {m.goal}
                            </p>
                          </button>

                          <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                            <div className="text-emerald-600 dark:text-emerald-400">
                              {ver} Verified
                            </div>
                            <div className="text-muted-foreground">
                              E{m.epoch} · #{m.current_seq}
                            </div>
                          </div>
                        </div>

                        {reason && (m.status === 'failed' || m.status === 'aborted') && (
                          <div className="line-clamp-1 rounded-md border border-rose-500/20 bg-rose-500/10 px-2.5 py-1.5 font-mono text-[11px] text-rose-600 dark:text-rose-400">
                            {reason}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5">
                          <MissionActions mission={m} />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => enterMission(m.mission_id, 'sessions')}
                            className="gap-1 text-xs"
                          >
                            进入作战室
                            <ArrowUpRight className="size-3.5" />
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Right 5 cols: Pending Approvals + Recent EventLog */}
          <Card className="xl:col-span-5">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b border-border py-4">
              <div>
                <CardTitle>实时动态与待审批</CardTitle>
                <CardDescription className="mt-1 font-mono text-[11px]">
                  {isLive && latestMission
                    ? `最近任务 · ${latestMission.name}`
                    : `模式 · ${health.mode}`}
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setGlobalRoute('approvals')}
                className="gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                审批中心
                <ArrowRight className="size-3.5" />
              </Button>
            </CardHeader>

            <CardContent className="space-y-4 p-4">
              {/* Pinned Pending Approvals */}
              {pendingApprovals.length > 0 && (
                <div className="space-y-2.5">
                  {pendingApprovals.slice(0, 3).map((item) => (
                    <div
                      key={item.approval_id}
                      className="space-y-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <RiskBadge risk={item.risk} />
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {item.mission_name}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] font-medium text-amber-600 tabular-nums dark:text-amber-400">
                          {item.remaining_seconds}s
                        </span>
                      </div>
                      <p className="text-xs font-medium text-foreground">
                        {item.action_summary}
                      </p>
                      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-zinc-950 px-2.5 py-2 font-mono text-[11px] text-zinc-100">
                        {item.proposed_command}
                      </pre>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            'text-[11px] font-medium',
                            item.scope_check.passed
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400',
                          )}
                        >
                          {item.scope_check.passed ? 'Scope 允许' : 'Scope 拒绝'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={!isLive || decideMutation.isPending}
                            onClick={() =>
                              handleApproval(item.approval_id, 'denied', 'dashboard_quick_deny')
                            }
                            className="bg-background text-rose-700 border-rose-300/80 hover:bg-rose-50 hover:text-rose-800 disabled:opacity-75 disabled:text-rose-700/80 disabled:border-rose-300/70 dark:bg-transparent dark:border-border dark:text-rose-400 dark:disabled:text-rose-400/75"
                          >
                            <X className="size-3" />
                            拒绝
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            disabled={
                              !isLive || !item.scope_check.passed || decideMutation.isPending
                            }
                            onClick={() =>
                              handleApproval(item.approval_id, 'approved', 'dashboard_quick_approve')
                            }
                            className="disabled:opacity-70"
                          >
                            <Check className="size-3" />
                            放行
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Recent Real EventLog Rows */}
              <div className="space-y-1">
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    最近事件流
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    tail=20
                  </span>
                </div>

                {recentEvents.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                    {latestEvents.isError
                      ? '读取事件账本失败'
                      : latestEvents.isLoading
                        ? '正在读取事件账本…'
                        : '暂无事件记录'}
                  </div>
                ) : (
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {recentEvents.map((ev) => (
                      <button
                        key={ev.event_id}
                        type="button"
                        onClick={() => enterMission(ev.missionId, 'sessions')}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50 cursor-pointer"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <StatusDot
                            tone={
                              ev.event_type.includes('failed') || ev.event_type.includes('abort')
                                ? 'danger'
                                : ev.event_type.includes('verified') || ev.event_type.includes('promoted')
                                  ? 'verified'
                                  : 'muted'
                            }
                          />
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            #{ev.sequence}
                          </span>
                          <span className="truncate font-mono text-[11px] text-foreground">
                            {ev.event_type}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          E{ev.epoch}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
