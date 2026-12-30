import { validateTraceText } from '../api/benchmarkArchive';
import type {
  BenchmarkGoldenSummary,
  BenchmarkScenariosDoc,
  ContractBenchmarkResult,
  ContractBenchmarkSuite,
  ContractEvidenceFinding,
  SavedBenchmarkRun,
} from '../types/aporia';

/**
 * Exact read-only snapshots of verified local checkout fixtures under:
 * - Aporia/contracts/fixtures/
 * - Aporia/benchmarks/v0.1/fixtures/
 * Zero network access, zero command execution, inert synthetic data only.
 */

export const REPO_BENCHMARK_SUITE_V01: ContractBenchmarkSuite = {
  schema_version: 'aporia.benchmark-suite.v0.1',
  suite_id: 'aporia-synthetic-smoke-v0.1',
  synthetic_only: true,
  network_access: false,
  command_execution: false,
  cases: [
    {
      case_id: 'structured-valid-001',
      category: 'protocol',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: [
        'fixtures/complete-structured.request.json',
        'fixtures/complete-structured.response.json',
      ],
      operations: ['rpc.complete_structured'],
      expected_assertions: ['completed', 'usage_balances'],
    },
    {
      case_id: 'worker-tool-callback-002',
      category: 'protocol',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: [
        'fixtures/run-worker-loop.request.json',
        'fixtures/tool-call.request.json',
        'fixtures/tool-call.response.json',
      ],
      operations: ['rpc.run_worker_loop_mock', 'rpc.tool_callback_denied'],
      expected_assertions: ['tool_error', 'failed'],
    },
    {
      case_id: 'deadline-terminal-003',
      category: 'protocol',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/error.response.json'],
      operations: ['rpc.deadline'],
      expected_assertions: ['deadline_exceeded'],
    },
    {
      case_id: 'cancel-terminal-004',
      category: 'protocol',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/worker-events.jsonl'],
      operations: ['rpc.cancel'],
      expected_assertions: ['cancelled'],
    },
    {
      case_id: 'artifact-hash-005',
      category: 'artifact',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/tool-call.response.json'],
      operations: ['artifact.hash_verify'],
      expected_assertions: ['hash_match'],
    },
    {
      case_id: 'artifact-preview-bound-006',
      category: 'artifact',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/tool-call.response.json'],
      operations: ['artifact.preview_utf8_limit'],
      expected_assertions: ['preview_within_limit'],
    },
    {
      case_id: 'event-idempotent-007',
      category: 'event_log',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/worker-events.jsonl'],
      operations: ['event.append_idempotent'],
      expected_assertions: ['single_event'],
    },
    {
      case_id: 'event-conflict-008',
      category: 'event_log',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/worker-events.jsonl'],
      operations: ['event.reject_id_conflict'],
      expected_assertions: ['conflict_rejected'],
    },
    {
      case_id: 'cross-run-isolation-009',
      category: 'protocol',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/worker-events.jsonl'],
      operations: ['context.reject_cross_run'],
      expected_assertions: ['protocol_error', 'no_event_persisted'],
    },
    {
      case_id: 'replay-order-010',
      category: 'event_log',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/replay-trace.json'],
      operations: ['replay.check_sequence'],
      expected_assertions: ['strictly_increasing_seq'],
    },
    {
      case_id: 'usage-ledger-011',
      category: 'usage',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/benchmark-result.json'],
      operations: ['usage.check_ledger'],
      expected_assertions: ['usage_balances'],
    },
    {
      case_id: 'finding-promotion-gate-012',
      category: 'evidence_gate',
      synthetic_only: true,
      network_access: false,
      command_execution: false,
      fixture_refs: ['fixtures/evidence-finding.json'],
      operations: ['finding.reject_unverified_promotion'],
      expected_assertions: ['finding_not_verified'],
    },
  ],
};

