import { useCallback, useEffect, useMemo, useState } from 'react';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_RUN_EVENTS_EXCLUDE,
  DEFAULT_RUN_EVENTS_TAIL,
  deleteMission,
  deleteMissionScopeRuleApi,
  deleteProviderApi,
  fetchApprovals,
  fetchArchiveArtifact,
  fetchArchiveArtifacts,
  fetchArchiveRun,
  fetchArchiveRunEvents,
  fetchArchiveRuns,
  fetchArtifactContent,
  fetchCognitiveGraph,
  fetchFindings,
  fetchMissions,
  fetchMissionSessions,
  fetchProviders,
  fetchRunEvents,
  fetchTrafficExchanges,
  patchProvider,
  postAdjudicateFinding,
  postApprovalDecision,
  postContinueRun,
  postCreateMission,
  postCreateProvider,
  postMissionControl,
  postMissionScopeRule,
  postRetryMission,
  postSessionSteer,
  postSetDefaultProvider,
  postTestProvider,
  postVerifyFinding,
  subscribeRunEvents,
  type ContinueMissionPayload,
  type CreateMissionPayload,
  type CreateProviderPayload,
  type FetchRunEventsOptions,
  type PatchProviderPayload,
  type RetryMissionPayload,
} from './client';

export const MAX_RUN_EVENTS_IN_MEMORY = 500;
export const SSE_BATCH_MS = 150;
const EXCLUDED_DELTA_SET = new Set<string>(DEFAULT_RUN_EVENTS_EXCLUDE);
import { useAporiaStore } from '../store/useAporiaStore';
import type {
  AgentSession,
  ApprovalRequest,
  ArchiveArtifact,
  ArchiveEvent,
  ArchiveRun,
  ArtifactContentResponse,
  CognitiveGraphSnapshot,
  ControlPlaneMode,
  EvidenceFinding,
  FindingAdjudicationVerdict,
  LLMProfile,
  Mission,
  MissionStatus,
  ProviderTestResult,
  ScopeRule,
  StorageEvent,
  TaskIntent,
  TrafficExchange,
  TranscriptStep,
  UsageLedger,
  FactNode,
  HypothesisNode,
} from '../types/aporia';

export function formatEventTs(raw: string | undefined): string {
  if (!raw) return '—';
  return /(?:^|T)(\d{2}:\d{2}:\d{2})/.exec(raw)?.[1] ?? raw;
}

function isUsageDelta(v: unknown): v is UsageLedger {
  if (!v || typeof v !== 'object') return false;
  const u = v as Record<string, unknown>;
  return typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number';
}

function addUsage(base: UsageLedger, delta: UsageLedger): UsageLedger {
  return {
    input_tokens: (base.input_tokens ?? 0) + (delta.input_tokens ?? 0),
    cached_input_tokens: (base.cached_input_tokens ?? 0) + (delta.cached_input_tokens ?? 0),
    uncached_input_tokens: (base.uncached_input_tokens ?? 0) + (delta.uncached_input_tokens ?? 0),
    output_tokens: (base.output_tokens ?? 0) + (delta.output_tokens ?? 0),
  };
}

function upsertItem<T>(list: T[], item: T, getId: (v: T) => string): T[] {
  const id = getId(item);
  const idx = list.findIndex((x) => getId(x) === id);
  if (idx === -1) return [...list, item];
  const next = list.slice();
  next[idx] = { ...next[idx], ...item };
  return next;
}

const VALID_STEP_KINDS = new Set<TranscriptStep['kind']>([
  'round',
  'human',
  'thinking',
  'message',
  'tool_call',
  'intercept',
  'finding_event',
]);

/**
 * Normalizes a persisted `session.step` or `session.steered` StorageEvent into a TranscriptStep.
 */
export function normalizeEventToStep(
  ev: StorageEvent,
  fallbackActor = 'worker',
): TranscriptStep | null {
  const p = ev.payload ?? {};
  const ts = formatEventTs(ev.created_at);

  if (ev.event_type === 'session.step' && p.step && typeof p.step === 'object') {
    const raw = p.step as Record<string, unknown>;
    const rawKind = typeof raw.kind === 'string' ? raw.kind : 'message';
    const kind: TranscriptStep['kind'] = VALID_STEP_KINDS.has(rawKind as TranscriptStep['kind'])
      ? (rawKind as TranscriptStep['kind'])
      : 'message';
    const refs = Array.isArray(raw.artifact_refs)
      ? (raw.artifact_refs as TranscriptStep['artifact_refs'])
      : ev.artifact_refs;
    const singleRef =
      raw.artifact_ref && typeof raw.artifact_ref === 'object'
        ? (raw.artifact_ref as TranscriptStep['artifact_ref'])
        : refs?.[0];
    const toolStatusRaw = typeof raw.tool_status === 'string' ? raw.tool_status : undefined;
    const toolStatus: TranscriptStep['tool_status'] =
      toolStatusRaw === 'ok' ||
      toolStatusRaw === 'error' ||
      toolStatusRaw === 'denied' ||
      toolStatusRaw === 'running'
        ? toolStatusRaw
        : undefined;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : `step-${ev.event_id}`,
      seq: ev.sequence || (typeof raw.seq === 'number' ? raw.seq : 0),
      timestamp: typeof raw.timestamp === 'string' ? formatEventTs(raw.timestamp) : ts,
      kind,
      actor: typeof raw.actor === 'string' && raw.actor ? raw.actor : fallbackActor,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      content: typeof raw.content === 'string' ? raw.content : undefined,
      tool_name: typeof raw.tool_name === 'string' ? raw.tool_name : undefined,
      tool_command: typeof raw.tool_command === 'string' ? raw.tool_command : undefined,
      tool_status: toolStatus,
      tool_output: typeof raw.tool_output === 'string' ? raw.tool_output : undefined,
      duration_ms: typeof raw.duration_ms === 'number' ? raw.duration_ms : undefined,
      artifact_ref: singleRef,
      artifact_refs: refs,
      approval_id: typeof raw.approval_id === 'string' ? raw.approval_id : undefined,
      finding_id: typeof raw.finding_id === 'string' ? raw.finding_id : undefined,
    };
  }

  if (
    ev.event_type === 'session.steered' ||
    ev.event_type === 'operator.session_steered' ||
    ev.event_type === 'operator.fact_injected' ||
    ev.event_type === 'steer'
  ) {
    return {
      id: `step-${ev.event_id}`,
      seq: ev.sequence,
      timestamp: ts,
      kind: 'human',
      actor: 'Operator',
      title: '人工干预指令',
      content: String(p.text ?? p.summary ?? JSON.stringify(p)),
    };
  }

  return null;
}

