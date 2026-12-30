import { afterEach, expect, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createRunStreamCache } from '../src/api/queries.ts';
import { subscribeRunEvents } from '../src/api/client.ts';

const originalEventSource = globalThis.EventSource;
const originalFetch = globalThis.fetch;

class MockEventSource {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.closed = false;
    this.listeners = new Map();
    this.onopen = null;
    this.onerror = null;
    this.onmessage = null;
    MockEventSource.instances.push(this);
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter((x) => x !== fn));
  }
  emit(type, event) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  close() {
    this.closed = true;
  }
}

afterEach(() => {
  globalThis.EventSource = originalEventSource;
  globalThis.fetch = originalFetch;
  MockEventSource.instances = [];
});

test('closes EventSource cleanly on event: end and ignores subsequent error events', () => {
  globalThis.EventSource = MockEventSource;
  const received = [];
  const statuses = [];
  let endPayload = null;

  subscribeRunEvents(
    'run-archive-1',
    (ev) => received.push(ev),
    (connected) => statuses.push(connected ? 'bool:open' : 'bool:error'),
    {
      apiBase: '/api/v1',
      onStatusChange: (s) => statuses.push(s),
      onEnd: (p) => { endPayload = p; },
    },
  );

  const es = MockEventSource.instances[0];
  expect(es.url).toBe('/api/v1/runs/run-archive-1/events/stream');
  es.onopen?.();
  es.onmessage?.({
    lastEventId: '3',
    data: JSON.stringify({
      sequence: 3,
      event_id: 'ev-3',
      run_id: 'run-archive-1',
      event_type: 'run.completed',
      epoch: 0,
      payload: { actor: 'controller' },
      created_at: '2026-12-25T10:00:00.000Z',
    }),
  });
  es.emit('end', { lastEventId: '3', data: '{"last_sequence":3}' });
  // Trigger a late error callback as browsers can do during close — must NOT mark error
  es.onerror?.();

  expect(es.closed).toBe(true);
  expect(received).toHaveLength(1);
  expect(endPayload).toEqual({ last_sequence: 3 });
  expect(statuses).toContain('ended');
  expect(statuses).not.toContain('error');
  expect(statuses).not.toContain('bool:error');
});

test('resumes archive stream with Last-Event-ID header and treats 204 as clean end', async () => {
  let capturedHeaders = null;
  globalThis.fetch = async (_url, init) => {
    capturedHeaders = init.headers;
    return new Response(null, { status: 204 });
  };

  let ended = null;
  const statuses = [];
  subscribeRunEvents(
    'run-archive-2',
    () => {},
    undefined,
    {
      apiBase: '/api/v1',
      lastEventId: 7,
      onStatusChange: (s) => statuses.push(s),
      onEnd: (p) => { ended = p; },
    },
  );

  await new Promise((r) => setTimeout(r, 20));
  expect(capturedHeaders['Last-Event-ID']).toBe('7');
  expect(ended).toEqual({ last_sequence: 7 });
  expect(statuses).toEqual(['ended']);
});

test('parses resumed SSE chunks and stops cleanly on event: end', async () => {
  const sseBody = [
    'id: 4',
    `data: ${JSON.stringify({
      sequence: 4,
      event_id: 'ev-4',
      run_id: 'run-archive-3',
      event_type: 'worker.step',
      epoch: 0,
      payload: { actor: 'worker' },
      created_at: '2026-12-25T10:00:00.000Z',
    })}`,
    '',
    'id: 4',
    'event: end',
    'data: {"last_sequence":4}',
    '',
    '',
  ].join('\n');

  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseBody));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );

  const events = [];
  let endPayload = null;
  const statuses = [];
  subscribeRunEvents(
    'run-archive-3',
    (ev) => events.push(ev),
    undefined,
    {
      apiBase: '/api/v1',
      lastEventId: 3,
      onStatusChange: (s) => statuses.push(s),
      onEnd: (p) => { endPayload = p; },
    },
  );

  await new Promise((r) => setTimeout(r, 30));
  expect(events.map((e) => e.event_id)).toEqual(['ev-4']);
  expect(endPayload).toEqual({ last_sequence: 4 });
  expect(statuses).toEqual(['connected', 'ended']);
});

