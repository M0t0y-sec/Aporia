import { create } from 'zustand';
import {
  INITIAL_BUILTIN_TOOLS,
  INITIAL_GLOBAL_INTERCEPT_RULES,
  INITIAL_LLM_PROFILES,
  INITIAL_MCP_SERVERS,
  INITIAL_ROLE_ROUTES,
  INITIAL_SETTINGS,
} from '../data/customConfig';
import {
  INITIAL_APPROVALS,
  INITIAL_AUDIT_CHAIN,
  INITIAL_BLUE_TEAM_RULES,
  INITIAL_KNOWLEDGE,
  INITIAL_MAIN_AGENT_MESSAGES,
  INITIAL_MISSIONS,
  INITIAL_SYSTEM_HEALTH,
} from '../data/fixtures';
import { INITIAL_SESSIONS, INITIAL_TRAFFIC } from '../data/sessionsAndTraffic';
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
  EvidenceFinding,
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
  ScopeRule,
  SystemHealth,
  SystemSettings,
  TrafficExchange,
  TranscriptStep,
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

const STORAGE_KEY = 'aporia.custom.config.v1';

interface PersistedCustomConfig {
  llmProfiles: LLMProfile[];
  roleRoutes: RoleRouteConfig[];
  mcpServers: MCPServerConfig[];
  builtinTools: BuiltinToolPolicy[];
  globalInterceptRules: GlobalInterceptRule[];
  settings: SystemSettings;
  knowledge: KnowledgeEntry[];
}

function loadPersisted(): Partial<PersistedCustomConfig> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<PersistedCustomConfig>;
  } catch {
    return {};
  }
}

function savePersisted(cfg: PersistedCustomConfig) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota errors
  }
}

function maskApiKey(rawKey: string): string {
  const k = rawKey.trim();
  if (!k) return '';
  if (k.length <= 8) return `${k.slice(0, 2)}••••`;
  return `${k.slice(0, 6)}••••••${k.slice(-4)}`;
}

