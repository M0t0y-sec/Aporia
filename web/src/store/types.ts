import type { ParsedReplayBundle } from '../api/traceParser';
import type {
  AgentRoleKey,
  AgentSession,
  ApprovalRequest,
  AuditChainEntry,
  BenchmarkGoldenSummary,
  BlueTeamRegressionRule,
  BuiltinToolPolicy,
  ContractBenchmarkResult,
  ContractEvidenceFinding,
  GlobalInterceptRule,
  KnowledgeEntry,
  KnowledgeTier,
  LLMProfile,
  MainAgentMessage,
  MCPServerConfig,
  Mission,
  MissionIdentity,
  MissionKind,
  RoleRouteConfig,
  SavedBenchmarkRun,
  ScopeRule,
  SseConnectionState,
  StorageEvent,
  SystemHealth,
  SystemSettings,
  TraceFileAudit,
  TrafficExchange,
} from '../types/aporia';

export type GlobalRoute =
  | 'dashboard'
  | 'console'
  | 'missions'
  | 'findings'
  | 'traffic'
  | 'approvals'
  | 'knowledge'
  | 'fleet'
  | 'benchmarks'
  | 'replay'
  | 'settings';

export type MissionSubView =
  | 'sessions'
  | 'overview'
  | 'graph'
  | 'findings'
  | 'traffic'
  | 'approvals'
  | 'replay'
  | 'roe';

export type ThemeMode = 'dark' | 'light';
export type DensityMode = 'compact' | 'comfortable';

export interface SseStatusSnapshot {
  state: SseConnectionState;
  runId: string | null;
  lastSeq: number | null;
  lastEventAt: string | null;
}

export interface UiSlice {
  globalRoute: GlobalRoute;
  activeMissionId: string | null;
  missionView: MissionSubView;
  sidebarCollapsed: boolean;
  theme: ThemeMode;
  density: DensityMode;
  liveSimActive: boolean;
  commandPaletteOpen: boolean;
  mainAgentOpen: boolean;
  newMissionWizardOpen: boolean;
  health: SystemHealth;
  healthProbing: boolean;
  sse: SseStatusSnapshot;

  setGlobalRoute: (route: GlobalRoute) => void;
  enterMission: (missionId: string, view?: MissionSubView) => void;
  exitMission: () => void;
  setMissionView: (view: MissionSubView) => void;
  toggleSidebar: () => void;
  toggleTheme: () => void;
  toggleDensity: () => void;
  toggleLiveSim: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setMainAgentOpen: (open: boolean) => void;
  setNewMissionWizardOpen: (open: boolean) => void;
  setHealth: (health: SystemHealth) => void;
  setHealthProbing: (probing: boolean) => void;
  setSseStatus: (patch: Partial<SseStatusSnapshot>) => void;
}

export interface MissionSlice {
  missions: Mission[];

  toggleMissionPause: (missionId: string) => void;
  killMission: (missionId: string) => void;
  createMission: (draft: {
    name: string;
    kind: MissionKind;
    goal: string;
    target: string;
    budgetUsd: number;
    deadlineMinutes: number;
    maxConcurrency: number;
    modelProfileId?: string;
  }) => string;
  addMissionScopeRule: (missionId: string, rule: Omit<ScopeRule, 'id'>) => void;
  deleteMissionScopeRule: (missionId: string, ruleId: string) => void;
  upsertMissionHeader: (missionId: string, key: string, value: string) => void;
  deleteMissionHeader: (missionId: string, key: string) => void;
  addMissionIdentity: (
    missionId: string,
    draft: { role: MissionIdentity['role']; label: string; expiresAt: string },
  ) => void;
  markFindingHumanVerified: (
    missionId: string,
    findingId: string,
    verdict: 'passed' | 'refuted',
  ) => void;
  importContractFinding: (finding: ContractEvidenceFinding, sourceName?: string) => string | null;
  ingestRunEvent: (event: StorageEvent) => void;
}