function streamFixture() {
  const base = '/test';
  const run = 'run-a';
  const missionId = 'mission-a';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const cache = createRunStreamCache(client, run, missionId, base);
  const fetches = new Map();
  const unsubs = [];
  let cancelled = 0;

  function observe(key, initial, read = () => client.getQueryData(key)) {
    client.setQueryData(key, initial);
    const watcher = new QueryObserver(client, {
      queryKey: key,
      queryFn: async ({ signal }) => {
        const name = key.join('/');
        fetches.set(name, (fetches.get(name) ?? 0) + 1);
        signal.addEventListener('abort', () => { cancelled++; }, { once: true });
        return await read();
      },
    });
    unsubs.push(watcher.subscribe(() => {}));
    return watcher;
  }

  const stop = subscribeRunEvents(run, cache.event, undefined, { apiBase: base, onEnd: cache.end });
  const source = MockEventSource.instances.at(-1);
  function emit(seq, type, payload = {}) {
    const row = { run_id: run, event_id: 'e-' + seq, sequence: seq, event_type: type, epoch: 1,
      payload, created_at: new Date(Date.UTC(2026, 1, 1) + seq).toISOString() };
    source.emit('storage_event', { data: JSON.stringify(row), lastEventId: String(seq) });
  }
  return {
    client, cache, base, run, missionId, fetches, observe, emit,
    get cancelled() { return cancelled; },
    end: () => source.emit('end', { data: '{}' }),
    close() { stop(); cache.dispose(); unsubs.forEach((f) => f()); client.clear(); },
  };
}

test('150 storage frames and duplicate end reconcile once after an in-flight GET, with zero cancelled reads', async () => {
  globalThis.EventSource = MockEventSource;
  const f = streamFixture();
  const { base, run, missionId } = f;
  const usage = { input_tokens: 0, cached_input_tokens: 0, uncached_input_tokens: 0, output_tokens: 0 };
  const graph = { run_id: run, current_seq: 0, facts: [], hypotheses: [], assets: [], tasks: [], findings: [] };
  const sessionKey = ['mission-sessions', missionId, base];
  const ledgerKey = ['run-events', run, base];
  const missionsKey = ['missions', base];
  const missionRows = [{ mission_id: missionId, run_id: run, current_seq: 0, usage, events: [] }];
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  try {
    const missions = f.observe(missionsKey, missionRows, async () => { await waiting; return missionRows; });
    f.observe(sessionKey, [{ session_id: 'worker', run_id: run, role: 'worker', status: 'running', usage, steps: [] }]);
    f.observe(ledgerKey, []);
    f.observe(['cognitive-graph', run, base], graph);
    f.observe(['traffic', missionId, base], []);
    f.observe(['findings', 'all', base], []);
    f.observe(['approvals', missionId, base], []);
    f.observe(['traffic', 'mission-other', base], []);
    f.observe(['missions', '/other-host'], []);
    const pending = missions.refetch();
    for (let i = 1; i <= 150; i++) {
      switch (i % 5) {
        case 0: f.emit(i, 'usage', { session_id: 'worker', usage: { ...usage, input_tokens: 2 } }); break;
        case 1: f.emit(i, 'session.step', { session_id: 'worker', step: { id: 'step-' + i, kind: 'message' } }); break;
        case 2: f.emit(i, 'traffic.captured'); break;
        case 3: f.emit(i, 'finding.created'); break;
        default: f.emit(i, 'mission.status_changed', { status: 'running' });
      }
    }
    f.emit(150, 'usage', { session_id: 'worker', usage: { ...usage, input_tokens: 2 } });
    f.cache.flushBatch();
    expect(f.client.getQueryData(ledgerKey)).toHaveLength(150);
    expect(f.client.getQueryData(sessionKey)[0].steps).toHaveLength(30);
    expect(f.client.getQueryData(sessionKey)[0].usage.input_tokens).toBe(60);
    expect(f.client.getQueryData(missionsKey)[0].usage.input_tokens).toBe(60);
    expect([...f.fetches.values()]).toEqual([1]);
    f.end();
    f.end();
    release();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 560));
    expect(f.cancelled).toBe(0);
    expect(f.fetches.get(missionsKey.join('/'))).toBe(2); // initial GET + final sync
    expect(f.fetches.get(ledgerKey.join('/'))).toBe(1);
    expect(f.fetches.size).toBe(7);
    expect([...f.fetches.values()].sort()).toEqual([1, 1, 1, 1, 1, 1, 2]);
    expect(f.fetches.has(['traffic', 'mission-other', base].join('/'))).toBe(false);
    expect(f.fetches.has(['missions', '/other-host'].join('/'))).toBe(false);
  } finally {
    release();
    f.close();
  }
});