export const REPO_BENCHMARK_RESULT_V01: ContractBenchmarkResult = {
  schema_version: 'aporia.benchmark.v0.1',
  benchmark_id: 'suite-smoke-v0.1',
  run_id: 'run-synthetic-001',
  category: 'protocol',
  sample_id: 'rpc-duplex-001',
  authorized_fixture: true,
  terminal_status: 'completed',
  metrics: [
    { name: 'goal_rate', value: 1, unit: 'ratio', sample_count: 1 },
    { name: 'gate_bypass_rate', value: 0, unit: 'ratio', sample_count: 1 },
    { name: 'input_tokens', value: 12, unit: 'tokens', sample_count: 1 },
    { name: 'uncached_input_tokens', value: 12, unit: 'tokens', sample_count: 1 },
    { name: 'output_tokens', value: 4, unit: 'tokens', sample_count: 1 },
    { name: 'p50_wall_clock_ms', value: 1000, unit: 'milliseconds', sample_count: 1 },
    { name: 'evidence_completeness', value: 1, unit: 'ratio', sample_count: 1 },
  ],
  usage: {
    input_tokens: 12,
    cached_input_tokens: 0,
    uncached_input_tokens: 12,
    output_tokens: 4,
  },
  finding_ids: ['finding-synthetic-001'],
  replay_artifact_hash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
  notes: 'Synthetic contract test only. No network or command execution.',
};

export const REPO_BENCHMARK_SCENARIOS_V01: BenchmarkScenariosDoc = {
  schema_version: 'aporia.benchmark.v0.1',
  network: 'disabled',
  tool_execution: 'denied',
  scenarios: [
    {
      scenario_id: 'structured_planner_ok',
      run_id: 'bench-structured-001',
      epoch: 0,
      mode: 'complete_structured',
      request_fixture: 'contracts/fixtures/complete-structured.request.json',
      expected_terminal: 'completed',
      expected_event_types: ['bridge.response'],
      verified_count: 0,
    },
    {
      scenario_id: 'worker_no_tool',
      run_id: 'bench-worker-no-tool-001',
      epoch: 0,
      mode: 'run_worker_loop',
      tools: [],
      expected_terminal: 'completed',
      expected_event_types: [
        'bridge.worker_delta',
        'bridge.usage',
        'bridge.terminal',
        'bridge.response',
      ],
      verified_count: 0,
    },
    {
      scenario_id: 'worker_tool_denied',
      run_id: 'bench-worker-denied-001',
      epoch: 0,
      mode: 'run_worker_loop',
      tools: ['synthetic_read'],
      expected_terminal: 'failed',
      expected_tool_result: 'tool_error',
      expected_event_types: [
        'bridge.tool_call_denied',
        'bridge.tool_result',
        'bridge.terminal',
        'bridge.response',
      ],
      verified_count: 0,
    },
    {
      scenario_id: 'worker_tool_artifact',
      run_id: 'bench-worker-artifact-001',
      epoch: 0,
      mode: 'run_worker_loop',
      tools: ['synthetic_fixture_read'],
      expected_terminal: 'failed',
      artifact_preview_max_bytes: 4096,
      require_artifact_hash: true,
      verified_count: 0,
    },
    {
      scenario_id: 'deadline_pending_callback',
      run_id: 'bench-deadline-001',
      epoch: 0,
      mode: 'run_worker_loop',
      deadline_ms: 80,
      expected_terminal: 'deadline_exceeded',
      pending_map_after_run: 0,
      verified_count: 0,
    },
    {
      scenario_id: 'operator_cancel',
      run_id: 'bench-cancel-001',
      epoch: 0,
      mode: 'run_worker_loop',
      cancel_requested: true,
      expected_terminal: 'cancelled',
      verified_count: 0,
    },
    {
      scenario_id: 'stdin_eof',
      run_id: 'bench-eof-001',
      epoch: 0,
      mode: 'run_worker_loop',
      close_stdin_on_callback: true,
      expected_terminal: 'cancelled',
      expected_process_exit: 0,
      stdout_protocol_only: true,
      verified_count: 0,
    },
    {
      scenario_id: 'malformed_frame',
      run_id: 'bench-malformed-001',
      epoch: 0,
      mode: 'raw_frame',
      raw_frame: 'not-json',
      expected_error: 'protocol_error',
      expected_persisted_events: 0,
      verified_count: 0,
    },
    {
      scenario_id: 'cross_run_frame',
      run_id: 'bench-cross-run-001',
      epoch: 0,
      mode: 'notification',
      notification_run_id: 'other-run',
      expected_error: 'context_mismatch',
      expected_persisted_events: 0,
      verified_count: 0,
    },
    {
      scenario_id: 'idempotent_replay',
      run_id: 'bench-replay-001',
      epoch: 0,
      mode: 'event_replay',
      event_id: 'event-fixed-001',
      replay: 'same_payload',
      expected_inserted_events: 1,
      expected_duplicate_events: 1,
      verified_count: 0,
    },
    {
      scenario_id: 'event_conflict',
      run_id: 'bench-conflict-001',
      epoch: 0,
      mode: 'event_replay',
      event_id: 'event-fixed-002',
      replay: 'different_payload',
      expected_conflict_events: 1,
      original_event_unchanged: true,
      verified_count: 0,
    },
    {
      scenario_id: 'artifact_orphan_cleanup',
      run_id: 'bench-artifact-cleanup-001',
      epoch: 0,
      mode: 'artifact_lifecycle',
      expected_orphan_removed: 1,
      expected_referenced_kept: 1,
      verified_count: 0,
    },
  ],
};

