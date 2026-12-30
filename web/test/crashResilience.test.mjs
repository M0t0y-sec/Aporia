import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Badge,
  getMissionFailureReason,
  isTerminalMissionStatus,
  MissionKindLabel,
  MissionStatusIndicator,
  RiskBadge,
  SeverityBadge,
  StatusDot,
  VerificationBadge,
} from '../src/components/ui/Primitives';
import { ErrorBoundary } from '../src/components/ui/ErrorBoundary';
import { MissionCard } from '../src/views/MissionsWorkspaceView';
import {
  applySseEventToGraph,
  applySseEventToMissions,
  applySseEventToSessions,
  normalizeEventToStep,
} from '../src/api/queries';

function makeMission(overrides = {}) {
  return {
    mission_id: 'm-crash-1',
    run_id: 'run-crash-1',
    name: 'CrashGuard-Target',
    kind: 'web_blackbox',
    goal: 'Verify resilience against failed & unknown statuses',
    status: 'failed',
    epoch: 1,
    current_seq: 12,
    created_at: '2026-12-25T15:00:00Z',
    updated_at: '2026-12-25T15:01:00Z',
    usage: {
      input_tokens: 1000,
      cached_input_tokens: 400,
      uncached_input_tokens: 600,
      output_tokens: 250,
    },
    roe: {
      mode: 'STRICT',
      fail_closed: true,
      max_concurrency_per_target: 2,
      respect_retry_after_429: true,
      max_budget_usd: 10,
      spent_usd: 1.5,
      deadline_minutes: 60,
      elapsed_minutes: 5,
      header_profile: {},
      rules: [],
    },
    assets: [],
    identities: [],
    workers: [],
    facts: [],
    hypotheses: [],
    findings: [],
    tasks: [],
    events: [
      {
        sequence: 12,
        event_id: 'evt-fail-12',
        run_id: 'run-crash-1',
        event_type: 'mission.status_changed',
        epoch: 1,
        payload: { status: 'failed', reason: 'pi-bridge exited unexpectedly (code 1)' },
        created_at: '2026-12-25T15:01:00Z',
      },
    ],
    turn_usage: [],
    ...overrides,
  };
}

describe('P0 crash resilience & safe fallbacks', () => {
  test('MissionStatusIndicator handles failed and arbitrary unknown statuses safely', () => {
    const failedHtml = renderToStaticMarkup(
      React.createElement(MissionStatusIndicator, { status: 'failed' }),
    );
    expect(failedHtml).toContain('执行失败');

    const unknownHtml = renderToStaticMarkup(
      React.createElement(MissionStatusIndicator, { status: 'custom_unknown_state' }),
    );
    expect(unknownHtml).toContain('custom_unknown_state');
  });

  test('SeverityBadge, VerificationBadge, RiskBadge, Badge, StatusDot and MissionKindLabel never throw on unknown values', () => {
    expect(
      renderToStaticMarkup(React.createElement(SeverityBadge, { severity: 'p0_weird' })),
    ).toContain('P0_WEIRD');

    expect(
      renderToStaticMarkup(React.createElement(VerificationBadge, { level: 99 })),
    ).toContain('L99 UNKNOWN');

    expect(
      renderToStaticMarkup(React.createElement(RiskBadge, { risk: 'EXTREME' })),
    ).toContain('EXTREME');

    expect(
      renderToStaticMarkup(
        React.createElement(Badge, { tone: 'nonexistent_tone' }, 'Safe'),
      ),
    ).toContain('Safe');

    expect(
      renderToStaticMarkup(React.createElement(StatusDot, { tone: 'weird_tone' })),
    ).toContain('rounded-full');

    expect(MissionKindLabel('future_mode')).toBe('future_mode');
  });

  test('ErrorBoundary captures child render errors and renders recovery card', () => {
    const prevError = console.error;
    console.error = () => {};
    try {
      const boundary = new ErrorBoundary({
        title: '测试边界',
        onGoHome: () => {},
        children: React.createElement('div', null, 'ok'),
      });
      const derived = ErrorBoundary.getDerivedStateFromError(new Error('boom render failure'));
      expect(derived.error?.message).toBe('boom render failure');

      boundary.state = {
        error: derived.error ?? new Error('boom render failure'),
        componentStack: '\n    at BrokenChild',
      };
      const html = renderToStaticMarkup(boundary.render());
      expect(html).toContain('测试边界');
      expect(html).toContain('boom render failure');
      expect(html).toContain('重试当前视图');
      expect(html).toContain('返回总览');
      expect(html).toContain('重载页面');
    } finally {
      console.error = prevError;
    }
  });

  test('isTerminalMissionStatus and failed MissionCard hide pause button and show failure reason', () => {
    expect(isTerminalMissionStatus('failed')).toBe(true);
    expect(isTerminalMissionStatus('completed')).toBe(true);
    expect(isTerminalMissionStatus('aborted')).toBe(true);
    expect(isTerminalMissionStatus('running')).toBe(false);
    expect(isTerminalMissionStatus('paused')).toBe(false);
    expect(isTerminalMissionStatus('awaiting_approval')).toBe(false);

    const failedMission = makeMission();
    expect(getMissionFailureReason(failedMission)).toBe('pi-bridge exited unexpectedly (code 1)');

    const html = renderToStaticMarkup(
      React.createElement(MissionCard, {
        mission: failedMission,
        canControl: true,
        controlHint: '',
        onEnter: () => {},
        onTogglePause: () => {},
      }),
    );
    expect(html).toContain('执行失败');
    expect(html).toContain('pi-bridge exited unexpectedly (code 1)');
    expect(html).not.toContain('title="暂停任务"');
    expect(html).not.toContain('title="恢复任务"');
  });
});

