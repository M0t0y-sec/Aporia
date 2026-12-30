import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { postContinueRun, postRetryMission } from '../src/api/client';
import { useAporiaStore } from '../src/store/useAporiaStore';
import { MissionActions } from '../src/components/ui/MissionActions';
import { SessionsWorkbenchView } from '../src/views/SessionsWorkbenchView';

const originalFetch = globalThis.fetch;
const initial = useAporiaStore.getInitialState();
const original = { ...initial };
const base = initial.settings.api_base_url;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const sampleMission = {
  ...initial.missions[0],
  mission_id: 'm-lc-1',
  run_id: 'run-lc-1',
  name: 'Lifecycle-Test',
  goal: 'Verify continue/retry lifecycle controls',
  status: 'failed',
  epoch: 1,
  current_seq: 18,
  usage: {
    input_tokens: 100,
    cached_input_tokens: 20,
    uncached_input_tokens: 80,
    output_tokens: 40,
  },
  identities: [],
  assets: [],
  tasks: [],
  workers: [],
  facts: [],
  hypotheses: [],
  findings: [],
  events: [],
  turn_usage: [],
};

function renderLive(view, props = {}) {
  initial.health = { ...initial.health, mode: 'live', data_source: 'control_plane' };
  client.setQueryData(['missions', base], [props.mission ?? sampleMission]);
  return renderToStaticMarkup(
    React.createElement(QueryClientProvider, { client }, React.createElement(view, props)),
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.assign(initial, original);
  client.clear();
});

describe('Mission lifecycle API contracts', () => {
  test('postContinueRun posts payload to encoded run continue endpoint and surfaces errors', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push([url, init.method, JSON.parse(init.body)]);
      if (calls.length === 1) {
        return Response.json({ ...sampleMission, status: 'running', epoch: 2 });
      }
      return Response.json({ error: 'run already running' }, { status: 409 });
    };

    const res = await postContinueRun(
      'run/a b',
      { guidance: 'focus on auth bypass', additional_steps: 6, deadline_minutes: 30 },
      '/api/v1/',
    );
    expect(res.status).toBe('running');
    expect(res.epoch).toBe(2);

    await expect(postContinueRun('run/a b', {}, '/api/v1/')).rejects.toThrow(
      /409.*run already running/,
    );
    expect(calls[0]).toEqual([
      '/api/v1/runs/run%2Fa%20b/continue',
      'POST',
      { guidance: 'focus on auth bypass', additional_steps: 6, deadline_minutes: 30 },
    ]);
  });

  test('postRetryMission posts payload to encoded mission retry endpoint and returns new mission', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push([url, init.method, JSON.parse(init.body)]);
      return Response.json({ ...sampleMission, mission_id: 'm-lc-2', run_id: 'run-lc-2', status: 'running', epoch: 0 });
    };

    const created = await postRetryMission('m/a b', { max_steps: 12 }, '/api/v1/');
    expect(created.mission_id).toBe('m-lc-2');
    expect(created.run_id).toBe('run-lc-2');
    expect(calls).toEqual([['/api/v1/missions/m%2Fa%20b/retry', 'POST', { max_steps: 12 }]]);
  });
});

describe('Unified MissionActions status matrix', () => {
  test('renders exact actions for every mission status', () => {
    const cases = [
      { status: 'running', yes: ['>暂停<', '>紧急中止<'], no: ['>恢复<', '>断点继续<', '>重试<', '>删除<'] },
      { status: 'awaiting_approval', yes: ['>暂停<', '>紧急中止<'], no: ['>恢复<', '>断点继续<', '>重试<', '>删除<'] },
      { status: 'paused', yes: ['>恢复<', '>断点继续<', '>紧急中止<', '>删除<'], no: ['>暂停<', '>重试<'] },
      { status: 'failed', yes: ['>断点继续<', '>重试<', '>删除<'], no: ['>暂停<', '>恢复<', '>紧急中止<'] },
      { status: 'aborted', yes: ['>断点继续<', '>重试<', '>删除<'], no: ['>暂停<', '>恢复<', '>紧急中止<'] },
      { status: 'completed', yes: ['>断点继续<', '>重试<', '>删除<'], no: ['>暂停<', '>恢复<', '>紧急中止<'] },
    ];

    for (const c of cases) {
      const html = renderLive(MissionActions, { mission: { ...sampleMission, status: c.status } });
      for (const token of c.yes) {
        expect(html).toContain(token);
      }
      for (const token of c.no) {
        expect(html).not.toContain(token);
      }
    }
  });

  test('SessionsWorkbenchView renders inline continue bar for terminal missions without FinCore/textarea', () => {
    client.setQueryData(['mission-sessions', sampleMission.mission_id, base], [
      {
        session_id: 's-lc-1',
        mission_id: sampleMission.mission_id,
        run_id: sampleMission.run_id,
        role: 'worker',
        name: 'Worker',
        status: 'blocked',
        model: 'test-model',
        usage: sampleMission.usage,
        steps: [],
      },
    ]);

    for (const status of ['failed', 'aborted', 'completed']) {
      const html = renderLive(SessionsWorkbenchView, {
        mission: { ...sampleMission, status },
      });
      expect(html).toContain('任务已结束');
      expect(html).toContain('断点继续');
      expect(html).toContain('输入补充指导词');
      expect(html).not.toContain('<textarea');
      expect(html).not.toContain('快捷提示');
      expect(html).not.toMatch(/FinCore|跨租户账本导出/i);
    }
  });
});
