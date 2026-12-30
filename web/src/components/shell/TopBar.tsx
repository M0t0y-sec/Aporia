import {
  ChevronRight,
  Moon,
  Plus,
  Radio,
  Search,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { useMissionsQuery } from '@/api/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MissionStatusIndicator, StatusDot } from '@/components/ui/Primitives';
import { useAporiaStore } from '@/store/useAporiaStore';

const ROUTE_TITLES = {
  dashboard: '仪表盘',
  console: '对话指挥',
  missions: '作战任务',
  findings: '漏洞发现',
  traffic: 'HTTP 流量',
  approvals: '拦截审批',
  knowledge: '知识库',
  fleet: '模型算力',
  benchmarks: '评测基准',
  replay: '离线回放',
  settings: '系统设置',
};

export function TopBar() {
  const {
    globalRoute,
    activeMissionId,
    theme,
    health,
    healthProbing,
    liveSimActive,
    exitMission,
    setCommandPaletteOpen,
    setNewMissionWizardOpen,
    toggleLiveSim,
    toggleTheme,
  } = useAporiaStore();
  const { missions } = useMissionsQuery();
  const activeMission = missions.find((m) => m.mission_id === activeMissionId) ?? null;

  const healthLabel = healthProbing
    ? '探测中…'
    : health.mode === 'live'
      ? 'Live 控制面'
      : health.mode === 'replay'
        ? `Replay 归档${health.run_count !== undefined ? ` · ${health.run_count}` : ''}`
        : 'Fixture 演示';

  const healthDotTone = healthProbing
    ? 'muted'
    : health.mode === 'live'
      ? health.docker_sandbox === 'offline'
        ? 'warning'
        : 'verified'
      : health.mode === 'replay'
        ? 'warning'
        : 'muted';

  return (
    <header className="flex h-[48px] shrink-0 items-center justify-between gap-4 border-b border-border bg-background px-4 select-none lg:px-6">
      {/* Left: Crisp Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2 text-sm">
        {activeMission ? (
          <>
            <button
              type="button"
              onClick={exitMission}
              className="shrink-0 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
            >
              作战任务
            </button>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
            <span className="truncate font-medium text-foreground">
              {activeMission.name}
            </span>
            <MissionStatusIndicator status={activeMission.status} />
            <span className="hidden items-center gap-1 rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground md:inline-flex">
              <ShieldCheck className="size-3 text-emerald-500" />
              {activeMission.roe.mode}
            </span>
          </>
        ) : (
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{ROUTE_TITLES[globalRoute]}</span>
          </div>
        )}
      </div>

      {/* Right: 4 High-Value Global Controls */}
      <div className="flex shrink-0 items-center gap-2">

        {/* 1. Search / Command Palette Trigger */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setCommandPaletteOpen(true)}
          className="h-8 gap-2 text-muted-foreground hover:text-foreground"
        >
          <Search className="size-3.5" />
          <span className="hidden sm:inline text-xs font-normal">搜索</span>
          <kbd className="rounded border border-border bg-muted px-1.5 py-0 font-mono text-[10px] leading-4 text-muted-foreground">
            ⌘K
          </kbd>
        </Button>

        {/* 2. 3-State Health Capsule Dropdown */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="hidden h-8 gap-2 rounded-full px-3 text-xs font-normal sm:inline-flex"
            >
              <StatusDot
                tone={healthDotTone}
                pulse={!healthProbing && health.mode === 'live'}
              />
              <span className="font-mono text-[11px]">{healthLabel}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64 p-2">
            <DropdownMenuLabel className="px-2 py-1 text-[11px]">
              控制面健康状态
            </DropdownMenuLabel>
            <div className="space-y-1.5 px-2 py-1.5 font-mono text-[11px]">
              <HealthRow label="mode" value={health.mode} />
              <HealthRow label="go_control_plane" value={health.go_control_plane} />
              <HealthRow label="pi_bridge" value={health.pi_bridge} />
              <HealthRow label="sqlite_wal" value={health.sqlite_wal} />
              <HealthRow label="docker_sandbox" value={health.docker_sandbox} />
            </div>
            {health.mode === 'live' && health.docker_sandbox === 'offline' && (
              <>
                <DropdownMenuSeparator />
                <div className="px-2 py-1.5 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
                  沙箱离线，命令执行工具不可用；请启动 Docker 或使用 <code>-lab-local</code>。
                </div>
              </>
            )}
            {!healthProbing && health.mode === 'fixture' && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={toggleLiveSim}>
                  <Radio className={liveSimActive ? 'text-emerald-500' : ''} />
                  <span>{liveSimActive ? '暂停本地模拟流' : '开启本地模拟流'}</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 3. Theme Toggle */}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          className="size-8 text-muted-foreground hover:text-foreground"
          aria-label={`切换至${theme === 'dark' ? '浅色' : '深色'}模式`}
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>

        {/* 4. Primary Action */}
        <Button
          type="button"
          size="sm"
          onClick={() => setNewMissionWizardOpen(true)}
          className="h-8 gap-1.5 px-3 text-xs font-medium"
        >
          <Plus className="size-3.5" />
          <span>新建任务</span>
        </Button>
      </div>
    </header>
  );
}

function HealthRow({ label, value }: { label: string; value: string }) {
  const variant =
    value === 'online' || value === 'ready' || value === 'healthy' || value === 'active' || value === 'live'
      ? 'success'
      : value === 'offline' || value === 'degraded' || value === 'mock_only' || value === 'replay'
        ? 'warning'
        : 'outline';
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <Badge variant={variant} className="px-1.5 py-0 font-mono text-[10px]">
        {value}
      </Badge>
    </div>
  );
}