describe('Instant SSE incremental cache reducers', () => {
  test('applySseEventToSessions immediately appends thinking/tool_call steps and increments usage', () => {
    const initialSessions = [
      {
        session_id: 'sess-1',
        mission_id: 'm-1',
        run_id: 'run-1',
        role: 'worker',
        name: 'MVP Worker',
        status: 'running',
        model: 'gpt-4.1',
        usage: {
          input_tokens: 100,
          cached_input_tokens: 20,
          uncached_input_tokens: 80,
          output_tokens: 30,
        },
        steps: [],
      },
    ];

    const thinkingEvent = {
      sequence: 2,
      event_id: 'evt-think-2',
      run_id: 'run-1',
      event_type: 'session.step',
      epoch: 0,
      payload: {
        session_id: 'sess-1',
        step: {
          id: 'step-think-1',
          kind: 'thinking',
          actor: 'worker',
          title: '分析认证边界',
          content: '检查 JWT 校验路径是否存在算法混淆',
        },
      },
      created_at: '2026-12-25T15:10:00Z',
    };

    expect(normalizeEventToStep(thinkingEvent)?.kind).toBe('thinking');
    const afterThink = applySseEventToSessions(initialSessions, thinkingEvent);
    expect(afterThink[0].steps.length).toBe(1);
    expect(afterThink[0].steps[0].kind).toBe('thinking');
    expect(afterThink[0].steps[0].content).toContain('JWT');

    const usageEvent = {
      sequence: 3,
      event_id: 'evt-usage-3',
      run_id: 'run-1',
      event_type: 'usage',
      epoch: 0,
      payload: {
        session_id: 'sess-1',
        usage: {
          input_tokens: 50,
          cached_input_tokens: 10,
          uncached_input_tokens: 40,
          output_tokens: 25,
        },
      },
      created_at: '2026-12-25T15:10:01Z',
    };
    const afterUsage = applySseEventToSessions(afterThink, usageEvent);
    expect(afterUsage[0].usage.input_tokens).toBe(150);
    expect(afterUsage[0].usage.output_tokens).toBe(55);
  });

  test('applySseEventToMissions and applySseEventToGraph update status, usage, and exploration tasks', () => {
    const missions = [makeMission({ status: 'running', failure_reason: undefined, events: [] })];
    const updatedMissions = applySseEventToMissions(missions, {
      sequence: 20,
      event_id: 'evt-status-20',
      run_id: 'run-crash-1',
      event_type: 'mission.status_changed',
      epoch: 1,
      payload: { status: 'failed', reason: 'sandbox unreachable' },
      created_at: '2026-12-25T15:12:00Z',
    });
    expect(updatedMissions[0].status).toBe('failed');
    expect(updatedMissions[0].failure_reason).toBe('sandbox unreachable');
    expect(updatedMissions[0].current_seq).toBe(20);

    const graph = {
      run_id: 'run-crash-1',
      current_seq: 10,
      facts: [],
      hypotheses: [],
      findings: [],
      assets: [],
      tasks: [],
    };
    const updatedGraph = applySseEventToGraph(graph, {
      sequence: 21,
      event_id: 'evt-task-21',
      run_id: 'run-crash-1',
      event_type: 'task.updated',
      epoch: 1,
      payload: {
        task: {
          id: 't-1',
          hypothesis_id: null,
          parent_id: null,
          title: '探测 /api/admin 越权',
          dependencies: [],
          attempt_count: 1,
          max_attempts: 3,
          lease_owner: 'worker-01',
          status: 'leased',
          seq: 21,
        },
      },
      created_at: '2026-12-25T15:12:01Z',
    });
    expect(updatedGraph.tasks.length).toBe(1);
    expect(updatedGraph.tasks[0].status).toBe('leased');
    expect(updatedGraph.current_seq).toBe(21);
  });
});
