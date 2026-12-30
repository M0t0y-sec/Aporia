import {
  Activity,
  BookOpen,
  Bug,
  Cpu,
  FlaskConical,
  History,
  LayoutDashboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  ShieldAlert,
  SquareTerminal,
  Sun,
  Target,
} from 'lucide-react';
import {
  useApprovalsQuery,
  useFindingsQuery,
  useMissionsQuery,
  useTrafficQuery,
} from '@/api/queries';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useAporiaStore, type GlobalRoute } from '@/store/useAporiaStore';
import { AporiaLogo, StatusDot } from '@/components/ui/Primitives';

interface NavEntry {
  id: GlobalRoute;
  label: string;
  icon: typeof LayoutDashboard;
}

interface NavGroup {
  label: string;
  items: NavEntry[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: '作战',
    items: [
      { id: 'dashboard', label: '仪表盘', icon: LayoutDashboard },
      { id: 'missions', label: '作战任务', icon: Target },
      { id: 'console', label: '对话指挥', icon: SquareTerminal },
      { id: 'findings', label: '漏洞发现', icon: Bug },
    ],
  },
  {
    label: '监控',
    items: [
      { id: 'traffic', label: 'HTTP 流量', icon: Activity },
      { id: 'approvals', label: '拦截审批', icon: ShieldAlert },
    ],
  },
  {
    label: '平台',
    items: [
      { id: 'fleet', label: '模型算力', icon: Cpu },
      { id: 'knowledge', label: '知识库', icon: BookOpen },
      { id: 'benchmarks', label: '评测基准', icon: FlaskConical },
      { id: 'replay', label: '离线回放', icon: History },
      { id: 'settings', label: '系统设置', icon: Settings2 },
    ],
  },
];

