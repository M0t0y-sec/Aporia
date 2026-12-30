import { afterEach, expect, test } from 'bun:test';
import {
  deleteMissionScopeRuleApi,
  deleteProviderApi,
  fetchMissionReportMarkdown,
  fetchMissionSessions,
  patchProvider,
  postAdjudicateFinding,
  postMissionScopeRule,
  postSessionSteer,
  postSetDefaultProvider,
  postVerifyFinding,
} from '../src/api/client.ts';
import { projectEventsToTranscriptSteps, selectLiveMissions } from '../src/api/queries.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('Sessions API & steering contract call expected live endpoints', async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json([]);
  };

  await fetchMissionSessions('msn-alpha', '/api/v1');
  await postSessionSteer('run-alpha', 'sess-worker-1', 'focus on /api/export', '/api/v1');

  expect(calls).toEqual([
    { url: '/api/v1/missions/msn-alpha/sessions', method: 'GET', body: undefined },
    {
      url: '/api/v1/runs/run-alpha/sessions/sess-worker-1/steer',
      method: 'POST',
      body: { text: 'focus on /api/export' },
    },
  ]);
});

test('projectEventsToTranscriptSteps projects tool_call artifact_ref and operator steer cleanly', () => {
  const steps = projectEventsToTranscriptSteps(
    [
      {
        sequence: 2,
        event_id: 'ev-2',
        run_id: 'run-alpha',
        event_type: 'worker.tool_result',
        epoch: 0,
        created_at: '2026-12-25T14:00:02Z',
        payload: {
          session_id: 'sess-w1',
          worker_id: 'wk-1',
          tool_name: 'http_request',
          command: 'GET https://api.example.lab/v1/items',
          status: 'ok',
          duration_ms: 42,
        },
        artifact_refs: [
          {
            artifact_hash: 'a'.repeat(64),
            byte_size: 256,
            preview: 'HTTP/1.1 200 OK',
            redaction_state: 'redacted',
          },
        ],
      },
      {
        sequence: 1,
        event_id: 'ev-1',
        run_id: 'run-alpha',
        event_type: 'operator.session_steered',
        epoch: 0,
        created_at: '2026-12-25T14:00:01Z',
        payload: { session_id: 'sess-w1', text: 'check auth header' },
      },
      {
        sequence: 3,
        event_id: 'ev-3',
        run_id: 'run-alpha',
        event_type: 'operator.session_steered',
        epoch: 0,
        created_at: '2026-12-25T14:00:03Z',
        payload: { session_id: 'sess-other', text: 'should not leak' },
      },
    ],
    'sess-w1',
    'worker',
  );

  expect(steps.map((s) => s.seq)).toEqual([1, 2]);
  expect(steps[0].kind).toBe('human');
  expect(steps[0].content).toBe('check auth header');
  expect(steps[1].kind).toBe('tool_call');
  expect(steps[1].artifact_ref?.artifact_hash).toBe('a'.repeat(64));
});

test('Report export, Scope Rules CRUD, and Finding verify/adjudicate match API contracts', async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (u.includes('/report?format=markdown')) {
      return new Response('# Pentest Report\n\nVerified findings: 1', {
        status: 200,
        headers: { 'Content-Type': 'text/markdown' },
      });
    }
    return Response.json({ ok: true });
  };

  const md = await fetchMissionReportMarkdown('msn-1', '/api/v1');
  expect(md).toContain('# Pentest Report');

  await postMissionScopeRule(
    'msn-1',
    { effect: 'allow', kind: 'domain', pattern: '*.lab.local', note: 'authorized' },
    '/api/v1',
  );
  await deleteMissionScopeRuleApi('msn-1', 'rule-9', '/api/v1');
  await postVerifyFinding('FND-01', '/api/v1');
  await postAdjudicateFinding('FND-01', 'refuted', 'false positive confirmed', '/api/v1');

  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    'GET /api/v1/missions/msn-1/report?format=markdown',
    'POST /api/v1/missions/msn-1/scope-rules',
    'DELETE /api/v1/missions/msn-1/scope-rules/rule-9',
    'POST /api/v1/findings/FND-01/verify',
    'POST /api/v1/findings/FND-01/adjudicate',
  ]);
  expect(calls[4].body).toEqual({ verdict: 'refuted', note: 'false positive confirmed' });
});

test('Provider PATCH / DELETE / default endpoints work and raw_api_key stays body-only', async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json({ id: 'prov-1' });
  };

  await patchProvider('prov-1', { model: 'gpt-4.1', raw_api_key: 'sk-ephemeral-test' }, '/api/v1');
  await postSetDefaultProvider('prov-1', '/api/v1');
  await deleteProviderApi('prov-1', '/api/v1');

  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    'PATCH /api/v1/providers/prov-1',
    'POST /api/v1/providers/prov-1/default',
    'DELETE /api/v1/providers/prov-1',
  ]);
  expect(calls[0].body).toEqual({ model: 'gpt-4.1', raw_api_key: 'sk-ephemeral-test' });
});

test('Live empty mission list NEVER falls back to fixture missions', () => {
  const fakeFixtures = [{ mission_id: 'fake-1' }];
  expect(selectLiveMissions('live', [], fakeFixtures)).toEqual([]);
  expect(selectLiveMissions('live', undefined, fakeFixtures)).toEqual([]);
  expect(selectLiveMissions('fixture', undefined, fakeFixtures)).toEqual(fakeFixtures);
  expect(selectLiveMissions('replay', undefined, fakeFixtures)).toEqual(fakeFixtures);
});
