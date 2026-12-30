import { ArrowRight, XCircle } from 'lucide-react';
import type { ParsedReplayBundle } from '@/api/traceParser';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/Primitives';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { REPO_LATEST_RUN_ID } from '@/data/benchmarkFixtures';
import { cn } from '@/lib/utils';
import type {
  BenchmarkGoldenSummary,
  BenchmarkScenarioSpec,
  ContractBenchmarkCase,
  ContractBenchmarkCaseCategory,
  TraceFileAudit,
} from '@/types/aporia';

export interface RunnerScenarioRow {
  spec: BenchmarkScenarioSpec;
  run: NonNullable<BenchmarkGoldenSummary['scenarios']>[number] | null;
}

export interface MergedCaseRow {
  testCase: ContractBenchmarkCase;
  scenario: BenchmarkScenarioSpec | null;
}

interface RunnerSuiteTabProps {
  suiteSubMode: 'runner' | 'contract_suite';
  onChangeSubMode: (mode: 'runner' | 'contract_suite') => void;
  categoryFilter: 'all' | ContractBenchmarkCaseCategory;
  onChangeCategoryFilter: (cat: 'all' | ContractBenchmarkCaseCategory) => void;
  importedRunLabel: string | null;
  importedBenchmarkTraces: Record<string, string>;
  importedTraceAudits: Record<string, TraceFileAudit>;
  bundledScenarioIds: string[];
  activeSummary: BenchmarkGoldenSummary;
  runnerRows: RunnerScenarioRow[];
  maxLatencyMs: number;
  selectedRunner: RunnerScenarioRow | null;
  onSelectScenario: (id: string) => void;
  selectedRunnerLedger: ParsedReplayBundle | null;
  selectedRunnerAudit: TraceFileAudit | null;
  onOpenSelectedTrace: () => void;
  mergedCases: MergedCaseRow[];
  selectedMerged: MergedCaseRow | null;
  onSelectCase: (id: string) => void;
  onOpenLinkedTrace: (item: ContractBenchmarkCase) => void;
}