// Both timestamps come from the Go controller in UTC RFC3339Nano. Removing Z lets
// the optional fractional part compare in chronological order without losing precision.
type CachedSession = AgentSession & { lastAppliedSeq?: number };
function sessionIncludesEvent(session: CachedSession, ev: StorageEvent) {
  if (session.lastAppliedSeq !== undefined) return ev.sequence <= session.lastAppliedSeq;
  return !!session.updated_at && ev.created_at.replace(/Z$/, '') <= session.updated_at.replace(/Z$/, '');
}

/**
 * Incrementally applies an SSE event to cached AgentSessions for instant streaming updates.
 */
export function applySseEventToSessions(
  sessions: CachedSession[],
  ev: StorageEvent,
): CachedSession[] {
  const p = ev.payload ?? {};
  const type = ev.event_type;

  if (type === 'session.updated' && p.session && typeof p.session === 'object') {
    const incoming = p.session as Partial<AgentSession> & { session_id?: string };
    if (!incoming.session_id) return sessions;
    const idx = sessions.findIndex((s) => s.session_id === incoming.session_id);
    if (idx === -1) {
      return [
        ...sessions,
        {
          session_id: incoming.session_id,
          mission_id: incoming.mission_id ?? '',
          run_id: incoming.run_id ?? ev.run_id,
          role: incoming.role ?? 'worker',
          name: incoming.name ?? incoming.session_id,
          subtitle: incoming.subtitle ?? incoming.model ?? '',
          status: incoming.status ?? 'running',
          model: incoming.model ?? '',
          target_asset: incoming.target_asset,
          usage: incoming.usage ?? {
            input_tokens: 0,
            cached_input_tokens: 0,
            uncached_input_tokens: 0,
            output_tokens: 0,
          },
          unread: incoming.unread ?? 0,
          steps: Array.isArray(incoming.steps) ? incoming.steps : [],
          updated_at: incoming.updated_at || ev.created_at,
          lastAppliedSeq: ev.sequence,
        },
      ];
    }
    const next = sessions.slice();
    const cur = next[idx];
    if (sessionIncludesEvent(cur, ev)) return sessions;
    const hasIncomingUsage =
      incoming.usage && (incoming.usage.input_tokens > 0 || incoming.usage.output_tokens > 0);
    next[idx] = {
      ...cur,
      ...incoming,
      usage: hasIncomingUsage ? incoming.usage! : cur.usage,
      steps:
        Array.isArray(incoming.steps) && incoming.steps.length > 0
          ? incoming.steps
          : cur.steps ?? [],
      updated_at: incoming.updated_at || ev.created_at,
      lastAppliedSeq: ev.sequence,
    };
    return next;
  }

  if (type === 'session.step' || type === 'session.steered') {
    const targetSessionId = typeof p.session_id === 'string' ? p.session_id : undefined;
    const idx = targetSessionId
      ? sessions.findIndex((s) => s.session_id === targetSessionId)
      : sessions.findIndex((s) => s.run_id === ev.run_id);
    if (idx === -1) return sessions;

    const cur = sessions[idx];
    if (sessionIncludesEvent(cur, ev)) return sessions;
    const step = normalizeEventToStep(ev, cur.role);
    if (!step) return sessions;

    const nextSteps = upsertItem(cur.steps ?? [], step, (st) => st.id).sort(
      (a, b) => a.seq - b.seq,
    );
    const next = sessions.slice();
    next[idx] = {
      ...cur,
      steps: nextSteps,
      updated_at: ev.created_at,
      lastAppliedSeq: ev.sequence,
    };
    return next;
  }

  if ((type === 'usage' || type === 'bridge.usage') && isUsageDelta(p.usage)) {
    const targetSessionId = typeof p.session_id === 'string' ? p.session_id : undefined;
    const idx = targetSessionId
      ? sessions.findIndex((s) => s.session_id === targetSessionId)
      : sessions.findIndex((s) => s.run_id === ev.run_id && s.role === 'worker');
    if (idx === -1 || sessionIncludesEvent(sessions[idx], ev)) return sessions;
    const next = sessions.slice();
    const cur = next[idx];
    next[idx] = {
      ...cur,
      usage: addUsage(cur.usage, p.usage),
      updated_at: ev.created_at,
      lastAppliedSeq: ev.sequence,
    };
    return next;
  }

  return sessions;
}

/**
 * Incrementally applies an SSE event to cached Missions (`usage`, `mission.status_changed`, `current_seq`).
 */
export function applySseEventToMissions(missions: Mission[], ev: StorageEvent): Mission[] {
  const idx = missions.findIndex((m) => m.run_id === ev.run_id);
  if (idx === -1) return missions;

  const p = ev.payload ?? {};
  const m = missions[idx];
  const alreadySeen = (m.events ?? []).some((e) => e.event_id === ev.event_id);
  if (alreadySeen || ev.sequence <= m.current_seq) return missions;

  let nextStatus: MissionStatus = m.status;
  let nextFailureReason = m.failure_reason;
  let nextStatusReason = m.status_reason;
  if (ev.event_type === 'mission.status_changed' && typeof p.status === 'string') {
    nextStatus = p.status as MissionStatus;
    nextStatusReason = typeof p.reason === 'string' ? p.reason.trim() : undefined;
    nextFailureReason = p.status === 'failed' || p.status === 'aborted' ? nextStatusReason : undefined;
  }

  let nextUsage = m.usage;
  if ((ev.event_type === 'usage' || ev.event_type === 'bridge.usage') && isUsageDelta(p.usage)) {
    nextUsage = addUsage(m.usage, p.usage);
  }

  const next = missions.slice();
  next[idx] = {
    ...m,
    status: nextStatus,
    status_reason: nextStatusReason,
    failure_reason: nextFailureReason,
    current_seq: Math.max(m.current_seq ?? 0, ev.sequence ?? 0),
    updated_at: ev.created_at || m.updated_at,
    usage: nextUsage,
    events: [ev, ...(m.events ?? [])].slice(0, 200),
  };
  return next;
}

