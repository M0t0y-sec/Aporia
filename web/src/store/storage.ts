import { publicProviderProfile, publicProviderProfiles, readPublicConfig } from './providerPrivacy';
export { maskApiKey } from './providerPrivacy';
import {
  INITIAL_LLM_PROFILES,
  INITIAL_MCP_SERVERS,
  INITIAL_SETTINGS,
} from '../data/customConfig';
import type {
  BuiltinToolPolicy,
  GlobalInterceptRule,
  KnowledgeEntry,
  LLMProfile,
  MCPServerConfig,
  RoleRouteConfig,
  SystemSettings,
} from '../types/aporia';

export const STORAGE_KEY = 'aporia.custom.config.v1';

export interface PersistedCustomConfig {
  llmProfiles: LLMProfile[];
  roleRoutes: RoleRouteConfig[];
  mcpServers: MCPServerConfig[];
  builtinTools: BuiltinToolPolicy[];
  globalInterceptRules: GlobalInterceptRule[];
  settings: SystemSettings;
  knowledge: KnowledgeEntry[];
}

export function loadPersisted(): Partial<PersistedCustomConfig> {
  try {
    const store =
      typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : typeof globalThis.localStorage !== 'undefined'
          ? globalThis.localStorage
          : null;
    if (!store) return {};
    return readPublicConfig(store, STORAGE_KEY) as Partial<PersistedCustomConfig>;
  } catch {
    return {};
  }
}

export function savePersisted(cfg: PersistedCustomConfig) {
  try {
    const store =
      typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : typeof globalThis.localStorage !== 'undefined'
          ? globalThis.localStorage
          : null;
    if (!store) return;
    store.setItem(STORAGE_KEY, JSON.stringify({ ...cfg, llmProfiles: publicProviderProfiles(cfg.llmProfiles) }));
  } catch {
    // ignore quota errors
  }
}

export function fakeSha256(seed: string): string {
  let h1 = 0xdeadbeef ^ seed.length;
  let h2 = 0x41c6ce57 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part =
    (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  return (part + part + part + part).slice(0, 64);
}

export function sanitizeLLMProfile(
  raw: LLMProfile & Record<string, unknown>,
  isLive = false,
): LLMProfile {
  const rest = publicProviderProfile(raw);
  const hasKey = rest.protocol === 'ollama' ? true : Boolean(rest.has_api_key);
  const nextHealth: LLMProfile['health'] = !hasKey
    ? 'no_key'
    : !isLive && rest.health === 'ok'
      ? 'unverified'
      : rest.health ?? 'unverified';
  return {
    id: rest.id,
    name: rest.name,
    protocol: rest.protocol,
    base_url: rest.base_url,
    model: rest.model,
    api_key_masked: rest.api_key_masked ?? '',
    has_api_key: hasKey,
    is_default: Boolean(rest.is_default),
    in_failover_pool: Boolean(rest.in_failover_pool),
    prefix_cache_enabled: Boolean(rest.prefix_cache_enabled),
    context_window: rest.context_window ?? 128000,
    auto_compact_enabled: rest.auto_compact_enabled ?? true,
    auto_compact_threshold_pct: rest.auto_compact_threshold_pct ?? 75,
    compaction_strategy: rest.compaction_strategy ?? 'artifact_spill_and_digest',
    keep_recent_turns: rest.keep_recent_turns ?? 6,
    thinking_type: rest.thinking_type ?? '',
    reasoning_effort: rest.reasoning_effort ?? '',
    max_tokens_field: rest.max_tokens_field ?? '',
    max_output_tokens: rest.max_output_tokens ?? 8192,
    timeout_sec: rest.timeout_sec ?? 120,
    health: nextHealth,
    ...(isLive && rest.last_latency_ms !== undefined
      ? { last_latency_ms: rest.last_latency_ms }
      : {}),
  };
}

export function hydrateProfiles(list?: LLMProfile[], isLive = false): LLMProfile[] {
  const src = list ?? INITIAL_LLM_PROFILES;
  return src.map((p) => sanitizeLLMProfile(p as LLMProfile & Record<string, unknown>, isLive));
}

export function hydrateMCPServers(list?: MCPServerConfig[], isLive = false): MCPServerConfig[] {
  const src = list ?? INITIAL_MCP_SERVERS;
  return src.map((m) => {
    if (isLive) return m;
    if (m.enabled) {
      return {
        ...m,
        status: m.status === 'error' ? 'error' : 'offline_unverified',
        tool_count: 0,
      };
    }
    return { ...m, status: 'idle', tool_count: 0 };
  });
}

export function hydrateSettings(s?: Partial<SystemSettings>): SystemSettings {
  return { ...INITIAL_SETTINGS, ...(s ?? {}) };
}

export const initialPersisted = typeof window !== 'undefined' ? loadPersisted() : {};

export function persistCustomConfig(
  cfg: PersistedCustomConfig,
  isLive: boolean,
) {
  savePersisted({
    ...cfg,
    llmProfiles: cfg.llmProfiles.map((p) =>
      sanitizeLLMProfile(p as LLMProfile & Record<string, unknown>, isLive),
    ),
  });
}
