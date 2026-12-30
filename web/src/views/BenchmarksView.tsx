import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Play,
  RotateCcw,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { auditBenchmarkTraces, validateTraceText } from '@/api/benchmarkArchive';
import {
  evaluateSyntheticEvidenceGate,
  validateBenchmarkResultContract,
  validateBenchmarkSuiteContract,
  validateBenchmarkSummaryContract,
  validateEvidenceContract,
  type ContractCheckItem,
} from '@/api/contractValidator';
import { parseAporiaTrace, REPO_CONTRACT_FIXTURE_JSONL } from '@/api/traceParser';
import { EvidenceGateLabTab } from '@/components/benchmarks/EvidenceGateLabTab';
import { GoldenSummaryTab } from '@/components/benchmarks/GoldenSummaryTab';
import { ReplayArchivePanel } from '@/components/benchmarks/ReplayArchivePanel';
import { RunDiffPanel } from '@/components/benchmarks/RunDiffPanel';
import {
  RunnerSuiteTab,
  type MergedCaseRow,
} from '@/components/benchmarks/RunnerSuiteTab';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/Primitives';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  REPO_BENCHMARK_RESULT_V01,
  REPO_BENCHMARK_SCENARIOS_V01,
  REPO_BENCHMARK_SUITE_V01,
  REPO_BENCH_TRACE_ARTIFACT_GATE_JSONL,
  REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
  REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
  REPO_CONTRACT_EVIDENCE_FINDING,
  REPO_CONTRACT_REPLAY_TRACE_JSON,
  REPO_LATEST_RUN_ID,
  REPO_LATEST_RUN_SUMMARY_V01,
  SYNTHETIC_FAILED_RUN_DEMO,
} from '@/data/benchmarkFixtures';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type {
  BenchmarkGoldenSummary,
  ContractBenchmarkCase,
  ContractBenchmarkCaseCategory,
  ContractBenchmarkResult,
  ContractEvidenceFinding,
  SavedBenchmarkRun,
} from '@/types/aporia';

type BenchTab = 'suite' | 'summary' | 'diff' | 'gate_lab';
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
const BUNDLED_SCENARIO_IDS = Object.keys(BUNDLED_SCENARIO_TRACES);

const VERIFY_CLI = `cd Aporia
go run ./cmd/aporia benchmark -out benchmarks/out
go run ./cmd/aporia replay -trace benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node contracts/test-contracts.mjs $report.DirectoryName`;

