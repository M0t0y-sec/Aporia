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
  Radio,
  Settings2,
  ShieldAlert,
  SquareTerminal,
  Sun,
  Target,
} from 'lucide-react';
import { useAporiaStore, type GlobalRoute } from '../../store/useAporiaStore';
import { AporiaLogo, StatusDot } from '../ui/Primitives';

interface NavEntry {
  id: GlobalRoute;
  label: string;
  icon: typeof LayoutDashboard;
}

const OPS_NAV: NavEntry[] = [
  { id: 'dashboard', label: '总览仪表盘', icon: LayoutDashboard },
  { id: 'console', label: '对话指挥', icon: SquareTerminal },
  { id: 'missions', label: '作战任务', icon: Target },
  { id: 'findings', label: '漏洞证据', icon: Bug },
  { id: 'traffic', label: 'HTTP 流量', icon: Activity },
  { id: 'approvals', label: '拦截审批', icon: ShieldAlert },
];

const ENGINE_NAV: NavEntry[] = [
  { id: 'fleet', label: '模型与算力', icon: Cpu },
  { id: 'knowledge', label: '知识溯源', icon: BookOpen },
  { id: 'benchmarks', label: '评测基准', icon: FlaskConical },
  { id: 'replay', label: '离线回放', icon: History },
  { id: 'settings', label: '系统设置', icon: Settings2 },
];

