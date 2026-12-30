import { useEffect } from 'react';
import { probeControlPlane } from '@/api/client';
import { useMissionsQuery } from '@/api/queries';
import { AppSidebar } from '@/components/shell/AppSidebar';
import { CommandPalette } from '@/components/shell/CommandPalette';
import { NewMissionWizard } from '@/components/shell/NewMissionWizard';
import { TopBar } from '@/components/shell/TopBar';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAporiaStore } from '@/store/useAporiaStore';
import { ApprovalsView } from '@/views/ApprovalsView';
import { BenchmarksView } from '@/views/BenchmarksView';
import { ConsoleChatView } from '@/views/ConsoleChatView';
import { DashboardView } from '@/views/DashboardView';
import { FleetView } from '@/views/FleetView';
import { GlobalFindingsView } from '@/views/GlobalFindingsView';
import { KnowledgeView } from '@/views/KnowledgeView';
import { MissionCockpitView } from '@/views/MissionCockpitView';
import { MissionsWorkspaceView } from '@/views/MissionsWorkspaceView';
import { ReplayTelemetryView } from '@/views/ReplayTelemetryView';
import { SettingsView } from '@/views/SettingsView';
import { TrafficInspectorView } from '@/views/TrafficInspectorView';

export function App() {
  const {
    globalRoute,
    activeMissionId,
    theme,
    health,
    healthProbing,
    liveSimActive,
    settings,
    setCommandPaletteOpen,
    setGlobalRoute,
    setHealth,
    setHealthProbing,
    tickApprovalTimers,
    emitSimulatedTick,
  } = useAporiaStore();
  const { missions } = useMissionsQuery();

  const activeMission = missions.find((m) => m.mission_id === activeMissionId) ?? null;

  // Keep <html> dark class synchronized with store theme
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // Global keyboard shortcuts (Cmd/Ctrl+K Command Palette)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!useAporiaStore.getState().commandPaletteOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandPaletteOpen]);

  // Fixture-only Fail-Closed countdown timer tick (1s) — never fakes timeouts in live/replay
  useEffect(() => {
    if (health.mode !== 'fixture') return;
    const id = window.setInterval(() => {
      tickApprovalTimers();
    }, 1000);
    return () => window.clearInterval(id);
  }, [health.mode, tickApprovalTimers]);

  // Optional live telemetry simulator stream (strictly fixture mode only)
  useEffect(() => {
    if (!liveSimActive || health.mode !== 'fixture') return;
    const id = window.setInterval(() => {
      emitSimulatedTick();
    }, 3200);
    return () => window.clearInterval(id);
  }, [health.mode, liveSimActive, emitSimulatedTick]);

  // Non-blocking control-plane health probe on boot / api_base_url change
  useEffect(() => {
    let active = true;
    setHealthProbing(true);
    void probeControlPlane(settings.api_base_url).then((h) => {
      if (active) setHealth(h);
    });
    return () => {
      active = false;
    };
  }, [settings.api_base_url, setHealth, setHealthProbing]);

  return (
    <TooltipProvider delayDuration={160}>
      <ErrorBoundary title="Aporia 应用级异常" onGoHome={() => setGlobalRoute('dashboard')}>
        <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
          <AppSidebar />

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <TopBar />

            <div className="min-h-0 flex-1 overflow-hidden">
              <ErrorBoundary
                title="当前视图渲染异常"
                resetKey={`${globalRoute}:${activeMissionId ?? 'none'}`}
                onGoHome={() => setGlobalRoute('dashboard')}
              >
                {healthProbing ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
                    <div className="size-5 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
                    <div className="text-sm font-medium text-foreground">
                      正在探测 Aporia 控制面状态…
                    </div>
                    <div className="font-mono text-xs text-muted-foreground">
                      {settings.api_base_url}
                    </div>
                  </div>
                ) : activeMission ? (
                  <MissionCockpitView mission={activeMission} />
                ) : (
                  <>
                    {globalRoute === 'dashboard' && <DashboardView />}
                    {globalRoute === 'console' && <ConsoleChatView />}
                    {globalRoute === 'missions' && <MissionsWorkspaceView />}
                    {globalRoute === 'findings' && <GlobalFindingsView />}
                    {globalRoute === 'traffic' && <TrafficInspectorView />}
                    {globalRoute === 'approvals' && <ApprovalsView />}
                    {globalRoute === 'knowledge' && <KnowledgeView />}
                    {globalRoute === 'fleet' && <FleetView />}
                    {globalRoute === 'benchmarks' && <BenchmarksView />}
                    {globalRoute === 'replay' && <ReplayTelemetryView />}
                    {globalRoute === 'settings' && <SettingsView />}
                  </>
                )}
              </ErrorBoundary>
            </div>
          </div>

          <CommandPalette />
          <NewMissionWizard />
          <Toaster position="bottom-right" theme={theme} richColors closeButton />
        </div>
      </ErrorBoundary>
    </TooltipProvider>
  );
}

export default App;