function fakeSha256(seed: string): string {
  let h1 = 0xdeadbeef ^ seed.length;
  let h2 = 0x41c6ce57 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part = (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  return (part + part + part + part).slice(0, 64);
}

const persisted = typeof window !== 'undefined' ? loadPersisted() : {};

function hydrateProfiles(list?: LLMProfile[]): LLMProfile[] {
  const src = list ?? INITIAL_LLM_PROFILES;
  return src.map((p) => ({
    ...p,
    context_window: p.context_window ?? 128000,
    auto_compact_enabled: p.auto_compact_enabled ?? true,
    auto_compact_threshold_pct: p.auto_compact_threshold_pct ?? 75,
    compaction_strategy: p.compaction_strategy ?? 'artifact_spill_and_digest',
    keep_recent_turns: p.keep_recent_turns ?? 6,
  }));
}

function hydrateSettings(s?: Partial<SystemSettings>): SystemSettings {
  return { ...INITIAL_SETTINGS, ...(s ?? {}) };
}

interface AporiaState {
  // Navigation
  globalRoute: GlobalRoute;
  activeMissionId: string | null;
  missionView: MissionSubView;
  sidebarCollapsed: boolean;

  // Appearance & Overlays
  theme: ThemeMode;
  density: DensityMode;
  liveSimActive: boolean;
  commandPaletteOpen: boolean;
  mainAgentOpen: boolean;
  newMissionWizardOpen: boolean;

  // Domain State
  health: SystemHealth;
  missions: Mission[];
  sessions: AgentSession[];
  traffic: TrafficExchange[];
  approvals: ApprovalRequest[];
  auditChain: AuditChainEntry[];
  knowledge: KnowledgeEntry[];
  blueTeamRules: BlueTeamRegressionRule[];
  mainAgentMessages: MainAgentMessage[];
  loadedReplay: ParsedReplayBundle | null;
  importedBenchmarkResult: ContractBenchmarkResult | null;
  importedBenchmarkSummary: BenchmarkGoldenSummary | null;
  importedRunLabel: string | null;
  importedBenchmarkTraces: Record<string, string>;

  // Customizable Platform State (persisted to localStorage)
  llmProfiles: LLMProfile[];
  roleRoutes: RoleRouteConfig[];
  mcpServers: MCPServerConfig[];
  builtinTools: BuiltinToolPolicy[];
  globalInterceptRules: GlobalInterceptRule[];
  settings: SystemSettings;

  // Navigation Actions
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

  // Mission Control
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

  // Mission RoE & Identity Customization
  addMissionScopeRule: (missionId: string, rule: Omit<ScopeRule, 'id'>) => void;
  deleteMissionScopeRule: (missionId: string, ruleId: string) => void;
  upsertMissionHeader: (missionId: string, key: string, value: string) => void;
  deleteMissionHeader: (missionId: string, key: string) => void;
  addMissionIdentity: (
    missionId: string,
    draft: { role: MissionIdentity['role']; label: string; expiresAt: string },
  ) => void;

  // LLM Profile & Role Routing Customization
  addLLMProfile: (
    draft: Omit<LLMProfile, 'id' | 'api_key_masked' | 'has_api_key' | 'health' | 'is_default'> & {
      raw_api_key: string;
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

  // MCP, Tools, Guardrails & Settings Customization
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

  // Knowledge Customization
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

  // Live Session & Steering
  sendSessionSteer: (sessionId: string, text: string) => void;
  compactSessionContext: (sessionId: string) => void;
  markSessionRead: (sessionId: string) => void;
  emitSimulatedTick: () => void;

  // Findings & Approvals
  markFindingHumanVerified: (missionId: string, findingId: string, verdict: 'passed' | 'refuted') => void;
  decideApproval: (approvalId: string, decision: 'approved' | 'denied', note?: string) => void;
  tickApprovalTimers: () => void;

  // MainAgent, Benchmarks & Replay
  sendHumanGuidance: (text: string) => void;
  setLoadedReplay: (bundle: ParsedReplayBundle | null) => void;
  setImportedBenchmarkResult: (res: ContractBenchmarkResult | null) => void;
  setImportedBenchmarkSummary: (sum: BenchmarkGoldenSummary | null) => void;
  setImportedBenchmarkRun: (payload: {
    label: string | null;
    summary: BenchmarkGoldenSummary | null;
    traces?: Record<string, string>;
  }) => void;
  importContractFinding: (finding: ContractEvidenceFinding, sourceName?: string) => string | null;
}

const SIM_PROBES = [
  {
    host: 'api.fincore.lab',
    path: '/v2/orgs/org_beta/members?limit=10',
    method: 'GET' as const,
    status: 403,
    latency: 84,
    bytes: 294,
    thought: '检查 /v2/orgs/{id}/members 是否同样存在 X-Org-Id 与 JWT org_claim 失配问题。',
    output: 'HTTP/1.1 403 Forbidden · {"error":"org_mismatch","enforced_by":"orgs-svc"}',
  },
  {
    host: 'api.fincore.lab',
    path: '/v2/ledger/export?format=csv',
    method: 'GET' as const,
    status: 200,
    latency: 218,
    bytes: 1940,
    thought: '验证账本导出端点是否复用同一有缺陷的 X-Org-Id 分区中间件。',
    output: 'HTTP/1.1 200 OK · text/csv · header X-Ledger-Partition: org_beta (1940 B)',
  },
  {
    host: 'auth.fincore.lab',
    path: '/session/refresh',
    method: 'POST' as const,
    status: 200,
    latency: 112,
    bytes: 512,
    thought: '检查 org_auditor_ro 即将过期的会话令牌刷新边界与单次旋转机制。',
    output: 'HTTP/1.1 200 OK · refresh_token_rotated: true · ttl: 3600s',
  },
];

let simCursor = 0;

function persistSlice(s: AporiaState) {
  savePersisted({
    llmProfiles: s.llmProfiles,
    roleRoutes: s.roleRoutes,
    mcpServers: s.mcpServers,
    builtinTools: s.builtinTools,
    globalInterceptRules: s.globalInterceptRules,
    settings: s.settings,
    knowledge: s.knowledge,
  });
}

export const useAporiaStore = create<AporiaState>((set, get) => ({
  globalRoute: 'dashboard',
  activeMissionId: null,
  missionView: 'sessions',
  sidebarCollapsed: false,

  theme: 'light',
  density: 'compact',
  liveSimActive: false,
  commandPaletteOpen: false,
  mainAgentOpen: false,
  newMissionWizardOpen: false,

  health: INITIAL_SYSTEM_HEALTH,
  missions: INITIAL_MISSIONS,
  sessions: INITIAL_SESSIONS,
  traffic: INITIAL_TRAFFIC,
  approvals: INITIAL_APPROVALS,
  auditChain: INITIAL_AUDIT_CHAIN,
  knowledge: persisted.knowledge ?? INITIAL_KNOWLEDGE,
  blueTeamRules: INITIAL_BLUE_TEAM_RULES,
  mainAgentMessages: INITIAL_MAIN_AGENT_MESSAGES,
  loadedReplay: null,
  importedBenchmarkResult: null,
  importedBenchmarkSummary: null,
  importedRunLabel: null,
  importedBenchmarkTraces: {},

  llmProfiles: hydrateProfiles(persisted.llmProfiles),
  roleRoutes: persisted.roleRoutes ?? INITIAL_ROLE_ROUTES,
  mcpServers: persisted.mcpServers ?? INITIAL_MCP_SERVERS,
  builtinTools: persisted.builtinTools ?? INITIAL_BUILTIN_TOOLS,
  globalInterceptRules: persisted.globalInterceptRules ?? INITIAL_GLOBAL_INTERCEPT_RULES,
  settings: hydrateSettings(persisted.settings),

  setGlobalRoute: (route) => set({ globalRoute: route, activeMissionId: null }),
  enterMission: (missionId, view = 'sessions') => set({ activeMissionId: missionId, missionView: view }),
  exitMission: () => set({ activeMissionId: null, globalRoute: 'missions' }),
  setMissionView: (view) => set({ missionView: view }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  toggleTheme: () =>
    set((s) => {
      const next: ThemeMode = s.theme === 'dark' ? 'light' : 'dark';
      const root = document.documentElement;
      root.classList.add('theme-switching');
      root.classList.toggle('dark', next === 'dark');
      void root.offsetHeight;
      window.requestAnimationFrame(() => root.classList.remove('theme-switching'));
      return { theme: next };
    }),

  toggleDensity: () =>
    set((s) => {
      const next: DensityMode = s.density === 'compact' ? 'comfortable' : 'compact';
      document.documentElement.setAttribute('data-density', next);
      return { density: next };
    }),

  toggleLiveSim: () => set((s) => ({ liveSimActive: !s.liveSimActive })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setMainAgentOpen: (open) => set({ mainAgentOpen: open }),
  setNewMissionWizardOpen: (open) => set({ newMissionWizardOpen: open }),
  setHealth: (health) => set({ health }),

  toggleMissionPause: (missionId) =>
    set((s) => ({
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextStatus = m.status === 'paused' ? 'running' : 'paused';
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          status: nextStatus,
          current_seq: nextSeq,
          updated_at: new Date().toISOString(),
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-ctrl`,
              run_id: m.run_id,
              event_type: nextStatus === 'paused' ? 'controller.mission_paused' : 'controller.mission_resumed',
              epoch: m.epoch,
              payload: { actor: 'operator:local' },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
    })),

  killMission: (missionId) =>
    set((s) => ({
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          status: 'aborted',
          current_seq: nextSeq,
          updated_at: new Date().toISOString(),
          workers: m.workers.map((w) => ({
            ...w,
            status: 'terminated',
            lease_expires_in_sec: 0,
            intent_summary: '已由紧急熔断终止并回收容器进程树',
          })),
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-kill`,
              run_id: m.run_id,
              event_type: 'controller.emergency_kill',
              epoch: m.epoch,
              payload: { actor: 'operator:local', fail_closed: true },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
    })),

  createMission: (draft) => {
    const state = get();
    const chosenProfile =
      state.llmProfiles.find((p) => p.id === draft.modelProfileId) ??
      state.llmProfiles.find((p) => p.is_default) ??
      state.llmProfiles[0];
    const modelLabel = chosenProfile ? `${chosenProfile.protocol}/${chosenProfile.model}` : 'pi/default';

    const id = `msn-${Date.now().toString(36)}`;
    const runId = `run-${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-01`;
    const now = new Date().toISOString();
    const nowTime = new Date().toTimeString().slice(0, 8);
    const newMission: Mission = {
      mission_id: id,
      run_id: runId,
      name: draft.name,
      kind: draft.kind,
      goal: draft.goal,
      status: 'running',
      epoch: 0,
      current_seq: 1,
      created_at: now,
      updated_at: now,
      usage: { input_tokens: 0, cached_input_tokens: 0, uncached_input_tokens: 0, output_tokens: 0 },
      roe: {
        mode: 'STRICT',
        fail_closed: true,
        max_concurrency_per_target: draft.maxConcurrency,
        respect_retry_after_429: state.settings.enforce_retry_after_429,
        max_budget_usd: draft.budgetUsd,
        spent_usd: 0,
        deadline_minutes: draft.deadlineMinutes,
        elapsed_minutes: 0,
        header_profile: { 'User-Agent': 'Aporia-Authorized-Research/0.1' },
        rules: [
          {
            id: 'roe-init-1',
            effect: 'allow',
            kind: draft.kind === 'web_blackbox' ? 'domain' : 'tool',
            pattern: draft.target,
            note: '向导初始化授权边界',
          },
        ],
      },
      assets: [
        {
          asset_id: `ast-${id}`,
          label: draft.target,
          kind: draft.kind === 'binary_analysis' ? 'binary' : draft.kind === 'whitebox_audit' ? 'repo' : 'web_app',
          address: draft.target,
          coverage_pct: 0,
          anchors: [],
          tested_endpoints: 0,
          total_endpoints: 1,
          finding_count: 0,
        },
      ],
      identities: [],
      workers: [],
      facts: [],
      hypotheses: [],
      findings: [],
      tasks: [],
      events: [
        {
          sequence: 1,
          event_id: `ev-init-${id}`,
          run_id: runId,
          event_type: 'run.started',
          epoch: 0,
          payload: { target: draft.target, model: modelLabel, mode: 'STRICT', fail_closed: true },
          created_at: now,
        },
      ],
      turn_usage: [],
    };

    const initSession: AgentSession = {
      session_id: `sess-${id}-main`,
      mission_id: id,
      role: 'main',
      name: 'MainAgent 指挥官',
      subtitle: `模型: ${chosenProfile?.name ?? modelLabel}`,
      status: 'running',
      model: modelLabel,
      target_asset: draft.target,
      usage: { input_tokens: 0, cached_input_tokens: 0, uncached_input_tokens: 0, output_tokens: 0 },
      unread: 0,
      steps: [
        {
          id: `st-init-${id}`,
          seq: 1,
          timestamp: nowTime,
          kind: 'round',
          actor: 'system',
          content: `Epoch 0 · 任务 ${draft.name} 已创建 · Scope: STRICT (${draft.target}) · 模型 ${modelLabel}`,
        },
        {
          id: `st-msg-${id}`,
          seq: 2,
          timestamp: nowTime,
          kind: 'message',
          actor: 'mainagent',
          content: `已锁定授权目标 \`${draft.target}\`（预算上限 **$${draft.budgetUsd}**，最大并发 **${draft.maxConcurrency}**，绑定模型 \`${modelLabel}\`）。您可以在下方直接输入补充线索或测试优先级。`,
        },
      ],
    };

    set((s) => ({
      missions: [newMission, ...s.missions],
      sessions: [initSession, ...s.sessions],
      activeMissionId: id,
      missionView: 'sessions',
      newMissionWizardOpen: false,
    }));
    return id;
  },

  addMissionScopeRule: (missionId, rule) =>
    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === missionId
          ? {
              ...m,
              roe: {
                ...m.roe,
                rules: [...m.roe.rules, { ...rule, id: `roe-${Date.now().toString(36).slice(-4)}` }],
              },
            }
          : m,
      ),
    })),

  deleteMissionScopeRule: (missionId, ruleId) =>
    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === missionId
          ? { ...m, roe: { ...m.roe, rules: m.roe.rules.filter((r) => r.id !== ruleId) } }
          : m,
      ),
    })),

  upsertMissionHeader: (missionId, key, value) =>
    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === missionId
          ? { ...m, roe: { ...m.roe, header_profile: { ...m.roe.header_profile, [key]: value } } }
          : m,
      ),
    })),

  deleteMissionHeader: (missionId, key) =>
    set((s) => ({
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextHeaders = { ...m.roe.header_profile };
        delete nextHeaders[key];
        return { ...m, roe: { ...m.roe, header_profile: nextHeaders } };
      }),
    })),

  addMissionIdentity: (missionId, draft) =>
    set((s) => ({
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const id: MissionIdentity = {
          id: `id-${Date.now().toString(36).slice(-4)}`,
          asset_id: m.assets[0]?.asset_id ?? 'ast-default',
          role: draft.role,
          label: draft.label,
          auth_artifact_id: fakeSha256(`${missionId}|${draft.role}|${draft.label}|${Date.now()}`),
          expires_at: draft.expiresAt || 'Session Bound',
          health: 'healthy',
          last_checked: new Date().toTimeString().slice(0, 8),
        };
        return { ...m, identities: [...m.identities, id] };
      }),
    })),

  addLLMProfile: (draft) =>
    set((s) => {
      const id = `llm-${Date.now().toString(36)}`;
      const hasKey = draft.protocol === 'ollama' || draft.raw_api_key.trim().length > 0;
      const makeDefault = Boolean(draft.set_default) || s.llmProfiles.length === 0;
      const nextProfile: LLMProfile = {
        id,
        name: draft.name,
        protocol: draft.protocol,
        base_url: draft.base_url,
        model: draft.model,
        api_key_masked:
          draft.protocol === 'ollama'
            ? 'local (无需 Key)'
            : maskApiKey(draft.raw_api_key),
        has_api_key: hasKey,
        is_default: makeDefault,
        in_failover_pool: draft.in_failover_pool,
        prefix_cache_enabled: draft.prefix_cache_enabled,
        context_window: draft.context_window,
        auto_compact_enabled: draft.auto_compact_enabled,
        auto_compact_threshold_pct: draft.auto_compact_threshold_pct,
        compaction_strategy: draft.compaction_strategy,
        keep_recent_turns: draft.keep_recent_turns,
        thinking_type: draft.thinking_type,
        reasoning_effort: draft.reasoning_effort,
        max_tokens_field: draft.max_tokens_field,
        max_output_tokens: draft.max_output_tokens,
        timeout_sec: draft.timeout_sec,
        health: hasKey ? 'ok' : 'no_key',
      };
      const llmProfiles = [
        ...s.llmProfiles.map((p) => (makeDefault ? { ...p, is_default: false } : p)),
        nextProfile,
      ];
      const next = { ...s, llmProfiles };
      persistSlice(next);
      return { llmProfiles };
    }),

  updateLLMProfile: (id, patch) =>
    set((s) => {
      const llmProfiles = s.llmProfiles.map((p) => {
        if (p.id !== id) return p;
        const keyUpdated = patch.raw_api_key !== undefined && patch.raw_api_key.trim().length > 0;
        const nextProto = patch.protocol ?? p.protocol;
        const hasKey = nextProto === 'ollama' ? true : keyUpdated ? true : p.has_api_key;
        const masked =
          nextProto === 'ollama'
            ? 'local (无需 Key)'
            : keyUpdated
              ? maskApiKey(patch.raw_api_key!)
              : p.api_key_masked;
        return {
          ...p,
          ...patch,
          api_key_masked: masked,
          has_api_key: hasKey,
          health: hasKey ? (p.health === 'no_key' ? 'ok' : patch.health ?? p.health) : 'no_key',
        };
      });
      const next = { ...s, llmProfiles };
      persistSlice(next);
      return { llmProfiles };
    }),

  deleteLLMProfile: (id) =>
    set((s) => {
      const remaining = s.llmProfiles.filter((p) => p.id !== id);
      if (remaining.length > 0 && !remaining.some((p) => p.is_default)) {
        remaining[0] = { ...remaining[0], is_default: true };
      }
      const fallbackId = remaining[0]?.id ?? '';
      const roleRoutes = s.roleRoutes.map((r) => ({
        ...r,
        primary_profile_id: r.primary_profile_id === id ? fallbackId : r.primary_profile_id,
        fallback_profile_id: r.fallback_profile_id === id ? null : r.fallback_profile_id,
      }));
      const next = { ...s, llmProfiles: remaining, roleRoutes };
      persistSlice(next);
      return { llmProfiles: remaining, roleRoutes };
    }),

  setDefaultLLMProfile: (id) =>
    set((s) => {
      const llmProfiles = s.llmProfiles.map((p) => ({ ...p, is_default: p.id === id }));
      const next = { ...s, llmProfiles };
      persistSlice(next);
      return { llmProfiles };
    }),

  testLLMProfile: (id) =>
    set((s) => {
      const llmProfiles = s.llmProfiles.map((p) => {
        if (p.id !== id) return p;
        if (!p.has_api_key && p.protocol !== 'ollama') {
          return { ...p, health: 'no_key' as const, last_error: '未配置 API Key' };
        }
        return {
          ...p,
          health: 'ok' as const,
          last_latency_ms: 180 + Math.floor(Math.random() * 260),
          last_error: undefined,
        };
      });
      const next = { ...s, llmProfiles };
      persistSlice(next);
      return { llmProfiles };
    }),

  updateRoleRoute: (role, patch) =>
    set((s) => {
      const roleRoutes = s.roleRoutes.map((r) => (r.role === role ? { ...r, ...patch } : r));
      const next = { ...s, roleRoutes };
      persistSlice(next);
      return { roleRoutes };
    }),

  addMCPServer: (draft) =>
    set((s) => {
      const mcpServers: MCPServerConfig[] = [
        ...s.mcpServers,
        {
          ...draft,
          id: `mcp-${Date.now().toString(36)}`,
          status: draft.enabled ? 'connected' : 'idle',
          tool_count: draft.enabled ? 3 : 0,
        },
      ];
      const next = { ...s, mcpServers };
      persistSlice(next);
      return { mcpServers };
    }),

  toggleMCPServer: (id) =>
    set((s) => {
      const mcpServers = s.mcpServers.map((m) =>
        m.id === id
          ? { ...m, enabled: !m.enabled, status: (!m.enabled ? 'connected' : 'idle') as MCPServerConfig['status'] }
          : m,
      );
      const next = { ...s, mcpServers };
      persistSlice(next);
      return { mcpServers };
    }),

  deleteMCPServer: (id) =>
    set((s) => {
      const mcpServers = s.mcpServers.filter((m) => m.id !== id);
      const next = { ...s, mcpServers };
      persistSlice(next);
      return { mcpServers };
    }),

  toggleBuiltinTool: (key) =>
    set((s) => {
      const builtinTools = s.builtinTools.map((t) =>
        t.key === key ? { ...t, enabled: !t.enabled } : t,
      );
      const next = { ...s, builtinTools };
      persistSlice(next);
      return { builtinTools };
    }),

  toggleBuiltinToolApproval: (key) =>
    set((s) => {
      const builtinTools = s.builtinTools.map((t) =>
        t.key === key ? { ...t, require_approval: !t.require_approval } : t,
      );
      const next = { ...s, builtinTools };
      persistSlice(next);
      return { builtinTools };
    }),

  addGlobalInterceptRule: (draft) =>
    set((s) => {
      const globalInterceptRules: GlobalInterceptRule[] = [
        { ...draft, id: `gir-${Date.now().toString(36).slice(-4)}` },
        ...s.globalInterceptRules,
      ];
      const next = { ...s, globalInterceptRules };
      persistSlice(next);
      return { globalInterceptRules };
    }),

  toggleGlobalInterceptRule: (id) =>
    set((s) => {
      const globalInterceptRules = s.globalInterceptRules.map((r) =>
        r.id === id ? { ...r, enabled: !r.enabled } : r,
      );
      const next = { ...s, globalInterceptRules };
      persistSlice(next);
      return { globalInterceptRules };
    }),

  deleteGlobalInterceptRule: (id) =>
    set((s) => {
      const globalInterceptRules = s.globalInterceptRules.filter((r) => r.id !== id);
      const next = { ...s, globalInterceptRules };
      persistSlice(next);
      return { globalInterceptRules };
    }),

  updateSettings: (patch) =>
    set((s) => {
      const settings = { ...s.settings, ...patch };
      const next = { ...s, settings };
      persistSlice(next);
      return { settings };
    }),

  exportConfigBundle: () => {
    const s = get();
    return JSON.stringify(
      {
        schema: 'aporia.config.v1',
        exported_at: new Date().toISOString(),
        llmProfiles: s.llmProfiles,
        roleRoutes: s.roleRoutes,
        mcpServers: s.mcpServers,
        builtinTools: s.builtinTools,
        globalInterceptRules: s.globalInterceptRules,
        settings: s.settings,
        knowledge: s.knowledge,
      },
      null,
      2,
    );
  },

  importConfigBundle: (rawJson) => {
    try {
      const parsed = JSON.parse(rawJson) as Partial<PersistedCustomConfig>;
      set((s) => {
        const next: AporiaState = {
          ...s,
          llmProfiles: Array.isArray(parsed.llmProfiles) ? parsed.llmProfiles : s.llmProfiles,
          roleRoutes: Array.isArray(parsed.roleRoutes) ? parsed.roleRoutes : s.roleRoutes,
          mcpServers: Array.isArray(parsed.mcpServers) ? parsed.mcpServers : s.mcpServers,
          builtinTools: Array.isArray(parsed.builtinTools) ? parsed.builtinTools : s.builtinTools,
          globalInterceptRules: Array.isArray(parsed.globalInterceptRules)
            ? parsed.globalInterceptRules
            : s.globalInterceptRules,
          settings: parsed.settings ? { ...s.settings, ...parsed.settings } : s.settings,
          knowledge: Array.isArray(parsed.knowledge) ? parsed.knowledge : s.knowledge,
        };
        persistSlice(next);
        return {
          llmProfiles: next.llmProfiles,
          roleRoutes: next.roleRoutes,
          mcpServers: next.mcpServers,
          builtinTools: next.builtinTools,
          globalInterceptRules: next.globalInterceptRules,
          settings: next.settings,
          knowledge: next.knowledge,
        };
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  },

  addKnowledgeEntry: (draft) =>
    set((s) => {
      const prefix = draft.tier === 'expert' ? 'exp' : draft.tier === 'intel' ? 'intel' : 'mem';
      const entry: KnowledgeEntry = {
        entry_id: `${prefix}-custom-${Date.now().toString(36).slice(-4)}`,
        tier: draft.tier,
        title: draft.title,
        domain: draft.domain,
        version_hash: `sha256:${fakeSha256(draft.title + Date.now()).slice(0, 10)}`,
        applicability: draft.applicability,
        criteria: draft.criteria,
        negative_criteria: draft.negative_criteria,
        summary: draft.summary,
        license_verified: true,
        recent_hits: [],
      };
      const knowledge = [entry, ...s.knowledge];
      const next = { ...s, knowledge };
      persistSlice(next);
      return { knowledge };
    }),

  deleteKnowledgeEntry: (entryId) =>
    set((s) => {
      const knowledge = s.knowledge.filter((k) => k.entry_id !== entryId);
      const next = { ...s, knowledge };
      persistSlice(next);
      return { knowledge };
    }),

  markSessionRead: (sessionId) =>
    set((s) => ({
      sessions: s.sessions.map((sess) =>
        sess.session_id === sessionId ? { ...sess, unread: 0 } : sess,
      ),
    })),

  compactSessionContext: (sessionId) =>
    set((s) => {
      const target = s.sessions.find((x) => x.session_id === sessionId);
      if (!target) return s;
      const mission = s.missions.find((m) => m.mission_id === target.mission_id);
      const nextSeq = (mission?.current_seq ?? 186) + 1;
      const nowTime = new Date().toTimeString().slice(0, 8);
      const beforeTokens = target.usage.input_tokens;
      const afterTokens = Math.max(12400, Math.round(beforeTokens * 0.36));
      const savedPct = beforeTokens > 0 ? Math.round(((beforeTokens - afterTokens) / beforeTokens) * 100) : 0;
      const digestHash = fakeSha256(`compact|${sessionId}|${nextSeq}`);

      const compactStep: TranscriptStep = {
        id: `st-cmp-${Date.now()}`,
        seq: nextSeq,
        timestamp: nowTime,
        kind: 'round',
        actor: 'system',
        content: `上下文已压缩 (${s.settings.default_compaction_strategy}) · 活跃输入 ${Math.round(beforeTokens / 1000)}k → ${Math.round(afterTokens / 1000)}k (-${savedPct}%) · 归档 sha256:${digestHash.slice(0, 12)}`,
      };

      return {
        sessions: s.sessions.map((sess) =>
          sess.session_id === sessionId
            ? {
                ...sess,
                usage: {
                  ...sess.usage,
                  input_tokens: afterTokens,
                  cached_input_tokens: Math.round(afterTokens * 0.82),
                  uncached_input_tokens: Math.max(0, afterTokens - Math.round(afterTokens * 0.82)),
                },
                steps: [...sess.steps, compactStep],
              }
            : sess,
        ),
        missions: s.missions.map((m) =>
          m.mission_id === target.mission_id
            ? {
                ...m,
                current_seq: nextSeq,
                events: [
                  {
                    sequence: nextSeq,
                    event_id: `ev-${nextSeq}-compact`,
                    run_id: m.run_id,
                    event_type: 'context.compacted',
                    epoch: m.epoch,
                    payload: {
                      session_id: sessionId,
                      strategy: s.settings.default_compaction_strategy,
                      before_tokens: beforeTokens,
                      after_tokens: afterTokens,
                      digest_artifact: digestHash,
                    },
                    created_at: new Date().toISOString(),
                  },
                  ...m.events,
                ],
              }
            : m,
        ),
      };
    }),

  sendSessionSteer: (sessionId, text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const state = get();
    const sess = state.sessions.find((x) => x.session_id === sessionId);
    if (!sess) return;
    const mission = state.missions.find((m) => m.mission_id === sess.mission_id);
    const nextSeq = (mission?.current_seq ?? 186) + 1;
    const nowTime = new Date().toTimeString().slice(0, 8);
    const factId = `fct-op-${nextSeq}`;

    const humanStep: TranscriptStep = {
      id: `st-h-${Date.now()}`,
      seq: nextSeq,
      timestamp: nowTime,
      kind: 'human',
      actor: 'Operator',
      content: trimmed,
    };

    const replyStep: TranscriptStep = {
      id: `st-a-${Date.now() + 1}`,
      seq: nextSeq + 1,
      timestamp: nowTime,
      kind: 'message',
      actor: sess.role === 'main' ? 'mainagent' : sess.name,
      content:
        sess.role === 'worker'
          ? `已接收人工纠偏指令（落账 \`${factId}\`）。当前 Worker 将在下一工具调用前重新校验 Scope 白名单并优先执行您的测试路径。`
          : `已将指令封装为 \`source=human\` Fact（\`${factId}\`）写入单写者 EventLog，已同步至 Planner 下一轮意图调度队列。`,
    };

    set((s) => ({
      sessions: s.sessions.map((item) =>
        item.session_id === sessionId
          ? { ...item, steps: [...item.steps, humanStep, replyStep] }
          : item,
      ),
      missions: s.missions.map((m) =>
        m.mission_id === sess.mission_id
          ? {
              ...m,
              current_seq: nextSeq + 1,
              facts: [
                {
                  id: factId,
                  canonical_key: `human:steer:${nextSeq}`,
                  kind: 'note',
                  title: trimmed.length > 26 ? `${trimmed.slice(0, 26)}…` : trimmed,
                  description: trimmed,
                  data: { session: sess.session_id, source: 'human' },
                  evidence_refs: [],
                  confidence: 1.0,
                  source: 'human',
                  state: 'active',
                  superseded_by: null,
                  seq: nextSeq,
                },
                ...m.facts,
              ],
              events: [
                {
                  sequence: nextSeq,
                  event_id: `ev-${nextSeq}-steer`,
                  run_id: m.run_id,
                  event_type: 'operator.session_steered',
                  epoch: m.epoch,
                  payload: { session_id: sessionId, fact_id: factId, text: trimmed },
                  created_at: new Date().toISOString(),
                },
                ...m.events,
              ],
            }
          : m,
      ),
    }));
  },

  emitSimulatedTick: () => {
    const state = get();
    if (!state.liveSimActive) return;
    const probe = SIM_PROBES[simCursor % SIM_PROBES.length];
    simCursor += 1;

    const targetMission = state.missions[0];
    if (!targetMission || targetMission.status !== 'running') return;
    const nextSeq = targetMission.current_seq + 1;
    const nowTime = new Date().toTimeString().slice(0, 8);
    const hash = fakeSha256(`${probe.path}|${nextSeq}`);

    const newFlow: TrafficExchange = {
      flow_id: `flw-${1060 + simCursor}`,
      mission_id: targetMission.mission_id,
      mission_name: targetMission.name,
      seq: nextSeq,
      timestamp: nowTime,
      worker_id: 'wk-fincore-02',
      identity_role: 'user_a',
      method: probe.method,
      host: probe.host,
      path: probe.path,
      status_code: probe.status,
      resp_bytes: probe.bytes,
      latency_ms: probe.latency,
      content_type: 'application/json',
      artifact_hash: hash,
      redaction_state: 'redacted',
      request_raw: `${probe.method} ${probe.path} HTTP/1.1\nHost: ${probe.host}\nAuthorization: Bearer [REDACTED:jwt_user_a]\nX-Aporia-Engagement: FINCORE-LAB-01`,
      response_raw: `${probe.output}\nX-Aporia-Seq: ${nextSeq}`,
    };

    const newStep: TranscriptStep = {
      id: `st-sim-${Date.now()}`,
      seq: nextSeq,
      timestamp: nowTime,
      kind: 'tool_call',
      actor: 'wk-fincore-02',
      title: probe.thought,
      content: probe.thought,
      tool_name: 'http_request',
      tool_status: probe.status >= 400 ? 'error' : 'ok',
      duration_ms: probe.latency,
      tool_command: `${probe.method} https://${probe.host}${probe.path}`,
      tool_output: probe.output,
      artifact_ref: {
        artifact_hash: hash,
        byte_size: probe.bytes,
        preview: probe.output,
        media_type: 'application/http',
        redaction_state: 'redacted',
      },
    };

    set((s) => ({
      traffic: [newFlow, ...s.traffic].slice(0, 60),
      sessions: s.sessions.map((sess) =>
        sess.session_id === 'sess-fincore-wk2'
          ? {
              ...sess,
              unread: sess.unread + 1,
              steps: [...sess.steps, newStep],
              usage: {
                input_tokens: sess.usage.input_tokens + 4200,
                cached_input_tokens: sess.usage.cached_input_tokens + 3600,
                uncached_input_tokens: sess.usage.uncached_input_tokens + 600,
                output_tokens: sess.usage.output_tokens + 310,
              },
            }
          : sess,
      ),
      missions: s.missions.map((m) =>
        m.mission_id === targetMission.mission_id
          ? {
              ...m,
              current_seq: nextSeq,
              usage: {
                input_tokens: m.usage.input_tokens + 4200,
                cached_input_tokens: m.usage.cached_input_tokens + 3600,
                uncached_input_tokens: m.usage.uncached_input_tokens + 600,
                output_tokens: m.usage.output_tokens + 310,
              },
              events: [
                {
                  sequence: nextSeq,
                  event_id: `ev-${nextSeq}-http`,
                  run_id: m.run_id,
                  event_type: 'worker.tool_result',
                  epoch: m.epoch,
                  payload: {
                    worker_id: 'wk-fincore-02',
                    method: probe.method,
                    url: `https://${probe.host}${probe.path}`,
                    status: probe.status,
                  },
                  artifact_refs: [newStep.artifact_ref!],
                  created_at: new Date().toISOString(),
                },
                ...m.events,
              ],
            }
          : m,
      ),
    }));
  },

  markFindingHumanVerified: (missionId, findingId, verdict) =>
    set((s) => ({
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          current_seq: nextSeq,
          findings: m.findings.map((f) => {
            if (f.finding_id !== findingId) return f;
            if (verdict === 'passed') {
              return {
                ...f,
                verification_level: 3,
                retest_status: 'passed',
                state: 'verified',
                updated_at: new Date().toISOString(),
              };
            }
            return {
              ...f,
              retest_status: 'failed',
              refuter_status: 'refuted',
              state: 'refuted',
              updated_at: new Date().toISOString(),
            };
          }),
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-human-verify`,
              run_id: m.run_id,
              event_type: 'verifier.human_adjudication',
              epoch: m.epoch,
              payload: { finding_id: findingId, verdict },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
    })),

  decideApproval: (approvalId, decision, note) =>
    set((s) => {
      const target = s.approvals.find((a) => a.approval_id === approvalId);
      if (!target || target.status !== 'pending') return s;
      const now = new Date().toISOString();
      const prevHash =
        s.auditChain[0]?.entry_hash ??
        '0000000000000000000000000000000000000000000000000000000000000000';
      const entryHash = fakeSha256(`${prevHash}|${approvalId}|${decision}|${now}`);
      const auditEntry: AuditChainEntry = {
        index: s.auditChain.length + 1,
        timestamp: now,
        approval_id: approvalId,
        mission_id: target.mission_id,
        action: decision,
        actor: 'operator:local',
        prev_hash: prevHash,
        entry_hash: entryHash,
      };
      return {
        approvals: s.approvals.map((a) =>
          a.approval_id === approvalId
            ? { ...a, status: decision, decision_note: note, audit_hash: entryHash }
            : a,
        ),
        auditChain: [auditEntry, ...s.auditChain],
        missions: s.missions.map((m) => {
          if (m.mission_id !== target.mission_id) return m;
          const nextSeq = m.current_seq + 1;
          return {
            ...m,
            current_seq: nextSeq,
            events: [
              {
                sequence: nextSeq,
                event_id: `ev-${nextSeq}-apr`,
                run_id: m.run_id,
                event_type: decision === 'approved' ? 'guard.approval_granted' : 'guard.approval_denied',
                epoch: m.epoch,
                payload: {
                  approval_id: approvalId,
                  tool_name: target.tool_name,
                  audit_hash: entryHash,
                  note: note ?? (decision === 'denied' ? 'marked_dead_end' : 'operator_approved'),
                },
                created_at: now,
              },
              ...m.events,
            ],
          };
        }),
      };
    }),

  tickApprovalTimers: () =>
    set((s) => {
      let changed = false;
      const newAudit: AuditChainEntry[] = [];
      let prevHash =
        s.auditChain[0]?.entry_hash ??
        '0000000000000000000000000000000000000000000000000000000000000000';

      const nextApprovals = s.approvals.map((a) => {
        if (a.status !== 'pending') return a;
        changed = true;
        if (a.remaining_seconds <= 1) {
          const now = new Date().toISOString();
          const hash = fakeSha256(`${prevHash}|${a.approval_id}|timed_out|${now}`);
          newAudit.unshift({
            index: s.auditChain.length + newAudit.length + 1,
            timestamp: now,
            approval_id: a.approval_id,
            mission_id: a.mission_id,
            action: 'timed_out_fail_closed',
            actor: 'guard:fail_closed_timer',
            prev_hash: prevHash,
            entry_hash: hash,
          });
          prevHash = hash;
          return {
            ...a,
            remaining_seconds: 0,
            status: 'timed_out' as const,
            decision_note: 'Fail-Closed 超时自动拒绝',
            audit_hash: hash,
          };
        }
        return { ...a, remaining_seconds: a.remaining_seconds - 1 };
      });

      if (!changed) return s;
      return {
        approvals: nextApprovals,
        auditChain: newAudit.length > 0 ? [...newAudit, ...s.auditChain] : s.auditChain,
      };
    }),

  sendHumanGuidance: (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const state = get();
    const activeId = state.activeMissionId ?? state.missions[0]?.mission_id ?? null;
    const nowTime = new Date().toTimeString().slice(0, 8);
    const factId = `fct-human-${Date.now().toString(36).slice(-4)}`;
    const humanMsg: MainAgentMessage = {
      id: `msg-${Date.now()}-h`,
      sender: 'human',
      text: trimmed,
      timestamp: nowTime,
      injected_fact_id: factId,
    };

    const replyText =
      trimmed.includes('parked') || trimmed.includes('挂起')
        ? '已检索推理账本：hyp-004（PDF 导出 SSRF）被 parked 的原因是其依赖事实 fct-006 已被 Artifact 收据标废（superseded），且尚无工具层 OOB 回执。如需恢复探索，请先在 RoE 中确认回调域名。'
        : `已将您的指令封装为带 source=human 溯源的 Fact（${factId}）提交至单写者 EventLog，并在下一 Planner epoch 纳入上下文增量。任何工具执行仍将严格经过 Go Scope Fail-Closed 门禁。`;

    const agentMsg: MainAgentMessage = {
      id: `msg-${Date.now()}-a`,
      sender: 'main_agent',
      text: replyText,
      timestamp: nowTime,
      injected_fact_id: factId,
    };

    set((s) => ({
      mainAgentMessages: [...s.mainAgentMessages, humanMsg, agentMsg],
      missions: s.missions.map((m) => {
        if (m.mission_id !== activeId) return m;
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          current_seq: nextSeq,
          facts: [
            {
              id: factId,
              canonical_key: `human:guidance:${nextSeq}`,
              kind: 'note',
              title: trimmed.length > 26 ? `${trimmed.slice(0, 26)}…` : trimmed,
              description: trimmed,
              data: { source: 'human_operator', seq: nextSeq },
              evidence_refs: [],
              confidence: 1.0,
              source: 'human',
              state: 'active',
              superseded_by: null,
              seq: nextSeq,
            },
            ...m.facts,
          ],
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-human`,
              run_id: m.run_id,
              event_type: 'operator.fact_injected',
              epoch: m.epoch,
              payload: { fact_id: factId, summary: trimmed },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
    }));
  },

  setLoadedReplay: (bundle) =>
    set((s) => ({
      loadedReplay: bundle,
      health: bundle
        ? { ...s.health, mode: 'replay' }
        : { ...s.health, mode: s.health.go_control_plane === 'online' ? 'live' : 'fixture' },
    })),

  setImportedBenchmarkResult: (res) => set({ importedBenchmarkResult: res }),

  setImportedBenchmarkSummary: (sum) => set({ importedBenchmarkSummary: sum }),

  setImportedBenchmarkRun: ({ label, summary, traces }) =>
    set({
      importedRunLabel: label,
      importedBenchmarkSummary: summary,
      importedBenchmarkTraces: traces ?? {},
    }),

  importContractFinding: (contract, sourceName = 'evidence.schema.json') => {
    const state = get();
    const targetMission =
      state.missions.find((m) => m.mission_id === state.activeMissionId) ?? state.missions[0];
    if (!targetMission) return null;

    const now = new Date().toISOString();
    const receipts = contract.evidence_refs.map((ref, idx) => {
      const hash =
        ref.artifact_ids[0] ??
        '0000000000000000000000000000000000000000000000000000000000000000';
      return {
        receipt_id: `rcpt-imp-${contract.finding_id}-${idx + 1}`,
        kind: ref.kind,
        artifact_ref: {
          artifact_hash: hash,
          byte_size: Math.max(0, (ref.offset?.end ?? 48) - (ref.offset?.start ?? 0)),
          preview: ref.note,
          media_type: ref.kind === 'synthetic_fixture' ? 'text/plain' : 'application/octet-stream',
          redaction_state: 'redacted' as const,
        },
        title: `${ref.kind} · imported from ${sourceName}`,
        quote_offset: {
          start: ref.offset?.start ?? 0,
          end: ref.offset?.end ?? 0,
          quote: ref.note,
        },
        sha256_verified: ref.artifact_ids.length > 0,
        captured_at: now,
      };
    });

    const uniqueId = targetMission.findings.some((f) => f.finding_id === contract.finding_id)
      ? `${contract.finding_id}-imp-${Date.now().toString(36).slice(-3)}`
      : contract.finding_id;

    const mapped: EvidenceFinding = {
      finding_id: uniqueId,
      mission_id: targetMission.mission_id,
      asset_id: contract.asset_id,
      hypothesis_id: contract.hypothesis_id,
      title: `${contract.vuln_class} (${contract.finding_id})`,
      summary: `通过 evidence.schema.json 契约校验导入（来源：${sourceName}）。${contract.evidence_refs[0]?.note ?? ''}`,
      cwe: contract.vuln_class,
      severity: contract.severity,
      provenance:
        contract.evidence_refs.some((r) => r.artifact_ids.length > 0) ? 'tool_verified' : 'model',
      verification_level: contract.verification_level,
      retest_status: contract.retest_status,
      refuter_status: contract.refuter_status,
      state: contract.state,
      receipts,
      reproduction_spec: {
        mode: contract.reproduction_spec.mode,
        command: contract.reproduction_spec.command ?? '',
        preconditions: contract.reproduction_spec.preconditions,
        cleanup: contract.reproduction_spec.cleanup ?? null,
        success_criteria: contract.reproduction_spec.success_criteria.join('；'),
        timeout_ms: contract.reproduction_spec.timeout_ms,
      },
      refuter_checks: [],
      seq: targetMission.current_seq + 1,
      updated_at: contract.verified_at ?? now,
    };

    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === targetMission.mission_id
          ? {
              ...m,
              current_seq: m.current_seq + 1,
              findings: [mapped, ...m.findings],
              events: [
                {
                  sequence: m.current_seq + 1,
                  event_id: `ev-${m.current_seq + 1}-imp`,
                  run_id: m.run_id,
                  event_type: 'evidence.contract_imported',
                  epoch: m.epoch,
                  payload: { finding_id: uniqueId, source: sourceName, state: mapped.state },
                  created_at: now,
                },
                ...m.events,
              ],
            }
          : m,
      ),
    }));

    return targetMission.mission_id;
  },
}));
