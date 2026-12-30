import { Check, Copy } from 'lucide-react';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { REPO_GOLDEN_SUMMARY_V01, REPO_LATEST_RUN_ID } from '@/data/benchmarkFixtures';
import { cn } from '@/lib/utils';
import type { BenchmarkGoldenSummary, ContractBenchmarkResult } from '@/types/aporia';

interface GoldenSummaryTabProps {
  importedRunLabel: string | null;
  activeSummary: BenchmarkGoldenSummary;
  activeResult: ContractBenchmarkResult;
  totalTerminals: number;
  verifyCli: string;
  copiedCli: boolean;
  onCopyCli: () => void;
}

export function GoldenSummaryTab({
  importedRunLabel,
  activeSummary,
  activeResult,
  totalTerminals,
  verifyCli,
  copiedCli,
  onCopyCli,
}: GoldenSummaryTabProps) {
  return (
    <section className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-4">
            <div>
              <CardTitle className="text-sm font-semibold">
                {importedRunLabel
                  ? `已导入报告：${importedRunLabel}（对比 Golden 基线）`
                  : `${REPO_LATEST_RUN_ID} vs Golden 基线`}
              </CardTitle>
              <CardDescription className="mt-0.5 font-mono text-[11px]">
                {activeSummary.schema_version} · IN {activeSummary.usage.input_tokens} / OUT{' '}
                {activeSummary.usage.output_tokens} tokens
              </CardDescription>
            </div>
            <Badge tone={activeSummary.scenario_failed === 0 ? 'verified' : 'danger'} mono>
              {activeSummary.scenario_passed}/{activeSummary.scenario_total} PASS
            </Badge>
          </CardHeader>

          <CardContent className="space-y-5">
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

            <div className="space-y-2">
              <div className="text-[11px] font-medium text-muted-foreground">
                Terminal 终态分布
              </div>
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="bg-emerald-500"
                  style={{
                    width: `${(activeSummary.terminal_counts.completed / totalTerminals) * 100}%`,
                  }}
                />
                <div
                  className="bg-zinc-900 dark:bg-zinc-200"
                  style={{
                    width: `${(activeSummary.terminal_counts.failed / totalTerminals) * 100}%`,
                  }}
                />
                <div
                  className="bg-zinc-400"
                  style={{
                    width: `${(activeSummary.terminal_counts.cancelled / totalTerminals) * 100}%`,
                  }}
                />
                <div
                  className="bg-amber-500"
                  style={{
                    width: `${(activeSummary.terminal_counts.deadline_exceeded / totalTerminals) * 100}%`,
                  }}
                />
              </div>
              <div className="flex flex-wrap gap-4 font-mono text-[11px] text-muted-foreground tabular-nums">
                <span>completed {activeSummary.terminal_counts.completed}</span>
                <span>failed {activeSummary.terminal_counts.failed}</span>
                <span>cancelled {activeSummary.terminal_counts.cancelled}</span>
                <span>deadline_exceeded {activeSummary.terminal_counts.deadline_exceeded}</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle className="text-sm font-semibold">运行离线评测与校验</CardTitle>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onCopyCli}
              className="gap-1.5"
            >
              {copiedCli ? (
                <Check className="size-3 text-emerald-500" />
              ) : (
                <Copy className="size-3" />
              )}
              {copiedCli ? '已复制' : '复制'}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-100">
              {verifyCli}
            </pre>
            <p className="text-xs text-muted-foreground">
              每次运行会在 <code className="font-mono text-[11px]">benchmarks/out/</code> 下生成独立{' '}
              <code className="font-mono text-[11px]">run-*</code> 目录，点击顶部「导入 run-* 目录」即可加载可视化。
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b border-border py-3.5">
          <div>
            <CardTitle className="text-sm font-semibold">
              单样本指标明细：{activeResult.benchmark_id} · {activeResult.sample_id}
            </CardTitle>
            <CardDescription className="mt-0.5 font-mono text-[11px]">
              run_id={activeResult.run_id} · replay_hash=
              {activeResult.replay_artifact_hash?.slice(0, 16) ?? 'null'}…
            </CardDescription>
          </div>
          <Badge tone="neutral" mono>
            IN {formatTokens(activeResult.usage.input_tokens)} / OUT{' '}
            {formatTokens(activeResult.usage.output_tokens)}
          </Badge>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>指标名</TableHead>
              <TableHead>数值</TableHead>
              <TableHead>单位</TableHead>
              <TableHead>样本量</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {activeResult.metrics.map((m) => (
              <TableRow key={m.name}>
                <TableCell className="font-mono text-xs font-medium text-foreground">
                  {m.name}
                </TableCell>
                <TableCell className="font-mono text-xs font-medium text-emerald-600 tabular-nums dark:text-emerald-400">
                  {m.unit === 'ratio' ? `${(m.value * 100).toFixed(0)}%` : m.value}
                </TableCell>
                <TableCell className="font-mono text-[11px] text-muted-foreground">
                  {m.unit}
                </TableCell>
                <TableCell className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {m.sample_count ?? '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </section>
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
    <div className="rounded-lg border border-border bg-muted/30 p-3">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2 font-mono tabular-nums">
        <span className="text-lg font-semibold text-foreground">{value}</span>
        <span
          className={cn(
            'text-[11px]',
            delta === 0
              ? 'text-muted-foreground'
              : 'text-amber-600 dark:text-amber-400',
          )}
        >
          {delta === 0 ? 'Δ0' : delta > 0 ? `+${delta}` : `${delta}`}
        </span>
      </div>
    </div>
  );
}
