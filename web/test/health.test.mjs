import { afterEach, expect, test } from 'bun:test';
import { probeControlPlane } from '../src/api/client.ts';
import archiveExample from '../../contracts/fixtures/archive-api.json';
import liveExample from '../../contracts/fixtures/control-plane-health.json';

const originalFetch = globalThis.fetch;
const degraded = {
  go_control_plane: 'degraded', pi_bridge: 'mock_only',
  sqlite_wal: 'offline', docker_sandbox: 'disabled_v01',
};

afterEach(() => { globalThis.fetch = originalFetch; });

test('the shared health fixtures preserve their reported modes and component states', async () => {
  for (const health of [archiveExample.health, liveExample]) {
    globalThis.fetch = async () => Response.json(health);
    const observed = await probeControlPlane();
    expect(observed.mode).toBe(health.mode);
    for (const field of ['go_control_plane', 'pi_bridge', 'sqlite_wal', 'docker_sandbox']) {
      expect(observed[field]).toBe(health[field]);
    }
  }
});

test('rejects mixed modes and private or malformed metadata', async () => {
  const archive = archiveExample.health;
  const { trace_integrity, ...incomplete } = archive;
  const { mode, ...unlabelled } = archive;
  for (const body of [
    incomplete, unlabelled, { ...archive, mode: 'live' }, { ...archive, pi_bridge: 'ready' },
    { ...liveExample, data_source: 'local_fixture' },
    { ...archive, run_count: -1 }, { ...liveExample, api_key: 'test-marker' },
    { ...archive, constructor: 'test-marker' }, { ...liveExample, api_base_url: '/api/v1?key=test-marker' },
    { ...liveExample, last_checked: '2026-01-01 (test-marker)' },
  ]) {
    globalThis.fetch = async () => Response.json(body);
    const observed = await probeControlPlane();
    expect(observed.mode).toBe('fixture');
    expect(JSON.stringify(observed)).not.toContain('test-marker');
  }
});

test('reports the observed component states, including degraded service', async () => {
  globalThis.fetch = async () => Response.json(degraded);
  expect(await probeControlPlane()).toMatchObject({ ...degraded, mode: 'live' });
});

test('incomplete, unknown and fixture responses cannot mark the console live', async () => {
  for (const body of [{}, null, { ...degraded, sqlite_wal: 'unknown' }, { ...degraded, mode: 'fixture' }]) {
    globalThis.fetch = async () => Response.json(body);
    expect((await probeControlPlane()).mode).toBe('fixture');
  }
});

test('the deadline includes reading the response body', async () => {
  globalThis.fetch = async (_url, { signal }) => ({
    ok: true,
    json: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  expect((await probeControlPlane()).mode).toBe('fixture');
});
