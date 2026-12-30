import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fetchRunEvents } from '../src/api/client';
import { createRunStreamCache, MAX_RUN_EVENTS_IN_MEMORY } from '../src/api/queries';
import { useAporiaStore } from '../src/store/useAporiaStore';
import { MissionOverviewView } from '../src/views/MissionOverviewView';
import { ReplayTelemetryView } from '../src/views/ReplayTelemetryView';

const originalFetch = globalThis.fetch;
const initial = useAporiaStore.getInitialState();
const original = { ...initial };
const base = initial.settings.api_base_url;

afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.assign(initial, original);
});

describe('Performance regression guards', () => {
  test('500-event SSE burst (450 bridge.worker_delta) batches into <=5 setQueryData calls and drops deltas', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const run = 'run-perf-1';
    const missionId = 'm-perf-1';
    const eventsKey = ['run-events', run, base];
    const sessionsKey = ['mission-sessions', missionId, base];
    const missionsKey = ['missions', base];
    const usage = {
      input_tokens: 0,
      cached_input_tokens: 0,
      uncached_input_tokens: 0,
      output_tokens: 0,
    };

    client.setQueryData(eventsKey, []);
    client.setQueryData(sessionsKey, [
      { session_id: 'w1', run_id: run, role: 'worker', status: 'running', usage, steps: [] },
    ]);
    client.setQueryData(missionsKey, [
      { mission_id: missionId, run_id: run, current_seq: 0, usage, events: [] },
    ]);

    let setQueryDataCalls = 0;
    const origSet = client.setQueryData.bind(client);
    client.setQueryData = (...args) => {
      setQueryDataCalls += 1;
      return origSet(...args);
    };

    let statusBatchCalls = 0;
    const cache = createRunStreamCache(client, run, missionId, base, () => {
      statusBatchCalls += 1;
    });

    try {
      for (let i = 1; i <= 500; i++) {
        const isDelta = i <= 450;
        const evType = isDelta
          ? 'bridge.worker_delta'
          : i % 2 === 0
            ? 'usage'
            : 'session.step';
        const payload = isDelta
          ? { delta: 'tok' }
          : evType === 'usage'
            ? { session_id: 'w1', usage: { ...usage, input_tokens: 1 } }
            : { session_id: 'w1', step: { id: `st-${i}`, kind: 'thinking', content: 'step' } };
        cache.event({
          run_id: run,
          event_id: `ev-${i}`,
          sequence: i,
          event_type: evType,
          epoch: 1,
          payload,
          created_at: new Date(Date.UTC(2026, 0, 1) + i).toISOString(),
        });
      }

      await new Promise((r) => setTimeout(r, 220));

      expect(setQueryDataCalls).toBeLessThanOrEqual(5);
      expect(statusBatchCalls).toBeLessThanOrEqual(2);
      const storedEvents = client.getQueryData(eventsKey);
      expect(storedEvents).toHaveLength(50);
      expect(storedEvents.some((e) => e.event_type === 'bridge.worker_delta')).toBe(false);
    } finally {
      cache.dispose();
      client.clear();
    }
  });

  test('event ledger cache enforces 500-row sliding window', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const run = 'run-cap-1';
    const eventsKey = ['run-events', run, base];
    const cache = createRunStreamCache(client, run, 'm-cap-1', base);

    try {
      for (let i = 1; i <= 650; i++) {
        cache.event({
          run_id: run,
          event_id: `cap-${i}`,
          sequence: i,
          event_type: 'system.note',
          epoch: 0,
          payload: { i },
          created_at: '2026-01-01T00:00:00Z',
        });
      }
      cache.flushBatch();
      const rows = client.getQueryData(eventsKey);
      expect(rows).toHaveLength(MAX_RUN_EVENTS_IN_MEMORY);
      expect(rows[0].sequence).toBe(151);
      expect(rows[rows.length - 1].sequence).toBe(650);
    } finally {
      cache.dispose();
      client.clear();
    }
  });

  test('fetchRunEvents defaults to single bounded request with tail=200 and exclude=bridge.worker_delta', async () => {
    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      const rows = Array.from({ length: 250 }, (_, idx) => ({
        sequence: idx + 1,
        event_id: `e-${idx + 1}`,
        run_id: 'run/a b',
        event_type: idx % 5 === 0 ? 'bridge.worker_delta' : 'system.log',
        epoch: 0,
        payload: {},
        created_at: '2026-01-01T00:00:00Z',
      }));
      return Response.json(rows);
    };

    const defaultRows = await fetchRunEvents('run/a b', '/api/v1');
    expect(requestedUrls[0]).toBe('/api/v1/runs/run%2Fa%20b/events?tail=200&exclude=bridge.worker_delta');
    expect(requestedUrls).toHaveLength(1);
    expect(defaultRows.length).toBeLessThanOrEqual(200);
    expect(defaultRows.some((r) => r.event_type === 'bridge.worker_delta')).toBe(false);

    const dashboardRows = await fetchRunEvents('run/a b', '/api/v1', undefined, { tail: 20 });
    expect(requestedUrls[1]).toBe('/api/v1/runs/run%2Fa%20b/events?tail=20&exclude=bridge.worker_delta');
    expect(dashboardRows.length).toBeLessThanOrEqual(20);
  });

  test('MissionOverviewView and ReplayTelemetryView cap rendered event rows to 100 by default', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    initial.health = { ...initial.health, mode: 'live', data_source: 'control_plane' };
    const manyEvents = Array.from({ length: 320 }, (_, idx) => ({
      sequence: idx + 1,
      event_id: `ov-ev-${idx + 1}`,
      run_id: 'run-cap-ui',
      event_type: 'worker.log',
      epoch: 1,
      payload: { marker: `ROW_MARKER_${idx + 1}` },
      created_at: '2026-01-01T00:00:00Z',
    }));
    const mission = {
      ...initial.missions[0],
      mission_id: 'm-cap-ui',
      run_id: 'run-cap-ui',
      status: 'running',
      assets: [],
      identities: [],
      workers: [],
      facts: [],
      hypotheses: [],
      findings: [],
      tasks: [],
      events: [],
      turn_usage: [],
    };
    client.setQueryData(['run-events', 'run-cap-ui', base], manyEvents);
    client.setQueryData(['missions', base], [mission]);

    const overviewHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(MissionOverviewView, { mission }),
      ),
    );
    expect(overviewHtml).toContain('加载更早 100 条');
    expect(overviewHtml).toContain('显示最新 100 / 320 条事件');
    const overviewMatches = overviewHtml.match(/ROW_MARKER_\d+/g) ?? [];
    expect(overviewMatches).toHaveLength(100);

    const replayHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(ReplayTelemetryView, { mission }),
      ),
    );
    expect(replayHtml).toContain('第 1 / 4 页 · 共 320 条');
    const replayMatches = replayHtml.match(/ov-ev-\d+/g) ?? [];
    expect(replayMatches).toHaveLength(100);
    client.clear();
  });
});
