import { hasPublicStatusFields, isArchiveHealth } from './publicHealth';
import type {
  AgentSession,
  ApprovalRequest,
  ArchiveArtifact,
  ArchiveEndPayload,
  ArchiveEvent,
  ArchiveRun,
  ArtifactContentResponse,
  CognitiveGraphSnapshot,
  EvidenceFinding,
  FindingAdjudicationVerdict,
  LLMProfile,
  Mission,
  MissionKind,
  ProviderTestResult,
  ScopeRule,
  StorageEvent,
  SystemHealth,
  TrafficExchange,
} from '../types/aporia';

export const DEFAULT_API_BASE = '/api/v1';

interface ReportedHealth {
  mode?: 'live' | 'replay';
  data_source?: 'control_plane' | 'benchmark_archive' | 'local_fixture';
  go_control_plane: 'online' | 'degraded';
  pi_bridge: 'ready' | 'mock_only' | 'offline';
  sqlite_wal: 'healthy' | 'offline';
  docker_sandbox: 'active' | 'lab_local' | 'disabled_v01' | 'offline';
  run_count?: number;
  trace_integrity?: 'legacy' | 'sha256';
}

const REPLAY_ALLOWED_KEYS = new Set([
  'mode',
  'data_source',
  'go_control_plane',
  'pi_bridge',
  'sqlite_wal',
  'docker_sandbox',
  'api_base_url',
  'last_checked',
  'run_count',
  'trace_integrity',
]);

const LIVE_ALLOWED_KEYS = new Set([
  'mode',
  'data_source',
  'go_control_plane',
  'pi_bridge',
  'sqlite_wal',
  'docker_sandbox',
  'api_base_url',
  'last_checked',
]);

const ISO_RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isSafeApiBase(v: unknown): boolean {
  if (v === undefined) return true;
  if (typeof v !== 'string') return false;
  if (v === '/api/v1') return true;
  return /^\/api\/v[0-9]+$/.test(v);
}

export function isReportedHealth(value: unknown): value is ReportedHealth {
  if (isArchiveHealth(value)) return true;
  if (!value || typeof value !== 'object' || !hasPublicStatusFields(value)) return false;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const h = value as Partial<SystemHealth>;

  if (h.mode === 'replay') {
    if (!keys.every((k) => REPLAY_ALLOWED_KEYS.has(k))) return false;
    return (
      h.data_source === 'benchmark_archive' &&
      h.go_control_plane === 'online' &&
      h.pi_bridge === 'offline' &&
      h.sqlite_wal === 'offline' &&
      h.docker_sandbox === 'offline' &&
      typeof h.run_count === 'number' &&
      Number.isInteger(h.run_count) &&
      h.run_count >= 0 &&
      (h.trace_integrity === 'legacy' || h.trace_integrity === 'sha256') &&
      isSafeApiBase(h.api_base_url) &&
      (h.last_checked === undefined ||
        (typeof h.last_checked === 'string' && ISO_RFC3339_RE.test(h.last_checked)))
    );
  }

  // Live (or legacy unlabelled live response)
  if (h.mode !== undefined && h.mode !== 'live') return false;
  if (!keys.every((k) => LIVE_ALLOWED_KEYS.has(k))) return false;
  if (h.data_source !== undefined && h.data_source !== 'control_plane') return false;
  if (
    h.api_base_url !== undefined &&
    !isSafeApiBase(h.api_base_url)
  ) {
    return false;
  }
  if (
    h.last_checked !== undefined &&
    (typeof h.last_checked !== 'string' || !ISO_RFC3339_RE.test(h.last_checked))
  ) {
    return false;
  }
  return (
    (h.go_control_plane === 'online' || h.go_control_plane === 'degraded') &&
    (h.pi_bridge === 'ready' || h.pi_bridge === 'mock_only' || h.pi_bridge === 'offline') &&
    (h.sqlite_wal === 'healthy' || h.sqlite_wal === 'offline') &&
    (h.docker_sandbox === 'active' ||
      h.docker_sandbox === 'lab_local' ||
      h.docker_sandbox === 'disabled_v01' ||
      h.docker_sandbox === 'offline')
  );
}

function normalizeBase(apiBase = DEFAULT_API_BASE): string {
  return apiBase.replace(/\/+$/, '');
}