test('bursts debounce on the trailing edge, then unmount discards a queued refresh', async () => {
  globalThis.EventSource = MockEventSource;
  const f = streamFixture();
  try {
    f.observe(['traffic', f.missionId, f.base], []);
    f.observe(['missions', f.base], []);
    f.observe(['run-events', f.run, f.base], []);
    f.emit(1, 'traffic.captured');
    await new Promise((resolve) => setTimeout(resolve, 300));
    f.emit(2, 'traffic.captured');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(f.fetches.size).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 420));
    expect([...f.fetches.entries()]).toEqual([[['traffic', f.missionId, f.base].join('/'), 1]]);
    f.emit(3, 'mission.status_changed');
    f.cache.dispose();
    await new Promise((resolve) => setTimeout(resolve, 520));
    expect([...f.fetches.values()]).toEqual([1]);
    expect(f.cancelled).toBe(0);
  } finally {
    f.close();
  }
});

test('historical usage and session updates leave hydrated terminal snapshots intact', () => {
  globalThis.EventSource = MockEventSource;
  const f = streamFixture();
  try {
    const key = ['mission-sessions', f.missionId, f.base];
    const usage = { input_tokens: 50, output_tokens: 10, cached_input_tokens: 20, uncached_input_tokens: 30 };
    const session = { session_id: 's', run_id: f.run, status: 'done', usage, steps: [], updated_at: '2026-02-01T00:00:00.009999999Z' };
    const mission = { mission_id: f.missionId, run_id: f.run, current_seq: 10, status: 'failed', usage };
    f.client.setQueryData(['missions', f.base], [mission]);
    f.client.setQueryData(key, [session]);
    f.emit(1, 'session.updated', { session: { session_id: 's', status: 'running' } });
    f.emit(3, 'bridge.usage', { session_id: 's', usage });
    f.emit(5, 'mission.status_changed', { status: 'running' });
    f.cache.flushBatch();
    expect(f.client.getQueryData(key)).toEqual([session]);
    expect(f.client.getQueryData(['missions', f.base])).toEqual([mission]);
    expect(f.client.getQueryData(['run-events', f.run, f.base])).toHaveLength(3);
  } finally {
    f.close();
  }
});

test('end supersedes a trailing batch still waiting for its initial GET', async () => {
  globalThis.EventSource = MockEventSource;
  const f = streamFixture();
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  try {
    const key = ['traffic', f.missionId, f.base];
    const watcher = f.observe(key, [], async () => { await waiting; return []; });
    const initial = watcher.refetch();
    f.emit(1, 'traffic.captured');
    await new Promise((resolve) => setTimeout(resolve, 550));
    f.end();
    release();
    await initial;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.fetches.get(key.join('/'))).toBe(2);
    expect(f.cancelled).toBe(0);
  } finally {
    release();
    f.close();
  }
});

test('distinct usage frames sharing a timestamp are each counted once', () => {
  globalThis.EventSource = MockEventSource;
  const f = streamFixture();
  try {
    const key = ['mission-sessions', f.missionId, f.base];
    const usage = { input_tokens: 2, output_tokens: 0, cached_input_tokens: 0, uncached_input_tokens: 2 };
    f.client.setQueryData(key, [{ session_id: 's', role: 'worker', run_id: f.run, usage, steps: [] }]);
    for (const sequence of [1, 2, 2]) f.cache.event({
      run_id: f.run, event_id: 'e-' + sequence, sequence, event_type: 'usage',
      created_at: '2026-02-01T00:00:00.999999999Z', payload: { session_id: 's', usage },
    });
    f.cache.flushBatch();
    expect(f.client.getQueryData(key)[0].usage.input_tokens).toBe(6);
  } finally {
    f.close();
  }
});