/**
 * Incrementally applies cognitive graph / exploration route events (`fact.*`, `hypothesis.*`, `finding.*`, `task.*`).
 */
export function applySseEventToGraph(
  graph: CognitiveGraphSnapshot,
  ev: StorageEvent,
): CognitiveGraphSnapshot {
  if (graph.run_id !== ev.run_id || ev.sequence <= graph.current_seq) return graph;
  const p = ev.payload ?? {};
  const type = ev.event_type;

  let nextFacts = graph.facts;
  let nextHypotheses = graph.hypotheses;
  let nextFindings = graph.findings;
  let nextTasks = graph.tasks;

  if ((type === 'fact.recorded' || type === 'fact.created' || type === 'fact.updated') && p.fact && typeof p.fact === 'object') {
    nextFacts = upsertItem(nextFacts, p.fact as FactNode, (f) => f.id);
  }
  if ((type === 'hypothesis.created' || type === 'hypothesis.updated') && p.hypothesis && typeof p.hypothesis === 'object') {
    nextHypotheses = upsertItem(nextHypotheses, p.hypothesis as HypothesisNode, (h) => h.id);
  }
  if (
    (type === 'finding.created' || type === 'finding.updated' || type === 'verifier.finding_promoted') &&
    p.finding &&
    typeof p.finding === 'object'
  ) {
    nextFindings = upsertItem(nextFindings, p.finding as EvidenceFinding, (f) => f.finding_id);
  }
  if ((type === 'task.created' || type === 'task.updated') && p.task && typeof p.task === 'object') {
    nextTasks = upsertItem(nextTasks, p.task as TaskIntent, (t) => t.id);
  }

  return {
    ...graph,
    current_seq: Math.max(graph.current_seq ?? 0, ev.sequence ?? 0),
    facts: nextFacts,
    hypotheses: nextHypotheses,
    findings: nextFindings,
    tasks: nextTasks,
  };
}

/** Pure helper: ensures Live mode NEVER falls back to local fixture missions. */
export function selectLiveMissions(
  mode: ControlPlaneMode,
  liveData: Mission[] | undefined,
  fixtureMissions: Mission[],
): Mission[] {
  return mode === 'live' ? (liveData ?? []) : fixtureMissions;
}

/**
 * Projects persisted EventLog rows into structured transcript steps when the live
 * `/missions/{id}/sessions` response omits inline `steps` (per control-plane-api.schema.json).
 */
export function projectEventsToTranscriptSteps(
  events: StorageEvent[],
  sessionId: string,
  role: AgentSession['role'],
): TranscriptStep[] {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const matching = ordered.filter((ev) => {
    const p = ev.payload ?? {};
    const sid = typeof p.session_id === 'string' ? p.session_id : undefined;
    if (sid) return sid === sessionId;
    if (role === 'main' || role === 'planner') return true;
    return false;
  });

  return matching.map((ev): TranscriptStep => {
    const p = ev.payload ?? {};
    const ts = formatEventTs(ev.created_at);
    const type = ev.event_type;
    const firstRef = ev.artifact_refs?.[0];

    const normalized = normalizeEventToStep(ev, role);
    if (normalized) return normalized;

    if (type.includes('tool_call') || type.includes('tool_result') || type.includes('tool_denied')) {
      const cmdRaw = p.command ?? p.tool_command ?? p.url ?? p.args ?? p.arguments;
      const command =
        typeof cmdRaw === 'string'
          ? cmdRaw
          : cmdRaw !== undefined
            ? JSON.stringify(cmdRaw, null, 2)
            : undefined;
      const statusRaw = String(p.status ?? (type.includes('denied') ? 'denied' : 'ok'));
      const toolStatus: TranscriptStep['tool_status'] =
        statusRaw === 'denied' || type.includes('denied')
          ? 'denied'
          : statusRaw === 'error' || statusRaw === 'failed'
            ? 'error'
            : statusRaw === 'running'
              ? 'running'
              : 'ok';
      return {
        id: ev.event_id,
        seq: ev.sequence,
        timestamp: ts,
        kind: 'tool_call',
        actor: String(p.worker_id ?? p.actor ?? role),
        tool_name: String(p.tool_name ?? p.tool ?? type),
        tool_status: toolStatus,
        tool_command: command,
        tool_output: typeof p.output === 'string' ? p.output : typeof p.error === 'string' ? p.error : undefined,
        duration_ms: typeof p.duration_ms === 'number' ? p.duration_ms : undefined,
        artifact_ref: firstRef,
      };
    }

    if (type.startsWith('guard.approval_')) {
      return {
        id: ev.event_id,
        seq: ev.sequence,
        timestamp: ts,
        kind: 'intercept',
        actor: 'guard',
        approval_id: typeof p.approval_id === 'string' ? p.approval_id : undefined,
        title: `审批门禁事件 (${type})`,
        content: String(p.action_summary ?? p.note ?? JSON.stringify(p)),
      };
    }

    if (type.startsWith('finding.') || type === 'verifier.finding_promoted') {
      return {
        id: ev.event_id,
        seq: ev.sequence,
        timestamp: ts,
        kind: 'finding_event',
        actor: 'verifier',
        finding_id: typeof p.finding_id === 'string' ? p.finding_id : undefined,
        title: `漏洞验证状态更新 (${type})`,
        content: String(p.title ?? p.summary ?? JSON.stringify(p)),
      };
    }

    if (type.includes('thinking') || type.includes('reasoning') || type.includes('planner.')) {
      return {
        id: ev.event_id,
        seq: ev.sequence,
        timestamp: ts,
        kind: 'thinking',
        actor: String(p.actor ?? role),
        title: typeof p.title === 'string' ? p.title : type,
        content: String(p.summary ?? p.thought ?? p.reasoning ?? JSON.stringify(p)),
      };
    }

    return {
      id: ev.event_id,
      seq: ev.sequence,
      timestamp: ts,
      kind: 'round',
      actor: String(p.actor ?? 'system'),
      content: `${type}${typeof p.status === 'string' ? ` · ${p.status}` : ''}${typeof p.summary === 'string' ? ` · ${p.summary}` : ''}`,
    };
  });
}

