import type { LLMProfile } from '../types/aporia';

const configuredMask = '••••••';

export function maskApiKey(value?: string): string {
  return typeof value === 'string' && value.trim() ? configuredMask : '';
}

type DirectFields = Omit<LLMProfile, 'api_key_masked' | 'last_error' | 'base_url'>;
const publicFields = {
  id: 'string', name: 'string', protocol: 'string', model: 'string',
  has_api_key: 'boolean', is_default: 'boolean', in_failover_pool: 'boolean',
  prefix_cache_enabled: 'boolean', context_window: 'number', auto_compact_enabled: 'boolean',
  auto_compact_threshold_pct: 'number', compaction_strategy: 'string', keep_recent_turns: 'number',
  thinking_type: 'string', reasoning_effort: 'string', max_tokens_field: 'string',
  max_output_tokens: 'number', timeout_sec: 'number', health: 'string', last_latency_ms: 'number',
} satisfies { [K in keyof DirectFields]: 'string' | 'number' | 'boolean' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Public settings expose the address and path. Userinfo, query and fragment can carry keys.
export function publicProviderBaseURL(value: unknown): string {
  if (typeof value !== 'string') return '';
  const path = value.trim().split(/[?#]/u, 1)[0];
  if (!path) return '';
  try {
    const url = new URL(path, 'https://metadata.invalid');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!url.username && !url.password) return path;
    return (/^[/\\]{2}/u.test(path) ? '//' + url.host : url.origin) + url.pathname;
  } catch {
    return '';
  }
}

// Typed callers keep their public fields. Historical JSON is projected without
// trusting extra properties, nested objects, masked strings or error bodies.
export function publicProviderProfile(value: LLMProfile): LLMProfile;
export function publicProviderProfile(value: unknown): Partial<LLMProfile>;
export function publicProviderProfile(value: unknown): Partial<LLMProfile> {
  if (!isRecord(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [name, type] of Object.entries(publicFields)) {
    const field = value[name];
    if (Object.hasOwn(value, name) && typeof field === type && (type !== 'number' || Number.isFinite(field))) {
      out[name] = field;
    }
  }
  if (Object.hasOwn(value, 'base_url') && typeof value.base_url === 'string') {
    out.base_url = publicProviderBaseURL(value.base_url);
  }
  out.api_key_masked = out.protocol === 'ollama' ? 'local (无需 Key)' : out.has_api_key === true ? configuredMask : '';
  return out;
}

export function publicProviderProfiles(list: LLMProfile[]): LLMProfile[] {
  return list.filter(isRecord).map(profile => publicProviderProfile(profile));
}

// Migrate just the provider section; leave other saved settings with their owner.
// If storage is read-only the in-memory result is still safe, and a later load retries.
export function readPublicConfig(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string): Record<string, unknown> {
  const raw = storage.getItem(key);
  if (!raw) return {};
  const config: unknown = JSON.parse(raw);
  if (!isRecord(config)) return {};
  if (!Object.hasOwn(config, 'llmProfiles')) return config;

  const safe = { ...config };
  if (Array.isArray(config.llmProfiles)) {
    const original = config.llmProfiles;
    const profiles = original.filter(isRecord).map(profile => publicProviderProfile(profile));
    // The projection consists only of scalars. Field order is immaterial.
    const same = original.length === profiles.length && profiles.every((profile, index) => {
      const before = original[index];
      const fields = Object.entries(profile);
      return isRecord(before) && Object.keys(before).length === fields.length
        && fields.every(([k, v]) => Object.hasOwn(before, k) && before[k] === v);
    });
    if (same) return config;
    safe.llmProfiles = profiles;
  } else {
    delete safe.llmProfiles;
  }
  try {
    storage.setItem(key, JSON.stringify(safe));
  } catch {
    // Keep the projected settings usable when the browser denies the write.
  }
  return safe;
}
