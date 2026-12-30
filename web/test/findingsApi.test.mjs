import { afterEach, expect, test } from 'bun:test';
import { fetchFindings } from '../src/api/client.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('fetchFindings requests global and mission-scoped vulnerability findings endpoints', async () => {
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return Response.json([]);
  };

  await fetchFindings('/api/v1');
  await fetchFindings('/api/v1', 'msn-fincore-01');

  expect(seen).toEqual([
    '/api/v1/findings',
    '/api/v1/missions/msn-fincore-01/findings',
  ]);
});
