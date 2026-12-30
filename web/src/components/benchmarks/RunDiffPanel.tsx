import { Fragment, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge, formatTokens } from '@/components/ui/Primitives';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { SavedBenchmarkRun, TraceLineIssue } from '@/types/aporia';

interface RunDiffPanelProps {
  runs: SavedBenchmarkRun[];
  runAId: string;
  runBId: string;
  onChangeRunA: (id: string) => void;
  onChangeRunB: (id: string) => void;
  onSwap: () => void;
  onImportInto: (slot: 'A' | 'B') => void;
}

function fmtSigned(delta: number, suffix = ''): string {
  if (delta === 0) return `0${suffix}`;
  return `${delta > 0 ? '+' : ''}${delta}${suffix}`;
}

function fmtPctDelta(a: number, b: number): string {
  if (a === 0) return b === 0 ? '0%' : '+∞';
  const pct = ((b - a) / a) * 100;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function countAllIssues(run: SavedBenchmarkRun): number {
  return Object.values(run.file_audits).reduce((sum, a) => sum + a.issues.length, 0);
}

function issueCodeTone(code: TraceLineIssue['code']): 'danger' | 'warning' {
  return code === 'unexpected_property' ? 'warning' : 'danger';
}

export function RunDiffPanel({
  runs,
  runAId,
  runBId,
  onChangeRunA,
  onChangeRunB,
  onSwap,
  onImportInto,
}: RunDiffPanelProps) {
  const [expandedScenario, setExpandedScenario] = useState<string | null>(null);

  const runA = runs.find((r) => r.id === runAId) ?? runs[1] ?? runs[0];
  const runB = runs.find((r) => r.id === runBId) ?? runs[0];

  const metrics = useMemo(() => {
    const aSum = runA.summary;
    const bSum = runB.summary;

    const aPassRate =
      aSum.scenario_total > 0 ? (aSum.scenario_passed / aSum.scenario_total) * 100 : 0;
    const bPassRate =
      bSum.scenario_total > 0 ? (bSum.scenario_passed / bSum.scenario_total) * 100 : 0;

    const aTokens = aSum.usage.input_tokens + aSum.usage.output_tokens;
    const bTokens = bSum.usage.input_tokens + bSum.usage.output_tokens;

    const aP50 = aSum.p50_latency_ms ?? 0;
    const bP50 = bSum.p50_latency_ms ?? 0;
    const aP95 = aSum.p95_latency_ms ?? 0;
    const bP95 = bSum.p95_latency_ms ?? 0;

    return {
      passDelta: bSum.scenario_passed - aSum.scenario_passed,
      passRateDelta: bPassRate - aPassRate,
      aTokens,
      bTokens,
      tokenDelta: bTokens - aTokens,
      aP50,
      bP50,
      p50Delta: bP50 - aP50,
      aP95,
      bP95,
      p95Delta: bP95 - aP95,
      aIssues: countAllIssues(runA),
      bIssues: countAllIssues(runB),
    };
  }, [runA, runB]);

  const scenarioRows = useMemo(() => {
    const mapA = new Map((runA.summary.scenarios ?? []).map((s) => [s.scenario_id, s]));
    const mapB = new Map((runB.summary.scenarios ?? []).map((s) => [s.scenario_id, s]));
    const allIds = Array.from(new Set([...mapA.keys(), ...mapB.keys()]));
    const rows = allIds.map((id) => {
      const a = mapA.get(id) ?? null;
      const b = mapB.get(id) ?? null;
      return {
        id,
        a,
        b,
        latDelta: (b?.latency_ms ?? 0) - (a?.latency_ms ?? 0),
        issuesA: runA.file_audits[id]?.issues ?? [],
        issuesB: runB.file_audits[id]?.issues ?? [],
      };
    });
    const maxAbsDelta = Math.max(1, ...rows.map((r) => Math.abs(r.latDelta)));
    return { rows, maxAbsDelta };
  }, [runA, runB]);

  const summaryDiffRows = useMemo(() => {
    const a = runA.summary;
    const b = runB.summary;
    return [
      { key: 'event_count', label: 'EventLog 总数', a: a.event_count, b: b.event_count, lowerBetter: false },
      { key: 'tool_denied_count', label: '工具回调拒绝', a: a.tool_denied_count, b: b.tool_denied_count, lowerBetter: false },
      { key: 'duplicate_event_count', label: '幂等重复事件', a: a.duplicate_event_count, b: b.duplicate_event_count, lowerBetter: false },
      { key: 'event_conflict_count', label: 'ID 冲突拒绝', a: a.event_conflict_count, b: b.event_conflict_count, lowerBetter: false },
      { key: 'artifact_written_count', label: 'Artifact 写入', a: a.artifact_written_count, b: b.artifact_written_count, lowerBetter: false },
      { key: 'artifact_reference_count', label: 'Artifact 引用', a: a.artifact_reference_count, b: b.artifact_reference_count, lowerBetter: false },
      { key: 'orphan_artifact_removed_count', label: '孤儿清理', a: a.orphan_artifact_removed_count, b: b.orphan_artifact_removed_count, lowerBetter: false },
      { key: 'terminal.completed', label: 'Terminal · completed', a: a.terminal_counts.completed, b: b.terminal_counts.completed, lowerBetter: false },
      { key: 'terminal.failed', label: 'Terminal · failed', a: a.terminal_counts.failed, b: b.terminal_counts.failed, lowerBetter: true },
      { key: 'terminal.cancelled', label: 'Terminal · cancelled', a: a.terminal_counts.cancelled, b: b.terminal_counts.cancelled, lowerBetter: false },
      { key: 'terminal.deadline_exceeded', label: 'Terminal · deadline_exceeded', a: a.terminal_counts.deadline_exceeded, b: b.terminal_counts.deadline_exceeded, lowerBetter: true },
      { key: 'input_tokens', label: 'input_tokens', a: a.usage.input_tokens, b: b.usage.input_tokens, lowerBetter: true },
      { key: 'cached_input_tokens', label: 'cached_input_tokens', a: a.usage.cached_input_tokens, b: b.usage.cached_input_tokens, lowerBetter: false },
      { key: 'uncached_input_tokens', label: 'uncached_input_tokens', a: a.usage.uncached_input_tokens, b: b.usage.uncached_input_tokens, lowerBetter: true },
      { key: 'output_tokens', label: 'output_tokens', a: a.usage.output_tokens, b: b.usage.output_tokens, lowerBetter: true },
    ];
  }, [runA.summary, runB.summary]);

  return (
    <section className="space-y-5">
      {/* Dual Run Selector Bar */}
      <Card>
        <CardContent className="grid grid-cols-1 items-end gap-4 p-4 lg:grid-cols-[1fr_auto_1fr]">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                基线运行 (Run A · Baseline)
              </span>
              <button
                type="button"
                onClick={() => onImportInto('A')}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
              >
                <FolderOpen className="size-3" /> 导入目录至 A
              </button>
            </div>
            <Select value={runA.id} onValueChange={onChangeRunA}>
              <SelectTrigger size="sm" className="w-full font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {runs.map((r) => (
                  <SelectItem key={r.id} value={r.id} className="font-mono text-xs">
                    {r.label} ({r.summary.scenario_passed}/{r.summary.scenario_total})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSwap}
            className="h-8 gap-1.5"
            title="互换 Run A 与 Run B"
          >
            <ArrowLeftRight className="size-3.5" />
            互换
          </Button>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                对比运行 (Run B · Candidate)
              </span>
              <button
                type="button"
                onClick={() => onImportInto('B')}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
              >
                <FolderOpen className="size-3" /> 导入目录至 B
              </button>
            </div>
            <Select value={runB.id} onValueChange={onChangeRunB}>
              <SelectTrigger size="sm" className="w-full font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {runs.map((r) => (
                  <SelectItem key={r.id} value={r.id} className="font-mono text-xs">
                    {r.label} ({r.summary.scenario_passed}/{r.summary.scenario_total})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* 4 KPI Diff Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1.5">
            <CardDescription>通过得分 (Pass Rate)</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="font-mono text-xl font-semibold text-foreground tabular-nums">
              {runA.summary.scenario_passed}/{runA.summary.scenario_total} →{' '}
              {runB.summary.scenario_passed}/{runB.summary.scenario_total}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                tone={
                  metrics.passDelta > 0
                    ? 'verified'
                    : metrics.passDelta < 0
                      ? 'danger'
                      : 'neutral'
                }
                mono
              >
                {fmtSigned(metrics.passDelta)} ({metrics.passRateDelta > 0 ? '+' : ''}
                {metrics.passRateDelta.toFixed(1)}%)
              </Badge>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1.5">
            <CardDescription>总 Token</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="font-mono text-xl font-semibold text-foreground tabular-nums">
              {formatTokens(metrics.aTokens)} → {formatTokens(metrics.bTokens)}
            </div>
            <Badge
              tone={
                metrics.tokenDelta < 0
                  ? 'verified'
                  : metrics.tokenDelta > 0
                    ? 'warning'
                    : 'neutral'
              }
              mono
            >
              {fmtSigned(metrics.tokenDelta)} ({fmtPctDelta(metrics.aTokens, metrics.bTokens)})
            </Badge>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1.5">
            <CardDescription>P50 / P95 耗时</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="font-mono text-xl font-semibold text-foreground tabular-nums">
              {metrics.aP50} → {metrics.bP50}ms
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                tone={
                  metrics.p50Delta < 0
                    ? 'verified'
                    : metrics.p50Delta > 0
                      ? 'warning'
                      : 'neutral'
                }
                mono
              >
                P50 {fmtSigned(metrics.p50Delta, 'ms')}
              </Badge>
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                P95 {metrics.aP95}→{metrics.bP95}ms
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1.5">
            <CardDescription>轨迹行级错误</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div
              className={cn(
                'font-mono text-xl font-semibold tabular-nums',
                metrics.bIssues > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-emerald-600 dark:text-emerald-400',
              )}
            >
              {metrics.aIssues} → {metrics.bIssues}
            </div>
            <div className="font-mono text-[10px] text-muted-foreground tabular-nums">
              verified {runA.summary.verified_count}→{runB.summary.verified_count} · bypass{' '}
              {runA.summary.gate_bypass_count}→{runB.summary.gate_bypass_count}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 12-Scenario Diff Table */}
      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b border-border py-3.5">
          <CardTitle className="text-sm font-semibold">
            12 场景逐项得分 / 耗时 / 轨迹行校验 Diff
          </CardTitle>
          <CardDescription className="text-xs">
            点击含行级错误或失败的场景行可展开明细
          </CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>scenario_id</TableHead>
              <TableHead>Run A</TableHead>
              <TableHead>Run B</TableHead>
              <TableHead className="text-right">耗时 A</TableHead>
              <TableHead className="text-right">耗时 B</TableHead>
              <TableHead>耗时 Diff</TableHead>
              <TableHead className="text-right">行级校验</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {scenarioRows.rows.map((row) => {
              const totalIssues = row.issuesA.length + row.issuesB.length;
              const regressed = Boolean(row.a?.passed && row.b && !row.b.passed);
              const improved = Boolean(row.a && !row.a.passed && row.b?.passed);
              const hasDetail =
                totalIssues > 0 || Boolean(row.a?.error) || Boolean(row.b?.error);
              const isOpen = expandedScenario === row.id;
              const barPct = Math.round(
                (Math.abs(row.latDelta) / scenarioRows.maxAbsDelta) * 100,
              );
              const slowerPct =
                row.a && row.a.latency_ms > 0
                  ? (row.latDelta / row.a.latency_ms) * 100
                  : 0;

              return (
                <Fragment key={row.id}>
                  <TableRow
                    onClick={() => {
                      if (hasDetail) setExpandedScenario(isOpen ? null : row.id);
                    }}
                    className={cn(
                      hasDetail && 'cursor-pointer',
                      regressed && 'bg-rose-500/8',
                      improved && 'bg-emerald-500/8',
                    )}
                  >
                    <TableCell className="font-mono text-xs font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        {hasDetail ? (
                          isOpen ? (
                            <ChevronDown className="size-3.5 text-muted-foreground" />
                          ) : (
                            <ChevronRight className="size-3.5 text-muted-foreground" />
                          )
                        ) : (
                          <span className="inline-block w-3.5" />
                        )}
                        {row.id}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge
                        tone={row.a?.passed ? 'verified' : row.a ? 'danger' : 'neutral'}
                        mono
                      >
                        {row.a ? (row.a.passed ? 'PASS' : 'FAIL') : '—'}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge
                        tone={row.b?.passed ? 'verified' : row.b ? 'danger' : 'neutral'}
                        mono
                      >
                        {row.b ? (row.b.passed ? 'PASS' : 'FAIL') : '—'}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                      {row.a ? `${row.a.latency_ms}ms` : '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono text-[11px] tabular-nums">
                      {row.b ? `${row.b.latency_ms}ms` : '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-muted sm:block">
                          <div
                            className={cn(
                              'h-full rounded-full',
                              row.latDelta < 0
                                ? 'bg-emerald-500'
                                : slowerPct > 15
                                  ? 'bg-amber-500'
                                  : 'bg-zinc-500',
                            )}
                            style={{
                              width: `${Math.max(row.latDelta === 0 ? 0 : 8, barPct)}%`,
                            }}
                          />
                        </div>
                        <span
                          className={cn(
                            'font-mono text-[11px] tabular-nums',
                            row.latDelta < 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : slowerPct > 15
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-muted-foreground',
                          )}
                        >
                          {fmtSigned(row.latDelta, 'ms')}
                          {row.a
                            ? ` (${fmtPctDelta(row.a.latency_ms, row.b?.latency_ms ?? 0)})`
                            : ''}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {totalIssues > 0 ? (
                        <Badge tone="danger" mono>
                          {row.issuesA.length} / {row.issuesB.length} 行错
                        </Badge>
                      ) : row.b?.error ? (
                        <Badge tone="warning" mono>
                          报告失败
                        </Badge>
                      ) : (
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          0 / 0
                        </span>
                      )}
                    </TableCell>
                  </TableRow>

                  {isOpen && hasDetail && (
                    <TableRow className="bg-muted/30 hover:bg-muted/30">
                      <TableCell colSpan={7} className="space-y-2.5 p-4">
                        {row.a?.error && (
                          <div className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-400">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                            <span>Run A error: {row.a.error}</span>
                          </div>
                        )}
                        {row.b?.error && (
                          <div className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-400">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                            <span>Run B error: {row.b.error}</span>
                          </div>
                        )}
                        {row.issuesA.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              Run A 轨迹行级错误 ({row.issuesA.length})
                            </div>
                            {row.issuesA.map((iss, idx) => (
                              <IssueLineRow key={`a-${idx}-${iss.line}`} issue={iss} />
                            ))}
                          </div>
                        )}
                        {row.issuesB.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              Run B 轨迹行级错误 ({row.issuesB.length})
                            </div>
                            {row.issuesB.map((iss, idx) => (
                              <IssueLineRow key={`b-${idx}-${iss.line}`} issue={iss} />
                            ))}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      {/* Summary Counts Diff */}
      <Card className="overflow-hidden">
        <CardHeader className="border-b border-border py-3.5">
          <CardTitle className="text-sm font-semibold">
            汇总计数、终态分布与四列 Token 账本对比
          </CardTitle>
        </CardHeader>
        <div className="grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x">
          {summaryDiffRows.map((item) => {
            const delta = item.b - item.a;
            const cls =
              delta === 0
                ? 'text-muted-foreground'
                : item.lowerBetter
                  ? delta < 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                  : delta > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-foreground';
            return (
              <div
                key={item.key}
                className="flex items-center justify-between gap-4 border-b border-border px-4 py-2.5 text-xs"
              >
                <span className="font-mono text-muted-foreground">{item.label}</span>
                <div className="flex items-center gap-2.5 font-mono text-[11px] tabular-nums">
                  <span className="text-muted-foreground">{item.a}</span>
                  <span className="text-muted-foreground">→</span>
                  <span className="text-foreground">{item.b}</span>
                  <span className={cn('w-12 text-right font-medium', cls)}>
                    {delta === 0 ? 'Δ0' : fmtSigned(delta)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Card>
    </section>
  );
}

function IssueLineRow({ issue }: { issue: TraceLineIssue }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 font-mono text-[11px]">
      <div className="flex min-w-0 items-center gap-2">
        <XCircle className="size-3.5 shrink-0 text-rose-500" />
        <span className="shrink-0 font-medium text-foreground">
          Line #{issue.line}
        </span>
        <Badge tone={issueCodeTone(issue.code)} mono>
          {issue.code}
        </Badge>
      </div>
      <span className="min-w-0 break-all text-muted-foreground">
        {issue.detail}
      </span>
    </div>
  );
}