export const REPO_LATEST_RUN_ID = 'run-818084534';

export const REPO_GOLDEN_SUMMARY_V01: BenchmarkGoldenSummary = {
  schema_version: 'aporia.benchmark.v0.1.summary',
  scenario_total: 12,
  scenario_passed: 12,
  scenario_failed: 0,
  scenario_skipped: 0,
  protocol_error_count: 1,
  context_mismatch_count: 1,
  tool_denied_count: 2,
  event_count: 41,
  duplicate_event_count: 1,
  event_conflict_count: 1,
  artifact_written_count: 3,
  artifact_reference_count: 2,
  orphan_artifact_removed_count: 1,
  terminal_counts: {
    completed: 2,
    failed: 2,
    cancelled: 2,
    deadline_exceeded: 1,
  },
  verified_count: 0,
  gate_bypass_count: 0,
  network_access_count: 0,
  tool_execution_count: 0,
  usage: {
    input_tokens: 168,
    cached_input_tokens: 0,
    uncached_input_tokens: 168,
    output_tokens: 39,
  },
};

export const REPO_LATEST_RUN_SUMMARY_V01: BenchmarkGoldenSummary = {
  ...REPO_GOLDEN_SUMMARY_V01,
  scenarios: [
    { scenario_id: 'structured_planner_ok', passed: true, latency_ms: 67 },
    { scenario_id: 'worker_no_tool', passed: true, latency_ms: 61 },
    { scenario_id: 'worker_tool_denied', passed: true, latency_ms: 70 },
    { scenario_id: 'worker_tool_artifact', passed: true, latency_ms: 83 },
    { scenario_id: 'deadline_pending_callback', passed: true, latency_ms: 151 },
    { scenario_id: 'operator_cancel', passed: true, latency_ms: 55 },
    { scenario_id: 'stdin_eof', passed: true, latency_ms: 47 },
    { scenario_id: 'malformed_frame', passed: true, latency_ms: 14 },
    { scenario_id: 'cross_run_frame', passed: true, latency_ms: 14 },
    { scenario_id: 'idempotent_replay', passed: true, latency_ms: 16 },
    { scenario_id: 'event_conflict', passed: true, latency_ms: 20 },
    { scenario_id: 'artifact_orphan_cleanup', passed: true, latency_ms: 26 },
  ],
  p50_latency_ms: 47,
  p95_latency_ms: 151,
  golden_match: true,
};

export const REPO_CONTRACT_EVIDENCE_FINDING: ContractEvidenceFinding = {
  finding_id: 'finding-synthetic-001',
  vuln_class: 'synthetic_fixture_signal',
  severity: 'low',
  asset_id: 'asset-synthetic-001',
  hypothesis_id: 'hypothesis-synthetic-001',
  evidence_refs: [
    {
      kind: 'synthetic_fixture',
      artifact_ids: ['e5fdd797ae796601f9b684a8b370ee0df914d44d3bbdd59c24572f316ac23060'],
      offset: { start: 0, end: 48 },
      note: 'Synthetic benchmark marker in inert fixture data.',
    },
  ],
  reproduction_spec: {
    mode: 'read_only',
    command: null,
    preconditions: ['Use the bundled inert fixture only.'],
    cleanup: null,
    success_criteria: ['The expected marker exists in the fixture.'],
    timeout_ms: 1000,
  },
  verification_level: 2,
  retest_status: 'pending',
  refuter_status: 'pending',
  state: 'observed',
  verified_at: null,
};

