import { useEffect } from 'react';
import { probeControlPlane } from './api/client';
import { AppSidebar } from './components/shell/AppSidebar';
import { CommandPalette } from './components/shell/CommandPalette';
import { NewMissionWizard } from './components/shell/NewMissionWizard';
import { TopBar } from './components/shell/TopBar';
import { useAporiaStore } from './store/useAporiaStore';
import { ApprovalsView } from './views/ApprovalsView';
import { BenchmarksView } from './views/BenchmarksView';
import { ConsoleChatView } from './views/ConsoleChatView';
import { DashboardView } from './views/DashboardView';
import { FleetView } from './views/FleetView';
import { GlobalFindingsView } from './views/GlobalFindingsView';
import { KnowledgeView } from './views/KnowledgeView';
import { MissionCockpitView } from './views/MissionCockpitView';
import { MissionsWorkspaceView } from './views/MissionsWorkspaceView';
import { ReplayTelemetryView } from './views/ReplayTelemetryView';
import { SettingsView } from './views/SettingsView';
import { TrafficInspectorView } from './views/TrafficInspectorView';

export function App() {
  const {
    globalRoute,
    activeMissionId,
    missions,
    liveSimActive,
    setCommandPaletteOpen,
    setHealth,
    tickApprovalTimers,
    emitSimulatedTick,
  } = useAporiaStore();

  const activeMission = missions.find((m) => m.mission_id === activeMissionId) ?? null;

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

  // Live Fail-Closed countdown timer tick (1s)
  useEffect(() => {
    const id = window.setInterval(() => {
      tickApprovalTimers();
    }, 1000);
    return () => window.clearInterval(id);
  }, [tickApprovalTimers]);

  // Optional live telemetry simulator stream (when toggled on in Fixture Preview mode)
  useEffect(() => {
    if (!liveSimActive) return;
    const id = window.setInterval(() => {
      emitSimulatedTick();
    }, 3200);
    return () => window.clearInterval(id);
  }, [liveSimActive, emitSimulatedTick]);

  // Non-blocking control-plane health probe on boot
  useEffect(() => {
    let active = true;
    void probeControlPlane().then((h) => {
      if (active) setHealth(h);
    });
    return () => {
      active = false;
    };
  }, [setHealth]);

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      {/* Unified Collapsible Labeled Sidebar (ARTEX / Linear pattern) */}
      <AppSidebar />

      {/* Main Column: TopBar + Active Route or Full-Width Mission Cockpit */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar />

        <div className="min-h-0 flex-1 overflow-hidden">
          {activeMission ? (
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
        </div>
      </div>

      {/* Global Modals */}
      <CommandPalette />
      <NewMissionWizard />
    </div>
  );
}

export default App;
