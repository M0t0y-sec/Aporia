import type { StateCreator } from 'zustand';
import { INITIAL_MISSIONS } from '../../data/fixtures';
import type {
  AgentSession,
  EvidenceFinding,
  FactNode,
  HypothesisNode,
  Mission,
  MissionIdentity,
  TaskIntent,
  TrafficExchange,
  UsageLedger,
} from '../../types/aporia';
import { fakeSha256 } from '../storage';
import type { AporiaState, MissionSlice } from '../types';

function upsertById<T>(list: T[], item: T, getId: (v: T) => string): T[] {
  const id = getId(item);
  const idx = list.findIndex((x) => getId(x) === id);
  if (idx === -1) return [item, ...list];
  const next = list.slice();
  next[idx] = { ...next[idx], ...item };
  return next;
}

function isUsageLedger(v: unknown): v is UsageLedger {
  if (!v || typeof v !== 'object') return false;
  const u = v as Record<string, unknown>;
  return (
    typeof u.input_tokens === 'number' &&
    typeof u.cached_input_tokens === 'number' &&
    typeof u.uncached_input_tokens === 'number' &&
    typeof u.output_tokens === 'number'
  );
}

export const createMissionSlice: StateCreator<AporiaState, [], [], MissionSlice> = (set, get) => ({
  missions: INITIAL_MISSIONS,

  toggleMissionPause: (missionId) =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      return {
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextStatus = m.status === 'paused' ? 'running' : 'paused';
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          status: nextStatus,
          current_seq: nextSeq,
          updated_at: new Date().toISOString(),
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-ctrl`,
              run_id: m.run_id,
              event_type:
                nextStatus === 'paused' ? 'controller.mission_paused' : 'controller.mission_resumed',
              epoch: m.epoch,
              payload: { actor: 'operator:local' },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
      };
    }),

  killMission: (missionId) =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      return {
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          status: 'aborted',
          current_seq: nextSeq,
          updated_at: new Date().toISOString(),
          workers: m.workers.map((w) => ({
            ...w,
            status: 'terminated',
            lease_expires_in_sec: 0,
            intent_summary: '已由紧急熔断终止并回收容器进程树',
          })),
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-kill`,
              run_id: m.run_id,
              event_type: 'controller.emergency_kill',
              epoch: m.epoch,
              payload: { actor: 'operator:local', fail_closed: true },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
      };
    }),

  createMission: (draft) => {
    const state = get();
    if (state.health.mode !== 'fixture') {
      return '';
    }
    const chosenProfile =
      state.llmProfiles.find((p) => p.id === draft.modelProfileId) ??
      state.llmProfiles.find((p) => p.is_default) ??
      state.llmProfiles[0];
    const modelLabel = chosenProfile
      ? `${chosenProfile.protocol}/${chosenProfile.model}`
      : 'pi/default';

    const id = `msn-${Date.now().toString(36)}`;
    const runId = `run-${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-01`;
    const now = new Date().toISOString();
    const nowTime = new Date().toTimeString().slice(0, 8);
    const newMission: Mission = {
      mission_id: id,
      run_id: runId,
      name: draft.name,
      kind: draft.kind,
      goal: draft.goal,
      status: 'running',
      epoch: 0,
      current_seq: 1,
      created_at: now,
      updated_at: now,
      usage: { input_tokens: 0, cached_input_tokens: 0, uncached_input_tokens: 0, output_tokens: 0 },
      roe: {
        mode: 'STRICT',
        fail_closed: true,
        max_concurrency_per_target: draft.maxConcurrency,
        respect_retry_after_429: state.settings.enforce_retry_after_429,
        max_budget_usd: draft.budgetUsd,
        spent_usd: 0,
        deadline_minutes: draft.deadlineMinutes,
        elapsed_minutes: 0,
        header_profile: { 'User-Agent': 'Aporia-Authorized-Research/0.1' },
        rules: [
          {
            id: 'roe-init-1',
            effect: 'allow',
            kind: draft.kind === 'web_blackbox' ? 'domain' : 'tool',
            pattern: draft.target,
            note: '向导初始化授权边界',
          },
        ],
      },
      assets: [
        {
          asset_id: `ast-${id}`,
          label: draft.target,
          kind:
            draft.kind === 'binary_analysis'
              ? 'binary'
              : draft.kind === 'whitebox_audit'
                ? 'repo'
                : 'web_app',
          address: draft.target,
          coverage_pct: 0,
          anchors: [],
          tested_endpoints: 0,
          total_endpoints: 1,
          finding_count: 0,
        },
      ],
      identities: [],
      workers: [],
      facts: [],
      hypotheses: [],
      findings: [],
      tasks: [],
      events: [
        {
          sequence: 1,
          event_id: `ev-init-${id}`,
          run_id: runId,
          event_type: 'run.started',
          epoch: 0,
          payload: { target: draft.target, model: modelLabel, mode: 'STRICT', fail_closed: true },
          created_at: now,
        },
      ],
      turn_usage: [],
    };

    const initSession: AgentSession = {
      session_id: `sess-${id}-main`,
      mission_id: id,
      role: 'main',
      name: 'MainAgent 指挥官',
      subtitle: `模型: ${chosenProfile?.name ?? modelLabel}`,
      status: 'running',
      model: modelLabel,
      target_asset: draft.target,
      usage: { input_tokens: 0, cached_input_tokens: 0, uncached_input_tokens: 0, output_tokens: 0 },
      unread: 0,
      steps: [
        {
          id: `st-init-${id}`,
          seq: 1,
          timestamp: nowTime,
          kind: 'round',
          actor: 'system',
          content: `Epoch 0 · 任务 ${draft.name} 已创建 · Scope: STRICT (${draft.target}) · 模型 ${modelLabel}`,
        },
        {
          id: `st-msg-${id}`,
          seq: 2,
          timestamp: nowTime,
          kind: 'message',
          actor: 'mainagent',
          content: `已锁定授权目标 \`${draft.target}\`（预算上限 **$${draft.budgetUsd}**，最大并发 **${draft.maxConcurrency}**，绑定模型 \`${modelLabel}\`）。您可以在下方直接输入补充线索或测试优先级。`,
        },
      ],
    };

    set((s) => ({
      missions: [newMission, ...s.missions],
      sessions: [initSession, ...s.sessions],
      activeMissionId: id,
      missionView: 'sessions',
      newMissionWizardOpen: false,
    }));
    return id;
  },

  addMissionScopeRule: (missionId, rule) =>
    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === missionId
          ? {
              ...m,
              roe: {
                ...m.roe,
                rules: [
                  ...m.roe.rules,
                  { ...rule, id: `roe-${Date.now().toString(36).slice(-4)}` },
                ],
              },
            }
          : m,
      ),
    })),

  deleteMissionScopeRule: (missionId, ruleId) =>
    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === missionId
          ? { ...m, roe: { ...m.roe, rules: m.roe.rules.filter((r) => r.id !== ruleId) } }
          : m,
      ),
    })),

  upsertMissionHeader: (missionId, key, value) =>
    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === missionId
          ? { ...m, roe: { ...m.roe, header_profile: { ...m.roe.header_profile, [key]: value } } }
          : m,
      ),
    })),

  deleteMissionHeader: (missionId, key) =>
    set((s) => ({
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextHeaders = { ...m.roe.header_profile };
        delete nextHeaders[key];
        return { ...m, roe: { ...m.roe, header_profile: nextHeaders } };
      }),
    })),

  addMissionIdentity: (missionId, draft) =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      return {
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const id: MissionIdentity = {
          id: `id-${Date.now().toString(36).slice(-4)}`,
          asset_id: m.assets[0]?.asset_id ?? 'ast-default',
          role: draft.role,
          label: draft.label,
          auth_artifact_id: fakeSha256(`${missionId}|${draft.role}|${draft.label}|${Date.now()}`),
          expires_at: draft.expiresAt || 'Session Bound',
          health: 'healthy',
          last_checked: new Date().toTimeString().slice(0, 8),
        };
        return { ...m, identities: [...m.identities, id] };
      }),
      };
    }),

  markFindingHumanVerified: (missionId, findingId, verdict) =>
    set((s) => {
      if (s.health.mode !== 'fixture') return s;
      return {
      missions: s.missions.map((m) => {
        if (m.mission_id !== missionId) return m;
        const nextSeq = m.current_seq + 1;
        return {
          ...m,
          current_seq: nextSeq,
          findings: m.findings.map((f) => {
            if (f.finding_id !== findingId) return f;
            if (verdict === 'passed') {
              return {
                ...f,
                verification_level: 3,
                retest_status: 'passed',
                state: 'verified',
                updated_at: new Date().toISOString(),
              };
            }
            return {
              ...f,
              retest_status: 'failed',
              refuter_status: 'refuted',
              state: 'refuted',
              updated_at: new Date().toISOString(),
            };
          }),
          events: [
            {
              sequence: nextSeq,
              event_id: `ev-${nextSeq}-human-verify`,
              run_id: m.run_id,
              event_type: 'verifier.human_adjudication',
              epoch: m.epoch,
              payload: { finding_id: findingId, verdict },
              created_at: new Date().toISOString(),
            },
            ...m.events,
          ],
        };
      }),
      };
    }),

  importContractFinding: (contract, sourceName = 'evidence.schema.json') => {
    const state = get();
    const targetMission =
      state.missions.find((m) => m.mission_id === state.activeMissionId) ?? state.missions[0];
    if (!targetMission) return null;

    const now = new Date().toISOString();
    const receipts = contract.evidence_refs.map((ref, idx) => {
      const hash =
        ref.artifact_ids[0] ??
        '0000000000000000000000000000000000000000000000000000000000000000';
      return {
        receipt_id: `rcpt-imp-${contract.finding_id}-${idx + 1}`,
        kind: ref.kind,
        artifact_ref: {
          artifact_hash: hash,
          byte_size: Math.max(0, (ref.offset?.end ?? 48) - (ref.offset?.start ?? 0)),
          preview: ref.note,
          media_type: ref.kind === 'synthetic_fixture' ? 'text/plain' : 'application/octet-stream',
          redaction_state: 'redacted' as const,
        },
        title: `${ref.kind} · imported from ${sourceName}`,
        quote_offset: {
          start: ref.offset?.start ?? 0,
          end: ref.offset?.end ?? 0,
          quote: ref.note,
        },
        sha256_verified: ref.artifact_ids.length > 0,
        captured_at: now,
      };
    });

    const uniqueId = targetMission.findings.some((f) => f.finding_id === contract.finding_id)
      ? `${contract.finding_id}-imp-${Date.now().toString(36).slice(-3)}`
      : contract.finding_id;

    const mapped: EvidenceFinding = {
      finding_id: uniqueId,
      mission_id: targetMission.mission_id,
      asset_id: contract.asset_id,
      hypothesis_id: contract.hypothesis_id,
      title: `${contract.vuln_class} (${contract.finding_id})`,
      summary: `通过 evidence.schema.json 契约校验导入（来源：${sourceName}）。${contract.evidence_refs[0]?.note ?? ''}`,
      cwe: contract.vuln_class,
      severity: contract.severity,
      provenance:
        contract.evidence_refs.some((r) => r.artifact_ids.length > 0) ? 'tool_verified' : 'model',
      verification_level: contract.verification_level,
      retest_status: contract.retest_status,
      refuter_status: contract.refuter_status,
      state: contract.state,
      receipts,
      reproduction_spec: {
        mode: contract.reproduction_spec.mode,
        command: contract.reproduction_spec.command ?? '',
        preconditions: contract.reproduction_spec.preconditions,
        cleanup: contract.reproduction_spec.cleanup ?? null,
        success_criteria: contract.reproduction_spec.success_criteria.join('；'),
        timeout_ms: contract.reproduction_spec.timeout_ms,
      },
      refuter_checks: [],
      seq: targetMission.current_seq + 1,
      updated_at: contract.verified_at ?? now,
    };

    set((s) => ({
      missions: s.missions.map((m) =>
        m.mission_id === targetMission.mission_id
          ? {
              ...m,
              current_seq: m.current_seq + 1,
              findings: [mapped, ...m.findings],
              events: [
                {
                  sequence: m.current_seq + 1,
                  event_id: `ev-${m.current_seq + 1}-imp`,
                  run_id: m.run_id,
                  event_type: 'evidence.contract_imported',
                  epoch: m.epoch,
                  payload: { finding_id: uniqueId, source: sourceName, state: mapped.state },
                  created_at: now,
                },
                ...m.events,
              ],
            }
          : m,
      ),
    }));

    return targetMission.mission_id;
  },

  ingestRunEvent: (event) =>
    set((s) => {
      const target = s.missions.find((m) => m.run_id === event.run_id);
      if (!target) return s;

      // Strictly idempotent by event_id
      if (target.events.some((e) => e.event_id === event.event_id)) {
        return s;
      }

      const payload = event.payload ?? {};
      let nextTraffic = s.traffic;

      const updatedMissions = s.missions.map((m) => {
        if (m.run_id !== event.run_id) return m;

        const nextSeq = Math.max(m.current_seq, event.sequence);
        let nextFacts = m.facts;
        let nextHypotheses = m.hypotheses;
        let nextFindings = m.findings;
        let nextTasks = m.tasks;
        let nextUsage = m.usage;

        if (
          (event.event_type === 'fact.recorded' || event.event_type === 'fact.created') &&
          payload.fact &&
          typeof payload.fact === 'object'
        ) {
          nextFacts = upsertById(nextFacts, payload.fact as FactNode, (f) => f.id);
        }

        if (
          (event.event_type === 'hypothesis.created' || event.event_type === 'hypothesis.updated') &&
          payload.hypothesis &&
          typeof payload.hypothesis === 'object'
        ) {
          nextHypotheses = upsertById(
            nextHypotheses,
            payload.hypothesis as HypothesisNode,
            (h) => h.id,
          );
        }

        if (
          (event.event_type === 'finding.created' ||
            event.event_type === 'finding.updated' ||
            event.event_type === 'verifier.finding_promoted') &&
          payload.finding &&
          typeof payload.finding === 'object'
        ) {
          nextFindings = upsertById(
            nextFindings,
            payload.finding as EvidenceFinding,
            (f) => f.finding_id,
          );
        }

        if (
          (event.event_type === 'task.created' || event.event_type === 'task.updated') &&
          payload.task &&
          typeof payload.task === 'object'
        ) {
          nextTasks = upsertById(nextTasks, payload.task as TaskIntent, (t) => t.id);
        }

        if (
          (event.event_type === 'usage' || event.event_type === 'bridge.usage') &&
          isUsageLedger(payload.usage)
        ) {
          nextUsage = {
            input_tokens: m.usage.input_tokens + payload.usage.input_tokens,
            cached_input_tokens: m.usage.cached_input_tokens + payload.usage.cached_input_tokens,
            uncached_input_tokens:
              m.usage.uncached_input_tokens + payload.usage.uncached_input_tokens,
            output_tokens: m.usage.output_tokens + payload.usage.output_tokens,
          };
        }

        return {
          ...m,
          current_seq: nextSeq,
          updated_at: event.created_at,
          facts: nextFacts,
          hypotheses: nextHypotheses,
          findings: nextFindings,
          tasks: nextTasks,
          usage: nextUsage,
          events: [event, ...m.events].slice(0, 200),
        };
      });

      if (
        event.event_type === 'traffic.captured' &&
        payload.flow &&
        typeof payload.flow === 'object'
      ) {
        const flow = payload.flow as TrafficExchange;
        if (!s.traffic.some((t) => t.flow_id === flow.flow_id)) {
          nextTraffic = [flow, ...s.traffic].slice(0, 120);
        }
      }

      return {
        missions: updatedMissions,
        traffic: nextTraffic,
        sse: {
          ...s.sse,
          lastSeq: Math.max(s.sse.lastSeq ?? 0, event.sequence),
          lastEventAt: event.created_at,
        },
      };
    }),
});