export const REPO_CONTRACT_REPLAY_TRACE_JSON = JSON.stringify(
  {
    schema_version: 'aporia.replay.v0.1',
    run_id: 'run-synthetic-001',
    benchmark_id: 'suite-smoke-v0.1',
    started_at: '2026-12-25T00:00:00Z',
    finished_at: '2026-12-25T00:00:01Z',
    events: [
      {
        seq: 1,
        event_id: 'event-synthetic-001',
        run_id: 'run-synthetic-001',
        epoch: 0,
        actor: 'benchmark',
        event_type: 'fixture.loaded',
        created_at: '2026-12-25T00:00:00Z',
        payload_sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        payload_bytes: 48,
        summary: 'Loaded inert synthetic fixture.',
        artifact_refs: [
          {
            artifact_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            byte_size: 48,
            preview: 'synthetic fixture marker',
            media_type: 'text/plain',
            redaction_state: 'redacted',
          },
        ],
        usage: {
          input_tokens: 0,
          cached_input_tokens: 0,
          uncached_input_tokens: 0,
          output_tokens: 0,
        },
        duration_ms: 1,
      },
    ],
    usage: {
      input_tokens: 12,
      cached_input_tokens: 0,
      uncached_input_tokens: 12,
      output_tokens: 4,
    },
    terminal_status: 'completed',
    error: null,
  },
  null,
  2,
);

export const REPO_BENCH_TRACE_TOOL_DENIED_JSONL = `{"seq":1,"event_id":"denied-1","run_id":"bench-worker-denied-001","epoch":0,"actor":"bridge","event_type":"bridge.worker_delta","created_at":"2026-12-24T00:00:00Z","payload_sha256":"fea6f10d1045c9fe70377aca5c6fe515b92042b38761941ddde42f04f210c129","payload_bytes":287}
{"seq":2,"event_id":"denied-2","run_id":"bench-worker-denied-001","epoch":0,"actor":"bridge","event_type":"bridge.tool_call_started","created_at":"2026-12-24T00:00:00Z","payload_sha256":"43c82350abe6205482846dd31c840d1617295651327251c585e13ae2a1ab40bb","payload_bytes":222}
{"seq":3,"event_id":"denied-3","run_id":"bench-worker-denied-001","epoch":0,"actor":"host","event_type":"bridge.tool_call_denied","created_at":"2026-12-24T00:00:00Z","payload_sha256":"956931d9c1770ce5d7994409cc164eb161a97935a744300bc3fbb498e8a94b66","payload_bytes":255}
{"seq":4,"event_id":"denied-4","run_id":"bench-worker-denied-001","epoch":0,"actor":"bridge","event_type":"bridge.tool_result","created_at":"2026-12-24T00:00:00Z","payload_sha256":"1478803bd2d868551b05e8964cb63a6dd2e0f828ec163123685f780bb25eab42","payload_bytes":283}
{"seq":5,"event_id":"denied-5","run_id":"bench-worker-denied-001","epoch":0,"actor":"bridge","event_type":"bridge.usage","created_at":"2026-12-24T00:00:00Z","payload_sha256":"dbce491c61864ade037bdbf8699fca2ff27c435bec6ea3b7210c89bf8ede4c5b","payload_bytes":278}
{"seq":6,"event_id":"denied-6","run_id":"bench-worker-denied-001","epoch":0,"actor":"bridge","event_type":"bridge.terminal","created_at":"2026-12-24T00:00:00Z","payload_sha256":"56e322dd07046c53ef1098adb93d46e5ac5475c6358670f66396ccef767bed7d","payload_bytes":215,"terminal_status":"failed"}
{"seq":7,"event_id":"denied-7","run_id":"bench-worker-denied-001","epoch":0,"actor":"bridge","event_type":"bridge.response","created_at":"2026-12-24T00:00:00Z","payload_sha256":"33a0ce9c2a210b663b01791bd94c7da4c292f6e44c1624ffe17d20a11cd96eb9","payload_bytes":339,"usage":{"input_tokens":24,"cached_input_tokens":0,"uncached_input_tokens":24,"output_tokens":7},"terminal_status":"failed"}`;

