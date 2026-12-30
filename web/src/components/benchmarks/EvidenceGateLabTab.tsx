import { ArrowRight, CheckCircle2, FlaskConical, XCircle } from 'lucide-react';
import {
  EVIDENCE_FIXTURE_SHA256,
  type ContractCheckItem,
} from '@/api/contractValidator';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/Primitives';
import { Textarea } from '@/components/ui/textarea';
import { REPO_CONTRACT_EVIDENCE_FINDING } from '@/data/benchmarkFixtures';
import { cn } from '@/lib/utils';
import type { ContractEvidenceFinding, SyntheticGateDecision } from '@/types/aporia';

interface EvidenceGateLabTabProps {
  labText: string;
  onChangeLabText: (text: string) => void;
  labEvaluation: {
    parsed: unknown;
    parseError: string | null;
    report: { schema: string; valid: boolean; checks: ContractCheckItem[] } | null;
  };
  labGateDecisions: SyntheticGateDecision[];
  onMutateLab: (patch: Partial<ContractEvidenceFinding>) => void;
  onMutateLabSpec: (patch: Partial<ContractEvidenceFinding['reproduction_spec']>) => void;
  onTamperHash: () => void;
  onImportLabFinding: () => void;
}

export function EvidenceGateLabTab({
  labText,
  onChangeLabText,
  labEvaluation,
  labGateDecisions,
  onMutateLab,
  onMutateLabSpec,
  onTamperHash,
  onImportLabFinding,
}: EvidenceGateLabTabProps) {
  return (
    <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      <Card className="xl:col-span-7">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
          <div className="flex items-center gap-2">
            <FlaskConical className="size-4 text-emerald-500" />
            <CardTitle className="text-sm font-semibold">
              Evidence Gate 状态机实验室 (evidence.schema.json)
            </CardTitle>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() =>
              onChangeLabText(JSON.stringify(REPO_CONTRACT_EVIDENCE_FINDING, null, 2))
            }
          >
            重置合法夹具
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onMutateLab({ state: 'verified' })}
              className="border-rose-500/40 text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
            >
              模拟越权自报 verified
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                onMutateLabSpec({ mode: 'stateful_mutating', cleanup: null })
              }
              className="border-amber-500/40 text-amber-600 hover:bg-amber-500/10 dark:text-amber-400"
            >
              无清理脚本 stateful_mutating
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                onMutateLabSpec({ mode: 'read_only', command: 'echo test' })
              }
            >
              含执行命令 stateful_fixture
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onTamperHash}
            >
              篡改 Artifact 哈希
            </Button>
          </div>

          <div className="break-all font-mono text-[11px] text-muted-foreground">
            本地夹具 evidence.txt SHA-256：{EVIDENCE_FIXTURE_SHA256}
          </div>

          <Textarea
            value={labText}
            onChange={(e) => onChangeLabText(e.target.value)}
            spellCheck={false}
            className="h-[420px] resize-y border-border bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100"
          />
        </CardContent>
      </Card>

      <div className="space-y-5 xl:col-span-5">
        {labGateDecisions.length > 0 && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle className="text-xs font-semibold">
                Go evaluate() 状态流转轨迹
              </CardTitle>
              <Badge tone="neutral" mono>
                syntheticGateDecision
              </Badge>
            </CardHeader>
            <CardContent className="space-y-2">
              {labGateDecisions.map((step, idx) => {
                const isDenied = step.reason === 'worker_promotion_denied';
                const isWarn =
                  step.state === 'needs_human' &&
                  step.reason !== 'manual_review_required';
                return (
                  <div
                    key={`${idx}-${step.state}-${step.reason}`}
                    className={cn(
                      'flex items-center justify-between gap-2 rounded-md border px-3 py-2',
                      isDenied
                        ? 'border-rose-500/40 bg-rose-500/10'
                        : isWarn
                          ? 'border-amber-500/40 bg-amber-500/10'
                          : 'border-border bg-muted/30',
                    )}
                  >
                    <div className="flex items-center gap-2 font-mono text-xs">
                      <span className="text-muted-foreground">{idx + 1}.</span>
                      <span
                        className={cn(
                          'font-medium',
                          isDenied
                            ? 'text-rose-600 dark:text-rose-400'
                            : step.state === 'artifact_checked'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-foreground',
                        )}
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
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-3">
            <div>
              <CardDescription className="font-mono text-[10px] uppercase tracking-wider">
                Real-Time Schema Verdict
              </CardDescription>
              <CardTitle className="mt-1 text-sm font-semibold">
                {labEvaluation.parseError
                  ? 'JSON 语法错误'
                  : labEvaluation.report?.valid
                    ? 'Schema 与门禁不变量全部通过'
                    : '门禁拦截：未通过契约校验'}
              </CardTitle>
            </div>
            <Badge
              tone={
                !labEvaluation.parseError && labEvaluation.report?.valid
                  ? 'verified'
                  : 'danger'
              }
              mono
            >
              {!labEvaluation.parseError && labEvaluation.report?.valid
                ? 'VALID'
                : 'BLOCKED'}
            </Badge>
          </CardHeader>

          <CardContent className="space-y-3">
            {labEvaluation.parseError ? (
              <Alert variant="destructive">
                <AlertDescription className="font-mono text-[11px]">
                  {labEvaluation.parseError}
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-2">
                {labEvaluation.report?.checks.map((chk) => (
                  <div
                    key={chk.id}
                    className={cn(
                      'rounded-md border bg-muted/20 p-3',
                      chk.passed ? 'border-border' : 'border-rose-500/50',
                    )}
                  >
                    <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                      {chk.passed ? (
                        <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                      ) : (
                        <XCircle className="size-3.5 shrink-0 text-rose-500" />
                      )}
                      <span>{chk.label}</span>
                    </div>
                    <div
                      className={cn(
                        'mt-1 pl-5 font-mono text-[11px]',
                        chk.passed
                          ? 'text-muted-foreground'
                          : 'text-rose-600 dark:text-rose-400',
                      )}
                    >
                      {chk.detail}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <Button
              type="button"
              size="sm"
              className="w-full gap-1.5"
              disabled={Boolean(labEvaluation.parseError) || !labEvaluation.report?.valid}
              onClick={onImportLabFinding}
            >
              导入至漏洞证据裁决台
              <ArrowRight className="size-3.5" />
            </Button>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
