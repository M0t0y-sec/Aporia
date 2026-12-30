import { expect, test } from 'bun:test';
import { auditBenchmarkTraces, readBenchmarkTraces } from '../src/api/benchmarkArchive.ts';
import { validateBenchmarkSummaryContract } from '../src/api/contractValidator.ts';
import { REPO_LATEST_RUN_SUMMARY_V01 } from '../src/data/benchmarkFixtures.ts';

const emptyDigest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const summary = {
  ...REPO_LATEST_RUN_SUMMARY_V01,
  scenario_total: 1, scenario_passed: 1, event_count: 0, trace_digest_algorithm: 'sha256',
  scenarios: [{scenario_id: 'malformed_frame', passed: true, latency_ms: 2, trace_sha256: emptyDigest}],
};
const file = data => new File([data], 'malformed_frame.jsonl');

test('the console accepts summary digests and verifies an intentionally empty trace', async () => {
  expect(validateBenchmarkSummaryContract(summary).valid).toBe(true);
  const traces = await readBenchmarkTraces(summary, [file('')]);
  expect(traces.malformed_frame).toBe('');
});

test('an altered file, missing file or duplicate name fails folder import', async () => {
  await expect(readBenchmarkTraces(summary, [file('\n')])).rejects.toThrow('SHA-256');
  await expect(readBenchmarkTraces(summary, [])).rejects.toThrow('缺少轨迹');
  await expect(readBenchmarkTraces(summary, [file(''), file('')])).rejects.toThrow('重复');
});

test('legacy summaries are readable and mixed digest metadata is rejected', async () => {
  const legacy = {event_count: 0, scenarios: [{scenario_id: 'malformed_frame', passed: true, latency_ms: 2}]};
  expect((await readBenchmarkTraces(legacy, [file('')])).malformed_frame).toBe('');
  await expect(readBenchmarkTraces({...legacy, event_count: 1}, [file('')])).rejects.toThrow('事件总数');
  expect(validateBenchmarkSummaryContract({...summary, scenarios: legacy.scenarios}).valid).toBe(false);
});

test('failed benchmark reports still validate JSON syntax and seq on existing jsonl files', async () => {
  const failedSummary = {
    ...REPO_LATEST_RUN_SUMMARY_V01,
    scenario_total: 1,
    scenario_passed: 0,
    scenario_failed: 1,
    event_count: 2,
    trace_digest_algorithm: undefined,
    scenarios: [{ scenario_id: 'broken_case', passed: false, latency_ms: 15, error: 'timeout' }],
  };
  const badJsonl = [
    '{not-valid-json',
    JSON.stringify({
      seq: 0,
      event_id: 'ev-bad-seq',
      run_id: 'run-broken',
      epoch: 0,
      actor: 'worker',
      event_type: 'worker.step',
      created_at: '2026-12-25T10:00:00.000Z',
      payload_sha256: emptyDigest,
      payload_bytes: 0,
    }),
  ].join('\n');
  const audit = await auditBenchmarkTraces(failedSummary, [new File([badJsonl], 'broken_case.jsonl')]);
  expect(audit.is_failed_report).toBe(true);
  expect(audit.total_issues).toBeGreaterThanOrEqual(2);
  expect(audit.file_audits.broken_case.issues.some((i) => i.line === 1 && i.code === 'invalid_json')).toBe(true);
  expect(audit.file_audits.broken_case.issues.some((i) => i.line === 2 && i.detail.includes('seq'))).toBe(true);
});