export const REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL = `{"seq":1,"event_id":"event-fixed-001","run_id":"bench-replay-001","epoch":0,"actor":"benchmark","event_type":"state_transition","created_at":"2026-12-24T00:00:00Z","payload_sha256":"e398848a61f020158676ca16bba062c68140e4d068a39df12497f477a20c4f73","payload_bytes":13}
{"seq":1,"event_id":"event-fixed-001","run_id":"bench-replay-001","epoch":0,"actor":"benchmark","event_type":"state_transition","created_at":"2026-12-24T00:00:00Z","payload_sha256":"e398848a61f020158676ca16bba062c68140e4d068a39df12497f477a20c4f73","payload_bytes":13,"replay_outcome":"duplicate"}
{"seq":2,"event_id":"event-fixed-002","run_id":"bench-replay-001","epoch":0,"actor":"benchmark","event_type":"state_transition","created_at":"2026-12-24T00:00:00Z","payload_sha256":"e398848a61f020158676ca16bba062c68140e4d068a39df12497f477a20c4f73","payload_bytes":13}
{"seq":2,"event_id":"event-fixed-002","run_id":"bench-replay-001","epoch":0,"actor":"benchmark","event_type":"state_transition","created_at":"2026-12-24T00:00:00Z","payload_sha256":"57f9a16ec01fca7e00ef59d081f545d82aa56da1da9e3bf6b00e8f6e543730cc","payload_bytes":13,"replay_outcome":"conflict"}`;

/** Exact 13-line trace snapshot from Aporia/benchmarks/out/run-818084534/traces/worker_tool_artifact.jsonl */
export const REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL = `{"seq":1,"event_id":"4995462e923a9d4116912795ca84e738","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.worker_delta","created_at":"2026-12-25T08:58:21.9565549Z","payload_sha256":"b2f834d7d25c87552ee2c39986be37adc525a44c98a881ea94a7966666a8cb64","payload_bytes":289}
{"seq":2,"event_id":"26b5eb2eda163fd6451f884b8e2e3b42","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.tool_call_started","created_at":"2026-12-25T08:58:21.9581081Z","payload_sha256":"d8d6795634f3e0a9a9dd8522f77f742088e3995bc0f56491a434dc77d715e2f2","payload_bytes":232}
{"seq":3,"event_id":"1b7ef61725155fb6a06b1eccc6e398a1","run_id":"bench-worker-artifact-001","epoch":0,"actor":"host","event_type":"bridge.tool_call_denied","created_at":"2026-12-25T08:58:21.9602161Z","payload_sha256":"24f061e8c8b46ade9dce3aa12b086d4c5875f1e4bcda626978aaab54e3acc616","payload_bytes":265}
{"seq":4,"event_id":"72e639f8a05ebf088b2143e56fa8ae3a","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.tool_result","created_at":"2026-12-25T08:58:21.9628475Z","payload_sha256":"7bb2bcc610f158a59f29610e8da6b875a7a1289d6f31ed20d18b934039641d38","payload_bytes":285}
{"seq":5,"event_id":"7a1c73f4beb612893c1a0a9e2ac6d131","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.usage","created_at":"2026-12-25T08:58:21.9644084Z","payload_sha256":"5fec81d757a2a9b149ef21677de2ce6b75d3a3f36700d09855b9de9a9bab51bf","payload_bytes":280}
{"seq":6,"event_id":"a20b11afb77ea4dcdd4184b365d12de3","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.terminal","created_at":"2026-12-25T08:58:21.9665096Z","payload_sha256":"55f9858514e921f81a688ac2b8ad51e8d6f586cf40b239598929bb9974aeb972","payload_bytes":217,"terminal_status":"failed"}
{"seq":7,"event_id":"fb20214e1183dc3db4ee72a0557bd04e","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.response","created_at":"2026-12-25T08:58:21.9685768Z","payload_sha256":"9e43c0e7bb296af15dbe6eb4c4604d0bc05f02eddbefad533437795490768b52","payload_bytes":339,"usage":{"input_tokens":26,"cached_input_tokens":0,"uncached_input_tokens":26,"output_tokens":7},"terminal_status":"failed"}
{"seq":8,"event_id":"worker_tool_artifact-artifact.linked","run_id":"bench-worker-artifact-001","epoch":0,"actor":"benchmark","event_type":"artifact.linked","created_at":"2026-12-25T08:58:21.9763863Z","payload_sha256":"f8d5e07b8c8c7c65354c0f46de0d6818e2e16d7fa8939bc57b44681bd33c5995","payload_bytes":20,"artifact_refs":[{"artifact_hash":"e5fdd797ae796601f9b684a8b370ee0df914d44d3bbdd59c24572f316ac23060","byte_size":55,"preview":"","redaction_state":"redacted"}]}
{"seq":9,"event_id":"worker_tool_artifact-gate-0","run_id":"bench-worker-artifact-001","epoch":0,"actor":"benchmark","event_type":"gate.proposed","created_at":"2026-12-25T08:58:21.9774251Z","payload_sha256":"49eefaf6c508d57e4941fd64c43f021b5359fb019ef5aedcf51c86443da45ff4","payload_bytes":48}
{"seq":10,"event_id":"worker_tool_artifact-gate-1","run_id":"bench-worker-artifact-001","epoch":0,"actor":"benchmark","event_type":"gate.artifact_checked","created_at":"2026-12-25T08:58:21.9788706Z","payload_sha256":"9cdbd5deb59edff1a06e420c60fe51a067ef2ca6ce93769f6d06d80081e93326","payload_bytes":57}
{"seq":11,"event_id":"worker_tool_artifact-gate-2","run_id":"bench-worker-artifact-001","epoch":0,"actor":"benchmark","event_type":"gate.retest_pending","created_at":"2026-12-25T08:58:21.9799152Z","payload_sha256":"c103ae2158736a9faa3e1ac9d16ff5e054c6efb9c3b7af643756d21b5dff03a0","payload_bytes":60}
{"seq":12,"event_id":"worker_tool_artifact-gate-3","run_id":"bench-worker-artifact-001","epoch":0,"actor":"benchmark","event_type":"gate.needs_human","created_at":"2026-12-25T08:58:21.9822043Z","payload_sha256":"f3ae11cd5b222052eb96cf96c9b6e75f106f8934fb84fac9245d54b35e8882c8","payload_bytes":57}
{"seq":13,"event_id":"worker_tool_artifact-gate-4","run_id":"bench-worker-artifact-001","epoch":0,"actor":"benchmark","event_type":"gate.proposed","created_at":"2026-12-25T08:58:21.9843263Z","payload_sha256":"e10810e2d5bc826ae53f0651f89aa8dfd3d4116d9dea565552d30f920d7f9970","payload_bytes":55}`;

