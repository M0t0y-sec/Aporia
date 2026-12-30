import { afterEach, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { deleteMission, fetchMissions, fetchRunEvents } from '../src/api/client';
import { useAporiaStore } from '../src/store/useAporiaStore';
import { ApprovalsView } from '../src/views/ApprovalsView';
import { DashboardView } from '../src/views/DashboardView';
import { MissionCockpitView } from '../src/views/MissionCockpitView';
import { MissionActions } from '../src/components/ui/MissionActions';
import { SessionsWorkbenchView } from '../src/views/SessionsWorkbenchView';
import { ReplayTelemetryView } from '../src/views/ReplayTelemetryView';
import { trafficRequestUrl } from '../src/views/TrafficInspectorView';

const originalFetch = globalThis.fetch;
// React server rendering uses Zustand's initial snapshot through getServerSnapshot.
const initial = useAporiaStore.getInitialState();
const original = { ...initial };
const base = initial.settings.api_base_url;
const mission = {
  ...initial.missions[0], mission_id: 'm-live', run_id: 'r-live', name: '只读回归任务',
  goal: '核对记录', status: 'running', usage: { input_tokens: 16, cached_input_tokens: 4, uncached_input_tokens: 12, output_tokens: 3 },
  identities: [], assets: [], tasks: [], workers: [], facts: [], hypotheses: [], findings: [], events: [], turn_usage: [],
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function liveView(view, props = {}) {
  initial.health = { ...initial.health, mode: 'live', data_source: 'control_plane' };
  client.setQueryData(['missions', base], [mission]);
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
    React.createElement(view, props)));
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.assign(initial, original);
  client.clear();
});

test('DELETE encodes the mission ID, accepts JSON or empty success, and reports server conflicts', async () => {
  const calls = [];
  const responses = [Response.json({ ok: true }), new Response(null, { status: 204 }),
    Response.json({ error: 'abort first' }, { status: 409 })];
  globalThis.fetch = async (url, init) => {
    calls.push([url, init.method, init.body]);
    return responses.shift();
  };
  await deleteMission('id/a b', '/local/api/v1/');
  await deleteMission('id/a b', '/local/api/v1/');
  await expect(deleteMission('id/a b', '/local/api/v1/')).rejects.toThrow('409 abort first');
  expect(calls).toEqual(Array(3).fill(['/local/api/v1/missions/id%2Fa%20b', 'DELETE', undefined]));
});

test('a GET cancelled by an immediate remount never starts an HTTP request', async () => {
  const abort = new AbortController();
  let requests = 0;
  globalThis.fetch = async () => { requests++; return Response.json([]); };
  const abandoned = fetchMissions(base, abort.signal);
  abort.abort();
  await expect(abandoned).rejects.toThrow();
  await fetchMissions(base, new AbortController().signal);
  expect(requests).toBe(1);
});

test('fetchRunEvents uses bounded single tail request by default and supports explicit after cursor', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return Response.json([{ sequence: 3007, event_id: 'e-3007', event_type: 'system.note' }]);
  };
  const tailRows = await fetchRunEvents('a/b', '/api/v1');
  expect(tailRows).toHaveLength(1);
  const afterRows = await fetchRunEvents('a/b', '/api/v1', undefined, { after: 3000, limit: 50 });
  expect(afterRows).toHaveLength(1);
  expect(urls).toEqual([
    '/api/v1/runs/a%2Fb/events?tail=200&exclude=bridge.worker_delta',
    '/api/v1/runs/a%2Fb/events?after=3000&limit=50&exclude=bridge.worker_delta',
  ]);
});

test('Live audit table stays empty or renders only scoped decisions and recorded hashes', () => {
  expect(initial.auditChain.length).toBeGreaterThan(0);
  const key = ['approvals', mission.mission_id, base];
  client.setQueryData(key, []);
  const render = () => liveView(ApprovalsView, { missionId: mission.mission_id }).split('不可篡改审批审计哈希链').at(-1);
  const empty = render();
  expect(empty).toContain('暂无审批决策记录');
  expect(empty).not.toMatch(/apr-898|apr-899/);
  const approval = { ...initial.approvals[0], mission_id: mission.mission_id, status: 'denied' };
  client.setQueryData(key, [
    { ...approval, approval_id: 'actual-decision', audit_hash: '1234567890abcdef0123456789' },
    { ...approval, approval_id: 'decision-no-hash', audit_hash: '' },
    { ...approval, approval_id: 'pending-approval', status: 'pending' },
  ]);
  const filled = render();
  expect(filled).toContain('actual-decision');
  expect(filled).toContain('1234567890abcdef0123');
  expect(filled).toContain('未记录哈希');
  expect(filled).not.toMatch(/apr-898|apr-899|pending-approval/);
});