export function AppSidebar() {
  const {
    globalRoute,
    activeMissionId,
    sidebarCollapsed,
    theme,
    health,
    healthProbing,
    setGlobalRoute,
    enterMission,
    toggleSidebar,
    toggleTheme,
  } = useAporiaStore();
  const { missions } = useMissionsQuery();
  const { approvals } = useApprovalsQuery();
  const { flows: traffic } = useTrafficQuery();
  const { findings: allFindings } = useFindingsQuery();

  const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;
  const runningMissions = missions.filter((m) => m.status === 'running').length;
  const verifiedFindings = allFindings.filter((f) => f.verification_level >= 3).length;
  const totalFindings = allFindings.length;
  const recentMissions = missions.slice(0, 3);

  const renderBadge = (id: GlobalRoute) => {
    if (id === 'approvals' && pendingApprovals > 0) {
      return (
        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[10px] font-medium text-white tabular-nums">
          {pendingApprovals}
        </span>
      );
    }
    if (id === 'missions' && runningMissions > 0) {
      return (
        <span className="font-mono text-[11px] font-medium text-emerald-500 tabular-nums">
          {runningMissions}
        </span>
      );
    }
    if (id === 'findings' && totalFindings > 0) {
      return (
        <span
          className={cn(
            'font-mono text-[11px] tabular-nums',
            verifiedFindings > 0 ? 'text-emerald-500' : 'text-muted-foreground',
          )}
        >
          {verifiedFindings}/{totalFindings}
        </span>
      );
    }
    if (id === 'traffic' && traffic.length > 0) {
      return (
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {traffic.length}
        </span>
      );
    }
    return null;
  };

  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-150 select-none',
        sidebarCollapsed ? 'w-[56px]' : 'w-[240px]',
      )}
    >
      {/* Brand Header */}
      <div
        className={cn(
          'flex h-[48px] shrink-0 items-center border-b border-sidebar-border',
          sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-3.5',
        )}
      >
        <button
          type="button"
          onClick={() => setGlobalRoute('dashboard')}
          className="flex min-w-0 items-center gap-2.5 text-left outline-none cursor-pointer"
        >
          <AporiaLogo size={22} />
          {!sidebarCollapsed && (
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-sm font-semibold tracking-tight text-foreground">
                Aporia
              </span>
              <span className="shrink-0 whitespace-nowrap rounded border border-border bg-muted px-1 py-0 font-mono text-[10px] leading-4 text-muted-foreground">
                v1.0
              </span>
            </div>
          )}
        </button>

        {!sidebarCollapsed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleSidebar}
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label="折叠侧边栏"
              >
                <PanelLeftClose className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">折叠侧边栏</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Scrollable Navigation Groups */}
      <div className="pane-scroll flex-1 space-y-5 px-2 py-3">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            {!sidebarCollapsed && (
              <div className="mb-1.5 px-2.5 text-[11px] font-medium tracking-wider text-muted-foreground/80">
                {group.label}
              </div>
            )}
            <nav className="space-y-0.5" aria-label={group.label}>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = !activeMissionId && globalRoute === item.id;
                const navButton = (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setGlobalRoute(item.id)}
                    className={cn(
                      'relative flex w-full items-center rounded-md text-[13px] transition-colors outline-none cursor-pointer',
                      sidebarCollapsed
                        ? 'h-9 justify-center px-0'
                        : 'h-8 justify-between px-2.5',
                      active
                        ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                        : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={cn(
                          'size-4 shrink-0',
                          active ? 'text-foreground' : 'text-muted-foreground',
                        )}
                        strokeWidth={1.75}
                      />
                      {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                    </span>
                    {!sidebarCollapsed && renderBadge(item.id)}
                    {sidebarCollapsed && item.id === 'approvals' && pendingApprovals > 0 && (
                      <span className="absolute right-2 top-2 size-1.5 rounded-full bg-rose-500" />
                    )}
                  </button>
                );

                if (sidebarCollapsed) {
                  return (
                    <Tooltip key={item.id}>
                      <TooltipTrigger asChild>{navButton}</TooltipTrigger>
                      <TooltipContent side="right">{item.label}</TooltipContent>
                    </Tooltip>
                  );
                }
                return navButton;
              })}
            </nav>
          </div>
        ))}
      </div>

      {/* Bottom: Recent Running Missions (max 3) + Controls */}
      <div className="shrink-0 space-y-2 border-t border-sidebar-border p-2.5">
        {!sidebarCollapsed && !healthProbing && (
          <div className="space-y-1">
            <div className="flex items-center justify-between px-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                作战室（运行中 {runningMissions} / 共 {missions.length}）
              </span>
            </div>
            {recentMissions.length === 0 ? (
              <div className="px-1.5 py-1 text-[11px] text-muted-foreground/70">
                暂无作战任务
              </div>
            ) : (
              <div className="space-y-0.5">
                {recentMissions.map((m) => {
                  const isSelected = activeMissionId === m.mission_id;
                  const dotTone =
                    m.status === 'running'
                      ? 'verified'
                      : m.status === 'awaiting_approval'
                        ? 'warning'
                        : m.status === 'completed'
                          ? 'verified'
                          : m.status === 'aborted' || m.status === 'failed'
                            ? 'danger'
                            : 'muted';
                  return (
                    <button
                      key={m.mission_id}
                      type="button"
                      onClick={() => enterMission(m.mission_id, 'sessions')}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer',
                        isSelected
                          ? 'bg-sidebar-accent font-medium text-foreground'
                          : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground',
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <StatusDot tone={dotTone} pulse={m.status === 'running'} />
                        <span className="truncate">{m.name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                        #{m.current_seq}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <Separator className="my-2" />
          </div>
        )}

        {sidebarCollapsed ? (
          <div className="flex flex-col items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={toggleSidebar}
                  className="size-8 text-muted-foreground hover:text-foreground"
                  aria-label="展开侧边栏"
                >
                  <PanelLeftOpen className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">展开侧边栏</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={toggleTheme}
                  className="size-8 text-muted-foreground hover:text-foreground"
                  aria-label="切换深/浅色"
                >
                  {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              </TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="flex items-center justify-between px-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <StatusDot
                tone={
                  healthProbing
                    ? 'muted'
                    : health.mode === 'live'
                      ? 'verified'
                      : health.mode === 'replay'
                        ? 'warning'
                        : 'muted'
                }
                pulse={!healthProbing && health.mode === 'live'}
              />
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {healthProbing
                  ? '探测控制面…'
                  : health.mode === 'live'
                    ? 'Live'
                    : health.mode === 'replay'
                      ? 'Replay'
                      : 'Fixture'}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              className="size-7 text-muted-foreground hover:text-foreground"
              aria-label={`切换至${theme === 'dark' ? '浅色' : '深色'}模式`}
            >
              {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