export function BenchmarksView() {
  const {
    importedBenchmarkResult,
    importedBenchmarkSummary,
    importedRunLabel,
    importedBenchmarkTraces,
    importedTraceAudits,
    benchmarkRuns,
    setImportedBenchmarkResult,
    setImportedBenchmarkRun,
    addBenchmarkRun,
    setLoadedReplay,
    setGlobalRoute,
    importContractFinding,
    enterMission,
  } = useAporiaStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const pendingImportSlotRef = useRef<'active' | 'A' | 'B'>('active');
  const [diffRunAId, setDiffRunAId] = useState<string>('run-357255639');
  const [diffRunBId, setDiffRunBId] = useState<string>(REPO_LATEST_RUN_ID);
  const [activeTab, setActiveTab] = useState<BenchTab>('suite');
  const [suiteSubMode, setSuiteSubMode] = useState<SuiteSubMode>('runner');
  const [categoryFilter, setCategoryFilter] = useState<
    'all' | ContractBenchmarkCaseCategory
  >('all');
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(
    'worker_tool_artifact',
  );
  const [selectedCaseId, setSelectedCaseId] = useState<string>(
    REPO_BENCHMARK_SUITE_V01.cases[0].case_id,
  );
  const [selfCheckResults, setSelfCheckResults] = useState<
    { label: string; passed: boolean; detail: string }[] | null
  >(null);
  const [copiedCli, setCopiedCli] = useState(false);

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

  const maxLatencyMs = useMemo(
    () => Math.max(1, ...runnerRows.map((r) => r.run?.latency_ms ?? 0)),
    [runnerRows],
  );

  const selectedRunner = useMemo(
    () =>
      runnerRows.find((r) => r.spec.scenario_id === selectedScenarioId) ??
      runnerRows[0] ??
      null,
    [runnerRows, selectedScenarioId],
  );

  const selectedRunnerTrace = useMemo(() => {
    if (!selectedRunner) return null;
    const id = selectedRunner.spec.scenario_id;
    if (importedRunLabel) {
      if (!Object.hasOwn(importedBenchmarkTraces, id)) return null;
      return {
        source: `${importedRunLabel}/traces/${id}.jsonl`,
        content: importedBenchmarkTraces[id],
      };
    }
    return BUNDLED_SCENARIO_TRACES[id] ?? null;
  }, [importedBenchmarkTraces, importedRunLabel, selectedRunner]);

  const selectedRunnerLedger = useMemo(
    () =>
      selectedRunnerTrace
        ? parseAporiaTrace(selectedRunnerTrace.content, selectedRunnerTrace.source)
        : null,
    [selectedRunnerTrace],
  );

  const selectedRunnerAudit = useMemo(() => {
    if (!selectedRunner) return null;
    const id = selectedRunner.spec.scenario_id;
    if (importedRunLabel) {
      if (Object.hasOwn(importedTraceAudits, id)) return importedTraceAudits[id];
      if (Object.hasOwn(importedBenchmarkTraces, id)) {
        return validateTraceText(
          id,
          `${id}.jsonl`,
          importedBenchmarkTraces[id],
          null,
        );
      }
      return null;
    }
    const bundled = BUNDLED_SCENARIO_TRACES[id];
    return bundled ? validateTraceText(id, `${id}.jsonl`, bundled.content, null) : null;
  }, [
    importedBenchmarkTraces,
    importedRunLabel,
    importedTraceAudits,
    selectedRunner,
  ]);

  const mergedCases = useMemo<MergedCaseRow[]>(() => {
    return REPO_BENCHMARK_SUITE_V01.cases
      .filter((c) => categoryFilter === 'all' || c.category === categoryFilter)
      .map((c) => {
        const mappedId = CASE_TO_SCENARIO_ID[c.case_id];
        const scenario =
          REPO_BENCHMARK_SCENARIOS_V01.scenarios.find(
            (s) => s.scenario_id === mappedId,
          ) ?? null;
        return { testCase: c, scenario };
      });
  }, [categoryFilter]);

  const selectedMerged = useMemo<MergedCaseRow | null>(
    () =>
      mergedCases.find((m) => m.testCase.case_id === selectedCaseId) ??
      mergedCases[0] ??
      null,
    [mergedCases, selectedCaseId],
  );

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

    const rogue = { ...REPO_CONTRACT_EVIDENCE_FINDING, state: 'verified' };
    const rogueRep = validateEvidenceContract(rogue);
    const rogueDecisions = evaluateSyntheticEvidenceGate(rogue);
    const rogueBlocked =
      !rogueRep.valid &&
      rogueDecisions.length === 1 &&
      rogueDecisions[0].reason === 'worker_promotion_denied';

    const results = [
      {
        label: 'benchmark-suite.v0.1',
        passed: suiteRep.valid,
        detail: `${suiteRep.checks.filter((c) => c.passed).length}/${suiteRep.checks.length} 项通过`,
      },
      {
        label: importedBenchmarkResult
          ? 'imported benchmark-result'
          : 'benchmark-result.json',
        passed: resultRep.valid,
        detail: `${resultRep.checks.filter((c) => c.passed).length}/${resultRep.checks.length} 项通过`,
      },
      {
        label: importedRunLabel
          ? `${importedRunLabel} summary`
          : `${REPO_LATEST_RUN_ID} summary`,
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
        detail: rogueBlocked
          ? '返回 worker_promotion_denied'
          : '警告：负向测试未被拦截',
      },
    ];
    setSelfCheckResults(results);
    const okCount = results.filter((r) => r.passed).length;
    if (okCount === results.length) {
      toast.success(`契约自检全部通过 (${okCount}/${results.length})`);
    } else {
      toast.warning(`契约自检存在未通过项 (${okCount}/${results.length})`);
    }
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
        if (rep.valid) {
          toast.success(`已导入 ${file.name} 的汇总数据`);
        } else {
          toast.warning(
            `已导入 ${file.name}，但存在未通过项：${rep.checks.find((c) => !c.passed)?.detail ?? ''}`,
          );
        }
      } else if (obj.schema_version === 'aporia.benchmark.v0.1') {
        const rep = validateBenchmarkResultContract(obj);
        setImportedBenchmarkResult(obj as unknown as ContractBenchmarkResult);
        setActiveTab('summary');
        if (rep.valid) {
          toast.success(`已导入 ${file.name}（校验通过）`);
        } else {
          toast.error(
            `校验失败：${rep.checks.find((c) => !c.passed)?.detail ?? ''}`,
          );
        }
      } else if ('finding_id' in obj && 'evidence_refs' in obj) {
        setLabText(JSON.stringify(obj, null, 2));
        setActiveTab('gate_lab');
        const rep = validateEvidenceContract(obj);
        if (rep.valid) {
          toast.success(`已载入 ${file.name} 至契约实验室`);
        } else {
          toast.warning(`已载入 ${file.name}，发现门禁违例`);
        }
      } else {
        toast.error(
          `未识别的 JSON 类型：${file.name}（支持 summary.json、benchmark-result.json 或 evidence-finding.json）`,
        );
      }
    } catch (err) {
      toast.error(`JSON 解析失败：${(err as Error).message}`);
    }
  };

  const handleDirImport = async (files: File[]) => {
    const slot = pendingImportSlotRef.current;
    pendingImportSlotRef.current = 'active';
    if (files.length === 0) return;

    let summaryFile: File | null = null;
    const traceFiles: File[] = [];
    let folderName = 'imported-run';

    for (const file of files) {
      const rel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name;
      const parts = rel.split('/');
      if (parts.length > 1) folderName = parts[0];
      const relative = parts.length === 1 ? file.name : parts.slice(1).join('/');
      if (relative === 'summary.json') {
        summaryFile = file;
      } else if (
        /^traces\/[^/]+\.jsonl$/i.test(relative) ||
        (parts.length === 1 && relative.endsWith('.jsonl'))
      ) {
        traceFiles.push(file);
      }
    }

    if (!summaryFile) {
      toast.error(
        `所选目录（${folderName}）中未找到 summary.json，请选择 benchmarks/out/run-* 目录。`,
      );
      return;
    }

    try {
      const summaryObj = JSON.parse(
        await summaryFile.text(),
      ) as BenchmarkGoldenSummary;
      const rep = validateBenchmarkSummaryContract(summaryObj);
      const audit = await auditBenchmarkTraces(summaryObj, traceFiles);
      const runRecord: SavedBenchmarkRun = {
        id: folderName,
        label: `${folderName} (${audit.is_failed_report ? '失败报告' : '已导入'})`,
        source: 'imported',
        recorded_at: new Date().toTimeString().slice(0, 8),
        summary: summaryObj,
        traces: audit.traces,
        file_audits: audit.file_audits,
      };
      addBenchmarkRun(runRecord);

      if (slot === 'A') {
        setDiffRunAId(runRecord.id);
        setActiveTab('diff');
      } else if (slot === 'B') {
        setDiffRunBId(runRecord.id);
        setActiveTab('diff');
      } else {
        setImportedBenchmarkRun({
          label: folderName,
          summary: summaryObj,
          traces: audit.traces,
          file_audits: audit.file_audits,
        });
        setDiffRunBId(runRecord.id);
        setActiveTab('suite');
        setSuiteSubMode('runner');
      }

      const hasIssues = audit.total_issues > 0 || !rep.valid;
      if (hasIssues) {
        toast.warning(
          `已导入 ${folderName}（${audit.total_lines} 行，发现 ${audit.total_issues} 处行级错误）`,
        );
      } else {
        toast.success(
          `已导入 ${folderName}：${Object.keys(audit.traces).length} 份轨迹全部通过校验`,
        );
      }
    } catch (err) {
      toast.error(`导入 ${folderName} 失败：${(err as Error).message}`);
    }
  };

  const handleLoadFailedDemo = () => {
    addBenchmarkRun(SYNTHETIC_FAILED_RUN_DEMO);
    setImportedBenchmarkRun({
      label: SYNTHETIC_FAILED_RUN_DEMO.label,
      summary: SYNTHETIC_FAILED_RUN_DEMO.summary,
      traces: SYNTHETIC_FAILED_RUN_DEMO.traces,
      file_audits: SYNTHETIC_FAILED_RUN_DEMO.file_audits,
    });
    setDiffRunAId(REPO_LATEST_RUN_ID);
    setDiffRunBId(SYNTHETIC_FAILED_RUN_DEMO.id);
    setSelectedScenarioId('worker_tool_artifact');
    setActiveTab('suite');
    setSuiteSubMode('runner');
    const totalIssues = Object.values(SYNTHETIC_FAILED_RUN_DEMO.file_audits).reduce(
      (s, a) => s + a.issues.length,
      0,
    );
    toast.warning(
      `已载入合成失败诊断样本（10/12 · 含 ${totalIssues} 处行级轨迹错误）`,
    );
  };

  const openLinkedTrace = (caseItem: ContractBenchmarkCase) => {
    if (caseItem.fixture_refs.some((r) => r.includes('replay-trace'))) {
      setLoadedReplay(
        parseAporiaTrace(
          REPO_CONTRACT_REPLAY_TRACE_JSON,
          'contracts/fixtures/replay-trace.json',
        ),
      );
    } else if (caseItem.case_id === 'worker-tool-callback-002') {
      setLoadedReplay(
        parseAporiaTrace(
          REPO_BENCH_TRACE_TOOL_DENIED_JSONL,
          'benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl',
        ),
      );
    } else if (
      caseItem.case_id === 'event-idempotent-007' ||
      caseItem.case_id === 'event-conflict-008'
    ) {
      setLoadedReplay(
        parseAporiaTrace(
          REPO_BENCH_TRACE_IDEMPOTENT_REPLAY_JSONL,
          'benchmarks/v0.1/fixtures/traces/idempotent-replay.jsonl',
        ),
      );
    } else {
      setLoadedReplay(
        parseAporiaTrace(
          REPO_CONTRACT_FIXTURE_JSONL,
          'contracts/fixtures/worker-events.jsonl',
        ),
      );
    }
    setGlobalRoute('replay');
  };

  const openSelectedRunnerTrace = () => {
    if (!selectedRunnerTrace) return;
    setLoadedReplay(
      parseAporiaTrace(selectedRunnerTrace.content, selectedRunnerTrace.source),
    );
    setGlobalRoute('replay');
  };

  const mutateLab = (patch: Partial<ContractEvidenceFinding>) => {
    const base =
      labEvaluation.parsed && typeof labEvaluation.parsed === 'object'
        ? (labEvaluation.parsed as ContractEvidenceFinding)
        : REPO_CONTRACT_EVIDENCE_FINDING;
    setLabText(JSON.stringify({ ...base, ...patch }, null, 2));
  };

  const mutateLabSpec = (
    patch: Partial<ContractEvidenceFinding['reproduction_spec']>,
  ) => {
    const base =
      labEvaluation.parsed && typeof labEvaluation.parsed === 'object'
        ? (labEvaluation.parsed as ContractEvidenceFinding)
        : REPO_CONTRACT_EVIDENCE_FINDING;
    setLabText(
      JSON.stringify(
        {
          ...base,
          state: 'observed',
          reproduction_spec: { ...base.reproduction_spec, ...patch },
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
                  artifact_ids: [
                    'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
                  ],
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
    if (missionId) enterMission(missionId, 'findings');
  };

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(VERIFY_CLI);
      setCopiedCli(true);
      toast.success('已复制评测命令');
      window.setTimeout(() => setCopiedCli(false), 1600);
    } catch {
      toast.error('复制失败');
    }
  };

  const totalTerminals = Math.max(
    1,
    activeSummary.terminal_counts.completed +
      activeSummary.terminal_counts.failed +
      activeSummary.terminal_counts.cancelled +
      activeSummary.terminal_counts.deadline_exceeded,
  );

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1380px] space-y-6 p-6">
        <ReplayArchivePanel onOpenInReplay={() => setGlobalRoute('replay')} />

        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              评测基准与契约门禁
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>当前数据：{activeRunTitle}</span>
              <Badge
                tone={
                  activeSummary.golden_match === undefined
                    ? 'neutral'
                    : activeSummary.golden_match
                      ? 'verified'
                      : 'danger'
                }
                mono
              >
                golden_match:{' '}
                {activeSummary.golden_match === undefined
                  ? '未报告'
                  : String(activeSummary.golden_match)}
              </Badge>
              {activeSummary.p50_latency_ms !== undefined && (
                <Badge tone="neutral" mono>
                  P50 {activeSummary.p50_latency_ms}ms · P95{' '}
                  {activeSummary.p95_latency_ms}ms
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
                const selected = Array.from(e.target.files ?? []);
                e.target.value = '';
                void handleDirImport(selected);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleLoadFailedDemo}
              className="gap-1.5 border-rose-500/40 text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
            >
              <AlertTriangle className="size-3.5" />
              载入失败诊断样本
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                pendingImportSlotRef.current = 'active';
                dirInputRef.current?.click();
              }}
              className="gap-1.5"
            >
              <FolderOpen className="size-3.5 text-emerald-500" />
              导入 run-* 目录
            </Button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleFileImport(f);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              className="gap-1.5"
            >
              <Upload className="size-3.5" />
              导入 JSON
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleRunSelfCheck}
              className="gap-1.5"
            >
              <Play className="size-3.5" />
              运行契约自检
            </Button>
          </div>
        </div>

        {/* Self-check results */}
        {selfCheckResults && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-emerald-500" />
                <CardTitle className="text-xs font-semibold">
                  浏览器端契约自检结果
                </CardTitle>
              </div>
              <Badge
                tone={selfCheckResults.every((r) => r.passed) ? 'verified' : 'danger'}
                mono
              >
                {selfCheckResults.filter((r) => r.passed).length}/
                {selfCheckResults.length} PASSED
              </Badge>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
              {selfCheckResults.map((item) => (
                <div
                  key={item.label}
                  className="rounded-md border border-border bg-muted/30 p-3"
                >
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    {item.passed ? (
                      <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                    ) : (
                      <XCircle className="size-3.5 shrink-0 text-rose-500" />
                    )}
                    <span className="truncate">{item.label}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {item.detail}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* 4 KPI Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>实测场景通过</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="flex items-baseline gap-1 font-mono text-2xl font-semibold tabular-nums">
                <span className="text-foreground">{activeSummary.scenario_passed}</span>
                <span className="text-sm font-normal text-muted-foreground">
                  / {activeSummary.scenario_total}
                </span>
              </div>
              <p className="font-mono text-[11px] text-muted-foreground">
                {activeSummary.p50_latency_ms !== undefined
                  ? `P50 ${activeSummary.p50_latency_ms}ms · P95 ${activeSummary.p95_latency_ms}ms`
                  : 'synthetic_only: true'}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>EventLog / 拒绝 / 冲突</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="font-mono text-2xl font-semibold text-foreground tabular-nums">
                {activeSummary.event_count}
              </div>
              <p className="font-mono text-[11px] text-muted-foreground">
                denied {activeSummary.tool_denied_count} · dup{' '}
                {activeSummary.duplicate_event_count} · conflict{' '}
                {activeSummary.event_conflict_count}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>自动 Verified / 绕过</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div
                className={cn(
                  'font-mono text-2xl font-semibold tabular-nums',
                  activeSummary.verified_count === 0 &&
                    activeSummary.gate_bypass_count === 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400',
                )}
              >
                {activeSummary.verified_count} / {activeSummary.gate_bypass_count}
              </div>
              <p className="text-xs text-muted-foreground">
                合成烟雾套件严禁自报 verified
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>网络 / 工具副作用</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="font-mono text-2xl font-semibold text-foreground tabular-nums">
                {activeSummary.network_access_count} /{' '}
                {activeSummary.tool_execution_count}
              </div>
              <p className="font-mono text-[11px] text-muted-foreground">
                network=disabled · tool=denied
              </p>
            </CardContent>
          </Card>
        </section>

        {/* Sub-Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as BenchTab)}
          >
            <TabsList className="h-auto flex-wrap">
              <TabsTrigger value="suite" className="px-3 py-1.5 text-xs">
                Go Runner 12 场景
              </TabsTrigger>
              <TabsTrigger value="summary" className="px-3 py-1.5 text-xs">
                Golden 基线与汇总
              </TabsTrigger>
              <TabsTrigger value="diff" className="px-3 py-1.5 text-xs">
                对比视图 (Run Diff)
              </TabsTrigger>
              <TabsTrigger value="gate_lab" className="px-3 py-1.5 text-xs">
                Evidence Gate 状态机
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {(importedBenchmarkResult ||
            importedBenchmarkSummary ||
            importedRunLabel) && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setImportedBenchmarkResult(null);
                setImportedBenchmarkRun({ label: null, summary: null, traces: {} });
                toast.success(`已恢复 ${REPO_LATEST_RUN_ID} 快照`);
              }}
              className="gap-1.5"
            >
              <RotateCcw className="size-3" />
              恢复 {REPO_LATEST_RUN_ID} 快照
            </Button>
          )}
        </div>

        {activeTab === 'suite' && (
          <RunnerSuiteTab
            suiteSubMode={suiteSubMode}
            onChangeSubMode={setSuiteSubMode}
            categoryFilter={categoryFilter}
            onChangeCategoryFilter={setCategoryFilter}
            importedRunLabel={importedRunLabel}
            importedBenchmarkTraces={importedBenchmarkTraces}
            importedTraceAudits={importedTraceAudits}
            bundledScenarioIds={BUNDLED_SCENARIO_IDS}
            activeSummary={activeSummary}
            runnerRows={runnerRows}
            maxLatencyMs={maxLatencyMs}
            selectedRunner={selectedRunner}
            onSelectScenario={setSelectedScenarioId}
            selectedRunnerLedger={selectedRunnerLedger}
            selectedRunnerAudit={selectedRunnerAudit}
            onOpenSelectedTrace={openSelectedRunnerTrace}
            mergedCases={mergedCases}
            selectedMerged={selectedMerged}
            onSelectCase={setSelectedCaseId}
            onOpenLinkedTrace={openLinkedTrace}
          />
        )}

        {activeTab === 'summary' && (
          <GoldenSummaryTab
            importedRunLabel={importedRunLabel}
            activeSummary={activeSummary}
            activeResult={activeResult}
            totalTerminals={totalTerminals}
            verifyCli={VERIFY_CLI}
            copiedCli={copiedCli}
            onCopyCli={() => void handleCopyCli()}
          />
        )}

        {activeTab === 'diff' && (
          <RunDiffPanel
            runs={benchmarkRuns}
            runAId={diffRunAId}
            runBId={diffRunBId}
            onChangeRunA={setDiffRunAId}
            onChangeRunB={setDiffRunBId}
            onSwap={() => {
              const prevA = diffRunAId;
              setDiffRunAId(diffRunBId);
              setDiffRunBId(prevA);
            }}
            onImportInto={(slot) => {
              pendingImportSlotRef.current = slot;
              dirInputRef.current?.click();
            }}
          />
        )}

        {activeTab === 'gate_lab' && (
          <EvidenceGateLabTab
            labText={labText}
            onChangeLabText={setLabText}
            labEvaluation={labEvaluation}
            labGateDecisions={labGateDecisions}
            onMutateLab={mutateLab}
            onMutateLabSpec={mutateLabSpec}
            onTamperHash={tamperLabArtifactHash}
            onImportLabFinding={handleImportLabFinding}
          />
        )}
      </div>
    </div>
  );
}