// The server streams committed storage rows in sequence order, including historical rows
// on first connect. Keep the immutable ledger separate from mutable REST projections.
export function createRunStreamCache(
  client: QueryClient,
  runId: string,
  missionId: string,
  apiBase: string,
  onStatusBatch?: (patch: { lastSeq: number; lastEventAt: string }) => void,
) {
  const missionsKey = ['missions', apiBase];
  const sessionsKey = ['mission-sessions', missionId, apiBase];
  const graphKey = ['cognitive-graph', runId, apiBase];
  const eventsKey = ['run-events', runId, apiBase];
  const dirty = new Set<string>();
  let pendingEvents: StorageEvent[] = [];
  let pendingStatus: { lastSeq: number; lastEventAt: string } | null = null;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let syncing = false;
  let disposed = false;
  let ended = false;
  let lastSequence = 0;

  async function flush() {
    if (syncing || disposed || dirty.size === 0) return;
    syncing = true;
    const batch = new Set(dirty);
    dirty.clear();
    const filters = {
      predicate: ({ queryKey: [resource, id, base] }: { queryKey: readonly unknown[] }) => {
        if (typeof resource !== 'string' || !batch.has(resource)) return false;
        if (resource === 'missions') return id === apiBase;
        if (base !== apiBase) return false;
        if (resource === 'run-events' || resource === 'cognitive-graph') return id === runId;
        return id === missionId || id === 'all';
      },
    };
    try {
      // A GET started before this batch may return an older snapshot. Let it finish
      // before issuing the catch-up GET, including when end races the initial fetch.
      const pending = client.getQueryCache().findAll(filters)
        .filter((q) => q.state.fetchStatus === 'fetching').map((q) => q.promise);
      if (pending.length) {
        await Promise.allSettled(pending);
        // end() queued a superset while we waited. Its final sync covers this batch.
        if (ended && dirty.size) return;
      }
      if (!disposed) await client.invalidateQueries(filters, { cancelRefetch: false });
    } finally {
      syncing = false;
      if (!timer && !disposed && dirty.size) void flush();
    }
  }

  function queue(...resources: string[]) {
    for (const key of resources) dirty.add(key);
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, 500);
  }

  function flushBatch() {
    clearTimeout(batchTimer);
    batchTimer = undefined;
    if (disposed) return;

    if (pendingStatus) {
      const status = pendingStatus;
      pendingStatus = null;
      onStatusBatch?.(status);
    }

    const batch = pendingEvents;
    if (batch.length === 0) return;
    pendingEvents = [];

    // 1. Single merged write into sliding-window event ledger cache (max 500 rows, zero worker_delta)
    client.setQueryData<StorageEvent[]>(eventsKey, (rows = []) => {
      const existingIds = new Set(rows.map((r) => r.event_id));
      let added = false;
      let needsSort = false;
      let prevSeq = rows.length > 0 ? rows[rows.length - 1].sequence : -1;
      const merged = rows.slice();
      for (const ev of batch) {
        if (existingIds.has(ev.event_id)) continue;
        existingIds.add(ev.event_id);
        merged.push(ev);
        added = true;
        if (ev.sequence < prevSeq) needsSort = true;
        prevSeq = ev.sequence;
      }
      if (!added) return rows;
      if (needsSort) merged.sort((a, b) => a.sequence - b.sequence);
      return merged.length > MAX_RUN_EVENTS_IN_MEMORY
        ? merged.slice(-MAX_RUN_EVENTS_IN_MEMORY)
        : merged;
    });

    // 2. Partition into at most ONE setQueryData per projection cache per 150ms batch
    const sessionBatch: StorageEvent[] = [];
    const missionBatch: StorageEvent[] = [];
    const graphBatch: StorageEvent[] = [];
    const nextDirty = new Set<string>();

    for (const ev of batch) {
      const type = ev.event_type;
      const isUsage = type === 'usage' || type === 'bridge.usage';
      if (type.startsWith('session.') || isUsage) sessionBatch.push(ev);
      if (isUsage || type.startsWith('mission.') || type.startsWith('controller.')) missionBatch.push(ev);
      if (/^(fact|hypothesis|asset|task|finding)\./.test(type) || type === 'verifier.finding_promoted') {
        graphBatch.push(ev);
        nextDirty.add('cognitive-graph');
        nextDirty.add('missions');
      }
      if (type.startsWith('finding.') || type === 'verifier.finding_promoted') nextDirty.add('findings');
      if (type.startsWith('traffic.') || type === 'worker.tool_result') nextDirty.add('traffic');
      if (type.startsWith('guard.approval_')) nextDirty.add('approvals');
      if (/^(mission|controller|worker)\./.test(type)) nextDirty.add('missions');
      if (type === 'session.updated') nextDirty.add('mission-sessions');
    }

    if (sessionBatch.length > 0) {
      client.setQueryData<AgentSession[]>(sessionsKey, (rows) =>
        rows ? sessionBatch.reduce(applySseEventToSessions, rows) : rows,
      );
    }
    if (missionBatch.length > 0) {
      client.setQueryData<Mission[]>(missionsKey, (rows) =>
        rows ? missionBatch.reduce(applySseEventToMissions, rows) : rows,
      );
    }
    if (graphBatch.length > 0) {
      client.setQueryData<CognitiveGraphSnapshot>(graphKey, (graph) =>
        graph ? graphBatch.reduce(applySseEventToGraph, graph) : graph,
      );
    }
    if (nextDirty.size > 0) {
      queue(...nextDirty);
    }
  }

  return {
    event(ev: StorageEvent) {
      if (disposed || ended || ev.run_id !== runId || ev.sequence <= lastSequence) return;
      lastSequence = ev.sequence;
      pendingStatus = { lastSeq: ev.sequence, lastEventAt: ev.created_at };
      if (!EXCLUDED_DELTA_SET.has(ev.event_type)) {
        pendingEvents.push(ev);
      }
      if (!batchTimer) {
        batchTimer = setTimeout(() => {
          batchTimer = undefined;
          flushBatch();
        }, SSE_BATCH_MS);
      }
    },
    flushBatch,
    end() {
      if (ended || disposed) return;
      flushBatch();
      ended = true;
      clearTimeout(timer);
      timer = undefined;
      for (const key of ['missions', 'mission-sessions', 'run-events', 'cognitive-graph', 'traffic', 'findings', 'approvals']) {
        dirty.add(key);
      }
      void flush();
    },
    dispose() {
      disposed = true;
      clearTimeout(batchTimer);
      batchTimer = undefined;
      clearTimeout(timer);
      timer = undefined;
      pendingEvents = [];
      pendingStatus = null;
      dirty.clear();
    },
  };
}