export function RunnerSuiteTab({
  suiteSubMode,
  onChangeSubMode,
  categoryFilter,
  onChangeCategoryFilter,
  importedRunLabel,
  importedBenchmarkTraces,
  importedTraceAudits,
  bundledScenarioIds,
  activeSummary,
  runnerRows,
  maxLatencyMs,
  selectedRunner,
  onSelectScenario,
  selectedRunnerLedger,
  selectedRunnerAudit,
  onOpenSelectedTrace,
  mergedCases,
  selectedMerged,
  onSelectCase,
  onOpenLinkedTrace,
}: RunnerSuiteTabProps) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant={suiteSubMode === 'runner' ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => onChangeSubMode('runner')}
          >
            Go Runner 12 场景 ({importedRunLabel ?? REPO_LATEST_RUN_ID})
          </Button>
          <Button
            type="button"
            variant={suiteSubMode === 'contract_suite' ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => onChangeSubMode('contract_suite')}
          >
            契约烟雾套件 (benchmark-suite.v0.1)
          </Button>
        </div>

        {suiteSubMode === 'contract_suite' && (
          <div className="flex flex-wrap items-center gap-1">
            {(
              ['all', 'protocol', 'artifact', 'event_log', 'evidence_gate', 'usage'] as const
            ).map((cat) => (
              <Button
                key={cat}
                type="button"
                variant={categoryFilter === cat ? 'secondary' : 'ghost'}
                size="xs"
                onClick={() => onChangeCategoryFilter(cat)}
                className="font-mono text-[11px]"
              >
                {cat === 'all' ? '全部' : cat}
              </Button>
            ))}
          </div>
        )}
      </div>

      {suiteSubMode === 'runner' ? (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <Card className="overflow-hidden xl:col-span-7">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>scenario_id</TableHead>
                  <TableHead>mode</TableHead>
                  <TableHead>结果</TableHead>
                  <TableHead className="text-right">耗时</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runnerRows.map(({ spec, run }) => {
                  const active = selectedRunner?.spec.scenario_id === spec.scenario_id;
                  const lat = run?.latency_ms ?? 0;
                  const pct = Math.max(8, Math.round((lat / maxLatencyMs) * 100));
                  const hasTrace = importedRunLabel
                    ? Object.hasOwn(importedBenchmarkTraces, spec.scenario_id)
                    : bundledScenarioIds.includes(spec.scenario_id);
                  const rowIssues = importedRunLabel
                    ? (importedTraceAudits[spec.scenario_id]?.issues ?? [])
                    : [];

                  return (
                    <TableRow
                      key={spec.scenario_id}
                      onClick={() => onSelectScenario(spec.scenario_id)}
                      className={cn('cursor-pointer', active && 'bg-accent/70')}
                    >
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-medium text-foreground">
                            {spec.scenario_id}
                          </span>
                          {hasTrace && (
                            <span
                              className="size-1.5 rounded-full bg-emerald-500"
                              title="含可检视轨迹 JSONL"
                            />
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-[11px] text-muted-foreground">
                        {spec.mode}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <Badge
                            tone={run?.passed ? 'verified' : run ? 'danger' : 'neutral'}
                            mono
                          >
                            {run ? (run.passed ? 'PASS' : 'FAIL') : 'SPEC'}
                          </Badge>
                          {rowIssues.length > 0 && (
                            <Badge tone="danger" mono>
                              {rowIssues.length} 行错
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {run ? (
                          <div className="inline-flex items-center justify-end gap-2">
                            <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block">
                              <div
                                className={cn(
                                  'h-full rounded-full',
                                  lat === activeSummary.p95_latency_ms
                                    ? 'bg-amber-500'
                                    : 'bg-emerald-500',
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-11 font-mono text-[11px] text-muted-foreground tabular-nums">
                              {lat}ms
                            </span>
                          </div>
                        ) : (
                          <span className="font-mono text-[11px] text-muted-foreground">
                            —
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>

          <div className="xl:col-span-5">
            {selectedRunner && (
              <Card className="sticky top-6">
                <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
                  <div>
                    <CardDescription className="font-mono text-[10px] uppercase tracking-wider">
                      Scenario Execution Inspector
                    </CardDescription>
                    <CardTitle className="mt-1 font-mono text-sm font-semibold">
                      {selectedRunner.spec.scenario_id}
                    </CardTitle>
                    <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                      {selectedRunner.spec.run_id} · epoch {selectedRunner.spec.epoch}
                    </p>
                  </div>
                  <Badge
                    tone={
                      selectedRunner.run?.passed
                        ? 'verified'
                        : selectedRunner.run
                          ? 'danger'
                          : 'neutral'
                    }
                    mono
                  >
                    {selectedRunner.run
                      ? `${selectedRunner.run.passed ? 'PASS' : 'FAIL'} · ${selectedRunner.run.latency_ms}ms`
                      : 'SPEC'}
                  </Badge>
                </CardHeader>

                <CardContent className="space-y-4">
                  {(selectedRunner.run?.error ||
                    (selectedRunnerAudit && selectedRunnerAudit.issues.length > 0)) && (
                    <div className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                          <XCircle className="size-3.5" />
                          轨迹行级校验错误明细
                        </span>
                        <Badge tone="danger" mono>
                          {selectedRunnerAudit?.issues.length ?? 0} issues
                        </Badge>
                      </div>
                      {selectedRunner.run?.error && (
                        <div className="font-mono text-[11px] text-foreground">
                          report.error: {selectedRunner.run.error}
                        </div>
                      )}
                      {selectedRunnerAudit?.issues.map((iss, idx) => (
                        <div
                          key={`${iss.line}-${iss.code}-${idx}`}
                          className="space-y-1 rounded border border-border bg-card p-2 font-mono text-[11px]"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">
                              Line #{iss.line}
                            </span>
                            <Badge
                              tone={
                                iss.code === 'unexpected_property'
                                  ? 'warning'
                                  : 'danger'
                              }
                              mono
                            >
                              {iss.code}
                            </Badge>
                          </div>
                          <div className="text-muted-foreground">{iss.detail}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    <Badge tone="neutral" mono>
                      mode: {selectedRunner.spec.mode}
                    </Badge>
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

                  <pre className="max-h-56 overflow-auto rounded-lg border border-border bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-100">
                    {JSON.stringify(selectedRunner.spec, null, 2)}
                  </pre>

                  {selectedRunnerLedger?.replay_ledger ? (
                    <div className="space-y-3 border-t border-border pt-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          Replay Ledger 实时聚合
                        </span>
                        <Badge tone="verified" mono>
                          replay-ledger.schema.json
                        </Badge>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center font-mono text-[11px]">
                        <div className="rounded-md border border-border bg-muted/30 p-2">
                          <div className="text-[10px] text-muted-foreground">events</div>
                          <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
                            {selectedRunnerLedger.replay_ledger.event_count}
                          </div>
                        </div>
                        <div className="rounded-md border border-border bg-muted/30 p-2">
                          <div className="text-[10px] text-muted-foreground">denied</div>
                          <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
                            {selectedRunnerLedger.replay_ledger.tool_denied_count}
                          </div>
                        </div>
                        <div className="rounded-md border border-border bg-muted/30 p-2">
                          <div className="text-[10px] text-muted-foreground">dup/conf</div>
                          <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
                            {selectedRunnerLedger.replay_ledger.duplicate_event_count} /{' '}
                            {selectedRunnerLedger.replay_ledger.event_conflict_count}
                          </div>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        className="w-full gap-1.5"
                        onClick={onOpenSelectedTrace}
                      >
                        在离线回放中检视此 Trace
                        <ArrowRight className="size-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <p className="border-t border-border pt-3 text-xs text-muted-foreground">
                      点击右上角「导入 run-* 目录」载入本地{' '}
                      <code className="font-mono text-[11px]">benchmarks/out/run-*</code>{' '}
                      即可预览全部场景轨迹。
                    </p>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <Card className="overflow-hidden xl:col-span-7">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>case_id</TableHead>
                  <TableHead>分类</TableHead>
                  <TableHead>操作</TableHead>
                  <TableHead className="text-right">边界</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mergedCases.map(({ testCase }) => {
                  const active = selectedMerged?.testCase.case_id === testCase.case_id;
                  return (
                    <TableRow
                      key={testCase.case_id}
                      onClick={() => onSelectCase(testCase.case_id)}
                      className={cn('cursor-pointer', active && 'bg-accent/70')}
                    >
                      <TableCell className="font-mono text-xs font-medium text-foreground">
                        {testCase.case_id}
                      </TableCell>
                      <TableCell>
                        <Badge tone="neutral" mono>
                          {testCase.category}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-[11px] text-muted-foreground">
                        {testCase.operations[0]}
                        {testCase.operations.length > 1
                          ? ` +${testCase.operations.length - 1}`
                          : ''}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <Badge tone="verified" mono>
                          no-net / no-exec
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>

          <div className="xl:col-span-5">
            {selectedMerged && (
              <Card className="sticky top-6">
                <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
                  <div>
                    <CardDescription className="font-mono text-[10px] uppercase tracking-wider">
                      Suite Case Inspector
                    </CardDescription>
                    <CardTitle className="mt-1 font-mono text-sm font-semibold">
                      {selectedMerged.testCase.case_id}
                    </CardTitle>
                  </div>
                  <Badge tone="verified" mono>
                    synthetic_only
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-4 text-xs">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      Operations
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedMerged.testCase.operations.map((op) => (
                        <Badge key={op} tone="neutral" mono>
                          {op}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      Expected Assertions
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedMerged.testCase.expected_assertions.map((a) => (
                        <Badge key={a} tone="accent" mono>
                          {a}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      Fixture References
                    </div>
                    <div className="space-y-1 font-mono text-[11px] text-muted-foreground">
                      {selectedMerged.testCase.fixture_refs.map((ref) => (
                        <div key={ref}>contracts/{ref}</div>
                      ))}
                    </div>
                  </div>

                  {selectedMerged.scenario ? (
                    <div className="space-y-2 border-t border-border pt-3">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        对应 Go Runner 场景：{selectedMerged.scenario.scenario_id}
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-border bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-100">
                        {JSON.stringify(selectedMerged.scenario, null, 2)}
                      </pre>
                    </div>
                  ) : (
                    <p className="border-t border-border pt-3 text-xs text-muted-foreground">
                      该契约用例由{' '}
                      <code className="font-mono text-[11px]">contracts/test-contracts.mjs</code>{' '}
                      与浏览器验证器直接校验。
                    </p>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    className="w-full gap-1.5"
                    onClick={() => onOpenLinkedTrace(selectedMerged.testCase)}
                  >
                    在离线回放中检视轨迹夹具
                    <ArrowRight className="size-3.5" />
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