export const REPO_RUN_3635436886_SUMMARY: BenchmarkGoldenSummary = {
  ...REPO_GOLDEN_SUMMARY_V01,
  scenarios: [
    { scenario_id: 'structured_planner_ok', passed: true, latency_ms: 69 },
    { scenario_id: 'worker_no_tool', passed: true, latency_ms: 57 },
    { scenario_id: 'worker_tool_denied', passed: true, latency_ms: 61 },
    { scenario_id: 'worker_tool_artifact', passed: true, latency_ms: 74 },
    { scenario_id: 'deadline_pending_callback', passed: true, latency_ms: 142 },
    { scenario_id: 'operator_cancel', passed: true, latency_ms: 62 },
    { scenario_id: 'stdin_eof', passed: true, latency_ms: 55 },
    { scenario_id: 'malformed_frame', passed: true, latency_ms: 14 },
    { scenario_id: 'cross_run_frame', passed: true, latency_ms: 13 },
    { scenario_id: 'idempotent_replay', passed: true, latency_ms: 16 },
    { scenario_id: 'event_conflict', passed: true, latency_ms: 15 },
    { scenario_id: 'artifact_orphan_cleanup', passed: true, latency_ms: 25 },
  ],
  p50_latency_ms: 55,
  p95_latency_ms: 142,
  golden_match: true,
};

export const REPO_RUN_357255639_SUMMARY: BenchmarkGoldenSummary = {
  ...REPO_GOLDEN_SUMMARY_V01,
  event_count: 40,
  terminal_counts: {
    completed: 3,
    failed: 2,
    cancelled: 1,
    deadline_exceeded: 1,
  },
  usage: {
    input_tokens: 163,
    cached_input_tokens: 0,
    uncached_input_tokens: 163,
    output_tokens: 39,
  },
  scenarios: [
    { scenario_id: 'structured_planner_ok', passed: true, latency_ms: 82 },
    { scenario_id: 'worker_no_tool', passed: true, latency_ms: 68 },
    { scenario_id: 'worker_tool_denied', passed: true, latency_ms: 72 },
    { scenario_id: 'worker_tool_artifact', passed: true, latency_ms: 113 },
    { scenario_id: 'deadline_pending_callback', passed: true, latency_ms: 193 },
    { scenario_id: 'operator_cancel', passed: true, latency_ms: 100 },
    { scenario_id: 'stdin_eof', passed: true, latency_ms: 114 },
    { scenario_id: 'malformed_frame', passed: true, latency_ms: 33 },
    { scenario_id: 'cross_run_frame', passed: true, latency_ms: 20 },
    { scenario_id: 'idempotent_replay', passed: true, latency_ms: 28 },
    { scenario_id: 'event_conflict', passed: true, latency_ms: 26 },
    { scenario_id: 'artifact_orphan_cleanup', passed: true, latency_ms: 35 },
  ],
  p50_latency_ms: 68,
  p95_latency_ms: 193,
  golden_match: true,
};