async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  signal?: AbortSignal,
): Promise<T> {
  if (signal) {
    // An observer can mount and unmount in the same React commit (StrictMode).
    // Honour that cancellation before handing a short-lived GET to the browser.
    await Promise.resolve();
    signal.throwIfAborted();
  }
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
    signal,
  });
  if (!res.ok) {
    let detail = '';
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody && typeof errBody.error === 'string' && errBody.error.trim()) {
        detail = `: ${errBody.error}`;
      }
    } catch {
      // keep status text only
    }
    throw new Error(`HTTP ${res.status} ${res.statusText}${detail} (${url})`);
  }
  return (await res.json()) as T;
}

/**
 * Aporia Go Control Plane / Archive Server HTTP Health Probe.
 * Strictly distinguishes:
 *   - 'live': active control plane (supports reads & writes)
 *   - 'replay': read-only benchmark archive server (`aporia serve`)
 *   - 'fixture': unreachable / invalid response (offline demo only)
 */
export async function probeControlPlane(apiBase = DEFAULT_API_BASE): Promise<SystemHealth> {
  const base = normalizeBase(apiBase);
  const checkedAt = new Date().toISOString();
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 1400);
  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const data: unknown = res.ok ? await res.json() : null;
    if (isReportedHealth(data)) {
      const resolvedMode = data.mode === 'replay' ? 'replay' : 'live';
      return {
        mode: resolvedMode,
        data_source:
          data.data_source ??
          (resolvedMode === 'replay' ? 'benchmark_archive' : 'control_plane'),
        go_control_plane: data.go_control_plane,
        pi_bridge: data.pi_bridge,
        sqlite_wal: data.sqlite_wal,
        docker_sandbox: data.docker_sandbox,
        api_base_url: base,
        last_checked: checkedAt,
        ...(data.run_count !== undefined ? { run_count: data.run_count } : {}),
        ...(data.trace_integrity !== undefined ? { trace_integrity: data.trace_integrity } : {}),
      };
    }
  } catch {
    // Expected when Go control plane or archive server is not running
  } finally {
    globalThis.clearTimeout(timer);
  }

  return {
    mode: 'fixture',
    data_source: 'local_fixture',
    go_control_plane: 'offline_fixture',
    pi_bridge: 'mock_only',
    sqlite_wal: 'offline',
    docker_sandbox: 'disabled_v01',
    api_base_url: base,
    last_checked: checkedAt,
  };
}

/* ============================================================
 * Archive Read-Only Endpoints (`aporia serve` / replay mode)
 * 1:1 with internal/reportserver/http.go
 * ============================================================ */

