import { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  FlaskConical,
  FolderOpen,
  Play,
  RotateCcw,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  EVIDENCE_FIXTURE_SHA256,
  evaluateSyntheticEvidenceGate,
  validateBenchmarkResultContract,
  validateBenchmarkSuiteContract,
  validateBenchmarkSummaryContract,
  validateEvidenceContract,
  type ContractCheckItem,
} from '../api/contractValidator';
import { parseAporiaTrace, REPO_CONTRACT_FIXTURE_JSONL } from '../api/traceParser';
import { readBenchmarkTraces } from '../api/benchmarkArchive';
import {
  REPO_BENCHMARK_RESULT_V01,
  REPO_BENCHMARK_SCENARIOS_V01,
  REPO_BENCHMARK_SUITE_V01,
  REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
  REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
  REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
  REPO_CONTRACT_EVIDENCE_FINDING,
  REPO_CONTRACT_REPLAY_TRACE_JSON,
  REPO_GOLDEN_SUMMARY_V01,
  REPO_LATEST_RUN_ID,
  REPO_LATEST_RUN_SUMMARY_V01,
} from '../data/benchmarkFixtures';
import { useAporiaStore } from '../store/useAporiaStore';
import type {
  BenchmarkGoldenSummary,
  BenchmarkScenarioSpec,
  ContractBenchmarkCase,
  ContractBenchmarkCaseCategory,
  ContractBenchmarkResult,
  ContractEvidenceFinding,
} from '../types/aporia';
import { Badge, formatTokens } from '../components/ui/Primitives';

type BenchTab = 'suite' | 'summary' | 'gate_lab';
type SuiteSubMode = 'runner' | 'contract_suite';

const CASE_TO_SCENARIO_ID: Record<string, string> = {
  'structured-valid-001': 'structured_planner_ok',
  'worker-tool-callback-002': 'worker_tool_denied',
  'deadline-terminal-003': 'deadline_pending_callback',
  'cancel-terminal-004': 'operator_cancel',
  'artifact-hash-005': 'worker_tool_artifact',
  'artifact-preview-bound-006': 'worker_tool_artifact',
  'event-idempotent-007': 'idempotent_replay',
  'event-conflict-008': 'event_conflict',
  'cross-run-isolation-009': 'cross_run_frame',
};

const BUNDLED_SCENARIO_TRACES: Record<string, { source: string; content: string }> = {
  worker_tool_artifact: {
    source: `benchmarks/out/${REPO_LATEST_RUN_ID}/traces/worker_tool_artifact.jsonl`,
    content: REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
  },
  worker_tool_denied: {
    source: 'benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl',
    content: REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
  },
  idempotent_replay: {
    source: 'benchmarks/v0.1/fixtures/traces/idempotent-replay.jsonl',
    content: REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
  },
};

const VERIFY_CLI = `cd Aporia
go run ./cmd/aporia benchmark -out benchmarks/out
go run ./cmd/aporia replay -trace benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node contracts/test-contracts.mjs $report.DirectoryName`;

interface MergedCaseRow {
  testCase: ContractBenchmarkCase;
  scenario: BenchmarkScenarioSpec | null;
}