/**
 * Subscribes to Go Control Plane / Archive SSE event stream in `live` and `replay` modes.
 * Cleanly marks `ended` when the archive stream sends `event: end` (zero error/reconnect spam).
 * Keeps SSE idle in `fixture` mode.
 */
export function useRunEventStream(runId: string | null, missionId: string, epoch = 0) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const sse = useAporiaStore((s) => s.sse);
  const ingestRunEvent = useAporiaStore((s) => s.ingestRunEvent);
  const setSseStatus = useAporiaStore((s) => s.setSseStatus);
  const queryClient = useQueryClient();
  const [nonce, setNonce] = useState(0);

  const reconnect = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!runId) {
      setSseStatus({ state: 'idle', runId: null });
      return;
    }

    if (healthMode === 'fixture') {
      setSseStatus({ state: 'offline_fixture', runId });
      return;
    }

    setSseStatus({ state: 'connecting', runId, lastSeq: null, lastEventAt: null });
    const cache =
      healthMode === 'live'
        ? createRunStreamCache(queryClient, runId, missionId, apiBase, (patch) => {
            setSseStatus(patch);
          })
        : null;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    queueMicrotask(() => {
      if (disposed) return;
      unsubscribe = subscribeRunEvents(
        runId,
        (ev) => {
          if (ev.run_id !== runId) return;
          if (cache) {
            cache.event(ev);
          } else ingestRunEvent(ev);
        },
        undefined,
        {
          apiBase,
          onStatusChange: (status) => {
            setSseStatus({ state: status, runId });
          },
          onEnd: (endPayload) => {
            if (cache) cache.end();
            else void queryClient.invalidateQueries({
              queryKey: ['archive-run-events', runId, apiBase], exact: true,
            }, { cancelRefetch: false });
            setSseStatus({
              state: 'ended',
              runId,
              lastSeq: endPayload.last_sequence,
            });
          },
        },
      );
    });

    return () => {
      disposed = true;
      cache?.dispose();
      unsubscribe?.();
    };
  }, [apiBase, epoch, healthMode, ingestRunEvent, missionId, nonce, queryClient, runId, setSseStatus]);

  return {
    status: sse.state,
    lastSeq: sse.lastSeq,
    lastEventAt: sse.lastEventAt,
    reconnect,
  };
}

/* ============================================================
 * Replay Mode — Read-Only Archive API Hooks (`aporia serve`)
 * ============================================================ */

export function useArchiveRunsQuery() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  return useQuery<ArchiveRun[]>({
    queryKey: ['archive-runs', apiBase],
    queryFn: ({ signal }) => fetchArchiveRuns(apiBase, signal),
    enabled: healthMode === 'replay',
    staleTime: 10000,
  });
}

export function useArchiveRunDetailQuery(runId: string | null) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const enabled = healthMode === 'replay' && Boolean(runId);

  const runQuery = useQuery<ArchiveRun>({
    queryKey: ['archive-run', runId, apiBase],
    queryFn: ({ signal }) => fetchArchiveRun(runId!, apiBase, signal),
    enabled,
    staleTime: 30000,
  });

  const eventsQuery = useQuery<ArchiveEvent[]>({
    queryKey: ['archive-run-events', runId, apiBase],
    queryFn: ({ signal }) => fetchArchiveRunEvents(runId!, apiBase, signal),
    enabled,
    staleTime: 30000,
  });

  return {
    run: runQuery.data ?? null,
    events: eventsQuery.data ?? [],
    isFetching: runQuery.isFetching || eventsQuery.isFetching,
    error: runQuery.error ?? eventsQuery.error,
    refetch: () => {
      void runQuery.refetch();
      void eventsQuery.refetch();
    },
  };
}

export function useArchiveArtifactsQuery() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  return useQuery<ArchiveArtifact[]>({
    queryKey: ['archive-artifacts', apiBase],
    queryFn: ({ signal }) => fetchArchiveArtifacts(apiBase, signal),
    enabled: healthMode === 'replay',
    staleTime: 10000,
  });
}

export function useArchiveArtifactDetailQuery(hash: string | null) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  return useQuery<ArchiveArtifact>({
    queryKey: ['archive-artifact', hash, apiBase],
    queryFn: ({ signal }) => fetchArchiveArtifact(hash!, apiBase, signal),
    enabled: healthMode === 'replay' && Boolean(hash),
    staleTime: 60000,
  });
}

export function useArtifactContentQuery(hash: string | null) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  return useQuery<ArtifactContentResponse>({
    queryKey: ['artifact-content', hash, apiBase],
    queryFn: ({ signal }) => fetchArtifactContent(hash!, apiBase, signal),
    enabled: healthMode === 'live' && Boolean(hash),
    staleTime: 60000,
  });
}