test('Live workbench uses generic prompts and renders tool output as escaped external text', () => {
  const model = 'unit-test-model';
  client.setQueryData(['mission-sessions', mission.mission_id, base], [{
    session_id: 'real-session', mission_id: mission.mission_id, run_id: mission.run_id,
    model, subtitle: model, name: '记录', role: 'worker', status: 'running', usage: mission.usage,
    target_asset: 'example.invalid', steps: [{
      id: 'tool', seq: 12, kind: 'tool_call', actor: 'worker', tool_status: 'ok',
      tool_output: '<untrusted_data byte_size="18">\n<script>x</script>\n</untrusted_data>',
      timestamp: '2026-01-02T03:04:05.123456789Z',
    }],
  }]);
  const html = liveView(SessionsWorkbenchView, { mission });
  expect(html).toContain('汇总当前已记录的证据');
  expect(html).not.toMatch(/FinCore|跨租户账本导出/i);
  expect(html.split(model)).toHaveLength(2);
  expect(html).toContain('不可信外部数据');
  expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  expect(html).not.toContain('untrusted_data');
  expect(html).toContain('03:04:05');
  expect(html).not.toContain('.123456789');
  for (const status of ['failed', 'aborted', 'completed']) {
    const closed = liveView(SessionsWorkbenchView, { mission: { ...mission, status } });
    expect(closed).toContain('任务已结束');
    expect(closed).not.toContain('<textarea');
    expect(closed).not.toContain('快捷提示');
  }
});

test('Live cockpit replay renders the selected run, including usage frames without turn_usage', () => {
  initial.loadedReplay = { source_name: 'wrong-import', events: [], format: 'foreign', invariants: [], errors: [] };
  const ev = { sequence: 25, event_id: 'real-event', run_id: mission.run_id, event_type: 'bridge.usage',
    epoch: 1, created_at: '2026-01-02T03:04:05Z', payload: { usage: mission.usage } };
  client.setQueryData(['run-events', mission.run_id, base], [ev]);
  const html = liveView(ReplayTelemetryView, { mission });
  expect(html).toContain('bridge.usage');
  expect(html).toContain('T1');
  expect(html).not.toMatch(/SIGMA-API-014|wrong-import|worker-tool-denied.jsonl|Authorized Fixture/);
});

test('status actions match every state and terminal worker snapshots never report active sessions', () => {
  for (const status of ['running', 'awaiting_approval', 'paused', 'failed', 'aborted', 'completed']) {
    const html = liveView(MissionActions, { mission: { ...mission, status } });
    const moving = ['running', 'awaiting_approval'].includes(status);
    expect(html.includes('>暂停<')).toBe(moving);
    expect(html.includes('>紧急中止<')).toBe(moving || status === 'paused');
    expect(html.includes('>删除<')).toBe(!moving);
  }
  client.setQueryData(['mission-sessions', mission.mission_id, base], [{
    session_id: 'old', name: '旧会话', role: 'worker', status: 'running', model: 'x', usage: mission.usage, steps: [],
  }]);
  const cockpit = liveView(MissionCockpitView, { mission: { ...mission, status: 'failed' } });
  const strip = cockpit.split('aria-label="分工协作状态"')[1].split('</button></div>')[0];
  expect(strip).toContain('执行失败');
  expect(strip).not.toMatch(/活跃会话 1|animate-pulse|var\(--sem-verified\).*rounded-full/);
});

test('dashboard gets model labels and recent ledger entries from Live data', () => {
  client.setQueryData(['providers', base], [{ model: 'local-observed-model' }]);
  client.setQueryData(['run-events', mission.run_id, base], [{
    event_id: 'real', event_type: 'audit.recorded', sequence: 7, payload: {}, created_at: '2026-01-02T00:00:00Z',
  }]);
  const html = liveView(DashboardView);
  expect(html).toContain('local-observed-model');
  expect(html).toContain('>19</div>');
  expect(html).toContain('暂无逐轮用量记录');
  expect(html).toContain('audit.recorded');
  expect(html).not.toMatch(/pi\/claude-sonnet-4|pi\/gpt-4\.1-mini|随后端迭代接入|活跃作战室/);
});

test('captured absolute URLs and schemes take precedence over matching mission targets', () => {
  const flow = { host: 'example.invalid:8000', path: '/p?q=1', request_raw: 'GET /p?q=1 HTTP/1.1' };
  expect(trafficRequestUrl(flow, ['http://example.invalid:8000/app'])).toBe('http://example.invalid:8000/p?q=1');
  expect(trafficRequestUrl({ ...flow, request_raw: 'GET https://example.invalid:8000/r HTTP/1.1' },
    ['http://example.invalid:8000'])).toBe('https://example.invalid:8000/r');
  expect(trafficRequestUrl({ ...flow, scheme: 'http' }, ['https://example.invalid:8000'])).toBe('http://example.invalid:8000/p?q=1');
  expect(trafficRequestUrl(flow, ['https://other.invalid'])).toBeUndefined();
});