export function AppSidebar() {
  const {
    globalRoute,
    activeMissionId,
    sidebarCollapsed,
    missions,
    approvals,
    traffic,
    theme,
    health,
    setGlobalRoute,
    enterMission,
    toggleSidebar,
    toggleTheme,
  } = useAporiaStore();

  const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;
  const runningMissions = missions.filter((m) => m.status === 'running').length;
  const verifiedFindings = missions.reduce(
    (sum, m) => sum + m.findings.filter((f) => f.verification_level >= 3).length,
    0,
  );

  const renderBadge = (id: GlobalRoute) => {
    if (id === 'approvals' && pendingApprovals > 0) {
      return (
        <span
          className="rounded-full px-1.5 py-0.5 font-mono-num text-[10px] font-medium text-white"
          style={{ backgroundColor: 'var(--sem-danger)' }}
        >
          {pendingApprovals}
        </span>
      );
    }
    if (id === 'missions' && runningMissions > 0) {
      return (
        <span className="font-mono-num text-[11px]" style={{ color: 'var(--accent-primary)' }}>
          {runningMissions}
        </span>
      );
    }
    if (id === 'findings' && verifiedFindings > 0) {
      return (
        <span className="font-mono-num text-[11px]" style={{ color: 'var(--sem-verified)' }}>
          {verifiedFindings}
        </span>
      );
    }
    if (id === 'traffic') {
      return (
        <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {traffic.length}
        </span>
      );
    }
    if (id === 'benchmarks') {
      return (
        <span
          className="rounded-full px-1.5 py-0.5 font-mono-num text-[10px]"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
        >
          12
        </span>
      );
    }
    return null;
  };

  return (
    <aside
      className="flex h-full shrink-0 flex-col border-r select-none"
      style={{
        width: sidebarCollapsed ? 62 : 232,
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border-hairline)',
        transition: 'width 180ms cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      {/* Brand Header */}
      <div
        className="flex h-[52px] shrink-0 items-center justify-between px-3.5"
      >
        <button
          type="button"
          onClick={() => setGlobalRoute('dashboard')}
          className="flex min-w-0 items-center gap-2.5 text-left"
        >
          <AporiaLogo size={25} />
          {!sidebarCollapsed && (
            <div className="flex items-baseline gap-2 min-w-0">
              <span
                className="font-editorial text-[17px] font-normal tracking-tight"
                style={{ color: 'var(--text-primary)' }}
              >
                Aporia
              </span>
              <span
                className="rounded-full px-1.5 py-0.5 font-mono-num text-[10px]"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              >
                v0.1
              </span>
            </div>
          )}
        </button>

        {!sidebarCollapsed && (
          <button
            type="button"
            onClick={toggleSidebar}
            title="折叠侧边栏"
            className="flex h-7 w-7 items-center justify-center rounded-full interactive-surface hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <PanelLeftClose size={15} strokeWidth={1.6} />
          </button>
        )}
      </div>

      {/* Scrollable Navigation Body */}
      <div className="pane-scroll flex-1 space-y-6 px-2.5 py-3">
        {/* Operations Group */}
        <div>
          {!sidebarCollapsed && <div className="mb-1.5 px-3 label-meta">作战台</div>}
          <nav className="space-y-0.5">
            {OPS_NAV.map((item) => {
              const Icon = item.icon;
              const active = !activeMissionId && globalRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setGlobalRoute(item.id)}
                  title={sidebarCollapsed ? item.label : undefined}
                  className="relative flex w-full items-center justify-between px-3 py-2 text-[13px] ui-radius interactive-surface"
                  style={{
                    fontWeight: active ? 500 : 400,
                    backgroundColor: active ? 'var(--bg-subtle)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      size={15}
                      strokeWidth={1.6}
                      style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                    />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!sidebarCollapsed && renderBadge(item.id)}
                  {sidebarCollapsed && item.id === 'approvals' && pendingApprovals > 0 && (
                    <span
                      className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full"
                      style={{ backgroundColor: 'var(--sem-danger)' }}
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Engine Group */}
        <div>
          {!sidebarCollapsed && <div className="mb-1.5 px-3 label-meta">底层引擎</div>}
          <nav className="space-y-0.5">
            {ENGINE_NAV.map((item) => {
              const Icon = item.icon;
              const active = !activeMissionId && globalRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setGlobalRoute(item.id)}
                  title={sidebarCollapsed ? item.label : undefined}
                  className="flex w-full items-center justify-between px-3 py-2 text-[13px] ui-radius interactive-surface"
                  style={{
                    fontWeight: active ? 500 : 400,
                    backgroundColor: active ? 'var(--bg-subtle)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      size={15}
                      strokeWidth={1.6}
                      style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                    />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!sidebarCollapsed && renderBadge(item.id)}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Quick-Jump Active Missions */}
        {!sidebarCollapsed && (
          <div>
            <div className="mb-1.5 flex items-center justify-between px-3">
              <span className="label-meta">运行中作战室</span>
              <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {missions.length}
              </span>
            </div>
            <div className="space-y-0.5">
              {missions.map((m) => {
                const isSelected = activeMissionId === m.mission_id;
                const dotTone =
                  m.status === 'running'
                    ? 'accent'
                    : m.status === 'awaiting_approval'
                      ? 'warning'
                      : m.status === 'aborted'
                        ? 'danger'
                        : 'muted';
                return (
                  <button
                    key={m.mission_id}
                    type="button"
                    onClick={() => enterMission(m.mission_id, 'sessions')}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left ui-radius interactive-surface"
                    style={{
                      backgroundColor: isSelected ? 'var(--bg-surface)' : 'transparent',
                      border: `1px solid ${isSelected ? 'var(--border-hairline)' : 'transparent'}`,
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <StatusDot tone={dotTone} pulse={m.status === 'running'} />
                      <span
                        className="truncate text-[12px]"
                        style={{
                          fontWeight: isSelected ? 500 : 400,
                          color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {m.name}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      #{m.current_seq}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Footer: Runtime Status + Theme + Expand */}
      <div
        className="shrink-0 border-t px-3 py-3"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {sidebarCollapsed ? (
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={toggleSidebar}
              title="展开侧边栏"
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <PanelLeftOpen size={15} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              title="切换深/浅色"
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {theme === 'dark' ? <Sun size={15} strokeWidth={1.6} /> : <Moon size={15} strokeWidth={1.6} />}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex min-w-0 items-center gap-2">
              <Radio
                size={13}
                strokeWidth={1.6}
                style={{
                  color:
                    health.mode === 'live'
                      ? 'var(--sem-verified)'
                      : health.mode === 'replay'
                        ? 'var(--accent-primary)'
                        : 'var(--text-muted)',
                }}
              />
              <span className="truncate font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {health.mode === 'live'
                  ? 'Go Host Online'
                  : health.mode === 'replay'
                    ? 'Offline Replay'
                    : 'Fixture Preview'}
              </span>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              title={`切换至${theme === 'dark' ? '浅色' : '深色'}模式`}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {theme === 'dark' ? <Sun size={14} strokeWidth={1.6} /> : <Moon size={14} strokeWidth={1.6} />}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