/* ============================================================
 * Live Control-Plane Hooks (NEVER mixes fake fixtures in live mode)
 * ============================================================ */

export function useMissionsQuery() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const storeMissions = useAporiaStore((s) => s.missions);
  const isLive = healthMode === 'live';

  const query = useQuery<Mission[]>({
    queryKey: ['missions', apiBase],
    queryFn: ({ signal }) => fetchMissions(apiBase, signal),
    enabled: isLive,
    staleTime: 30000,
  });

  const missions = useMemo<Mission[]>(
    () => selectLiveMissions(healthMode, query.data, storeMissions),
    [healthMode, query.data, storeMissions],
  );

  return {
    missions,
    source: isLive ? ('live_api' as const) : healthMode === 'replay' ? ('replay_archive' as const) : ('fixture_local' as const),
    isLive,
    isLoading: isLive && query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useRunEventsQuery(runId: string | null, options?: FetchRunEventsOptions) {
  const client = useQueryClient();
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const isLive = healthMode === 'live';
  const tail = options?.tail;
  const exclude = options?.exclude;
  const excludeKey = exclude ? exclude.join(',') : undefined;
  const isCustomTail = tail !== undefined && tail !== DEFAULT_RUN_EVENTS_TAIL;

  return useQuery<StorageEvent[]>({
    queryKey: isCustomTail
      ? ['run-events', runId, apiBase, 'tail', tail]
      : ['run-events', runId, apiBase],
    queryFn: async ({ signal, queryKey }) => {
      const snapshot = await fetchRunEvents(runId!, apiBase, signal, {
        tail: tail ?? DEFAULT_RUN_EVENTS_TAIL,
        ...(excludeKey !== undefined ? { exclude: excludeKey ? excludeKey.split(',') : [] } : {}),
      });
      const streamed = client.getQueryData<StorageEvent[]>(queryKey);
      if (!streamed?.length) return snapshot;
      const unique = new Map<string, StorageEvent>();
      for (const row of snapshot) {
        if (!EXCLUDED_DELTA_SET.has(row.event_type)) unique.set(row.event_id, row);
      }
      for (const row of streamed) {
        if (!EXCLUDED_DELTA_SET.has(row.event_type)) unique.set(row.event_id, row);
      }
      const merged = [...unique.values()].sort((a, b) => a.sequence - b.sequence);
      const cap = isCustomTail && tail! > 0 ? tail! : MAX_RUN_EVENTS_IN_MEMORY;
      return merged.length > cap ? merged.slice(-cap) : merged;
    },
    initialData: isCustomTail
      ? () => {
          const cached = client.getQueryData<StorageEvent[]>(['run-events', runId, apiBase]);
          return cached && cached.length > 0 ? cached.slice(-tail!) : undefined;
        }
      : undefined,
    enabled: isLive && Boolean(runId),
    staleTime: 30000,
  });
}

export function useMissionSessionsQuery(missionId: string | null, runId?: string | null) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const storeSessions = useAporiaStore((s) => s.sessions);
  const client = useQueryClient();
  const isLive = healthMode === 'live';

  const query = useQuery<AgentSession[]>({
    queryKey: ['mission-sessions', missionId, apiBase],
    queryFn: async ({ signal }) => {
      const snapshot = await fetchMissionSessions(missionId!, apiBase, signal);
      const ledger = client.getQueryData<StorageEvent[]>(['run-events', runId, apiBase]);
      if (!ledger?.length) return snapshot;
      let maxSessionSeq = 0;
      for (const s of snapshot) {
        for (const st of s.steps ?? []) {
          if (st.seq > maxSessionSeq) maxSessionSeq = st.seq;
        }
      }
      const deltas = ledger.filter(
        (ev) =>
          ev.sequence > maxSessionSeq &&
          (ev.event_type.startsWith('session.') ||
            ev.event_type === 'usage' ||
            ev.event_type === 'bridge.usage' ||
            ev.event_type.startsWith('finding.') ||
            ev.event_type === 'verifier.finding_promoted'),
      );
      return deltas.length > 0 ? deltas.reduce(applySseEventToSessions, snapshot) : snapshot;
    },
    enabled: isLive && Boolean(missionId),
    staleTime: 30000,
  });

  const eventsQuery = useRunEventsQuery(isLive && runId ? runId : null);

  const sessions = useMemo<AgentSession[]>(() => {
    if (isLive) {
      const liveRows = query.data ?? [];
      const liveEvents = eventsQuery.data ?? [];
      return liveRows.map((s) => ({
        ...s,
        subtitle: s.subtitle ?? `${s.role} · ${s.updated_at ? s.updated_at.slice(11, 19) : s.session_id}`,
        unread: s.unread ?? 0,
        steps:
          Array.isArray(s.steps) && s.steps.length > 0
            ? s.steps
            : projectEventsToTranscriptSteps(liveEvents, s.session_id, s.role),
      }));
    }
    return missionId ? storeSessions.filter((s) => s.mission_id === missionId) : storeSessions;
  }, [eventsQuery.data, isLive, missionId, query.data, storeSessions]);

  return {
    sessions,
    isLive,
    isLoading: isLive && query.isLoading,
    isFetching: query.isFetching || eventsQuery.isFetching,
    error: query.error ?? eventsQuery.error,
    refetch: () => {
      void query.refetch();
      if (runId) void eventsQuery.refetch();
    },
  };
}

export function useSessionSteerMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      runId,
      sessionId,
      text,
    }: {
      runId: string;
      sessionId: string;
      text: string;
    }) => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用真实人工纠偏接口');
      }
      await postSessionSteer(runId, sessionId, text, apiBase);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['mission-sessions'] }),
        queryClient.invalidateQueries({ queryKey: ['run-events', runId] }),
        queryClient.invalidateQueries({ queryKey: ['missions'] }),
      ]);
    },
  });
}

export function useCreateMissionMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: CreateMissionPayload): Promise<Mission> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用 POST /api/v1/missions 启动真实任务');
      }
      const created = await postCreateMission(payload, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['missions'] });
      return created;
    },
  });
}