export function fetchArchiveRuns(
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<ArchiveRun[]> {
  return fetchJson<ArchiveRun[]>(`${normalizeBase(apiBase)}/runs`, { method: 'GET' }, signal);
}

export function fetchArchiveRun(
  runId: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<ArchiveRun> {
  return fetchJson<ArchiveRun>(
    `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}`,
    { method: 'GET' },
    signal,
  );
}

export function fetchArchiveRunEvents(
  runId: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<ArchiveEvent[]> {
  return fetchJson<ArchiveEvent[]>(
    `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/events`,
    { method: 'GET' },
    signal,
  );
}

export function fetchArchiveArtifacts(
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<ArchiveArtifact[]> {
  return fetchJson<ArchiveArtifact[]>(
    `${normalizeBase(apiBase)}/artifacts`,
    { method: 'GET' },
    signal,
  );
}

export function fetchArchiveArtifact(
  hash: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<ArchiveArtifact> {
  return fetchJson<ArchiveArtifact>(
    `${normalizeBase(apiBase)}/artifacts/${encodeURIComponent(hash)}`,
    { method: 'GET' },
    signal,
  );
}

/* ============================================================
 * Live Control-Plane Endpoints (read & write)
 * ============================================================ */

export function fetchMissions(
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<Mission[]> {
  return fetchJson<Mission[]>(`${normalizeBase(apiBase)}/missions`, { method: 'GET' }, signal);
}

export interface CreateMissionPayload {
  name: string;
  kind: MissionKind;
  goal: string;
  target: string;
  budget_usd: number;
  deadline_minutes: number;
  max_concurrency: number;
  model_profile_id?: string;
}

export function postCreateMission(
  payload: CreateMissionPayload,
  apiBase = DEFAULT_API_BASE,
): Promise<Mission> {
  return fetchJson<Mission>(`${normalizeBase(apiBase)}/missions`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteMission(missionId: string, apiBase = DEFAULT_API_BASE): Promise<void> {
  const url = `${normalizeBase(apiBase)}/missions/${encodeURIComponent(missionId)}`;
  const res = await fetch(url, { method: 'DELETE', headers: { Accept: 'application/json' } });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(`HTTP ${res.status} ${body?.error ?? res.statusText} (${url})`);
  }
}

export interface ContinueMissionPayload {
  guidance?: string;
  additional_steps?: number;
  deadline_minutes?: number;
  model_profile_id?: string;
}

export interface RetryMissionPayload {
  name?: string;
  kind?: MissionKind;
  goal?: string;
  target?: string;
  budget_usd?: number;
  deadline_minutes?: number;
  max_concurrency?: number;
  model_profile_id?: string;
  require_approval_tools?: string[];
  max_steps?: number;
}

export function postContinueRun(
  runId: string,
  payload: ContinueMissionPayload = {},
  apiBase = DEFAULT_API_BASE,
): Promise<Mission> {
  return fetchJson<Mission>(
    `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/continue`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function postRetryMission(
  missionId: string,
  payload: RetryMissionPayload = {},
  apiBase = DEFAULT_API_BASE,
): Promise<Mission> {
  return fetchJson<Mission>(
    `${normalizeBase(apiBase)}/missions/${encodeURIComponent(missionId)}/retry`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export const DEFAULT_RUN_EVENTS_TAIL = 200;
export const DEFAULT_RUN_EVENTS_EXCLUDE = ['bridge.worker_delta'] as const;

export interface FetchRunEventsOptions {
  tail?: number;
  after?: number;
  limit?: number;
  exclude?: readonly string[];
}

export async function fetchRunEvents(
  runId: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
  options?: FetchRunEventsOptions,
): Promise<StorageEvent[]> {
  const params = new URLSearchParams();
  const useAfter = options?.after !== undefined && options.after > 0;
  const tail = options?.tail ?? DEFAULT_RUN_EVENTS_TAIL;
  if (useAfter) {
    params.set('after', String(options!.after));
    if (options?.limit !== undefined && options.limit > 0) {
      params.set('limit', String(options.limit));
    }
  } else {
    params.set('tail', String(tail));
  }
  const excludeList = options?.exclude ?? DEFAULT_RUN_EVENTS_EXCLUDE;
  if (excludeList.length > 0) {
    params.set('exclude', excludeList.join(','));
  }

  const url = `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/events?${params.toString()}`;
  const data = await fetchJson<StorageEvent[]>(url, { method: 'GET' }, signal);
  const excludeSet = new Set(excludeList);
  const filtered = excludeSet.size > 0 ? data.filter((row) => !excludeSet.has(row.event_type)) : data;
  if (!useAfter && tail > 0 && filtered.length > tail) {
    return filtered.slice(-tail);
  }
  return filtered;
}

export function fetchCognitiveGraph(
  runId: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<CognitiveGraphSnapshot> {
  return fetchJson<CognitiveGraphSnapshot>(
    `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/graph`,
    { method: 'GET' },
    signal,
  );
}

export function fetchTrafficExchanges(
  apiBase = DEFAULT_API_BASE,
  missionId?: string,
  signal?: AbortSignal,
): Promise<TrafficExchange[]> {
  const base = normalizeBase(apiBase);
  const url = missionId
    ? `${base}/missions/${encodeURIComponent(missionId)}/traffic`
    : `${base}/traffic`;
  return fetchJson<TrafficExchange[]>(url, { method: 'GET' }, signal);
}

export function fetchFindings(
  apiBase = DEFAULT_API_BASE,
  missionId?: string,
  signal?: AbortSignal,
): Promise<EvidenceFinding[]> {
  const base = normalizeBase(apiBase);
  const url = missionId
    ? `${base}/missions/${encodeURIComponent(missionId)}/findings`
    : `${base}/findings`;
  return fetchJson<EvidenceFinding[]>(url, { method: 'GET' }, signal);
}

export function fetchApprovals(
  apiBase = DEFAULT_API_BASE,
  missionId?: string,
  signal?: AbortSignal,
): Promise<ApprovalRequest[]> {
  const base = normalizeBase(apiBase);
  const url = missionId
    ? `${base}/approvals?mission_id=${encodeURIComponent(missionId)}`
    : `${base}/approvals`;
  return fetchJson<ApprovalRequest[]>(url, { method: 'GET' }, signal);
}

export function postApprovalDecision(
  approvalId: string,
  decision: 'approved' | 'denied',
  note?: string,
  apiBase = DEFAULT_API_BASE,
): Promise<ApprovalRequest> {
  return fetchJson<ApprovalRequest>(
    `${normalizeBase(apiBase)}/approvals/${encodeURIComponent(approvalId)}/decision`,
    {
      method: 'POST',
      body: JSON.stringify({ decision, ...(note ? { note } : {}) }),
    },
  );
}

export function fetchProviders(
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<LLMProfile[]> {
  return fetchJson<LLMProfile[]>(`${normalizeBase(apiBase)}/providers`, { method: 'GET' }, signal);
}

export type CreateProviderPayload = Omit<
  LLMProfile,
  'id' | 'api_key_masked' | 'has_api_key' | 'health' | 'is_default' | 'last_latency_ms' | 'last_error'
> & {
  raw_api_key?: string;
  set_default?: boolean;
};

export function postCreateProvider(
  payload: CreateProviderPayload,
  apiBase = DEFAULT_API_BASE,
): Promise<LLMProfile> {
  return fetchJson<LLMProfile>(`${normalizeBase(apiBase)}/providers`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export type PatchProviderPayload = Partial<CreateProviderPayload>;

export function patchProvider(
  providerId: string,
  payload: PatchProviderPayload,
  apiBase = DEFAULT_API_BASE,
): Promise<LLMProfile> {
  return fetchJson<LLMProfile>(
    `${normalizeBase(apiBase)}/providers/${encodeURIComponent(providerId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function deleteProviderApi(
  providerId: string,
  apiBase = DEFAULT_API_BASE,
): Promise<void> {
  const url = `${normalizeBase(apiBase)}/providers/${encodeURIComponent(providerId)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
  }
}

export function postSetDefaultProvider(
  providerId: string,
  apiBase = DEFAULT_API_BASE,
): Promise<LLMProfile> {
  return fetchJson<LLMProfile>(
    `${normalizeBase(apiBase)}/providers/${encodeURIComponent(providerId)}/default`,
    { method: 'POST' },
  );
}

export function fetchMissionSessions(
  missionId: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<AgentSession[]> {
  return fetchJson<AgentSession[]>(
    `${normalizeBase(apiBase)}/missions/${encodeURIComponent(missionId)}/sessions`,
    { method: 'GET' },
    signal,
  );
}

export async function fetchMissionReportMarkdown(
  missionId: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<string> {
  const url = `${normalizeBase(apiBase)}/missions/${encodeURIComponent(missionId)}/report?format=markdown`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'text/markdown, text/plain, application/json' },
    signal,
  });
  if (!res.ok) {
    let detail = '';
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody && typeof errBody.error === 'string' && errBody.error.trim()) {
        detail = `: ${errBody.error}`;
      }
    } catch {
      // ignore non-json error body
    }
    throw new Error(`HTTP ${res.status} ${res.statusText}${detail} (${url})`);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as { markdown?: string; content?: string };
    return json.markdown ?? json.content ?? JSON.stringify(json, null, 2);
  }
  return res.text();
}

export function postMissionScopeRule(
  missionId: string,
  rule: Omit<ScopeRule, 'id'>,
  apiBase = DEFAULT_API_BASE,
): Promise<ScopeRule> {
  return fetchJson<ScopeRule>(
    `${normalizeBase(apiBase)}/missions/${encodeURIComponent(missionId)}/scope-rules`,
    {
      method: 'POST',
      body: JSON.stringify(rule),
    },
  );
}

export async function deleteMissionScopeRuleApi(
  missionId: string,
  ruleId: string,
  apiBase = DEFAULT_API_BASE,
): Promise<void> {
  const url = `${normalizeBase(apiBase)}/missions/${encodeURIComponent(missionId)}/scope-rules/${encodeURIComponent(ruleId)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
  }
}

export function postVerifyFinding(
  findingId: string,
  apiBase = DEFAULT_API_BASE,
): Promise<EvidenceFinding> {
  return fetchJson<EvidenceFinding>(
    `${normalizeBase(apiBase)}/findings/${encodeURIComponent(findingId)}/verify`,
    { method: 'POST' },
  );
}

export function postAdjudicateFinding(
  findingId: string,
  verdict: FindingAdjudicationVerdict,
  note?: string,
  apiBase = DEFAULT_API_BASE,
): Promise<EvidenceFinding> {
  return fetchJson<EvidenceFinding>(
    `${normalizeBase(apiBase)}/findings/${encodeURIComponent(findingId)}/adjudicate`,
    {
      method: 'POST',
      body: JSON.stringify({ verdict, ...(note ? { note } : {}) }),
    },
  );
}

export function postTestProvider(
  providerId: string,
  apiBase = DEFAULT_API_BASE,
): Promise<ProviderTestResult> {
  return fetchJson<ProviderTestResult>(
    `${normalizeBase(apiBase)}/providers/${encodeURIComponent(providerId)}/test`,
    { method: 'POST' },
  );
}

export function fetchArtifactContent(
  hash: string,
  apiBase = DEFAULT_API_BASE,
  signal?: AbortSignal,
): Promise<ArtifactContentResponse> {
  return fetchJson<ArtifactContentResponse>(
    `${normalizeBase(apiBase)}/artifacts/${encodeURIComponent(hash)}/content`,
    { method: 'GET' },
    signal,
  );
}

export async function postMissionControl(
  runId: string,
  action: 'pause' | 'resume' | 'abort',
  apiBase = DEFAULT_API_BASE,
): Promise<void> {
  const res = await fetch(
    `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/${action}`,
    { method: 'POST', headers: { Accept: 'application/json' } },
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
}

export async function postSessionSteer(
  runId: string,
  sessionId: string,
  text: string,
  apiBase = DEFAULT_API_BASE,
): Promise<void> {
  const res = await fetch(
    `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/sessions/${encodeURIComponent(sessionId)}/steer`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    },
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
}

/* ============================================================
 * SSE Subscription (`event: end` clean close + `Last-Event-ID` resume)
 * ============================================================ */

export interface SubscribeRunEventsOptions {
  apiBase?: string;
  lastEventId?: string | number;
  onEnd?: (payload: ArchiveEndPayload) => void;
  onStatusChange?: (status: 'connected' | 'ended' | 'error') => void;
}

function parseEndPayload(rawData: string, fallbackSeq: number): ArchiveEndPayload {
  try {
    const parsed = JSON.parse(rawData) as Partial<ArchiveEndPayload>;
    if (typeof parsed?.last_sequence === 'number' && Number.isInteger(parsed.last_sequence)) {
      return { last_sequence: parsed.last_sequence };
    }
  } catch {
    // fallback below
  }
  return { last_sequence: fallbackSeq };
}

/**
 * Subscribe to Go Control Plane / Archive SSE stream (`GET /api/v1/runs/:runId/events/stream`).
 * - Handles default `message` frames and named `storage_event` SSE events.
 * - On `event: end`, proactively closes `EventSource` and marks replay ended without reconnecting.
 * - When `options.lastEventId` is provided, uses `fetch` with `Last-Event-ID` header for breakpoint resume
 *   (handles `204 No Content` as immediate clean completion).
 */
export function subscribeRunEvents(
  runId: string,
  onEvent: (event: StorageEvent) => void,
  onStatus?: (connected: boolean) => void,
  apiBaseOrOptions: string | SubscribeRunEventsOptions = DEFAULT_API_BASE,
): () => void {
  const opts: SubscribeRunEventsOptions =
    typeof apiBaseOrOptions === 'string' ? { apiBase: apiBaseOrOptions } : apiBaseOrOptions;
  const apiBase = opts.apiBase ?? DEFAULT_API_BASE;
  const url = `${normalizeBase(apiBase)}/runs/${encodeURIComponent(runId)}/events/stream`;

  let ended = false;
  let closed = false;
  let latestSequence =
    opts.lastEventId !== undefined ? Math.max(0, Number(opts.lastEventId) || 0) : 0;

  const deliverEvent = (rawData: string, idHint?: string) => {
    try {
      const parsed = JSON.parse(rawData) as StorageEvent;
      if (parsed && typeof parsed.event_id === 'string' && typeof parsed.event_type === 'string') {
        if (typeof parsed.sequence === 'number' && parsed.sequence > latestSequence) {
          latestSequence = parsed.sequence;
        } else if (idHint) {
          const parsedId = Number(idHint);
          if (Number.isInteger(parsedId) && parsedId > latestSequence) {
            latestSequence = parsedId;
          }
        }
        onEvent(parsed);
      }
    } catch {
      // Ignore malformed keepalive frames
    }
  };

  const finishStream = (endPayload: ArchiveEndPayload) => {
    if (ended || closed) return;
    ended = true;
    opts.onEnd?.(endPayload);
    opts.onStatusChange?.('ended');
  };

  // Path B: explicit Last-Event-ID breakpoint resume via streaming fetch
  if (opts.lastEventId !== undefined && String(opts.lastEventId).trim() !== '') {
    const controller = new AbortController();
    const lastIdStr = String(opts.lastEventId).trim();

    void (async () => {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Last-Event-ID': lastIdStr,
          },
          signal: controller.signal,
        });
        if (closed) return;
        if (res.status === 204) {
          onStatus?.(true);
          finishStream({ last_sequence: latestSequence });
          return;
        }
        if (!res.ok || !res.body) {
          onStatus?.(false);
          opts.onStatusChange?.('error');
          return;
        }

        onStatus?.(true);
        opts.onStatusChange?.('connected');

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        const processBlock = (block: string) => {
          const lines = block.split(/\r?\n/);
          let eventName = 'message';
          let eventId: string | undefined;
          const dataLines: string[] = [];

          for (const line of lines) {
            if (!line || line.startsWith(':')) continue;
            const colon = line.indexOf(':');
            const field = colon === -1 ? line : line.slice(0, colon);
            const rawVal = colon === -1 ? '' : line.slice(colon + 1);
            const val = rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal;
            if (field === 'event') eventName = val;
            else if (field === 'id') eventId = val;
            else if (field === 'data') dataLines.push(val);
          }

          if (dataLines.length === 0 && eventName !== 'end') return;
          const data = dataLines.join('\n');

          if (eventName === 'end') {
            if (eventId) {
              const n = Number(eventId);
              if (Number.isInteger(n) && n > latestSequence) latestSequence = n;
            }
            finishStream(parseEndPayload(data, latestSequence));
            controller.abort();
            return;
          }

          if (eventName === 'message' || eventName === 'storage_event') {
            deliverEvent(data, eventId);
          }
        };

        while (!closed && !ended) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            if (ended || closed) break;
            processBlock(part);
          }
        }
        if (!ended && !closed && buffer.trim()) {
          processBlock(buffer);
        }
      } catch {
        if (!closed && !ended) {
          onStatus?.(false);
          opts.onStatusChange?.('error');
        }
      }
    })();

    return () => {
      closed = true;
      controller.abort();
    };
  }

  // Path A: standard EventSource
  const source = new EventSource(url);

  const namedListener = (ev: Event) => {
    const messageEvent = ev as MessageEvent<string>;
    if (typeof messageEvent.data === 'string') {
      deliverEvent(messageEvent.data, messageEvent.lastEventId);
    }
  };

  const endListener = (ev: Event) => {
    const messageEvent = ev as MessageEvent<string>;
    const payload = parseEndPayload(
      typeof messageEvent.data === 'string' ? messageEvent.data : '',
      messageEvent.lastEventId ? Number(messageEvent.lastEventId) || latestSequence : latestSequence,
    );
    source.removeEventListener('storage_event', namedListener);
    source.removeEventListener('end', endListener);
    source.close();
    finishStream(payload);
  };

  source.onopen = () => {
    if (ended || closed) return;
    onStatus?.(true);
    opts.onStatusChange?.('connected');
  };

  source.onerror = () => {
    if (ended || closed) return;
    onStatus?.(false);
    opts.onStatusChange?.('error');
  };

  source.onmessage = (msg) => {
    if (ended || closed) return;
    if (typeof msg.data === 'string') {
      deliverEvent(msg.data, msg.lastEventId);
    }
  };

  source.addEventListener('storage_event', namedListener);
  source.addEventListener('end', endListener);

  return () => {
    closed = true;
    source.removeEventListener('storage_event', namedListener);
    source.removeEventListener('end', endListener);
    source.close();
  };
}
