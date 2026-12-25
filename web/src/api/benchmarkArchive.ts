import type { BenchmarkGoldenSummary } from '../types/aporia';

// Hash the selected files before decoding text. Even an empty trace has a digest.
export async function readBenchmarkTraces(summary: BenchmarkGoldenSummary, files: File[]): Promise<Record<string, string>> {
  const cases = new Map((summary.scenarios ?? []).map(c => [c.scenario_id, c]));
  const traces: Record<string, string> = Object.create(null);
  const withDigests = summary.trace_digest_algorithm === 'sha256';
  if (summary.trace_digest_algorithm !== undefined && !withDigests) throw new Error('无法识别轨迹摘要算法');
  if (withDigests && (!Array.isArray(summary.scenarios) || summary.scenarios.length !== summary.scenario_total - summary.scenario_skipped)) {
    throw new Error('报告的场景清单不完整');
  }
  if (cases.size !== (summary.scenarios?.length ?? 0)) throw new Error('报告存在重复的场景 ID');
  const checkEventCount = Array.isArray(summary.scenarios) && summary.scenarios.every(c => c.passed);
  let events = 0;
  for (const file of files) {
    const id = file.name.replace(/\.jsonl$/i, '');
    if (Object.hasOwn(traces, id)) throw new Error(file.name + ' 重复');
    const bytes = await file.arrayBuffer();
    if (withDigests) {
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
      if (hex !== cases.get(id)?.trace_sha256) throw new Error(file.name + ' 的 SHA-256 与报告不符');
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    traces[id] = text;
    if (checkEventCount && text.trimEnd()) {
      for (const line of text.trimEnd().split(/\r?\n/)) {
        const row = JSON.parse(line);
        if (!row || !Number.isInteger(row.seq) || row.seq < 1) throw new Error(file.name + ' 缺少有效事件序号');
        if (row.replay_outcome === undefined) events++;
        else if (row.replay_outcome !== 'duplicate' && row.replay_outcome !== 'conflict') {
          throw new Error(file.name + ' 包含未知的重放结果');
        }
      }
    }
  }
  for (const c of cases.values()) {
    if (!withDigests && c.trace_sha256 !== undefined) throw new Error('报告缺少轨迹摘要算法');
    if ((c.passed || c.trace_sha256 !== undefined) && !Object.hasOwn(traces, c.scenario_id)) {
      throw new Error('缺少轨迹文件 ' + c.scenario_id + '.jsonl');
    }
  }
  if (checkEventCount && events !== summary.event_count) throw new Error('轨迹事件总数与汇总不符');
  return traces;
}