export function useMissionControlMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['mission-action', apiBase],
    mutationFn: async ({ runId, action }: { runId: string; action: 'pause' | 'resume' | 'abort' }) => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可执行实时暂停 / 恢复 / 熔断');
      }
      await postMissionControl(runId, action, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['missions'] });
    },
  });
}

export function useDeleteMissionMutation() {
  const live = useAporiaStore((s) => s.health.mode === 'live');
  const base = useAporiaStore((s) => s.settings.api_base_url);
  const client = useQueryClient();
  return useMutation({
    mutationKey: ['mission-action', base],
    mutationFn: async (mission: Mission) => {
      if (!live) throw new Error('删除任务需要 Live 控制面');
      await deleteMission(mission.mission_id, base);
    },
    onSuccess: async (_, mission) => {
      const missionsKey = ['missions', base];
      await client.cancelQueries({ queryKey: missionsKey, exact: true });
      client.setQueryData<Mission[]>(missionsKey, (rows) =>
        rows?.filter((m) => m.mission_id !== mission.mission_id));
      const state = useAporiaStore.getState();
      if (state.settings.api_base_url === base && state.activeMissionId === mission.mission_id) state.exitMission();
      for (const key of ['mission-sessions', 'traffic', 'findings', 'approvals']) {
        client.removeQueries({ queryKey: [key, mission.mission_id, base], exact: true });
      }
      for (const key of ['run-events', 'cognitive-graph']) {
        client.removeQueries({ queryKey: [key, mission.run_id, base], exact: true });
      }
      await Promise.all([missionsKey, ...['traffic', 'findings', 'approvals'].map((key) => [key, 'all', base])]
        .map((queryKey) => client.invalidateQueries({ queryKey, exact: true })));
    },
  });
}

export function useContinueRunMutation() {
  const live = useAporiaStore((s) => s.health.mode === 'live');
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const client = useQueryClient();

  return useMutation({
    mutationKey: ['mission-action', apiBase],
    mutationFn: async ({
      runId,
      payload,
    }: {
      runId: string;
      missionId?: string;
      payload?: ContinueMissionPayload;
    }): Promise<Mission> => {
      if (!live) throw new Error('断点继续任务需要 Live 控制面');
      return postContinueRun(runId, payload ?? {}, apiBase);
    },
    onSuccess: async (continued, vars) => {
      const missionsKey = ['missions', apiBase];
      client.setQueryData<Mission[]>(missionsKey, (rows) => {
        if (!Array.isArray(rows)) return [continued];
        const idx = rows.findIndex(
          (m) => m.mission_id === continued.mission_id || m.run_id === continued.run_id,
        );
        if (idx === -1) return [continued, ...rows];
        const next = rows.slice();
        next[idx] = { ...next[idx], ...continued };
        return next;
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: missionsKey, exact: true }),
        client.invalidateQueries({ queryKey: ['mission-sessions'] }),
        client.invalidateQueries({ queryKey: ['cognitive-graph', vars.runId, apiBase], exact: true }),
        client.invalidateQueries({ queryKey: ['run-events', vars.runId, apiBase], exact: true }),
      ]);
    },
  });
}

export function useRetryMissionMutation() {
  const live = useAporiaStore((s) => s.health.mode === 'live');
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const client = useQueryClient();

  return useMutation({
    mutationKey: ['mission-action', apiBase],
    mutationFn: async ({
      missionId,
      payload,
    }: {
      missionId: string;
      runId?: string;
      payload?: RetryMissionPayload;
    }): Promise<Mission> => {
      if (!live) throw new Error('重试任务需要 Live 控制面');
      return postRetryMission(missionId, payload ?? {}, apiBase);
    },
    onSuccess: async (created) => {
      const missionsKey = ['missions', apiBase];
      client.setQueryData<Mission[]>(missionsKey, (rows) => {
        if (!Array.isArray(rows)) return [created];
        return [created, ...rows.filter((m) => m.mission_id !== created.mission_id)];
      });
      await client.invalidateQueries({ queryKey: missionsKey, exact: true });
    },
  });
}

export function useAddScopeRuleMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      missionId,
      rule,
    }: {
      missionId: string;
      rule: Omit<ScopeRule, 'id'>;
    }): Promise<ScopeRule> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可提交 Scope 白名单变更');
      }
      const created = await postMissionScopeRule(missionId, rule, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['missions'] });
      return created;
    },
  });
}

export function useDeleteScopeRuleMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ missionId, ruleId }: { missionId: string; ruleId: string }) => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可删除 Scope 白名单规则');
      }
      await deleteMissionScopeRuleApi(missionId, ruleId, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['missions'] });
    },
  });
}

export function useApprovalsQuery(missionId?: string) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const storeApprovals = useAporiaStore((s) => s.approvals);
  const isLive = healthMode === 'live';

  const query = useQuery<ApprovalRequest[]>({
    queryKey: ['approvals', missionId ?? 'all', apiBase],
    queryFn: ({ signal }) => fetchApprovals(apiBase, missionId, signal),
    enabled: isLive,
    staleTime: 30000,
  });

  const approvals = useMemo<ApprovalRequest[]>(() => {
    if (isLive) {
      return query.data ?? [];
    }
    return missionId ? storeApprovals.filter((a) => a.mission_id === missionId) : storeApprovals;
  }, [isLive, missionId, query.data, storeApprovals]);

  return {
    approvals,
    source: isLive ? ('live_api' as const) : ('fixture_local' as const),
    isLive,
    isLoading: isLive && query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useDecideApprovalMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      approvalId,
      decision,
      note,
    }: {
      approvalId: string;
      decision: 'approved' | 'denied';
      note?: string;
    }): Promise<ApprovalRequest> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可提交真实审批裁决');
      }
      const updated = await postApprovalDecision(approvalId, decision, note, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
      return updated;
    },
  });
}