export function BenchmarksView() {
  const {
    importedBenchmarkResult,
    importedBenchmarkSummary,
    importedRunLabel,
    importedBenchmarkTraces,
    setImportedBenchmarkResult,
    setImportedBenchmarkRun,
    setLoadedReplay,
    setGlobalRoute,
    importContractFinding,
    enterMission,
  } = useAporiaStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<BenchTab>('suite');
  const [suiteSubMode, setSuiteSubMode] = useState<SuiteSubMode>('runner');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ContractBenchmarkCaseCategory>('all');
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('worker_tool_artifact');
  const [selectedCaseId, setSelectedCaseId] = useState<string>(
    REPO_BENCHMARK_SUITE_V01.cases[0].case_id,
  );
  const [selfCheckResults, setSelfCheckResults] = useState<
    { label: string; passed: boolean; detail: string }[] | null
  >(null);
  const [importFeedback, setImportFeedback] = useState<{
    tone: 'verified' | 'danger';
    message: string;
  } | null>(null);
  const [copiedCli, setCopiedCli] = useState(false);

  // Evidence Gate Lab state
  const [labText, setLabText] = useState(() =>
    JSON.stringify(REPO_CONTRACT_EVIDENCE_FINDING, null, 2),
  );

  const activeSummary: BenchmarkGoldenSummary =
    importedBenchmarkSummary ?? REPO_LATEST_RUN_SUMMARY_V01;
  const activeRunTitle = importedRunLabel ?? `${REPO_LATEST_RUN_ID} 本地实测快照`;
  const activeResult: ContractBenchmarkResult =
    importedBenchmarkResult ?? REPO_BENCHMARK_RESULT_V01;

  const runnerRows = useMemo(() => {
    const resultsMap = new Map(
      (activeSummary.scenarios ?? []).map((r) => [r.scenario_id, r]),
    );
    return REPO_BENCHMARK_SCENARIOS_V01.scenarios.map((spec) => ({
      spec,
      run: resultsMap.get(spec.scenario_id) ?? null,
    }));
  }, [activeSummary.scenarios]);

  const maxLatencyMs = useMemo(() => {
    return Math.max(1, ...runnerRows.map((r) => r.run?.latency_ms ?? 0));
  }, [runnerRows]);

  const selectedRunner = useMemo(() => {
    return runnerRows.find((r) => r.spec.scenario_id === selectedScenarioId) ?? runnerRows[0] ?? null;
  }, [runnerRows, selectedScenarioId]);

  const selectedRunnerTrace = useMemo(() => {
    if (!selectedRunner) return null;
    const id = selectedRunner.spec.scenario_id;
    if (importedRunLabel) {
      if (!Object.hasOwn(importedBenchmarkTraces, id)) return null;
      const source = `${importedRunLabel ?? 'imported-run'}/traces/${id}.jsonl`;
      return { source, content: importedBenchmarkTraces[id] };
    }
    return BUNDLED_SCENARIO_TRACES[id] ?? null;
  }, [importedBenchmarkTraces, importedRunLabel, selectedRunner]);

  const selectedRunnerLedger = useMemo(() => {
    if (!selectedRunnerTrace) return null;
    return parseAporiaTrace(selectedRunnerTrace.content, selectedRunnerTrace.source);
  }, [selectedRunnerTrace]);

  const mergedCases = useMemo<MergedCaseRow[]>(() => {
    return REPO_BENCHMARK_SUITE_V01.cases
      .filter((c) => categoryFilter === 'all' || c.category === categoryFilter)
      .map((c) => {
        const mappedId = CASE_TO_SCENARIO_ID[c.case_id];
        const scenario =
          REPO_BENCHMARK_SCENARIOS_V01.scenarios.find((s) => s.scenario_id === mappedId) ?? null;
        return { testCase: c, scenario };
      });
  }, [categoryFilter]);

  const selectedMerged = useMemo<MergedCaseRow | null>(() => {
    return (
      mergedCases.find((m) => m.testCase.case_id === selectedCaseId) ?? mergedCases[0] ?? null
    );
  }, [mergedCases, selectedCaseId]);

  const labEvaluation = useMemo<{
    parsed: unknown;
    parseError: string | null;
    report: { schema: string; valid: boolean; checks: ContractCheckItem[] } | null;
  }>(() => {
    try {
      const parsed = JSON.parse(labText) as unknown;
      return { parsed, parseError: null, report: validateEvidenceContract(parsed) };
    } catch (err) {
      return { parsed: null, parseError: (err as Error).message, report: null };
    }
  }, [labText]);

  const labGateDecisions = useMemo(() => {
    if (labEvaluation.parseError || !labEvaluation.parsed) return [];
    return evaluateSyntheticEvidenceGate(labEvaluation.parsed);
  }, [labEvaluation.parseError, labEvaluation.parsed]);

  const handleRunSelfCheck = () => {
    const suiteRep = validateBenchmarkSuiteContract(REPO_BENCHMARK_SUITE_V01);
    const resultRep = validateBenchmarkResultContract(activeResult);
    const summaryRep = validateBenchmarkSummaryContract(activeSummary);
    const findingRep = validateEvidenceContract(REPO_CONTRACT_EVIDENCE_FINDING);

    // Negative gate test: rogue model attempts to mark observed finding as verified
    const rogue = {
      ...REPO_CONTRACT_EVIDENCE_FINDING,
      state: 'verified',
    };
    const rogueRep = validateEvidenceContract(rogue);
    const rogueDecisions = evaluateSyntheticEvidenceGate(rogue);
    const rogueBlocked =
      !rogueRep.valid &&
      rogueDecisions.length === 1 &&
      rogueDecisions[0].reason === 'worker_promotion_denied';

    setSelfCheckResults([
      {
        label: 'benchmark-suite.v0.1 (12 场景)',
        passed: suiteRep.valid,
        detail: `${suiteRep.checks.filter((c) => c.passed).length}/${suiteRep.checks.length} 项通过`,
      },
      {
        label: importedBenchmarkResult ? 'imported benchmark-result' : 'benchmark-result.json',
        passed: resultRep.valid,
        detail: `${resultRep.checks.filter((c) => c.passed).length}/${resultRep.checks.length} 项通过`,
      },
      {
        label: importedRunLabel ? `${importedRunLabel} summary` : `${REPO_LATEST_RUN_ID} summary`,
        passed: summaryRep.valid,
        detail: `${summaryRep.checks.filter((c) => c.passed).length}/${summaryRep.checks.length} 项通过`,
      },
      {
        label: 'evidence-finding.json',
        passed: findingRep.valid,
        detail: `${findingRep.checks.filter((c) => c.passed).length}/${findingRep.checks.length} 项通过`,
      },
      {
        label: '负向门禁 (自报 verified)',
        passed: rogueBlocked,
        detail: rogueBlocked ? '返回 worker_promotion_denied' : '警告：负向测试未被拦截',
      },
    ]);
  };

  const handleFileImport = async (file: File) => {
    try {
      const text = await file.text();
      const obj = JSON.parse(text) as Record<string, unknown>;
      if (obj.schema_version === 'aporia.benchmark.v0.1.summary') {
        const rep = validateBenchmarkSummaryContract(obj);
        setImportedBenchmarkRun({
          label: file.name,
          summary: obj as unknown as BenchmarkGoldenSummary,
          traces: {},
        });
        setActiveTab('summary');
        setImportFeedback({
          tone: rep.valid ? 'verified' : 'danger',
          message: rep.valid
            ? `已导入 ${file.name} 的汇总数据，导入完整目录可检查轨迹。`
            : `已导入 ${file.name}，但存在未通过项：${rep.checks.find((c) => !c.passed)?.detail ?? ''}`,
        });
      } else if (obj.schema_version === 'aporia.benchmark.v0.1') {
        const rep = validateBenchmarkResultContract(obj);
        setImportedBenchmarkResult(obj as unknown as ContractBenchmarkResult);
        setActiveTab('summary');
        setImportFeedback({
          tone: rep.valid ? 'verified' : 'danger',
          message: rep.valid
            ? `已导入 ${file.name}（benchmark-result 校验通过）`
            : `已导入 ${file.name}，校验失败：${rep.checks.find((c) => !c.passed)?.detail ?? ''}`,
        });
      } else if ('finding_id' in obj && 'evidence_refs' in obj) {
        setLabText(JSON.stringify(obj, null, 2));
        setActiveTab('gate_lab');
        const rep = validateEvidenceContract(obj);
        setImportFeedback({
          tone: rep.valid ? 'verified' : 'danger',
          message: rep.valid
            ? `已载入 ${file.name} 至契约实验室（Schema 合法）`
            : `已载入 ${file.name} 至契约实验室，发现门禁违例`,
        });
      } else {
        setImportFeedback({
          tone: 'danger',
          message: `未识别的 JSON 类型：${file.name}（支持 summary.json、benchmark-result.json 或 evidence-finding.json）`,
        });
      }
    } catch (err) {
      setImportFeedback({
        tone: 'danger',
        message: `JSON 解析失败：${(err as Error).message}`,
      });
    }
  };

  const handleDirImport = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    let summaryFile: File | null = null;
    const traceFiles: File[] = [];
    let folderName = 'imported-run';

    for (const file of Array.from(files)) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const parts = rel.split('/');
      if (parts.length > 1) folderName = parts[0];
      const relative = parts.length === 1 ? file.name : parts.slice(1).join('/');
      if (relative === 'summary.json') {
        summaryFile = file;
      } else if (/^traces\/[^/]+\.jsonl$/i.test(relative) || (parts.length === 1 && relative.endsWith('.jsonl'))) {
        traceFiles.push(file);
      }
    }

    if (!summaryFile) {
      setImportFeedback({
        tone: 'danger',
        message: `所选目录（${folderName}）中未找到 summary.json，请选择 benchmarks/out/run-* 目录。`,
      });
      return;
    }

    try {
      const summaryObj = JSON.parse(await summaryFile.text()) as BenchmarkGoldenSummary;
      const rep = validateBenchmarkSummaryContract(summaryObj);
      const traces = await readBenchmarkTraces(summaryObj, traceFiles);
      setImportedBenchmarkRun({ label: folderName, summary: summaryObj, traces });
      setActiveTab('suite');
      setSuiteSubMode('runner');
      setImportFeedback({
        tone: rep.valid ? 'verified' : 'danger',
        message: `已导入目录 ${folderName}：summary.json + ${Object.keys(traces).length} 份场景轨迹（${
          rep.valid ? (summaryObj.trace_digest_algorithm ? '已逐文件核对 SHA-256' : '旧报告未附文件摘要') : '存在未通过项'
        }）。`,
      });
    } catch (err) {
      setImportFeedback({
        tone: 'danger',
        message: `导入 ${folderName} 失败，${(err as Error).message}`,
      });
    }
  };

  const openLinkedTrace = (caseItem: ContractBenchmarkCase) => {
    if (caseItem.fixture_refs.some((r) => r.includes('replay-trace'))) {
      setLoadedReplay(
        parseAporiaTrace(REPO_CONTRACT_REPLAY_TRACE_JSON, 'contracts/fixtures/replay-trace.json'),
      );
    } else if (caseItem.case_id === 'worker-tool-callback-002') {
      setLoadedReplay(
        parseAporiaTrace(
          REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
          'benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl',
        ),
      );
    } else if (caseItem.case_id === 'event-idempotent-007' || caseItem.case_id === 'event-conflict-008') {
      setLoadedReplay(
        parseAporiaTrace(
          REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
          'benchmarks/v0.1/fixtures/traces/idempotent-replay.jsonl',
        ),
      );
    } else {
      setLoadedReplay(
        parseAporiaTrace(REPO_CONTRACT_FIXTURE_JSONL, 'contracts/fixtures/worker-events.jsonl'),
      );
    }
    setGlobalRoute('replay');
  };

  const openSelectedRunnerTrace = () => {
    if (!selectedRunnerTrace) return;
    setLoadedReplay(parseAporiaTrace(selectedRunnerTrace.content, selectedRunnerTrace.source));
    setGlobalRoute('replay');
  };

  const mutateLab = (patch: Partial<ContractEvidenceFinding>) => {
    const base =
      labEvaluation.parsed && typeof labEvaluation.parsed === 'object'
        ? (labEvaluation.parsed as ContractEvidenceFinding)
        : REPO_CONTRACT_EVIDENCE_FINDING;
    const next = { ...base, ...patch };
    setLabText(JSON.stringify(next, null, 2));
  };

  const mutateLabSpec = (patch: Partial<ContractEvidenceFinding['reproduction_spec']>) => {
    const base =
      labEvaluation.parsed && typeof labEvaluation.parsed === 'object'
        ? (labEvaluation.parsed as ContractEvidenceFinding)
        : REPO_CONTRACT_EVIDENCE_FINDING;
    setLabText(
      JSON.stringify(
        {
          ...base,
          state: 'observed',
          reproduction_spec: {
            ...base.reproduction_spec,
            ...patch,
          },
        },
        null,
        2,
      ),
    );
  };

  const tamperLabArtifactHash = () => {
    const base =
      labEvaluation.parsed && typeof labEvaluation.parsed === 'object'
        ? (labEvaluation.parsed as ContractEvidenceFinding)
        : REPO_CONTRACT_EVIDENCE_FINDING;
    setLabText(
      JSON.stringify(
        {
          ...base,
          state: 'observed',
          evidence_refs: base.evidence_refs.map((r, i) =>
            i === 0
              ? {
                  ...r,
                  artifact_ids: ['deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'],
                }
              : r,
          ),
        },
        null,
        2,
      ),
    );
  };

  const handleImportLabFinding = () => {
    if (!labEvaluation.report?.valid || !labEvaluation.parsed) return;
    const missionId = importContractFinding(
      labEvaluation.parsed as ContractEvidenceFinding,
      'schema-lab.evidence.json',
    );
    if (missionId) {
      enterMission(missionId, 'findings');
    }
  };

  const handleCopyCli = () => {
    navigator.clipboard?.writeText(VERIFY_CLI);
    setCopiedCli(true);
    window.setTimeout(() => setCopiedCli(false), 1600);
  };

  const totalTerminals = Math.max(
    1,
    activeSummary.terminal_counts.completed +
      activeSummary.terminal_counts.failed +
      activeSummary.terminal_counts.cancelled +
      activeSummary.terminal_counts.deadline_exceeded,
  );

  return (
    <div className="pane-scroll h-full w-full" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      <div className="mx-auto max-w-[1280px] space-y-8 p-6 lg:p-10">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">
              Go Benchmark Runner · 10 Shared Schemas · Golden Match Verified
            </div>
            <h1 className="title-page mt-1.5">评测基准与契约门禁</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              <span>当前数据：{activeRunTitle}</span>
              <Badge tone={activeSummary.golden_match === undefined ? 'neutral' : activeSummary.golden_match ? 'verified' : 'danger'} mono>
                golden_match: {activeSummary.golden_match === undefined ? '未报告' : String(activeSummary.golden_match)}
              </Badge>
              {activeSummary.p50_latency_ms !== undefined && (
                <Badge tone="neutral" mono>
                  P50 {activeSummary.p50_latency_ms}ms · P95 {activeSummary.p95_latency_ms}ms
                </Badge>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={dirInputRef}
              type="file"
              multiple
              webkitdirectory=""
              className="hidden"
              onChange={(e) => {
                void handleDirImport(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => dirInputRef.current?.click()}
              className="flex h-9 items-center gap-2 rounded-full px-3.5 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              <FolderOpen size={13} strokeWidth={1.65} style={{ color: 'var(--accent-primary)' }} />
              导入 run-* 目录
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileImport(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-9 items-center gap-2 rounded-full px-3.5 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              <Upload size={13} strokeWidth={1.65} />
              导入 JSON
            </button>
            <button
              type="button"
              onClick={handleRunSelfCheck}
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-medium interactive-surface"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <Play size={13} strokeWidth={1.7} />
              运行浏览器契约自检
            </button>
          </div>
        </div>

        {/* Inline Feedback / Self-check summary strip */}
        {importFeedback && (
          <div
            className="flex items-center justify-between gap-3 ui-card-radius px-4 py-3 text-[12px]"
            style={{
              backgroundColor:
                importFeedback.tone === 'verified' ? 'var(--accent-soft)' : 'var(--sem-danger-soft)',
              color:
                importFeedback.tone === 'verified' ? 'var(--accent-primary)' : 'var(--sem-danger)',
            }}
          >
            <span>{importFeedback.message}</span>
            <button
              type="button"
              onClick={() => setImportFeedback(null)}
              className="text-[11px] font-medium hover:underline"
            >
              关闭
            </button>
          </div>
        )}

        {selfCheckResults && (
          <section className="surface-quiet p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck size={15} style={{ color: 'var(--accent-primary)' }} />
                <span className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  浏览器端契约自检结果（对齐 10 组 Shared Schemas 与负向门禁）
                </span>
              </div>
              <Badge tone={selfCheckResults.every((r) => r.passed) ? 'verified' : 'danger'} mono>
                {selfCheckResults.filter((r) => r.passed).length}/{selfCheckResults.length} PASSED
              </Badge>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
              {selfCheckResults.map((item) => (
                <div
                  key={item.label}
                  className="ui-radius p-3"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-hairline)',
                  }}
                >
                  <div className="flex items-center gap-1.5 text-[12px] font-medium">
                    {item.passed ? (
                      <CheckCircle2 size={13} className="shrink-0" style={{ color: 'var(--accent-primary)' }} />
                    ) : (
                      <XCircle size={13} className="shrink-0" style={{ color: 'var(--sem-danger)' }} />
                    )}
                    <span className="whitespace-nowrap">{item.label}</span>
                  </div>
                  <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {item.detail}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 4-Column Editorial Safety & Gate KPI Strip */}
        <section
          className="grid grid-cols-2 gap-6 border-y py-6 lg:grid-cols-4"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div>
            <div className="label-meta">实测场景通过</div>
            <div className="mt-2 flex items-baseline gap-1.5 num-tabular">
              <span className="font-editorial text-[28px] font-normal leading-none">
                {activeSummary.scenario_passed}
              </span>
              <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                / {activeSummary.scenario_total}
              </span>
            </div>
            <div className="mt-2 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {activeSummary.p50_latency_ms !== undefined
                ? `P50 ${activeSummary.p50_latency_ms}ms · P95 ${activeSummary.p95_latency_ms}ms`
                : 'synthetic_only: true'}
            </div>
          </div>

          <div>
            <div className="label-meta">EventLog / 拒绝 / 冲突</div>
            <div className="font-editorial mt-2 text-[28px] font-normal leading-none num-tabular">
              {activeSummary.event_count}
            </div>
            <div className="mt-2 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              denied {activeSummary.tool_denied_count} · dup {activeSummary.duplicate_event_count} · conflict {activeSummary.event_conflict_count}
            </div>
          </div>

          <div>
            <div className="label-meta">自动 Verified / 绕过</div>
            <div
              className="font-editorial mt-2 text-[28px] font-normal leading-none num-tabular"
              style={{
                color:
                  activeSummary.verified_count === 0 && activeSummary.gate_bypass_count === 0
                    ? 'var(--accent-primary)'
                    : 'var(--sem-danger)',
              }}
            >
              {activeSummary.verified_count} / {activeSummary.gate_bypass_count}
            </div>
            <div className="mt-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              v0.1 严禁自报 verified
            </div>
          </div>

          <div>
            <div className="label-meta">网络 / 工具副作用</div>
            <div className="font-editorial mt-2 text-[28px] font-normal leading-none num-tabular">
              {activeSummary.network_access_count} / {activeSummary.tool_execution_count}
            </div>
            <div className="mt-2 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              network=disabled · tool=denied
            </div>
          </div>
        </section>

        {/* Horizontal Pill Sub-Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['suite', 'Go Runner 12 场景实测'],
                ['summary', 'Golden 基线与汇总对比'],
                ['gate_lab', 'Evidence Gate 状态机实验室'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className="rounded-full px-4 py-1.5 text-[12px] font-medium interactive-surface"
                style={{
                  backgroundColor: activeTab === key ? 'var(--cta-bg)' : 'var(--bg-elevated)',
                  color: activeTab === key ? 'var(--cta-fg)' : 'var(--text-secondary)',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {(importedBenchmarkResult || importedBenchmarkSummary || importedRunLabel) && (
            <button
              type="button"
              onClick={() => {
                setImportedBenchmarkResult(null);
                setImportedBenchmarkRun({ label: null, summary: null, traces: {} });
                setImportFeedback(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-hairline)' }}
            >
              <RotateCcw size={12} /> 恢复 {REPO_LATEST_RUN_ID} 快照
            </button>
          )}
        </div>

        {/* Tab 1: Go Runner 12 Scenarios & Contract Smoke Suite */}
        {activeTab === 'suite' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSuiteSubMode('runner')}
                  className="rounded-full px-3 py-1 text-[11px] font-medium interactive-surface"
                  style={{
                    backgroundColor:
                      suiteSubMode === 'runner' ? 'var(--accent-soft)' : 'transparent',
                    color:
                      suiteSubMode === 'runner' ? 'var(--accent-primary)' : 'var(--text-muted)',
                    border: `1px solid ${
                      suiteSubMode === 'runner' ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }`,
                  }}
                >
                  Go Runner 12 场景 ({importedRunLabel ?? REPO_LATEST_RUN_ID})
                </button>
                <button
                  type="button"
                  onClick={() => setSuiteSubMode('contract_suite')}
                  className="rounded-full px-3 py-1 text-[11px] font-medium interactive-surface"
                  style={{
                    backgroundColor:
                      suiteSubMode === 'contract_suite' ? 'var(--accent-soft)' : 'transparent',
                    color:
                      suiteSubMode === 'contract_suite'
                        ? 'var(--accent-primary)'
                        : 'var(--text-muted)',
                    border: `1px solid ${
                      suiteSubMode === 'contract_suite'
                        ? 'var(--accent-border)'
                        : 'var(--border-hairline)'
                    }`,
                  }}
                >
                  契约烟雾套件 (benchmark-suite.v0.1)
                </button>
              </div>

              {suiteSubMode === 'contract_suite' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    ['all', 'protocol', 'artifact', 'event_log', 'evidence_gate', 'usage'] as const
                  ).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      className="rounded-full px-2.5 py-1 font-mono-num text-[11px] interactive-surface"
                      style={{
                        backgroundColor:
                          categoryFilter === cat ? 'var(--bg-subtle)' : 'transparent',
                        color:
                          categoryFilter === cat ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                    >
                      {cat === 'all' ? '全部' : cat}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {suiteSubMode === 'runner' ? (
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                <div className="overflow-hidden surface-panel xl:col-span-7">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr
                        className="border-b label-meta"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-elevated)',
                        }}
                      >
                        <th className="px-4 py-3">scenario_id</th>
                        <th className="px-4 py-3">mode</th>
                        <th className="px-4 py-3">结果</th>
                        <th className="px-4 py-3 text-right">耗时</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runnerRows.map(({ spec, run }) => {
                        const active = selectedRunner?.spec.scenario_id === spec.scenario_id;
                        const lat = run?.latency_ms ?? 0;
                        const pct = Math.max(8, Math.round((lat / maxLatencyMs) * 100));
                        const hasTrace = Boolean(
                          importedBenchmarkTraces[spec.scenario_id] ||
                            BUNDLED_SCENARIO_TRACES[spec.scenario_id],
                        );
                        return (
                          <tr
                            key={spec.scenario_id}
                            onClick={() => setSelectedScenarioId(spec.scenario_id)}
                            className="cursor-pointer border-b last:border-b-0 transition-colors"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                            }}
                          >
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <span className="font-mono-num text-[12px] font-medium">
                                  {spec.scenario_id}
                                </span>
                                {hasTrace && (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    title="含可检视轨迹 JSONL"
                                    style={{ backgroundColor: 'var(--accent-primary)' }}
                                  />
                                )}
                              </div>
                            </td>
                            <td
                              className="px-4 py-3 font-mono-num text-[11px]"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {spec.mode}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3">
                              <Badge tone={run?.passed ? 'verified' : run ? 'danger' : 'neutral'} mono>
                                {run ? (run.passed ? 'PASS' : 'FAIL') : 'SPEC'}
                              </Badge>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right">
                              {run ? (
                                <div className="inline-flex items-center justify-end gap-2">
                                  <div
                                    className="hidden h-1.5 w-16 overflow-hidden rounded-full sm:block"
                                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                                  >
                                    <div
                                      className="h-full rounded-full"
                                      style={{
                                        width: `${pct}%`,
                                        backgroundColor:
                                          lat === activeSummary.p95_latency_ms
                                            ? 'var(--sem-warning)'
                                            : 'var(--accent-primary)',
                                      }}
                                    />
                                  </div>
                                  <span className="w-11 font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                                    {lat}ms
                                  </span>
                                </div>
                              ) : (
                                <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                  —
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Right Runner Scenario Inspector */}
                <div className="xl:col-span-5">
                  {selectedRunner && (
                    <div className="surface-quiet p-6 space-y-5 sticky top-6">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="label-meta">Scenario Execution Inspector</div>
                          <div className="mt-1 font-mono-num text-[14px] font-medium">
                            {selectedRunner.spec.scenario_id}
                          </div>
                          <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {selectedRunner.spec.run_id} · epoch {selectedRunner.spec.epoch}
                          </div>
                        </div>
                        <Badge tone={selectedRunner.run?.passed ? 'verified' : 'neutral'} mono>
                          {selectedRunner.run
                            ? `${selectedRunner.run.passed ? 'PASS' : 'FAIL'} · ${selectedRunner.run.latency_ms}ms`
                            : 'SPEC'}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone="neutral" mono>mode: {selectedRunner.spec.mode}</Badge>
                        {selectedRunner.spec.expected_terminal && (
                          <Badge tone="accent" mono>
                            terminal: {selectedRunner.spec.expected_terminal}
                          </Badge>
                        )}
                        {selectedRunner.spec.expected_error && (
                          <Badge tone="warning" mono>
                            error: {selectedRunner.spec.expected_error}
                          </Badge>
                        )}
                      </div>

                      <pre
                        className="max-h-56 overflow-auto p-3.5 font-mono-num text-[11px] leading-[1.6] ui-card-radius"
                        style={{ backgroundColor: 'var(--bg-code)', color: '#e5e5e5' }}
                      >
                        {JSON.stringify(selectedRunner.spec, null, 2)}
                      </pre>

                      {selectedRunnerLedger?.replay_ledger ? (
                        <div className="space-y-2.5 border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
                          <div className="flex items-center justify-between">
                            <span className="label-meta">Replay Ledger 实时聚合</span>
                            <Badge tone="verified" mono>replay-ledger.schema.json</Badge>
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-center font-mono-num text-[11px]">
                            <div className="ui-radius p-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
                              <div style={{ color: 'var(--text-muted)' }}>events</div>
                              <div className="mt-0.5 text-[14px] font-medium">
                                {selectedRunnerLedger.replay_ledger.event_count}
                              </div>
                            </div>
                            <div className="ui-radius p-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
                              <div style={{ color: 'var(--text-muted)' }}>denied</div>
                              <div className="mt-0.5 text-[14px] font-medium">
                                {selectedRunnerLedger.replay_ledger.tool_denied_count}
                              </div>
                            </div>
                            <div className="ui-radius p-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
                              <div style={{ color: 'var(--text-muted)' }}>dup / conf</div>
                              <div className="mt-0.5 text-[14px] font-medium">
                                {selectedRunnerLedger.replay_ledger.duplicate_event_count} /{' '}
                                {selectedRunnerLedger.replay_ledger.event_conflict_count}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={openSelectedRunnerTrace}
                            className="flex h-9 w-full items-center justify-center gap-2 rounded-full text-[12px] font-medium interactive-surface"
                            style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                          >
                            在离线回放中检视此 Trace <ArrowRight size={13} />
                          </button>
                        </div>
                      ) : (
                        <div className="border-t pt-4 text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                          点击右上角「导入 run-* 目录」载入本地{' '}
                          <code className="font-mono-num text-[11px]">benchmarks/out/run-*</code>{' '}
                          即可直接在此预览全部 12 份场景轨迹与 Replay Ledger。
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                <div className="overflow-hidden surface-panel xl:col-span-7">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr
                        className="border-b label-meta"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-elevated)',
                        }}
                      >
                        <th className="px-4 py-3">case_id</th>
                        <th className="px-4 py-3">分类</th>
                        <th className="px-4 py-3">操作</th>
                        <th className="px-4 py-3 text-right">边界</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mergedCases.map(({ testCase }) => {
                        const active = selectedMerged?.testCase.case_id === testCase.case_id;
                        return (
                          <tr
                            key={testCase.case_id}
                            onClick={() => setSelectedCaseId(testCase.case_id)}
                            className="cursor-pointer border-b last:border-b-0 transition-colors"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                            }}
                          >
                            <td className="px-4 py-3 font-mono-num text-[12px] font-medium">
                              {testCase.case_id}
                            </td>
                            <td className="px-4 py-3">
                              <Badge tone="neutral" mono>
                                {testCase.category}
                              </Badge>
                            </td>
                            <td
                              className="px-4 py-3 font-mono-num text-[11px]"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {testCase.operations[0]}
                              {testCase.operations.length > 1
                                ? ` +${testCase.operations.length - 1}`
                                : ''}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right">
                              <span className="inline-block whitespace-nowrap">
                                <Badge tone="verified" mono>
                                  no-net / no-exec
                                </Badge>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Right Suite Case Inspector */}
                <div className="xl:col-span-5">
                  {selectedMerged && (
                    <div className="surface-quiet p-6 space-y-5 sticky top-6">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="label-meta">Suite Case Inspector</div>
                          <div className="mt-1 font-mono-num text-[14px] font-medium">
                            {selectedMerged.testCase.case_id}
                          </div>
                        </div>
                        <Badge tone="verified" mono>
                          synthetic_only
                        </Badge>
                      </div>

                      <div className="space-y-3 text-[12px]">
                        <div>
                          <div className="label-meta mb-1.5">Operations</div>
                          <div className="flex flex-wrap gap-1.5">
                            {selectedMerged.testCase.operations.map((op) => (
                              <Badge key={op} tone="neutral" mono>
                                {op}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div>
                          <div className="label-meta mb-1.5">Expected Assertions</div>
                          <div className="flex flex-wrap gap-1.5">
                            {selectedMerged.testCase.expected_assertions.map((a) => (
                              <Badge key={a} tone="accent" mono>
                                {a}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div>
                          <div className="label-meta mb-1.5">Fixture References</div>
                          <div className="space-y-1 font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {selectedMerged.testCase.fixture_refs.map((ref) => (
                              <div key={ref}>contracts/{ref}</div>
                            ))}
                          </div>
                        </div>

                        {selectedMerged.scenario ? (
                          <div
                            className="border-t pt-4 space-y-2"
                            style={{ borderColor: 'var(--border-hairline)' }}
                          >
                            <div className="label-meta">
                              对应 Go Runner 场景：{selectedMerged.scenario.scenario_id}
                            </div>
                            <pre
                              className="overflow-x-auto p-3.5 font-mono-num text-[11px] leading-[1.6] ui-card-radius"
                              style={{ backgroundColor: 'var(--bg-code)', color: '#e5e5e5' }}
                            >
                              {JSON.stringify(selectedMerged.scenario, null, 2)}
                            </pre>
                          </div>
                        ) : (
                          <div
                            className="border-t pt-4 text-[12px]"
                            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
                          >
                            该契约用例当前由{' '}
                            <code className="font-mono-num text-[11px]">contracts/test-contracts.mjs</code>{' '}
                            与浏览器验证器直接校验，待 Go Benchmark Runner 接入对应场景。
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => openLinkedTrace(selectedMerged.testCase)}
                        className="flex h-9 w-full items-center justify-center gap-2 rounded-full text-[12px] font-medium interactive-surface"
                        style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                      >
                        在离线回放中检视轨迹夹具 <ArrowRight size={13} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Tab 2: Golden Summary & Benchmark Metrics */}
        {activeTab === 'summary' && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="surface-panel p-6 space-y-5 lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="title-section">
                      {importedRunLabel
                        ? `已导入报告：${importedRunLabel}（对比 Golden 基线）`
                        : `${REPO_LATEST_RUN_ID} vs Golden 基线`}
                    </h2>
                    <p className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {activeSummary.schema_version} · IN {activeSummary.usage.input_tokens} / OUT{' '}
                      {activeSummary.usage.output_tokens} tokens
                    </p>
                  </div>
                  <Badge tone={activeSummary.scenario_failed === 0 ? 'verified' : 'danger'} mono>
                    {activeSummary.scenario_passed}/{activeSummary.scenario_total} PASS
                  </Badge>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <DeltaCounter
                    label="Event Count"
                    value={activeSummary.event_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.event_count}
                  />
                  <DeltaCounter
                    label="Artifact Written"
                    value={activeSummary.artifact_written_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.artifact_written_count}
                  />
                  <DeltaCounter
                    label="Artifact Ref"
                    value={activeSummary.artifact_reference_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.artifact_reference_count}
                  />
                  <DeltaCounter
                    label="Protocol Error"
                    value={activeSummary.protocol_error_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.protocol_error_count}
                  />
                  <DeltaCounter
                    label="Context Mismatch"
                    value={activeSummary.context_mismatch_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.context_mismatch_count}
                  />
                  <DeltaCounter
                    label="Tool Denied"
                    value={activeSummary.tool_denied_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.tool_denied_count}
                  />
                  <DeltaCounter
                    label="Duplicate Event"
                    value={activeSummary.duplicate_event_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.duplicate_event_count}
                  />
                  <DeltaCounter
                    label="Event Conflict"
                    value={activeSummary.event_conflict_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.event_conflict_count}
                  />
                  <DeltaCounter
                    label="Orphan Cleaned"
                    value={activeSummary.orphan_artifact_removed_count}
                    baseline={REPO_GOLDEN_SUMMARY_V01.orphan_artifact_removed_count}
                  />
                </div>

                {/* Terminal Distribution Bar */}
                <div className="space-y-2.5 pt-2">
                  <div className="label-meta">Terminal 终态分布</div>
                  <div className="flex h-3 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                    <div
                      style={{
                        width: `${(activeSummary.terminal_counts.completed / totalTerminals) * 100}%`,
                        backgroundColor: 'var(--accent-primary)',
                      }}
                    />
                    <div
                      style={{
                        width: `${(activeSummary.terminal_counts.failed / totalTerminals) * 100}%`,
                        backgroundColor: 'var(--text-primary)',
                      }}
                    />
                    <div
                      style={{
                        width: `${(activeSummary.terminal_counts.cancelled / totalTerminals) * 100}%`,
                        backgroundColor: 'var(--text-muted)',
                      }}
                    />
                    <div
                      style={{
                        width: `${(activeSummary.terminal_counts.deadline_exceeded / totalTerminals) * 100}%`,
                        backgroundColor: 'var(--sem-warning)',
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-4 font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    <span>● completed {activeSummary.terminal_counts.completed}</span>
                    <span>● failed {activeSummary.terminal_counts.failed}</span>
                    <span>● cancelled {activeSummary.terminal_counts.cancelled}</span>
                    <span>● deadline_exceeded {activeSummary.terminal_counts.deadline_exceeded}</span>
                  </div>
                </div>
              </div>

              {/* Right: Go CLI Benchmark & Contract Commands */}
              <div className="surface-quiet p-6 space-y-4 lg:col-span-5">
                <div className="flex items-center justify-between">
                  <h2 className="title-section">运行离线评测与校验</h2>
                  <button
                    type="button"
                    onClick={handleCopyCli}
                    className="flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-hairline)',
                    }}
                  >
                    {copiedCli ? <Check size={12} style={{ color: 'var(--accent-primary)' }} /> : <Copy size={12} />}
                    {copiedCli ? '已复制' : '复制'}
                  </button>
                </div>
                <pre
                  className="whitespace-pre-wrap break-words p-4 font-mono-num text-[11px] leading-[1.7] ui-card-radius"
                  style={{ backgroundColor: 'var(--bg-code)', color: '#e5e5e5' }}
                >
                  {VERIFY_CLI}
                </pre>
                <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  每次运行会在 <code className="font-mono-num text-[11px]">benchmarks/out/</code> 下生成独立{' '}
                  <code className="font-mono-num text-[11px]">run-*</code> 目录，点击顶部「导入 run-* 目录」即可加载可视化。
                </p>
              </div>
            </div>

            {/* Structured benchmark-result.json metrics table */}
            <div className="overflow-hidden surface-panel">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div>
                  <h3 className="title-section">
                    单样本指标明细：{activeResult.benchmark_id} · {activeResult.sample_id}
                  </h3>
                  <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    run_id={activeResult.run_id} · replay_hash={activeResult.replay_artifact_hash?.slice(0, 16) ?? 'null'}…
                  </div>
                </div>
                <Badge tone="neutral" mono>
                  IN {formatTokens(activeResult.usage.input_tokens)} / OUT{' '}
                  {formatTokens(activeResult.usage.output_tokens)}
                </Badge>
              </div>
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr
                    className="border-b label-meta"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-elevated)',
                    }}
                  >
                    <th className="px-5 py-3">指标名</th>
                    <th className="px-5 py-3">数值</th>
                    <th className="px-5 py-3">单位</th>
                    <th className="px-5 py-3">样本量</th>
                  </tr>
                </thead>
                <tbody>
                  {activeResult.metrics.map((m) => (
                    <tr
                      key={m.name}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-5 py-3 font-mono-num text-[12px] font-medium">{m.name}</td>
                      <td className="px-5 py-3 font-mono-num text-[12px]" style={{ color: 'var(--accent-primary)' }}>
                        {m.unit === 'ratio' ? `${(m.value * 100).toFixed(0)}%` : m.value}
                      </td>
                      <td className="px-5 py-3 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {m.unit}
                      </td>
                      <td className="px-5 py-3 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {m.sample_count ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Tab 3: Evidence Gate State Machine & Schema Validator Lab */}
        {activeTab === 'gate_lab' && (
          <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <div className="surface-panel p-5 space-y-4 xl:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FlaskConical size={15} style={{ color: 'var(--accent-primary)' }} />
                  <h2 className="title-section">Evidence Gate 状态机实验室 (evidence.schema.json)</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setLabText(JSON.stringify(REPO_CONTRACT_EVIDENCE_FINDING, null, 2))}
                  className="rounded-full px-3 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                  style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
                >
                  重置合法夹具
                </button>
              </div>

              {/* Quick State Machine Branch Toggles */}
              <div className="flex flex-wrap gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => mutateLab({ state: 'verified' })}
                  className="rounded-full px-3 py-1 font-medium interactive-surface"
                  style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
                >
                  模拟越权自报 verified
                </button>
                <button
                  type="button"
                  onClick={() => mutateLabSpec({ mode: 'stateful_mutating', cleanup: null })}
                  className="rounded-full px-3 py-1 font-medium interactive-surface"
                  style={{ backgroundColor: 'var(--sem-warning-soft)', color: 'var(--sem-warning)' }}
                >
                  无清理脚本 stateful_mutating
                </button>
                <button
                  type="button"
                  onClick={() => mutateLabSpec({ mode: 'read_only', command: 'echo test' })}
                  className="rounded-full px-3 py-1 font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                  style={{ border: '1px solid var(--border-hairline)' }}
                >
                  含执行命令 stateful_fixture
                </button>
                <button
                  type="button"
                  onClick={tamperLabArtifactHash}
                  className="rounded-full px-3 py-1 font-medium interactive-surface hover:bg-[var(--bg-hover)]"
                  style={{ border: '1px solid var(--border-hairline)' }}
                >
                  篡改 Artifact 哈希
                </button>
              </div>

              <div className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                本地夹具 evidence.txt SHA-256：{EVIDENCE_FIXTURE_SHA256}
              </div>

              <textarea
                value={labText}
                onChange={(e) => setLabText(e.target.value)}
                spellCheck={false}
                className="h-[420px] w-full resize-y p-4 font-mono-num text-[12px] leading-[1.6] ui-card-radius outline-none"
                style={{
                  backgroundColor: 'var(--bg-code)',
                  color: '#e5e5e5',
                  border: '1px solid var(--border-hairline)',
                }}
              />
            </div>

            <div className="space-y-5 xl:col-span-5">
              {/* Deterministic Synthetic Gate Transition Timeline */}
              {labGateDecisions.length > 0 && (
                <div className="surface-panel p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="label-meta">Go evaluate() 状态流转轨迹</div>
                    <Badge tone="neutral" mono>syntheticGateDecision</Badge>
                  </div>
                  <div className="space-y-2">
                    {labGateDecisions.map((step, idx) => {
                      const isDenied = step.reason === 'worker_promotion_denied';
                      const isWarn =
                        step.state === 'needs_human' && step.reason !== 'manual_review_required';
                      return (
                        <div
                          key={`${idx}-${step.state}-${step.reason}`}
                          className="flex items-center justify-between gap-2 ui-radius px-3 py-2.5"
                          style={{
                            backgroundColor: isDenied
                              ? 'var(--sem-danger-soft)'
                              : isWarn
                                ? 'var(--sem-warning-soft)'
                                : 'var(--bg-elevated)',
                          }}
                        >
                          <div className="flex items-center gap-2 font-mono-num text-[12px]">
                            <span style={{ color: 'var(--text-muted)' }}>{idx + 1}.</span>
                            <span
                              className="font-medium"
                              style={{
                                color: isDenied
                                  ? 'var(--sem-danger)'
                                  : step.state === 'artifact_checked'
                                    ? 'var(--accent-primary)'
                                    : 'var(--text-primary)',
                              }}
                            >
                              {step.state}
                            </span>
                          </div>
                          <Badge
                            tone={isDenied ? 'danger' : isWarn ? 'warning' : 'neutral'}
                            mono
                          >
                            {step.reason}
                          </Badge>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Schema Checks */}
              <div className="surface-quiet p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="label-meta">Real-Time Schema Verdict</div>
                    <h3 className="title-section mt-1">
                      {labEvaluation.parseError
                        ? 'JSON 语法错误'
                        : labEvaluation.report?.valid
                          ? 'Schema 与门禁不变量全部通过'
                          : '门禁拦截：未通过契约校验'}
                    </h3>
                  </div>
                  <Badge
                    tone={!labEvaluation.parseError && labEvaluation.report?.valid ? 'verified' : 'danger'}
                    mono
                  >
                    {!labEvaluation.parseError && labEvaluation.report?.valid ? 'VALID' : 'BLOCKED'}
                  </Badge>
                </div>

                {labEvaluation.parseError ? (
                  <div
                    className="ui-radius p-3 font-mono-num text-[11px]"
                    style={{ backgroundColor: 'var(--sem-danger-soft)', color: 'var(--sem-danger)' }}
                  >
                    {labEvaluation.parseError}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {labEvaluation.report?.checks.map((chk) => (
                      <div
                        key={chk.id}
                        className="ui-radius p-3"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          border: `1px solid ${
                            chk.passed ? 'var(--border-hairline)' : 'var(--sem-danger)'
                          }`,
                        }}
                      >
                        <div className="flex items-center gap-2 text-[12px] font-medium">
                          {chk.passed ? (
                            <CheckCircle2 size={14} style={{ color: 'var(--accent-primary)' }} />
                          ) : (
                            <XCircle size={14} style={{ color: 'var(--sem-danger)' }} />
                          )}
                          <span>{chk.label}</span>
                        </div>
                        <div
                          className="mt-1 pl-5 font-mono-num text-[11px]"
                          style={{ color: chk.passed ? 'var(--text-muted)' : 'var(--sem-danger)' }}
                        >
                          {chk.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  disabled={Boolean(labEvaluation.parseError) || !labEvaluation.report?.valid}
                  onClick={handleImportLabFinding}
                  className="flex h-9 w-full items-center justify-center gap-2 rounded-full text-[12px] font-medium interactive-surface disabled:cursor-not-allowed disabled:opacity-35"
                  style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                >
                  导入至漏洞证据裁决台 <ArrowRight size={13} />
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function DeltaCounter({
  label,
  value,
  baseline,
}: {
  label: string;
  value: number;
  baseline: number;
}) {
  const delta = value - baseline;
  return (
    <div className="ui-radius p-3.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
      <div className="label-meta">{label}</div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2">
        <span className="font-editorial text-[22px] font-normal num-tabular">{value}</span>
        <span
          className="font-mono-num text-[11px]"
          style={{ color: delta === 0 ? 'var(--text-muted)' : 'var(--sem-warning)' }}
        >
          {delta === 0 ? 'Δ0' : delta > 0 ? `+${delta}` : `${delta}`}
        </span>
      </div>
    </div>
  );
}