export interface OpsSlice {
  sessions: AgentSession[];
  traffic: TrafficExchange[];
  approvals: ApprovalRequest[];
  auditChain: AuditChainEntry[];
  mainAgentMessages: MainAgentMessage[];

  markSessionRead: (sessionId: string) => void;
  compactSessionContext: (sessionId: string) => void;
  sendSessionSteer: (sessionId: string, text: string) => void;
  emitSimulatedTick: () => void;
  decideApproval: (approvalId: string, decision: 'approved' | 'denied', note?: string) => void;
  tickApprovalTimers: () => void;
  sendHumanGuidance: (text: string, targetMissionId?: string) => void;
}

export interface ConfigSlice {
  knowledge: KnowledgeEntry[];
  blueTeamRules: BlueTeamRegressionRule[];
  loadedReplay: ParsedReplayBundle | null;
  importedBenchmarkResult: ContractBenchmarkResult | null;
  importedBenchmarkSummary: BenchmarkGoldenSummary | null;
  importedRunLabel: string | null;
  importedBenchmarkTraces: Record<string, string>;
  importedTraceAudits: Record<string, TraceFileAudit>;
  benchmarkRuns: SavedBenchmarkRun[];
  llmProfiles: LLMProfile[];
  roleRoutes: RoleRouteConfig[];
  mcpServers: MCPServerConfig[];
  builtinTools: BuiltinToolPolicy[];
  globalInterceptRules: GlobalInterceptRule[];
  settings: SystemSettings;

  addLLMProfile: (
    draft: Omit<LLMProfile, 'id' | 'api_key_masked' | 'has_api_key' | 'health' | 'is_default'> & {
      raw_api_key?: string;
      set_default?: boolean;
    },
  ) => void;
  updateLLMProfile: (
    id: string,
    patch: Partial<Omit<LLMProfile, 'id'>> & { raw_api_key?: string },
  ) => void;
  deleteLLMProfile: (id: string) => void;
  setDefaultLLMProfile: (id: string) => void;
  testLLMProfile: (id: string) => void;
  updateRoleRoute: (
    role: AgentRoleKey,
    patch: { primary_profile_id?: string; fallback_profile_id?: string | null },
  ) => void;
  addMCPServer: (draft: Omit<MCPServerConfig, 'id' | 'status' | 'tool_count'>) => void;
  toggleMCPServer: (id: string) => void;
  deleteMCPServer: (id: string) => void;
  toggleBuiltinTool: (key: string) => void;
  toggleBuiltinToolApproval: (key: string) => void;
  addGlobalInterceptRule: (draft: Omit<GlobalInterceptRule, 'id'>) => void;
  toggleGlobalInterceptRule: (id: string) => void;
  deleteGlobalInterceptRule: (id: string) => void;
  updateSettings: (patch: Partial<SystemSettings>) => void;
  exportConfigBundle: () => string;
  importConfigBundle: (rawJson: string) => { ok: boolean; error?: string };
  addKnowledgeEntry: (draft: {
    tier: KnowledgeTier;
    title: string;
    domain: string;
    summary: string;
    applicability: string[];
    criteria: string[];
    negative_criteria: string[];
  }) => void;
  deleteKnowledgeEntry: (entryId: string) => void;
  setLoadedReplay: (bundle: ParsedReplayBundle | null) => void;
  setImportedBenchmarkResult: (res: ContractBenchmarkResult | null) => void;
  setImportedBenchmarkSummary: (sum: BenchmarkGoldenSummary | null) => void;
  setImportedBenchmarkRun: (payload: {
    label: string | null;
    summary: BenchmarkGoldenSummary | null;
    traces?: Record<string, string>;
    file_audits?: Record<string, TraceFileAudit>;
  }) => void;
  addBenchmarkRun: (run: SavedBenchmarkRun) => void;
}

export type AporiaState = UiSlice & MissionSlice & OpsSlice & ConfigSlice;
