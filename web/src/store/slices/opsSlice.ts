import type { StateCreator } from 'zustand';
import {
  INITIAL_APPROVALS,
  INITIAL_AUDIT_CHAIN,
  INITIAL_MAIN_AGENT_MESSAGES,
} from '../../data/fixtures';
import { INITIAL_SESSIONS, INITIAL_TRAFFIC } from '../../data/sessionsAndTraffic';
import type {
  AuditChainEntry,
  MainAgentMessage,
  TrafficExchange,
  TranscriptStep,
} from '../../types/aporia';
import { fakeSha256 } from '../storage';
import type { AporiaState, OpsSlice } from '../types';

const SIM_PROBES = [
  {
    host: 'api.fincore.lab',
    path: '/v2/orgs/org_beta/members?limit=10',
    method: 'GET' as const,
    status: 403,
    latency: 84,
    bytes: 294,
    thought: '检查 /v2/orgs/{id}/members 是否同样存在 X-Org-Id 与 JWT org_claim 失配问题。',
    output: 'HTTP/1.1 403 Forbidden · {"error":"org_mismatch","enforced_by":"orgs-svc"}',
  },
  {
    host: 'api.fincore.lab',
    path: '/v2/ledger/export?format=csv',
    method: 'GET' as const,
    status: 200,
    latency: 218,
    bytes: 1940,
    thought: '验证账本导出端点是否复用同一有缺陷的 X-Org-Id 分区中间件。',
    output: 'HTTP/1.1 200 OK · text/csv · header X-Ledger-Partition: org_beta (1940 B)',
  },
  {
    host: 'auth.fincore.lab',
    path: '/session/refresh',
    method: 'POST' as const,
    status: 200,
    latency: 112,
    bytes: 512,
    thought: '检查 org_auditor_ro 即将过期的会话令牌刷新边界与单次旋转机制。',
    output: 'HTTP/1.1 200 OK · refresh_token_rotated: true · ttl: 3600s',
  },
];

let simCursor = 0;

