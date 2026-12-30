import type { StateCreator } from 'zustand';
import { INITIAL_BENCHMARK_RUNS } from '../../data/benchmarkFixtures';
import {
  INITIAL_BUILTIN_TOOLS,
  INITIAL_GLOBAL_INTERCEPT_RULES,
  INITIAL_ROLE_ROUTES,
} from '../../data/customConfig';
import { INITIAL_BLUE_TEAM_RULES, INITIAL_KNOWLEDGE } from '../../data/fixtures';
import type {
  GlobalInterceptRule,
  KnowledgeEntry,
  LLMProfile,
  MCPServerConfig,
} from '../../types/aporia';
import {
  fakeSha256,
  hydrateMCPServers,
  hydrateProfiles,
  hydrateSettings,
  initialPersisted,
  maskApiKey,
  persistCustomConfig,
  sanitizeLLMProfile,
  type PersistedCustomConfig,
} from '../storage';
import type { AporiaState, ConfigSlice } from '../types';

function persistFromState(s: AporiaState) {
  persistCustomConfig(
    {
      llmProfiles: s.llmProfiles,
      roleRoutes: s.roleRoutes,
      mcpServers: s.mcpServers,
      builtinTools: s.builtinTools,
      globalInterceptRules: s.globalInterceptRules,
      settings: s.settings,
      knowledge: s.knowledge,
    },
    s.health.mode === 'live',
  );
}

