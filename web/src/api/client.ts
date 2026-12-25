import { hasPublicStatusFields, isArchiveHealth } from './publicHealth';
import type { StorageEvent, SystemHealth } from '../types/aporia';

const DEFAULT_API_BASE = '/api/v1';

type ReportedHealth = Pick<SystemHealth, 'go_control_plane' | 'pi_bridge' | 'sqlite_wal' | 'docker_sandbox'> & { mode?: 'live' | 'replay' };

function isReportedHealth(value: unknown): value is ReportedHealth {
  if (isArchiveHealth(value)) return true;
  if (!value || typeof value !== 'object' || !hasPublicStatusFields(value)) return false;
  const h = value as Partial<SystemHealth>;
  return (h.mode === undefined || h.mode === 'live')
    && (h.go_control_plane === 'online' || h.go_control_plane === 'degraded')
    && (h.pi_bridge === 'ready' || h.pi_bridge === 'mock_only' || h.pi_bridge === 'offline')
    && (h.sqlite_wal === 'healthy' || h.sqlite_wal === 'offline')
    && (h.docker_sandbox === 'active' || h.docker_sandbox === 'disabled_v01' || h.docker_sandbox === 'offline');
}

/**
 * Aporia Go Control Plane HTTP/SSE Adapter.
 * Strictly non-blocking: probes the Go control plane when requested,
 * never fakes live connectivity when the backend HTTP server is not yet running.
 */
export async function probeControlPlane(apiBase = DEFAULT_API_BASE): Promise<SystemHealth> {
  const checkedAt = new Date().toISOString();
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 1400);
  try {
    const res = await fetch(`${apiBase}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const data: unknown = res.ok ? await res.json() : null;
    if (isReportedHealth(data)) {
      return {
        mode: data.mode === 'replay' ? 'replay' : 'live',
        go_control_plane: data.go_control_plane,
        pi_bridge: data.pi_bridge,
        sqlite_wal: data.sqlite_wal,
        docker_sandbox: data.docker_sandbox,
        api_base_url: apiBase,
        last_checked: checkedAt,
      };
    }
  } catch {
    // Expected when Go control plane HTTP API is not yet started
  } finally {
    globalThis.clearTimeout(timer);
  }

  return {
    mode: 'fixture',
    go_control_plane: 'offline_fixture',
    pi_bridge: 'mock_only',
    sqlite_wal: 'offline',
    docker_sandbox: 'disabled_v01',
    api_base_url: apiBase,
    last_checked: checkedAt,
  };
}

/**
 * Subscribe to Go Control Plane SSE event stream (`GET /api/v1/runs/:runId/events/stream`).
 * Returns an unsubscribe handle.
 */
export function subscribeRunEvents(
  runId: string,
  onEvent: (event: StorageEvent) => void,
  onStatus?: (connected: boolean) => void,
  apiBase = DEFAULT_API_BASE,
): () => void {
  const url = `${apiBase}/runs/${encodeURIComponent(runId)}/events/stream`;
  const source = new EventSource(url);

  source.onopen = () => onStatus?.(true);
  source.onerror = () => onStatus?.(false);
  source.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as StorageEvent;
      if (parsed && typeof parsed.event_id === 'string') {
        onEvent(parsed);
      }
    } catch {
      // Ignore malformed keepalive frames
    }
  };

  return () => {
    source.close();
  };
}