export const createOpsSlice: StateCreator<AporiaState, [], [], OpsSlice> = (set, get) => ({
  sessions: INITIAL_SESSIONS,
  traffic: INITIAL_TRAFFIC,
  approvals: INITIAL_APPROVALS,
  auditChain: INITIAL_AUDIT_CHAIN,
  mainAgentMessages: INITIAL_MAIN_AGENT_MESSAGES,

  markSessionRead: (sessionId) =>
    set((s) => ({
      sessions: s.sessions.map((sess) =>
        sess.session_id === sessionId ? { ...sess, unread: 0 } : sess,
      ),
    })),

  compactSessionContext: (sessionId) =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      const target = s.sessions.find((x) => x.session_id === sessionId);
      if (!target) return s;
      const mission = s.missions.find((m) => m.mission_id === target.mission_id);
      const nextSeq = (mission?.current_seq ?? 186) + 1;
      const nowTime = new Date().toTimeString().slice(0, 8);
      const beforeTokens = target.usage.input_tokens;
      const afterTokens = Math.max(12400, Math.round(beforeTokens * 0.36));
      const savedPct =
        beforeTokens > 0 ? Math.round(((beforeTokens - afterTokens) / beforeTokens) * 100) : 0;
      const digestHash = fakeSha256(`compact|${sessionId}|${nextSeq}`);

      const compactStep: TranscriptStep = {
        id: `st-cmp-${Date.now()}`,
        seq: nextSeq,
        timestamp: nowTime,
        kind: 'round',
        actor: 'system',
        content: `上下文已压缩 (${s.settings.default_compaction_strategy}) · 活跃输入 ${Math.round(beforeTokens / 1000)}k → ${Math.round(afterTokens / 1000)}k (-${savedPct}%) · 归档 sha256:${digestHash.slice(0, 12)}`,
      };

      return {
        sessions: s.sessions.map((sess) =>
          sess.session_id === sessionId
            ? {
                ...sess,
                usage: {
                  ...sess.usage,
                  input_tokens: afterTokens,
                  cached_input_tokens: Math.round(afterTokens * 0.82),
                  uncached_input_tokens: Math.max(0, afterTokens - Math.round(afterTokens * 0.82)),
                },
                steps: [...(sess.steps ?? []), compactStep],
              }
            : sess,
        ),
        missions: s.missions.map((m) =>
          m.mission_id === target.mission_id
            ? {
                ...m,
                current_seq: nextSeq,
                events: [
                  {
                    sequence: nextSeq,
                    event_id: `ev-${nextSeq}-compact`,
                    run_id: m.run_id,
                    event_type: 'context.compacted',
                    epoch: m.epoch,
                    payload: {
                      session_id: sessionId,
                      strategy: s.settings.default_compaction_strategy,
                      before_tokens: beforeTokens,
                      after_tokens: afterTokens,
                      digest_artifact: digestHash,
                    },
                    created_at: new Date().toISOString(),
                  },
                  ...m.events,
                ],
              }
            : m,
        ),
      };
    }),

  sendSessionSteer: (sessionId, text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const state = get();
    if (state.health.mode !== 'fixture') return;
    const sess = state.sessions.find((x) => x.session_id === sessionId);
    if (!sess) return;
    const mission = state.missions.find((m) => m.mission_id === sess.mission_id);
    const nextSeq = (mission?.current_seq ?? 186) + 1;
    const nowTime = new Date().toTimeString().slice(0, 8);
    const factId = `fct-op-${nextSeq}`;

    const humanStep: TranscriptStep = {
      id: `st-h-${Date.now()}`,
      seq: nextSeq,
      timestamp: nowTime,
      kind: 'human',
      actor: 'Operator',
      content: trimmed,
    };

    const replyStep: TranscriptStep = {
      id: `st-a-${Date.now() + 1}`,
      seq: nextSeq + 1,
      timestamp: nowTime,
      kind: 'message',
      actor: sess.role === 'main' ? 'mainagent' : sess.name,
      content:
        sess.role === 'worker'
          ? `已接收人工纠偏指令（落账 \`${factId}\`）。当前 Worker 将在下一工具调用前重新校验 Scope 白名单并优先执行您的测试路径。`
          : `已将指令封装为 \`source=human\` Fact（\`${factId}\`）写入单写者 EventLog，已同步至 Planner 下一轮意图调度队列。`,
    };

    set((s) => ({
      sessions: s.sessions.map((item) =>
        item.session_id === sessionId
          ? { ...item, steps: [...(item.steps ?? []), humanStep, replyStep] }
          : item,
      ),
      missions: s.missions.map((m) =>
        m.mission_id === sess.mission_id
          ? {
              ...m,
              current_seq: nextSeq + 1,
              facts: [
                {
                  id: factId,
                  canonical_key: `human:steer:${nextSeq}`,
                  kind: 'note',
                  title: trimmed.length > 26 ? `${trimmed.slice(0, 26)}…` : trimmed,
                  description: trimmed,
                  data: { session: sess.session_id, source: 'human' },
                  evidence_refs: [],
                  confidence: 1.0,
                  source: 'human',
                  state: 'active',
                  superseded_by: null,
                  seq: nextSeq,
                },
                ...m.facts,
              ],
              events: [
                {
                  sequence: nextSeq,
                  event_id: `ev-${nextSeq}-steer`,
                  run_id: m.run_id,
                  event_type: 'operator.session_steered',
                  epoch: m.epoch,
                  payload: { session_id: sessionId, fact_id: factId, text: trimmed },
                  created_at: new Date().toISOString(),
                },
                ...m.events,
              ],
            }
          : m,
      ),
    }));
  },

  emitSimulatedTick: () => {
    const state = get();
    if (!state.liveSimActive || state.health.mode !== 'fixture') return;
    const probe = SIM_PROBES[simCursor % SIM_PROBES.length];
    simCursor += 1;

    const targetMission = state.missions[0];
    if (!targetMission || targetMission.status !== 'running') return;
    const nextSeq = targetMission.current_seq + 1;
    const nowTime = new Date().toTimeString().slice(0, 8);
    const hash = fakeSha256(`${probe.path}|${nextSeq}`);

    const newFlow: TrafficExchange = {
      flow_id: `flw-${1060 + simCursor}`,
      mission_id: targetMission.mission_id,
      mission_name: targetMission.name,
      seq: nextSeq,
      timestamp: nowTime,
      worker_id: 'wk-fincore-02',
      identity_role: 'user_a',
      method: probe.method,
      host: probe.host,
      path: probe.path,
      status_code: probe.status,
      resp_bytes: probe.bytes,
      latency_ms: probe.latency,
      content_type: 'application/json',
      artifact_hash: hash,
      redaction_state: 'redacted',
      request_raw: `${probe.method} ${probe.path} HTTP/1.1\nHost: ${probe.host}\nAuthorization: Bearer [REDACTED:jwt_user_a]\nX-Aporia-Engagement: FINCORE-LAB-01`,
      response_raw: `${probe.output}\nX-Aporia-Seq: ${nextSeq}`,
    };

    const newStep: TranscriptStep = {
      id: `st-sim-${Date.now()}`,
      seq: nextSeq,
      timestamp: nowTime,
      kind: 'tool_call',
      actor: 'wk-fincore-02',
      title: probe.thought,
      content: probe.thought,
      tool_name: 'http_request',
      tool_status: probe.status >= 400 ? 'error' : 'ok',
      duration_ms: probe.latency,
      tool_command: `${probe.method} https://${probe.host}${probe.path}`,
      tool_output: probe.output,
      artifact_ref: {
        artifact_hash: hash,
        byte_size: probe.bytes,
        preview: probe.output,
        media_type: 'application/http',
        redaction_state: 'redacted',
      },
    };

    set((s) => ({
      traffic: [newFlow, ...s.traffic].slice(0, 60),
      sessions: s.sessions.map((sess) =>
        sess.session_id === 'sess-fincore-wk2'
          ? {
              ...sess,
              unread: (sess.unread ?? 0) + 1,
              steps: [...(sess.steps ?? []), newStep],
              usage: {
                input_tokens: sess.usage.input_tokens + 4200,
                cached_input_tokens: sess.usage.cached_input_tokens + 3600,
                uncached_input_tokens: sess.usage.uncached_input_tokens + 600,
                output_tokens: sess.usage.output_tokens + 310,
              },
            }
          : sess,
      ),
      missions: s.missions.map((m) =>
        m.mission_id === targetMission.mission_id
          ? {
              ...m,
              current_seq: nextSeq,
              usage: {
                input_tokens: m.usage.input_tokens + 4200,
                cached_input_tokens: m.usage.cached_input_tokens + 3600,
                uncached_input_tokens: m.usage.uncached_input_tokens + 600,
                output_tokens: m.usage.output_tokens + 310,
              },
              events: [
                {
                  sequence: nextSeq,
                  event_id: `ev-${nextSeq}-http`,
                  run_id: m.run_id,
                  event_type: 'worker.tool_result',
                  epoch: m.epoch,
                  payload: {
                    worker_id: 'wk-fincore-02',
                    method: probe.method,
                    url: `https://${probe.host}${probe.path}`,
                    status: probe.status,
                  },
                  artifact_refs: [newStep.artifact_ref!],
                  created_at: new Date().toISOString(),
                },
                ...m.events,
              ],
            }
          : m,
      ),
    }));
  },

  decideApproval: (approvalId, decision, note) =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      const target = s.approvals.find((a) => a.approval_id === approvalId);
      if (!target || target.status !== 'pending') return s;
      const now = new Date().toISOString();
      const prevHash =
        s.auditChain[0]?.entry_hash ??
        '0000000000000000000000000000000000000000000000000000000000000000';
      const entryHash = fakeSha256(`${prevHash}|${approvalId}|${decision}|${now}`);
      const auditEntry: AuditChainEntry = {
        index: s.auditChain.length + 1,
        timestamp: now,
        approval_id: approvalId,
        mission_id: target.mission_id,
        action: decision,
        actor: 'operator:local',
        prev_hash: prevHash,
        entry_hash: entryHash,
      };
      return {
        approvals: s.approvals.map((a) =>
          a.approval_id === approvalId
            ? { ...a, status: decision, decision_note: note, audit_hash: entryHash }
            : a,
        ),
        auditChain: [auditEntry, ...s.auditChain],
        missions: s.missions.map((m) => {
          if (m.mission_id !== target.mission_id) return m;
          const nextSeq = m.current_seq + 1;
          return {
            ...m,
            current_seq: nextSeq,
            events: [
              {
                sequence: nextSeq,
                event_id: `ev-${nextSeq}-apr`,
                run_id: m.run_id,
                event_type:
                  decision === 'approved' ? 'guard.approval_granted' : 'guard.approval_denied',
                epoch: m.epoch,
                payload: {
                  approval_id: approvalId,
                  tool_name: target.tool_name,
                  audit_hash: entryHash,
                  note: note ?? (decision === 'denied' ? 'marked_dead_end' : 'operator_approved'),
                },
                created_at: now,
              },
              ...m.events,
            ],
          };
        }),
      };
    }),

  tickApprovalTimers: () =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      let changed = false;
      const newAudit: AuditChainEntry[] = [];
      let prevHash =
        s.auditChain[0]?.entry_hash ??
        '0000000000000000000000000000000000000000000000000000000000000000';

      const nextApprovals = s.approvals.map((a) => {
        if (a.status !== 'pending') return a;
        changed = true;
        if (a.remaining_seconds <= 1) {
          const now = new Date().toISOString();
          const hash = fakeSha256(`${prevHash}|${a.approval_id}|timed_out|${now}`);
          newAudit.unshift({
            index: s.auditChain.length + newAudit.length + 1,
            timestamp: now,
            approval_id: a.approval_id,
            mission_id: a.mission_id,
            action: 'timed_out_fail_closed',
            actor: 'guard:fail_closed_timer',
            prev_hash: prevHash,
            entry_hash: hash,
          });
          prevHash = hash;
          return {
            ...a,
            remaining_seconds: 0,
            status: 'timed_out' as const,
            decision_note: 'Fail-Closed 超时自动拒绝',
            audit_hash: hash,
          };
        }
        return { ...a, remaining_seconds: a.remaining_seconds - 1 };
      });

      if (!changed) return s;
      return {
        approvals: nextApprovals,
        auditChain: newAudit.length > 0 ? [...newAudit, ...s.auditChain] : s.auditChain,
      };
    }),

  sendHumanGuidance: (text, targetMissionId) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const state = get();
    if (state.health.mode !== 'fixture') return;
    const activeId =
      targetMissionId ?? state.activeMissionId ?? state.missions[0]?.mission_id ?? null;
    const targetMission = state.missions.find((m) => m.mission_id === activeId) ?? null;
    const nowTime = new Date().toTimeString().slice(0, 8);
    const factId = `fct-human-${Date.now().toString(36).slice(-4)}`;
    const humanMsg: MainAgentMessage = {
      id: `msg-${Date.now()}-h`,
      sender: 'human',
      text: trimmed,
      timestamp: nowTime,
      mission_id: targetMission?.mission_id,
      mission_name: targetMission?.name,
      injected_fact_id: factId,
    };

    const missionLabel = targetMission?.name ?? '当前任务';
    const replyText =
      trimmed.includes('parked') || trimmed.includes('挂起')
        ? `已检索 ${missionLabel} 推理账本：hyp-004（PDF 导出 SSRF）被 parked 的原因是其依赖事实 fct-006 已被 Artifact 收据标废（superseded），且尚无工具层 OOB 回执。如需恢复探索，请先在 RoE 中确认回调域名。`
        : `已将您的指令封装为带 source=human 溯源的 Fact（${factId}），写入目标任务「${missionLabel}」的单写者 EventLog，并在下一 Planner epoch 纳入上下文增量。任何工具执行仍将严格经过 Go Scope Fail-Closed 门禁。`;

    const agentMsg: MainAgentMessage = {
      id: `msg-${Date.now()}-a`,
      sender: 'main_agent',
      text: replyText,
      timestamp: nowTime,
      mission_id: targetMission?.mission_id,
      mission_name: targetMission?.name,
      injected_fact_id: factId,
    };

    set((s) => ({
      mainAgentMessages: [...s.mainAgentMessages, humanMsg, agentMsg],
      missions: s.missions.map((m) => {
        if (m.mission_id !== activeId) return m;
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          current_seq: nextSeq,
          facts: [
            {
              id: factId,
              canonical_key: `human:guidance:${nextSeq}`,
              kind: 'note',
              title: trimmed.length > 26 ? `${trimmed.slice(0, 26)}…` : trimmed,
              description: trimmed,
              data: { source: 'human_operator', seq: nextSeq },
              evidence_refs: [],
              confidence: 1.0,
              source: 'human',
              state: 'active',
              superseded_by: null,
              seq: nextSeq,
            },
            ...m.facts,
          ],
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-human`,
              run_id: m.run_id,
              event_type: 'operator.fact_injected',
              epoch: m.epoch,
              payload: { fact_id: factId, summary: trimmed },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
    }));
  },
});