export const createConfigSlice: StateCreator<AporiaState, [], [], ConfigSlice> = (set, get) => ({
  knowledge: initialPersisted.knowledge ?? INITIAL_KNOWLEDGE,
  blueTeamRules: INITIAL_BLUE_TEAM_RULES,
  loadedReplay: null,
  importedBenchmarkResult: null,
  importedBenchmarkSummary: null,
  importedRunLabel: null,
  importedBenchmarkTraces: {},
  importedTraceAudits: {},
  benchmarkRuns: INITIAL_BENCHMARK_RUNS,

  llmProfiles: hydrateProfiles(initialPersisted.llmProfiles, false),
  roleRoutes: initialPersisted.roleRoutes ?? INITIAL_ROLE_ROUTES,
  mcpServers: hydrateMCPServers(initialPersisted.mcpServers, false),
  builtinTools: initialPersisted.builtinTools ?? INITIAL_BUILTIN_TOOLS,
  globalInterceptRules:
    initialPersisted.globalInterceptRules ?? INITIAL_GLOBAL_INTERCEPT_RULES,
  settings: hydrateSettings(initialPersisted.settings),

  addLLMProfile: (draft) =>
    set((s) => {
      const id = `llm-${Date.now().toString(36)}`;
      const hasKey = draft.protocol === 'ollama' || Boolean(draft.raw_api_key?.trim());
      const makeDefault = Boolean(draft.set_default) || s.llmProfiles.length === 0;
      const nextProfile: LLMProfile = {
        id,
        name: draft.name,
        protocol: draft.protocol,
        base_url: draft.base_url,
        model: draft.model,
        api_key_masked:
          draft.protocol === 'ollama' ? 'local (无需 Key)' : maskApiKey(draft.raw_api_key),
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
        health: !hasKey ? 'no_key' : 'unverified',
      };
      const llmProfiles = [
        ...s.llmProfiles.map((p) => (makeDefault ? { ...p, is_default: false } : p)),
        sanitizeLLMProfile(nextProfile as LLMProfile & Record<string, unknown>, s.health.mode === 'live'),
      ];
      persistFromState({ ...s, llmProfiles });
      return { llmProfiles };
    }),

  updateLLMProfile: (id, patch) =>
    set((s) => {
      const { raw_api_key: rawApiKey, ...safePatch } = patch;
      const isLive = s.health.mode === 'live';
      const llmProfiles = s.llmProfiles.map((p) => {
        if (p.id !== id) return p;
        const keyUpdated = rawApiKey !== undefined && rawApiKey.trim().length > 0;
        const nextProto = safePatch.protocol ?? p.protocol;
        const hasKey = nextProto === 'ollama' ? true : keyUpdated ? true : p.has_api_key;
        const masked =
          nextProto === 'ollama'
            ? 'local (无需 Key)'
            : keyUpdated
              ? maskApiKey(rawApiKey!)
              : p.api_key_masked;
        const nextHealth: LLMProfile['health'] = !hasKey
          ? 'no_key'
          : !isLive
            ? 'unverified'
            : p.health === 'no_key'
              ? 'unverified'
              : safePatch.health ?? p.health;
        return sanitizeLLMProfile(
          {
            ...p,
            ...safePatch,
            api_key_masked: masked,
            has_api_key: hasKey,
            health: nextHealth,
            last_latency_ms: isLive ? safePatch.last_latency_ms ?? p.last_latency_ms : undefined,
          } as LLMProfile & Record<string, unknown>,
          isLive,
        );
      });
      persistFromState({ ...s, llmProfiles });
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
      persistFromState({ ...s, llmProfiles: remaining, roleRoutes });
      return { llmProfiles: remaining, roleRoutes };
    }),

  setDefaultLLMProfile: (id) =>
    set((s) => {
      const llmProfiles = s.llmProfiles.map((p) => ({ ...p, is_default: p.id === id }));
      persistFromState({ ...s, llmProfiles });
      return { llmProfiles };
    }),

  testLLMProfile: (id) =>
    set((s) => {
      const isLive = s.health.mode === 'live';
      const llmProfiles = s.llmProfiles.map((p) => {
        if (p.id !== id) return p;
        if (!p.has_api_key && p.protocol !== 'ollama') {
          return {
            ...p,
            health: 'no_key' as const,
            last_latency_ms: undefined,
            last_error: '未配置 API Key',
          };
        }
        return {
          ...p,
          health: 'unverified' as const,
          last_latency_ms: undefined,
          last_error: isLive
            ? '请通过 POST /api/v1/providers/{id}/test 执行真实后端连通性测试'
            : 'Fixture 离线模式禁止模拟连通：需连接 Live 控制面执行真实测速',
        };
      });
      persistFromState({ ...s, llmProfiles });
      return { llmProfiles };
    }),

  updateRoleRoute: (role, patch) =>
    set((s) => {
      const roleRoutes = s.roleRoutes.map((r) => (r.role === role ? { ...r, ...patch } : r));
      persistFromState({ ...s, roleRoutes });
      return { roleRoutes };
    }),

  addMCPServer: (draft) =>
    set((s) => {
      const isLive = s.health.mode === 'live';
      const mcpServers: MCPServerConfig[] = [
        ...s.mcpServers,
        {
          ...draft,
          id: `mcp-${Date.now().toString(36)}`,
          status: !draft.enabled ? 'idle' : isLive ? 'idle' : 'offline_unverified',
          tool_count: 0,
        },
      ];
      persistFromState({ ...s, mcpServers });
      return { mcpServers };
    }),

  toggleMCPServer: (id) =>
    set((s) => {
      const isLive = s.health.mode === 'live';
      const mcpServers = s.mcpServers.map((m) => {
        if (m.id !== id) return m;
        const nextEnabled = !m.enabled;
        return {
          ...m,
          enabled: nextEnabled,
          status: (!nextEnabled
            ? 'idle'
            : isLive
              ? 'idle'
              : 'offline_unverified') as MCPServerConfig['status'],
          tool_count: nextEnabled && isLive ? m.tool_count : 0,
        };
      });
      persistFromState({ ...s, mcpServers });
      return { mcpServers };
    }),

  deleteMCPServer: (id) =>
    set((s) => {
      const mcpServers = s.mcpServers.filter((m) => m.id !== id);
      persistFromState({ ...s, mcpServers });
      return { mcpServers };
    }),

  toggleBuiltinTool: (key) =>
    set((s) => {
      const builtinTools = s.builtinTools.map((t) =>
        t.key === key ? { ...t, enabled: !t.enabled } : t,
      );
      persistFromState({ ...s, builtinTools });
      return { builtinTools };
    }),

  toggleBuiltinToolApproval: (key) =>
    set((s) => {
      const builtinTools = s.builtinTools.map((t) =>
        t.key === key ? { ...t, require_approval: !t.require_approval } : t,
      );
      persistFromState({ ...s, builtinTools });
      return { builtinTools };
    }),

  addGlobalInterceptRule: (draft) =>
    set((s) => {
      const globalInterceptRules: GlobalInterceptRule[] = [
        { ...draft, id: `gir-${Date.now().toString(36).slice(-4)}` },
        ...s.globalInterceptRules,
      ];
      persistFromState({ ...s, globalInterceptRules });
      return { globalInterceptRules };
    }),

  toggleGlobalInterceptRule: (id) =>
    set((s) => {
      const globalInterceptRules = s.globalInterceptRules.map((r) =>
        r.id === id ? { ...r, enabled: !r.enabled } : r,
      );
      persistFromState({ ...s, globalInterceptRules });
      return { globalInterceptRules };
    }),

  deleteGlobalInterceptRule: (id) =>
    set((s) => {
      const globalInterceptRules = s.globalInterceptRules.filter((r) => r.id !== id);
      persistFromState({ ...s, globalInterceptRules });
      return { globalInterceptRules };
    }),

  updateSettings: (patch) =>
    set((s) => {
      const settings = { ...s.settings, ...patch };
      persistFromState({ ...s, settings });
      return { settings };
    }),

  exportConfigBundle: () => {
    const s = get();
    const isLive = s.health.mode === 'live';
    return JSON.stringify(
      {
        schema: 'aporia.config.v1',
        exported_at: new Date().toISOString(),
        llmProfiles: s.llmProfiles.map((p) =>
          sanitizeLLMProfile(p as LLMProfile & Record<string, unknown>, isLive),
        ),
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
        const isLive = s.health.mode === 'live';
        const next: AporiaState = {
          ...s,
          llmProfiles: Array.isArray(parsed.llmProfiles)
            ? hydrateProfiles(parsed.llmProfiles, isLive)
            : s.llmProfiles,
          roleRoutes: Array.isArray(parsed.roleRoutes) ? parsed.roleRoutes : s.roleRoutes,
          mcpServers: Array.isArray(parsed.mcpServers)
            ? hydrateMCPServers(parsed.mcpServers, isLive)
            : s.mcpServers,
          builtinTools: Array.isArray(parsed.builtinTools) ? parsed.builtinTools : s.builtinTools,
          globalInterceptRules: Array.isArray(parsed.globalInterceptRules)
            ? parsed.globalInterceptRules
            : s.globalInterceptRules,
          settings: parsed.settings ? { ...s.settings, ...parsed.settings } : s.settings,
          knowledge: Array.isArray(parsed.knowledge) ? parsed.knowledge : s.knowledge,
        };
        persistFromState(next);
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
      if (s.health.mode === 'replay') return s;
      const prefix = draft.tier === 'expert' ? 'exp' : draft.tier === 'intel' ? 'intel' : 'mem';
      const entry: KnowledgeEntry = {
        entry_id: `${prefix}-custom-${Date.now().toString(36).slice(-4)}`,
        tier: draft.tier,
        title: draft.title,
        domain: draft.domain,
        version_hash:
          s.health.mode === 'live'
            ? 'pending-server-hash'
            : `sha256:${fakeSha256(draft.title + Date.now()).slice(0, 10)}`,
        applicability: draft.applicability,
        criteria: draft.criteria,
        negative_criteria: draft.negative_criteria,
        summary: draft.summary,
        license_verified: true,
        recent_hits: [],
      };
      const knowledge = [entry, ...s.knowledge];
      persistFromState({ ...s, knowledge });
      return { knowledge };
    }),

  deleteKnowledgeEntry: (entryId) =>
    set((s) => {
      const knowledge = s.knowledge.filter((k) => k.entry_id !== entryId);
      persistFromState({ ...s, knowledge });
      return { knowledge };
    }),

  setLoadedReplay: (bundle) =>
    set((s) => ({
      loadedReplay: bundle,
      health: bundle
        ? s.health.mode === 'live'
          ? s.health
          : { ...s.health, mode: 'replay' }
        : s.health.data_source === 'benchmark_archive'
          ? { ...s.health, mode: 'replay' }
          : s.health.data_source === 'control_plane' && s.health.go_control_plane === 'online'
            ? { ...s.health, mode: 'live' }
            : { ...s.health, mode: 'fixture' },
    })),

  setImportedBenchmarkResult: (res) => set({ importedBenchmarkResult: res }),

  setImportedBenchmarkSummary: (sum) => set({ importedBenchmarkSummary: sum }),

  setImportedBenchmarkRun: ({ label, summary, traces, file_audits }) =>
    set({
      importedRunLabel: label,
      importedBenchmarkSummary: summary,
      importedBenchmarkTraces: traces ?? {},
      importedTraceAudits: file_audits ?? {},
    }),

  addBenchmarkRun: (run) =>
    set((s) => ({
      benchmarkRuns: [run, ...s.benchmarkRuns.filter((r) => r.id !== run.id)],
    })),
});