export function useProvidersQuery() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const storeProfiles = useAporiaStore((s) => s.llmProfiles);
  const isLive = healthMode === 'live';

  const query = useQuery<LLMProfile[]>({
    queryKey: ['providers', apiBase],
    queryFn: ({ signal }) => fetchProviders(apiBase, signal),
    enabled: isLive,
    staleTime: 30000,
  });

  const providers = useMemo<LLMProfile[]>(() => {
    if (isLive) {
      return query.data ?? [];
    }
    return storeProfiles;
  }, [isLive, query.data, storeProfiles]);

  return {
    providers,
    source: isLive ? ('live_api' as const) : ('fixture_local' as const),
    isLive,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useCreateProviderMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: CreateProviderPayload): Promise<LLMProfile> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用 POST /api/v1/providers');
      }
      const created = await postCreateProvider(payload, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['providers'] });
      return created;
    },
  });
}

export function usePatchProviderMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: PatchProviderPayload;
    }): Promise<LLMProfile> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用 PATCH /api/v1/providers/{id}');
      }
      const updated = await patchProvider(id, payload, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['providers'] });
      return updated;
    },
  });
}

export function useDeleteProviderMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用 DELETE /api/v1/providers/{id}');
      }
      await deleteProviderApi(id, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['providers'] });
    },
  });
}

export function useSetDefaultProviderMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string): Promise<LLMProfile> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用 POST /api/v1/providers/{id}/default');
      }
      const updated = await postSetDefaultProvider(id, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['providers'] });
      return updated;
    },
  });
}

export function useTestProviderMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (providerId: string): Promise<ProviderTestResult> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可调用后端真实连通性测试');
      }
      const res = await postTestProvider(providerId, apiBase);
      await queryClient.invalidateQueries({ queryKey: ['providers'] });
      return res;
    },
  });
}

/**
 * Fetches cognitive graph snapshot from `GET /api/v1/runs/:runId/graph` when live;
 * falls back cleanly to local Mission snapshot when in Fixture/Replay mode.
 */
export function useCognitiveGraphQuery(mission: Mission) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const isLive = healthMode === 'live';

  const query = useQuery<CognitiveGraphSnapshot>({
    queryKey: ['cognitive-graph', mission.run_id, apiBase],
    queryFn: ({ signal }) => fetchCognitiveGraph(mission.run_id, apiBase, signal),
    enabled: isLive,
    staleTime: 30000,
  });

  const graph = useMemo<CognitiveGraphSnapshot>(() => {
    if (isLive && query.data) {
      return query.data;
    }
    return {
      run_id: mission.run_id,
      current_seq: mission.current_seq,
      facts: mission.facts,
      hypotheses: mission.hypotheses,
      findings: mission.findings,
      assets: mission.assets,
      tasks: mission.tasks,
    };
  }, [isLive, mission, query.data]);

  return {
    graph,
    source: isLive && query.data ? ('live_api' as const) : ('fixture_fallback' as const),
    isLive,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

/**
 * Fetches MITM HTTP traffic from `GET /api/v1/traffic` (or `/missions/:id/traffic`) when live.
 * Never mixes fake fixture traffic in live mode.
 */
export function useTrafficQuery(missionId?: string) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const storeTraffic = useAporiaStore((s) => s.traffic);
  const isLive = healthMode === 'live';

  const query = useQuery<TrafficExchange[]>({
    queryKey: ['traffic', missionId ?? 'all', apiBase],
    queryFn: ({ signal }) => fetchTrafficExchanges(apiBase, missionId, signal),
    enabled: isLive,
    staleTime: 30000,
  });

  const flows = useMemo<TrafficExchange[]>(() => {
    if (isLive) {
      return query.data ?? [];
    }
    return missionId
      ? storeTraffic.filter((t) => t.mission_id === missionId)
      : storeTraffic;
  }, [isLive, missionId, query.data, storeTraffic]);

  return {
    flows,
    source: isLive && query.data ? ('live_api' as const) : ('fixture_fallback' as const),
    isLive,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

/**
 * Fetches vulnerability findings from `GET /api/v1/findings` (or `/missions/:id/findings`)
 * when live. Never mixes fake fixture findings in live mode.
 */
export function useFindingsQuery(missionId?: string) {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const storeMissions = useAporiaStore((s) => s.missions);
  const isLive = healthMode === 'live';

  const query = useQuery<EvidenceFinding[]>({
    queryKey: ['findings', missionId ?? 'all', apiBase],
    queryFn: ({ signal }) => fetchFindings(apiBase, missionId, signal),
    enabled: isLive,
    staleTime: 30000,
  });

  const findings = useMemo<EvidenceFinding[]>(() => {
    if (isLive) {
      return query.data ?? [];
    }
    if (missionId) {
      return storeMissions.find((m) => m.mission_id === missionId)?.findings ?? [];
    }
    return storeMissions.flatMap((m) => m.findings);
  }, [isLive, missionId, query.data, storeMissions]);

  return {
    findings,
    source: isLive ? ('live_api' as const) : ('fixture_local' as const),
    isLive,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useVerifyFindingMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (findingId: string): Promise<EvidenceFinding> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可触发确定性验证/复测');
      }
      const updated = await postVerifyFinding(findingId, apiBase);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['findings'] }),
        queryClient.invalidateQueries({ queryKey: ['missions'] }),
        queryClient.invalidateQueries({ queryKey: ['cognitive-graph'] }),
      ]);
      return updated;
    },
  });
}

export function useAdjudicateFindingMutation() {
  const healthMode = useAporiaStore((s) => s.health.mode);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      findingId,
      verdict,
      note,
    }: {
      findingId: string;
      verdict: FindingAdjudicationVerdict;
      note?: string;
    }): Promise<EvidenceFinding> => {
      if (healthMode !== 'live') {
        throw new Error('仅 Live 控制面模式可提交漏洞人工裁决');
      }
      const updated = await postAdjudicateFinding(findingId, verdict, note, apiBase);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['findings'] }),
        queryClient.invalidateQueries({ queryKey: ['missions'] }),
        queryClient.invalidateQueries({ queryKey: ['cognitive-graph'] }),
      ]);
      return updated;
    },
  });
}