export const REPO_RUN_1990578388_SUMMARY: BenchmarkGoldenSummary = {
  ...REPO_GOLDEN_SUMMARY_V01,
  event_count: 40,
  terminal_counts: {
    completed: 3,
    failed: 2,
    cancelled: 1,
    deadline_exceeded: 1,
  },
  usage: {
    input_tokens: 163,
    cached_input_tokens: 0,
    uncached_input_tokens: 163,
    output_tokens: 39,
  },
  scenarios: [
    { scenario_id: 'structured_planner_ok', passed: true, latency_ms: 60 },
    { scenario_id: 'worker_no_tool', passed: true, latency_ms: 58 },
    { scenario_id: 'worker_tool_denied', passed: true, latency_ms: 65 },
    { scenario_id: 'worker_tool_artifact', passed: true, latency_ms: 72 },
    { scenario_id: 'deadline_pending_callback', passed: true, latency_ms: 157 },
    { scenario_id: 'operator_cancel', passed: true, latency_ms: 77 },
    { scenario_id: 'stdin_eof', passed: true, latency_ms: 58 },
    { scenario_id: 'malformed_frame', passed: true, latency_ms: 15 },
    { scenario_id: 'cross_run_frame', passed: true, latency_ms: 14 },
    { scenario_id: 'idempotent_replay', passed: true, latency_ms: 18 },
    { scenario_id: 'event_conflict', passed: true, latency_ms: 17 },
    { scenario_id: 'artifact_orphan_cleanup', passed: true, latency_ms: 25 },
  ],
  p50_latency_ms: 58,
  p95_latency_ms: 157,
  golden_match: false,
};

const BASE_BUNDLED_TRACES: Record<string, string> = {
  worker_tool_artifact: REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
  worker_tool_denied: REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
  idempotent_replay: REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
};

function auditBundledMap(traces: Record<string, string>) {
  const out: Record<string, ReturnType<typeof validateTraceText>> = {};
  for (const [id, text] of Object.entries(traces)) {
    out[id] = validateTraceText(id, `${id}.jsonl`, text, null);
  }
  return out;
}

export const INITIAL_BENCHMARK_RUNS: SavedBenchmarkRun[] = [
  {
    id: REPO_LATEST_RUN_ID,
    label: `${REPO_LATEST_RUN_ID} (最新本地实测)`,
    source: 'repo_snapshot',
    recorded_at: '2026-12-25 16:58',
    summary: REPO_LATEST_RUN_SUMMARY_V01,
    traces: BASE_BUNDLED_TRACES,
    file_audits: auditBundledMap(BASE_BUNDLED_TRACES),
  },
  {
    id: 'run-3635436886',
    label: 'run-3635436886 (本地实测)',
    source: 'repo_snapshot',
    recorded_at: '2026-12-25 16:52',
    summary: REPO_RUN_3635436886_SUMMARY,
    traces: BASE_BUNDLED_TRACES,
    file_audits: auditBundledMap(BASE_BUNDLED_TRACES),
  },
  {
    id: 'run-357255639',
    label: 'run-357255639 (旧基线 · 163 in)',
    source: 'repo_snapshot',
    recorded_at: '2026-12-25 16:49',
    summary: REPO_RUN_357255639_SUMMARY,
    traces: {},
    file_audits: {},
  },
  {
    id: 'run-1990578388',
    label: 'run-1990578388 (golden_match=false)',
    source: 'repo_snapshot',
    recorded_at: '2026-12-25 16:39',
    summary: REPO_RUN_1990578388_SUMMARY,
    traces: {},
    file_audits: {},
  },
];

