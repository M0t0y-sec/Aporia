import {
  Activity,
  FileCheck2,
  GitBranch,
  History,
  LayoutDashboard,
  MessageSquareCode,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import { useAporiaStore, type MissionSubView } from '../store/useAporiaStore';
import type { Mission } from '../types/aporia';
import { ApprovalsView } from './ApprovalsView';
import { FindingsView } from './FindingsView';
import { GraphView } from './GraphView';
import { MissionOverviewView } from './MissionOverviewView';
import { ReplayTelemetryView } from './ReplayTelemetryView';
import { RoeIdentitiesView } from './RoeIdentitiesView';
import { SessionsWorkbenchView } from './SessionsWorkbenchView';
import { TrafficInspectorView } from './TrafficInspectorView';

const TABS: { id: MissionSubView; label: string; icon: typeof MessageSquareCode }[] = [
  { id: 'sessions', label: '实时会话', icon: MessageSquareCode },
  { id: 'overview', label: '任务总览', icon: LayoutDashboard },
  { id: 'graph', label: '探索与推理图', icon: GitBranch },
  { id: 'findings', label: '证据裁决', icon: FileCheck2 },
  { id: 'traffic', label: 'HTTP 流量', icon: Activity },
  { id: 'approvals', label: '拦截审批', icon: ShieldAlert },
  { id: 'replay', label: '轨迹回放', icon: History },
  { id: 'roe', label: '边界与凭据', icon: Shield },
];

export function MissionCockpitView({ mission }: { mission: Mission }) {
  const { missionView, setMissionView, approvals, traffic, sessions } = useAporiaStore();

  const pendingApprovals = approvals.filter(
    (a) => a.mission_id === mission.mission_id && a.status === 'pending',
  ).length;
  const missionFlows = traffic.filter((t) => t.mission_id === mission.mission_id).length;
  const sessionUnread = sessions
    .filter((s) => s.mission_id === mission.mission_id)
    .reduce((acc, s) => acc + s.unread, 0);
  const verifiedFindings = mission.findings.filter((f) => f.verification_level >= 3).length;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* OpenAI-style airy horizontal pill tab bar */}
      <nav
        className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b px-6 py-2.5 select-none"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
        aria-label="作战室视图切换"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = missionView === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMissionView(tab.id)}
              className="flex shrink-0 items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-medium interactive-surface"
              style={{
                backgroundColor: active ? 'var(--cta-bg)' : 'transparent',
                color: active ? 'var(--cta-fg)' : 'var(--text-secondary)',
              }}
            >
              <Icon
                size={13}
                strokeWidth={1.65}
                style={{ color: active ? 'var(--cta-fg)' : 'var(--text-muted)' }}
              />
              <span>{tab.label}</span>

              {tab.id === 'sessions' && sessionUnread > 0 && (
                <span
                  className="rounded-full px-1.5 py-0.5 font-mono-num text-[10px] font-medium text-white"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  {sessionUnread}
                </span>
              )}
              {tab.id === 'findings' && mission.findings.length > 0 && (
                <span
                  className="font-mono-num text-[11px]"
                  style={{
                    color: active
                      ? 'var(--cta-fg)'
                      : verifiedFindings > 0
                        ? 'var(--sem-verified)'
                        : 'var(--text-muted)',
                    opacity: active ? 0.78 : 1,
                  }}
                >
                  {verifiedFindings}/{mission.findings.length}
                </span>
              )}
              {tab.id === 'traffic' && missionFlows > 0 && (
                <span
                  className="font-mono-num text-[11px]"
                  style={{ color: active ? 'var(--cta-fg)' : 'var(--text-muted)', opacity: active ? 0.75 : 1 }}
                >
                  {missionFlows}
                </span>
              )}
              {tab.id === 'approvals' && pendingApprovals > 0 && (
                <span
                  className="rounded-full px-1.5 py-0.5 font-mono-num text-[10px] font-medium text-white"
                  style={{ backgroundColor: 'var(--sem-danger)' }}
                >
                  {pendingApprovals}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Active Tab Content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {missionView === 'sessions' && <SessionsWorkbenchView mission={mission} />}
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
