import { afterEach, expect, test } from 'bun:test';
import { probeControlPlane } from '../src/api/client.ts';

const originalFetch = globalThis.fetch;
const degraded = {
  go_control_plane: 'degraded', pi_bridge: 'mock_only',
  sqlite_wal: 'offline', docker_sandbox: 'disabled_v01',
};

afterEach(() => { globalThis.fetch = originalFetch; });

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
