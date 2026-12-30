import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  StepForward,
  Trash2,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useApprovalsQuery,
  useContinueRunMutation,
  useDeleteMissionMutation,
  useMissionControlMutation,
  useMissionsQuery,
  useRetryMissionMutation,
} from '@/api/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import {
  formatTokens,
  getMissionFailureReason,
  isTerminalMissionStatus,
  MissionKindLabel,
  MissionStatusIndicator,
} from '@/components/ui/Primitives';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { Mission } from '@/types/aporia';

type StatusFilter =
  | 'all'
  | 'running'
  | 'awaiting_approval'
  | 'paused'
  | 'failed'
  | 'aborted'
  | 'completed';

const STATUS_TABS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'running', label: '运行中' },
  { value: 'awaiting_approval', label: '待审批' },
  { value: 'paused', label: '已暂停' },
  { value: 'failed', label: '执行失败' },
  { value: 'aborted', label: '已熔断' },
  { value: 'completed', label: '已完成' },
];

export function MissionsWorkspaceView() {
  const { enterMission, setNewMissionWizardOpen, setGlobalRoute } = useAporiaStore();
  const { missions, isLive } = useMissionsQuery();
  const { approvals } = useApprovalsQuery();
  const control = useMissionControlMutation();
  const continueRun = useContinueRunMutation();
  const retryMission = useRetryMissionMutation();
  const remove = useDeleteMissionMutation();

  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [continueTarget, setContinueTarget] = useState<Mission | null>(null);
  const [guidance, setGuidance] = useState('');
  const [additionalSteps, setAdditionalSteps] = useState('');
  const [deadlineMinutes, setDeadlineMinutes] = useState('');

  const stats = useMemo(() => {
    const runningMissions = missions.filter((m) => m.status === 'running').length;
    const endedMissions = missions.filter((m) => isTerminalMissionStatus(m.status)).length;
    const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;
    const verifiedFindings = missions.reduce(
      (acc, m) => acc + m.findings.filter((f) => f.verification_level >= 3).length,
      0,
    );
    const totalTokens = missions.reduce(
      (acc, m) => acc + m.usage.input_tokens + m.usage.output_tokens,
      0,
    );
    return { runningMissions, endedMissions, pendingApprovals, verifiedFindings, totalTokens };
  }, [approvals, missions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return missions.filter((m) => {
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.goal.toLowerCase().includes(q) ||
        m.run_id.toLowerCase().includes(q) ||
        (m.target ?? '').toLowerCase().includes(q)
      );
    });
  }, [missions, search, statusFilter]);

  const handleControl = (mission: Mission, action: 'pause' | 'resume' | 'abort') => {
    if (!isLive) {
      toast.warning('任务控制需要 Live 控制面');
      return;
    }
    if (action === 'abort' && !window.confirm(`确认紧急中止“${mission.name}”？`)) return;
    control.mutate(
      { runId: mission.run_id, action },
      {
        onSuccess: () => {
          const map = { pause: '已暂停', resume: '已恢复', abort: '已中止' };
          toast.success(`${map[action]}任务：${mission.name}`);
        },
        onError: (err) => toast.error(`操作失败：${err.message}`),
      },
    );
  };

  const handleRetry = (mission: Mission) => {
    if (!isLive) {
      toast.warning('重试任务需要 Live 控制面');
      return;
    }
    retryMission.mutate(
      { missionId: mission.mission_id, runId: mission.run_id },
      {
        onSuccess: (created) => {
          toast.success(`已创建重试任务：${created.name}`);
          enterMission(created.mission_id, 'sessions');
        },
        onError: (err) => toast.error(`重试失败：${err.message}`),
      },
    );
  };

  const handleDelete = (mission: Mission) => {
    if (!isLive) {
      toast.warning('删除任务需要 Live 控制面');
      return;
    }
    if (!window.confirm(`确认删除任务“${mission.name}”？`)) return;
    remove.mutate(mission, {
      onSuccess: () => toast.success(`已删除任务：${mission.name}`),
      onError: (err) => toast.error(`删除失败：${err.message}`),
    });
  };

  const handleContinueSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!continueTarget || !isLive) return;
    const stepsNum = Number(additionalSteps.trim());
    const deadlineNum = Number(deadlineMinutes.trim());
    try {
      const continued = await continueRun.mutateAsync({
        runId: continueTarget.run_id,
        missionId: continueTarget.mission_id,
        payload: {
          ...(guidance.trim() ? { guidance: guidance.trim() } : {}),
          ...(additionalSteps.trim() && Number.isInteger(stepsNum) && stepsNum > 0
            ? { additional_steps: stepsNum }
            : {}),
          ...(deadlineMinutes.trim() && Number.isInteger(deadlineNum) && deadlineNum > 0
            ? { deadline_minutes: deadlineNum }
            : {}),
        },
      });
      toast.success(`已从断点续跑：${continued.name} (Epoch ${continued.epoch})`);
      setContinueTarget(null);
      setGuidance('');
      setAdditionalSteps('');
      setDeadlineMinutes('');
      enterMission(continued.mission_id, 'sessions');
    } catch (err) {
      toast.error(`断点继续失败：${(err as Error).message}`);
    }
  };

  const renderMenu = (mission: Mission) => {
    const moving = mission.status === 'running' || mission.status === 'awaiting_approval';
    const paused = mission.status === 'paused';
    const terminal = isTerminalMissionStatus(mission.status);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon" className="size-8" aria-label="更多操作">
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem onClick={() => enterMission(mission.mission_id, 'sessions')}>
            <ArrowUpRight />
            <span>进入作战室</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {moving && (
            <DropdownMenuItem disabled={!isLive} onClick={() => handleControl(mission, 'pause')}>
              <Pause />
              <span>暂停</span>
            </DropdownMenuItem>
          )}
          {paused && (
            <DropdownMenuItem disabled={!isLive} onClick={() => handleControl(mission, 'resume')}>
              <Play />
              <span>恢复</span>
            </DropdownMenuItem>
          )}
          {(paused || terminal) && (
            <DropdownMenuItem disabled={!isLive} onClick={() => setContinueTarget(mission)}>
              <StepForward />
              <span>断点继续</span>
            </DropdownMenuItem>
          )}
          {terminal && (
            <DropdownMenuItem disabled={!isLive} onClick={() => handleRetry(mission)}>
              <RotateCcw />
              <span>重试</span>
            </DropdownMenuItem>
          )}
          {(moving || paused) && (
            <DropdownMenuItem
              variant="destructive"
              disabled={!isLive}
              onClick={() => handleControl(mission, 'abort')}
            >
              <Zap />
              <span>紧急中止</span>
            </DropdownMenuItem>
          )}
          {(paused || terminal) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={!isLive}
                onClick={() => handleDelete(mission)}
              >
                <Trash2 />
                <span>删除</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1380px] space-y-6 p-6">
        {/* Page Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              作战任务矩阵
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              统一调度并行授权任务，支持暂停、恢复、断点续跑、重试与安全删除。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setGlobalRoute('replay')}
            >
              离线回放
            </Button>
          </div>
        </div>

        {/* 4 Balanced KPI Cards */}
        <section className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <KpiCard
            label="运行中任务"
            value={String(stats.runningMissions)}
            sub={`共 ${missions.length} 个任务`}
          />
          <KpiCard
            label="已结束任务"
            value={String(stats.endedMissions)}
            sub="已完成 / 失败 / 熔断"
          />
          <KpiCard
            label="待处理审批"
            value={String(stats.pendingApprovals)}
            sub="Fail-Closed 门禁"
            valueClass={stats.pendingApprovals > 0 ? 'text-amber-600 dark:text-amber-400' : undefined}
            onClick={() => setGlobalRoute('approvals')}
          />
          <KpiCard
            label="实锤漏洞 (L3/L4)"
            value={String(stats.verifiedFindings)}
            sub={`累计 ${formatTokens(stats.totalTokens)} tok`}
            valueClass="text-emerald-600 dark:text-emerald-400"
          />
        </section>

        {/* Toolbar: Tabs + Search + View Switch */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <Tabs
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as StatusFilter)}
            className="w-full overflow-x-auto lg:w-auto"
          >
            <TabsList>
              {STATUS_TABS.map((t) => (
                <TabsTrigger key={t.value} value={t.value}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 lg:w-64 lg:flex-none">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索任务名、目标或 run_id…"
                className="h-9 pl-8 text-xs"
              />
            </div>

            <div className="flex shrink-0 items-center rounded-md border border-border bg-muted/40 p-0.5">
              <Button
                type="button"
                variant={viewMode === 'grid' ? 'secondary' : 'ghost'}
                size="icon"
                className="size-7"
                onClick={() => setViewMode('grid')}
                aria-label="卡片视图"
              >
                <LayoutGrid className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant={viewMode === 'table' ? 'secondary' : 'ghost'}
                size="icon"
                className="size-7"
                onClick={() => setViewMode('table')}
                aria-label="列表视图"
              >
                <List className="size-3.5" />
              </Button>
            </div>
          </div>
        </div>

        {/* Empty State / Grid / Table */}
        {filtered.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
              <div className="text-sm font-medium text-foreground">
                {isLive ? 'Live 控制面暂无匹配任务' : '暂无匹配任务'}
              </div>
              <p className="text-xs text-muted-foreground">
                {isLive
                  ? '已严格隔离本地演示数据；请点击下方按钮创建首个授权研究任务。'
                  : '请调整筛选条件或新建授权任务。'}
              </p>
              <Button size="sm" onClick={() => setNewMissionWizardOpen(true)}>
                <Plus className="size-3.5" />
                新建授权作战任务
              </Button>
            </CardContent>
          </Card>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((mission) => (
              <MissionCard
                key={mission.mission_id}
                mission={mission}
                menu={renderMenu(mission)}
                onEnter={() => enterMission(mission.mission_id, 'sessions')}
              />
            ))}
          </div>
        ) : (
          <Card className="overflow-hidden">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <TableHead>任务</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>验证漏斗 (H / O / V)</TableHead>
                  <TableHead>资产覆盖</TableHead>
                  <TableHead>预算消耗</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((m) => {
                  const reason = getMissionFailureReason(m);
                  const avgCov =
                    m.assets.length > 0
                      ? Math.round(
                          m.assets.reduce((a, b) => a + b.coverage_pct, 0) / m.assets.length,
                        )
                      : 0;
                  const hyp = m.findings.filter((f) => f.verification_level === 0).length;
                  const obs = m.findings.filter(
                    (f) => f.verification_level === 1 || f.verification_level === 2,
                  ).length;
                  const ver = m.findings.filter((f) => f.verification_level >= 3).length;
                  return (
                    <TableRow key={m.mission_id}>
                      <TableCell>
                        <div className="font-medium text-foreground">{m.name}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {m.run_id} · {MissionKindLabel(m.kind)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <MissionStatusIndicator status={m.status} />
                        {reason && (
                          <div
                            className="mt-1 max-w-[220px] truncate font-mono text-[10px] text-rose-500"
                            title={reason}
                          >
                            {reason}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        <span className="text-muted-foreground">{hyp}</span>
                        <span className="mx-1 text-border">:</span>
                        <span className="text-amber-500">{obs}</span>
                        <span className="mx-1 text-border">:</span>
                        <span className="font-medium text-emerald-500">{ver}</span>
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">{avgCov}%</TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        ${m.roe.spent_usd.toFixed(2)} / ${m.roe.max_budget_usd}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => enterMission(m.mission_id, 'sessions')}
                            className="gap-1"
                          >
                            进入作战室
                            <ArrowUpRight className="size-3.5" />
                          </Button>
                          {renderMenu(m)}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}
      </div>

      {/* Continue From Checkpoint Dialog (for Table/Card DropdownMenu) */}
      <Dialog open={Boolean(continueTarget)} onOpenChange={(o) => !o && setContinueTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>断点继续任务 · {continueTarget?.name}</DialogTitle>
            <DialogDescription>
              保留当前认知图、事实与已发现证据，在原任务上递增 Epoch 续跑。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleContinueSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                补充指导词（可选）
              </label>
              <Textarea
                rows={3}
                value={guidance}
                onChange={(e) => setGuidance(e.target.value)}
                placeholder="例如：跳过静态资源，重点排查鉴权绕过与导出接口参数…"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">追加步数（可选）</label>
                <Input
                  type="number"
                  min={1}
                  max={500}
                  value={additionalSteps}
                  onChange={(e) => setAdditionalSteps(e.target.value)}
                  placeholder="默认沿用"
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">截止时间/分钟（可选）</label>
                <Input
                  type="number"
                  min={1}
                  max={1440}
                  value={deadlineMinutes}
                  onChange={(e) => setDeadlineMinutes(e.target.value)}
                  placeholder="默认沿用"
                  className="font-mono tabular-nums"
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setContinueTarget(null)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={!isLive || continueRun.isPending}>
                {continueRun.isPending ? '提交中…' : '确认继续运行'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  valueClass,
  onClick,
}: {
  label: string;
  value: string;
  sub: string;
  valueClass?: string;
  onClick?: () => void;
}) {
  return (
    <Card
      onClick={onClick}
      className={onClick ? 'cursor-pointer transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700' : undefined}
    >
      <CardContent className="p-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={`mt-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums ${valueClass ?? 'text-foreground'}`}>
          {value}
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">{sub}</div>
      </CardContent>
    </Card>
  );
}

export function MissionCard({
  mission,
  actions,
  menu,
  canControl = false,
  controlHint = '',
  onEnter,
  onTogglePause,
}: {
  mission: Mission;
  actions?: React.ReactNode;
  menu?: React.ReactNode;
  canControl?: boolean;
  controlHint?: string;
  onEnter: () => void;
  onTogglePause?: () => void;
}) {
  const reason = getMissionFailureReason(mission);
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
  const budgetPct = Math.min(
    100,
    Math.round((mission.roe.spent_usd / Math.max(0.01, mission.roe.max_budget_usd)) * 100),
  );

  return (
    <Card className="h-full justify-between transition-colors hover:border-zinc-400/50 dark:hover:border-zinc-700">
      <div>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="truncate text-sm">{mission.name}</CardTitle>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px]">
                  {MissionKindLabel(mission.kind)}
                </Badge>
                <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                  E{mission.epoch} · #{mission.current_seq}
                </span>
              </div>
            </div>
            <MissionStatusIndicator status={mission.status} />
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {mission.goal}
          </p>

          {(reason || mission.status === 'failed') && (
            <div className="rounded-md border border-rose-500/25 bg-rose-500/10 px-2.5 py-2 text-[11px] leading-snug text-rose-600 dark:text-rose-400">
              <div className="font-medium">
                {mission.status === 'failed' ? '执行失败原因' : '状态说明'}
              </div>
              <div className="mt-0.5 line-clamp-2 font-mono">
                {reason ?? '任务执行失败，请进入作战室查看 EventLog 详情'}
              </div>
            </div>
          )}

          {/* Mini Verification Funnel */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">验证漏斗 (H : O : V)</span>
              <span className="font-mono tabular-nums">
                <span className="text-muted-foreground">{hypCount}</span>
                <span className="mx-1 text-border">:</span>
                <span className="text-amber-500">{obsCount}</span>
                <span className="mx-1 text-border">:</span>
                <span className="font-medium text-emerald-500">{verCount}</span>
              </span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div className="bg-zinc-400 dark:bg-zinc-600" style={{ width: `${(hypCount / totalF) * 100}%` }} />
              <div className="bg-amber-500" style={{ width: `${(obsCount / totalF) * 100}%` }} />
              <div className="bg-emerald-500" style={{ width: `${(verCount / totalF) * 100}%` }} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 border-t border-border pt-3">
            <div>
              <div className="text-[10px] text-muted-foreground">资产覆盖</div>
              <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums">{avgCoverage}%</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Worker</div>
              <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums">{mission.workers.length}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">预算 ({budgetPct}%)</div>
              <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums">
                ${mission.roe.spent_usd.toFixed(2)}
              </div>
            </div>
          </div>
        </CardContent>
      </div>

      <CardFooter className="border-t border-border pt-3">
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
          <ShieldCheck className="size-3.5 text-emerald-500" />
          {mission.roe.mode}
        </span>

        <div className="flex items-center gap-1.5">
          {actions}
          {!actions && !menu && mission.status === 'paused' && onTogglePause && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              disabled={!canControl}
              onClick={onTogglePause}
              title={canControl ? (mission.status === 'paused' ? '恢复任务' : '暂停任务') : controlHint}
            >
              {mission.status === 'paused' ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={onEnter} className="gap-1">
            进入作战室
            <ArrowUpRight className="size-3.5" />
          </Button>
          {menu}
        </div>
      </CardFooter>
    </Card>
  );
}
