import type { StorageEvent, SystemHealth } from '../types/aporia';

const DEFAULT_API_BASE = '/api/v1';

/**
 * Aporia Go Control Plane HTTP/SSE Adapter.
 * Strictly non-blocking: probes the Go control plane when requested,
 * never fakes live connectivity when the backend HTTP server is not yet running.
 */
export async function probeControlPlane(apiBase = DEFAULT_API_BASE): Promise<SystemHealth> {
  const checkedAt = new Date().toISOString();
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1400);
    const res = await fetch(`${apiBase}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    window.clearTimeout(timer);

    if (res.ok) {
      const data = (await res.json()) as Partial<SystemHealth>;
      return {
        mode: 'live',
        go_control_plane: data.go_control_plane ?? 'online',
        pi_bridge: data.pi_bridge ?? 'ready',
        sqlite_wal: data.sqlite_wal ?? 'healthy',
        docker_sandbox: data.docker_sandbox ?? 'disabled_v01',
        api_base_url: apiBase,
        last_checked: checkedAt,
      };
    }
  } catch {
    // Expected when Go control plane HTTP API is not yet started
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