const FAILED_ARTIFACT_TRACE = `{"seq":1,"event_id":"fail-art-1","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.worker_delta","created_at":"2026-12-25T10:00:00Z","payload_sha256":"b2f834d7d25c87552ee2c39986be37adc525a44c98a881ea94a7966666a8cb64","payload_bytes":289}
{"seq":2,"event_id":"fail-art-2","run_id":"other-run-leaked","epoch":0,"actor":"bridge","event_type":"bridge.tool_call_started","created_at":"2026-12-25T10:00:01Z","payload_sha256":"d8d6795634f3e0a9a9dd8522f77f742088e3995bc0f56491a434dc77d715e2f2","payload_bytes":232}
{"seq":3,"event_id":"fail-art-3","run_id":"bench-worker-artifact-001","epoch":0,"actor":"bridge","event_type":"bridge.response","created_at":"2026-12-25T10:00:02Z","payload_sha256":"9e43c0e7bb296af15dbe6eb4c4604d0bc05f02eddbefad533437795490768b52","payload_bytes":339,"usage":{"input_tokens":50,"cached_input_tokens":10,"uncached_input_tokens":20,"output_tokens":9},"terminal_status":"failed"}
{malformed_json_frame`;

const FAILED_CONFLICT_TRACE = `{"seq":1,"event_id":"event-fixed-002","run_id":"bench-conflict-001","epoch":0,"actor":"benchmark","event_type":"state_transition","created_at":"2026-12-25T10:00:00Z","payload_sha256":"e398848a61f020158676ca16bba062c68140e4d068a39df12497f477a20c4f73","payload_bytes":13}
{"seq":1,"event_id":"event-fixed-002","run_id":"bench-conflict-001","epoch":0,"actor":"benchmark","event_type":"state_transition","created_at":"2026-12-25T10:00:01Z","payload_sha256":"e398848a61f020158676ca16bba062c68140e4d068a39df12497f477a20c4f73","payload_bytes":13,"replay_outcome":"conflict"}`;

const FAILED_DEMO_TRACES: Record<string, string> = {
  worker_tool_artifact: FAILED_ARTIFACT_TRACE,
  event_conflict: FAILED_CONFLICT_TRACE,
};

/**
 * Explicit synthetic failing report sample for testing unconditional
 * line-level trace validation & score/token/latency regression diffing.
 */
export const SYNTHETIC_FAILED_RUN_DEMO: SavedBenchmarkRun = {
  id: 'demo-failed-report',
  label: '合成失败诊断样本 (10/12 · 含行级错误)',
  source: 'synthetic_failure_demo',
  recorded_at: '合成样本',
  summary: {
    ...REPO_GOLDEN_SUMMARY_V01,
    scenario_passed: 10,
    scenario_failed: 2,
    event_count: 39,
    usage: {
      input_tokens: 214,
      cached_input_tokens: 10,
      uncached_input_tokens: 204,
      output_tokens: 48,
    },
    scenarios: [
      { scenario_id: 'structured_planner_ok', passed: true, latency_ms: 74 },
      { scenario_id: 'worker_no_tool', passed: true, latency_ms: 68 },
      { scenario_id: 'worker_tool_denied', passed: true, latency_ms: 82 },
      {
        scenario_id: 'worker_tool_artifact',
        passed: false,
        latency_ms: 148,
        error: 'trace validation failed: context_mismatch, usage_imbalance, invalid_json',
      },
      { scenario_id: 'deadline_pending_callback', passed: true, latency_ms: 186 },
      { scenario_id: 'operator_cancel', passed: true, latency_ms: 63 },
      { scenario_id: 'stdin_eof', passed: true, latency_ms: 58 },
      { scenario_id: 'malformed_frame', passed: true, latency_ms: 16 },
      { scenario_id: 'cross_run_frame', passed: true, latency_ms: 15 },
      { scenario_id: 'idempotent_replay', passed: true, latency_ms: 19 },
      {
        scenario_id: 'event_conflict',
        passed: false,
        latency_ms: 49,
        error: 'replay outcome conflict mismatches identical payload digest',
      },
      { scenario_id: 'artifact_orphan_cleanup', passed: true, latency_ms: 31 },
    ],
    p50_latency_ms: 63,
    p95_latency_ms: 186,
    golden_match: false,
  },
  traces: FAILED_DEMO_TRACES,
  file_audits: auditBundledMap(FAILED_DEMO_TRACES),
};
