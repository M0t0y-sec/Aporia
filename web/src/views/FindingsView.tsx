import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  Gavel,
  Lock,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  generateFindingMarkdownReport,
  toContractEvidenceFinding,
  validateEvidenceContract,
} from '@/api/contractValidator';
import {
  useAdjudicateFindingMutation,
  useFindingsQuery,
  useVerifyFindingMutation,
} from '@/api/queries';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  ArtifactPreviewSheet,
  type PreviewableArtifact,
} from '@/components/ui/ArtifactPreviewSheet';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Badge,
  SeverityBadge,
  VerificationBadge,
} from '@/components/ui/Primitives';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type {
  EvidenceFinding,
  FindingAdjudicationVerdict,
  Mission,
} from '@/types/aporia';

const SEVERITY_ORDER: Record<EvidenceFinding['severity'], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const GATE_STEPS = [
  { level: 1, key: 'L1', title: 'Provenance', desc: '工具溯源门（排除纯模型编造）' },
  { level: 2, key: 'L2', title: 'Receipt', desc: '原始流量 / 源码 SHA-256 收据' },
  { level: 3, key: 'L3', title: 'Retest', desc: '隔离 PoC-Oracle 复测' },
  { level: 4, key: 'L4', title: 'Refuter', desc: '独立 Criteria 证伪核验' },
] as const;

export function FindingsView({ mission }: { mission: Mission }) {
  const { markFindingHumanVerified, health } = useAporiaStore();
  const { findings: missionFindings, isLive } = useFindingsQuery(mission.mission_id);
  const verifyMutation = useVerifyFindingMutation();
  const adjudicateMutation = useAdjudicateFindingMutation();

  const [severityFilter, setSeverityFilter] = useState<'all' | EvidenceFinding['severity']>('all');
  const [levelFilter, setLevelFilter] = useState<'all' | 'verified' | 'pending' | 'l0'>('all');
  const [previewArtifact, setPreviewArtifact] = useState<PreviewableArtifact | null>(null);
  const [adjudicateOpen, setAdjudicateOpen] = useState(false);
  const [verdict, setVerdict] = useState<FindingAdjudicationVerdict>('verified');
  const [auditNote, setAuditNote] = useState('');
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportTab, setExportTab] = useState<'json' | 'markdown'>('json');
  const [copied, setCopied] = useState(false);
  const [copiedExport, setCopiedExport] = useState(false);
  const [focusedGate, setFocusedGate] = useState<number>(2);
  const [reproOpen, setReproOpen] = useState<boolean>(true);

  const filteredFindings = useMemo(() => {
    return [...missionFindings]
      .filter((f) => {
        if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
        if (levelFilter === 'verified' && f.verification_level < 3) return false;
        if (levelFilter === 'pending' && (f.verification_level < 1 || f.verification_level >= 3)) return false;
        if (levelFilter === 'l0' && f.verification_level !== 0) return false;
        return true;
      })
      .sort((a, b) => {
        if (b.verification_level !== a.verification_level) {
          return b.verification_level - a.verification_level;
        }
        return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      });
  }, [missionFindings, severityFilter, levelFilter]);

  const [selectedId, setSelectedId] = useState<string>(filteredFindings[0]?.finding_id ?? '');

  const selected =
    filteredFindings.find((f) => f.finding_id === selectedId) ??
    filteredFindings[0] ??
    null;

  const contractExport = useMemo(
    () => (selected ? toContractEvidenceFinding(selected) : null),
    [selected],
  );
  const contractValidation = useMemo(
    () => (contractExport ? validateEvidenceContract(contractExport) : null),
    [contractExport],
  );
  const markdownExport = useMemo(
    () => (selected ? generateFindingMarkdownReport(selected, mission.name) : ''),
    [selected, mission.name],
  );

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      toast.success('已复制复现命令');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('复制失败');
    }
  };

  const handleDownloadExport = () => {
    if (
      !selected ||
      !contractExport ||
      selected.provenance === 'model' ||
      selected.verification_level === 0
    ) {
      return;
    }
    const content =
      exportTab === 'json' ? JSON.stringify(contractExport, null, 2) : markdownExport;
    const mime =
      exportTab === 'json' ? 'application/json' : 'text/markdown;charset=utf-8';
    const ext = exportTab === 'json' ? 'evidence.json' : 'report.md';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${mission.name}-${selected.finding_id}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`已下载 ${mission.name}-${selected.finding_id}.${ext}`);
  };

  const handleCopyExport = async () => {
    if (!contractExport) return;
    const content =
      exportTab === 'json' ? JSON.stringify(contractExport, null, 2) : markdownExport;
    try {
      await navigator.clipboard.writeText(content);
      setCopiedExport(true);
      toast.success('已复制导出内容');
      window.setTimeout(() => setCopiedExport(false), 1600);
    } catch {
      toast.error('复制失败');
    }
  };

  if (missionFindings.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-xs text-muted-foreground">
        {isLive
          ? 'Live 控制面当前任务尚未产生任何漏洞发现（Finding）。'
          : '当前任务尚未产生任何 Finding 提案。'}
      </div>
    );
  }

  const handleVerify = async () => {
    if (!isLive || !selected) return;
    try {
      const updated = await verifyMutation.mutateAsync(selected.finding_id);
      toast.success(
        `已触发确定性验证（L${updated.verification_level} · retest=${updated.retest_status}）`,
      );
    } catch (err) {
      toast.error(`验证失败：${(err as Error).message}`);
    }
  };

  const handleAdjudicateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isLive || !selected) return;
    try {
      const updated = await adjudicateMutation.mutateAsync({
        findingId: selected.finding_id,
        verdict,
        note: auditNote.trim() || undefined,
      });
      setAuditNote('');
      setAdjudicateOpen(false);
      toast.success(
        `已提交人工裁决（state=${updated.state} · retest=${updated.retest_status}）`,
      );
    } catch (err) {
      toast.error(`裁决提交失败：${(err as Error).message}`);
    }
  };

  const impactObj = selected
    ? typeof selected.impact_proof === 'string'
      ? { summary: selected.impact_proof }
      : selected.impact_proof ?? null
    : null;

  const isModelOnly = selected
    ? selected.provenance === 'model' || selected.verification_level === 0
    : false;

  return (
    <div className="flex h-full w-full overflow-hidden bg-background">
      {/* Left Master Queue (320px) */}
      <aside className="flex h-full w-[320px] shrink-0 flex-col border-r border-border bg-sidebar">
        <div className="shrink-0 space-y-2.5 border-b border-border p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              漏洞裁决队列 ({filteredFindings.length} / {missionFindings.length})
            </span>
            <span className="font-mono text-[10px] text-muted-foreground">L4 → L0</span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <Select
              value={severityFilter}
              onValueChange={(v) => setSeverityFilter(v as typeof severityFilter)}
            >
              <SelectTrigger size="sm" className="h-7 text-[11px]">
                <SelectValue placeholder="级别" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部级别</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="low">Low</SelectItem>
                <SelectItem value="info">Info</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={levelFilter}
              onValueChange={(v) => setLevelFilter(v as typeof levelFilter)}
            >
              <SelectTrigger size="sm" className="h-7 text-[11px]">
                <SelectValue placeholder="验证门" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="verified">L3–L4 已验证</SelectItem>
                <SelectItem value="pending">L1–L2 待复测</SelectItem>
                <SelectItem value="l0">L0 模型假设</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="pane-scroll flex-1 space-y-1.5 p-2.5">
          {filteredFindings.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              当前筛选无匹配漏洞
            </div>
          ) : (
            filteredFindings.map((f) => {
              const active = f.finding_id === selected?.finding_id;
              return (
                <button
                  key={f.finding_id}
                  type="button"
                  onClick={() => {
                    setSelectedId(f.finding_id);
                    setFocusedGate(Math.max(1, f.verification_level));
                    setReproOpen(f.retest_status === 'needs_human');
                  }}
                  className={cn(
                    'w-full rounded-lg border p-3 text-left transition-colors cursor-pointer',
                    active
                      ? 'border-zinc-400/70 bg-accent dark:border-zinc-600'
                      : 'border-border bg-card hover:bg-accent/50',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <SeverityBadge severity={f.severity} />
                      <VerificationBadge level={f.verification_level} />
                    </div>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {f.finding_id}
                    </span>
                  </div>
                  <div className="mt-2 line-clamp-2 text-xs font-medium leading-snug text-foreground">
                    {f.title}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                    <span>{f.cwe}</span>
                    <span>
                      {f.retest_status === 'needs_human'
                        ? 'NEEDS_HUMAN'
                        : f.provenance === 'model'
                          ? 'L0 锁定'
                          : f.state}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Detail Pane */}
      <main className="pane-scroll flex-1">
        {!selected ? (
          <div className="flex h-full items-center justify-center p-8 text-xs text-muted-foreground">
            请从左侧选择一条漏洞查看验证详情。
          </div>
        ) : (
          <div className="mx-auto max-w-[1000px] space-y-6 p-6 lg:p-7">
            {/* L0 Model-Only Lock Banner */}
            {isModelOnly && (
              <Alert variant="warning">
                <Lock className="size-4" />
                <AlertTitle>L0 零误报门禁锁定 · provenance == model</AlertTitle>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    该条目仅来自模型推理假设，尚未绑定受控工具 SHA-256 收据，物理禁用报告导出与 Verified 晋升。
                  </span>
                  <Badge tone="neutral" mono>
                    EXPORT LOCKED
                  </Badge>
                </AlertDescription>
              </Alert>
            )}

            {/* Header & Primary Action Bar */}
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
              <div className="min-w-0 max-w-2xl space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs font-medium text-muted-foreground">
                    {selected.finding_id}
                  </span>
                  <SeverityBadge severity={selected.severity} />
                  <VerificationBadge level={selected.verification_level} />
                  <Badge tone="neutral" mono>
                    {selected.cwe}
                  </Badge>
                </div>
                <h2 className="text-lg font-semibold tracking-tight text-foreground">
                  {selected.title}
                </h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {selected.summary}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!isLive || verifyMutation.isPending}
                  onClick={() => void handleVerify()}
                  title={
                    isLive
                      ? '调用 POST /api/v1/findings/{id}/verify'
                      : '仅 Live 控制面可执行后端验证'
                  }
                  className="gap-1.5"
                >
                  <ShieldCheck className="size-3.5" />
                  {verifyMutation.isPending ? '验证中…' : '触发验证'}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!isLive}
                  onClick={() => setAdjudicateOpen(true)}
                  title={isLive ? '提交人工裁决与审计备注' : '仅 Live 控制面可提交裁决'}
                  className="gap-1.5"
                >
                  <Gavel className="size-3.5" />
                  人工裁决
                </Button>

                <Button
                  type="button"
                  size="sm"
                  disabled={isModelOnly}
                  onClick={() => setExportModalOpen(true)}
                  title={
                    isModelOnly
                      ? 'provenance == model (L0) 物理禁止导出报告'
                      : '导出 evidence.schema.json 或 Markdown 报告'
                  }
                  className="gap-1.5"
                >
                  {isModelOnly ? (
                    <Lock className="size-3.5" />
                  ) : (
                    <Download className="size-3.5" />
                  )}
                  导出报告
                </Button>
              </div>
            </div>

            {/* Connected L0 -> L4 Verification Gate Stepper */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted-foreground">
                  四级验证门进度（L0 → L4）
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  当前：L{selected.verification_level}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {GATE_STEPS.map((g, idx) => {
                  const passed = selected.verification_level >= g.level;
                  const active = focusedGate === g.level;
                  return (
                    <button
                      key={g.key}
                      type="button"
                      onClick={() => setFocusedGate(g.level)}
                      className={cn(
                        'relative rounded-lg border p-3.5 text-left transition-colors cursor-pointer',
                        passed
                          ? active
                            ? 'border-emerald-500 bg-emerald-500/10'
                            : 'border-emerald-500/40 bg-emerald-500/5'
                          : active
                            ? 'border-zinc-500 bg-card'
                            : 'border-border bg-card/60 opacity-75',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            'font-mono text-xs font-semibold',
                            passed
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-muted-foreground',
                          )}
                        >
                          {g.key} · {g.title}
                        </span>
                        {passed ? (
                          <CheckCircle2 className="size-4 text-emerald-500" />
                        ) : (
                          <span className="size-3.5 rounded-full border border-muted-foreground/40" />
                        )}
                      </div>
                      <p className="mt-1.5 text-[11px] text-muted-foreground">{g.desc}</p>
                      {idx < GATE_STEPS.length - 1 && (
                        <div
                          aria-hidden="true"
                          className={cn(
                            'hidden lg:block absolute -right-2 top-1/2 h-px w-2 -translate-y-1/2',
                            passed ? 'bg-emerald-500/70' : 'bg-border',
                          )}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Impact Proof Card */}
            {impactObj && (
              <Card className="border-emerald-500/30 bg-emerald-500/[0.03]">
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-xs font-semibold">
                      影响证明 (impact_proof)
                    </CardTitle>
                    {impactObj.kind && (
                      <Badge tone="accent" mono>
                        {impactObj.kind}
                      </Badge>
                    )}
                  </div>
                  {impactObj.artifact_hash && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        setPreviewArtifact({
                          artifact_hash: impactObj.artifact_hash!,
                          preview: impactObj.preview,
                        })
                      }
                      className="gap-1 font-mono text-[10px]"
                    >
                      <FileCode2 className="size-3 text-emerald-500" />
                      sha256:{impactObj.artifact_hash.slice(0, 12)}…
                    </Button>
                  )}
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {impactObj.summary && (
                    <p className="text-xs leading-relaxed text-foreground/90">
                      {impactObj.summary}
                    </p>
                  )}
                  {impactObj.preview && (
                    <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-100">
                      {impactObj.preview}
                    </pre>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Forensic Evidence Receipt Cards */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-foreground">
                    取证收据 (Forensic Receipts)
                  </h3>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    点击任意收据哈希可滑出右侧抽屉查看 SHA-256 绑定的受控原文。
                  </p>
                </div>
                {selected.receipts[0] && (
                  <Badge tone="verified" mono>
                    <ShieldCheck className="size-3" />
                    SHA-256 Verified ·{' '}
                    {selected.receipts[0].artifact_ref.redaction_state ?? 'raw'}
                  </Badge>
                )}
              </div>

              {selected.receipts.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                  暂无工具取证收据（ArtifactRef 为空）。
                </div>
              ) : (
                selected.receipts.map((rcpt) => (
                  <Card key={rcpt.receipt_id} className="overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2.5">
                      <span className="text-xs font-medium text-foreground">
                        {rcpt.title}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                          {rcpt.artifact_ref.byte_size} B
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            setPreviewArtifact({
                              artifact_hash: rcpt.artifact_ref.artifact_hash,
                              byte_size: rcpt.artifact_ref.byte_size,
                              redaction_state: rcpt.artifact_ref.redaction_state,
                              preview:
                                rcpt.response_raw ||
                                rcpt.cli_output ||
                                rcpt.artifact_ref.preview ||
                                rcpt.quote_offset.quote,
                            })
                          }
                          className="h-6 gap-1 font-mono text-[10px]"
                        >
                          <FileCode2 className="size-3 text-emerald-500" />
                          sha256:{rcpt.artifact_ref.artifact_hash.slice(0, 12)}… · 预览
                        </Button>
                      </div>
                    </div>

                    {rcpt.kind === 'http_pair' && (
                      <div className="grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                        <div className="p-4">
                          <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                            HTTP Request
                          </div>
                          <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">
                            {rcpt.request_raw}
                          </pre>
                        </div>
                        <div className="p-4">
                          <div className="mb-1.5 flex items-center justify-between">
                            <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                              HTTP Response
                            </span>
                            <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                              offset {rcpt.quote_offset.start}..{rcpt.quote_offset.end}
                            </span>
                          </div>
                          <HighlightedQuote
                            text={rcpt.response_raw ?? ''}
                            quote={rcpt.quote_offset.quote}
                          />
                        </div>
                      </div>
                    )}

                    {rcpt.kind === 'code_flow' && rcpt.source_lines && (
                      <div className="p-4">
                        <div className="mb-2 font-mono text-[11px] text-muted-foreground">
                          {rcpt.source_file}
                        </div>
                        <div className="overflow-x-auto rounded-md border border-border bg-zinc-950 p-2 font-mono text-[11px]">
                          {rcpt.source_lines.map((row) => (
                            <div
                              key={row.line}
                              className={cn(
                                'flex gap-3 rounded px-2 py-0.5',
                                row.tainted ? 'bg-rose-500/15 text-zinc-100' : 'text-zinc-400',
                              )}
                            >
                              <span className="w-8 select-none text-right text-zinc-500 tabular-nums">
                                {row.line}
                              </span>
                              <span>{row.text}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(rcpt.kind === 'crash_dump' || rcpt.kind === 'cli_trace') && (
                      <div className="space-y-2.5 p-4 font-mono text-[11px]">
                        <div className="rounded-md border border-border bg-zinc-950 px-3 py-2 text-zinc-100">
                          $ {rcpt.cli_command}
                        </div>
                        <HighlightedQuote
                          text={rcpt.cli_output ?? ''}
                          quote={rcpt.quote_offset.quote}
                        />
                      </div>
                    )}

                    {rcpt.kind === 'synthetic_fixture' && (
                      <div className="space-y-2 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                          <Badge tone="neutral" mono>
                            synthetic_fixture
                          </Badge>
                          <span className="text-muted-foreground">
                            offset {rcpt.quote_offset.start}..{rcpt.quote_offset.end}
                          </span>
                        </div>
                        <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 p-3 font-mono text-[11px] text-foreground/85">
                          {rcpt.artifact_ref.preview || rcpt.quote_offset.quote}
                        </pre>
                      </div>
                    )}
                  </Card>
                ))
              )}
            </section>

            {/* Collapsible ReproductionSpec */}
            <Card className="overflow-hidden">
              <Collapsible open={reproOpen} onOpenChange={setReproOpen}>
                <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30 cursor-pointer">
                  <div className="flex items-center gap-2">
                    {reproOpen ? (
                      <ChevronDown className="size-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="size-4 text-muted-foreground" />
                    )}
                    <span className="text-xs font-semibold text-foreground">
                      复现步骤与隔离复测 (reproduction_spec)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge tone="neutral" mono>
                      mode: {selected.reproduction_spec.mode}
                    </Badge>
                    <Badge
                      tone={
                        selected.retest_status === 'passed'
                          ? 'verified'
                          : selected.retest_status === 'needs_human'
                            ? 'warning'
                            : selected.retest_status === 'failed'
                              ? 'danger'
                              : 'neutral'
                      }
                      mono
                    >
                      retest: {selected.retest_status}
                    </Badge>
                  </div>
                </CollapsibleTrigger>

                <CollapsibleContent className="space-y-4 border-t border-border p-4">
                  {selected.retest_status === 'needs_human' && (
                    <Alert variant="warning">
                      <AlertTriangle className="size-4" />
                      <AlertTitle>
                        NEEDS_HUMAN · 非幂等 PoC 无清理脚本（拒绝误判为假洞）
                      </AlertTitle>
                      <AlertDescription className="space-y-3">
                        <p className="text-xs">
                          ReproductionSpec 为 stateful_mutating 且 cleanup 为空，系统挂起自动重跑，请人工核验下游状态后裁决。
                        </p>
                        {!isLive && (
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              onClick={() => {
                                markFindingHumanVerified(
                                  mission.mission_id,
                                  selected.finding_id,
                                  'passed',
                                );
                                toast.success('已在演示模式标记人工核验通过 (L3)');
                              }}
                            >
                              人工核验通过 (L3)
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                markFindingHumanVerified(
                                  mission.mission_id,
                                  selected.finding_id,
                                  'refuted',
                                );
                                toast.success('已在演示模式标记为误报');
                              }}
                              className="text-rose-600 dark:text-rose-400"
                            >
                              判定为误报
                            </Button>
                          </div>
                        )}
                      </AlertDescription>
                    </Alert>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        复现命令
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          void handleCopyCommand(selected.reproduction_spec.command)
                        }
                        className="gap-1 text-[11px]"
                      >
                        {copied ? (
                          <Check className="size-3 text-emerald-500" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                        {copied ? '已复制' : '复制命令'}
                      </Button>
                    </div>
                    <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-100">
                      {selected.reproduction_spec.command}
                    </pre>
                  </div>

                  <div className="grid grid-cols-1 gap-4 text-xs md:grid-cols-2">
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        成功判据 (Success Criteria)
                      </div>
                      <p className="text-foreground/90">
                        {selected.reproduction_spec.success_criteria}
                      </p>
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        隔离重跑输出哈希
                      </div>
                      <p className="break-all font-mono text-[11px] text-muted-foreground">
                        {selected.reproduction_spec.last_rerun_hash
                          ? `sha256:${selected.reproduction_spec.last_rerun_hash}`
                          : '尚未执行隔离重跑'}
                      </p>
                    </div>
                  </div>

                  {!isLive && (
                    <p className="text-[11px] text-muted-foreground">
                      当前为 {health.mode === 'replay' ? 'Replay 只读归档' : 'Fixture 本地演示'}模式，后端确定性验证与人工裁决接口已禁用。
                    </p>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </Card>

            {/* L4 Refuter Checklist */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-xs font-semibold">
                  L4 Refuter 独立证伪核对清单
                </CardTitle>
                <Badge
                  tone={
                    selected.refuter_status === 'supported'
                      ? 'verified'
                      : selected.refuter_status === 'refuted'
                        ? 'danger'
                        : 'neutral'
                  }
                  mono
                >
                  refuter: {selected.refuter_status}
                </Badge>
              </CardHeader>
              <CardContent>
                {selected.refuter_checks.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    尚未触发 L4 Refuter 证伪流程（需先完成前置证据收据与隔离复测）。
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {selected.refuter_checks.map((chk, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2.5 rounded-md border border-border bg-muted/30 p-3"
                      >
                        {chk.passed ? (
                          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                        ) : (
                          <XCircle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-xs font-medium text-foreground">
                            {chk.criterion}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {chk.detail}
                          </div>
                          {chk.negative_knowledge_id && (
                            <Badge tone="neutral" mono>
                              knowledge:{chk.negative_knowledge_id}
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </main>

      {/* Right-Sliding Controlled Artifact Preview Drawer */}
      <ArtifactPreviewSheet
        artifact={previewArtifact}
        onClose={() => setPreviewArtifact(null)}
      />

      {/* Manual Adjudication Dialog */}
      <Dialog open={adjudicateOpen} onOpenChange={setAdjudicateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">人工裁决：{selected?.finding_id}</DialogTitle>
            <DialogDescription>
              裁决结果与审计备注将永久写入控制面 EventLog。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleAdjudicateSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">裁决结论</label>
              <Select
                value={verdict}
                onValueChange={(v) => setVerdict(v as FindingAdjudicationVerdict)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="verified">verified（确认实锤）</SelectItem>
                  <SelectItem value="needs_human">needs_human（待人工复核）</SelectItem>
                  <SelectItem value="refuted">refuted（证伪驳回）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">审计备注</label>
              <Textarea
                rows={3}
                value={auditNote}
                onChange={(e) => setAuditNote(e.target.value)}
                placeholder="填写裁决依据或复核说明（可选）…"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAdjudicateOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!isLive || adjudicateMutation.isPending}
              >
                {adjudicateMutation.isPending ? '提交中…' : '提交人工裁决'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Export Report Dialog */}
      <Dialog open={exportModalOpen} onOpenChange={setExportModalOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-base">
              导出取证报告：{selected?.finding_id}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="flex items-center gap-2 pt-1">
                <Badge tone={contractValidation?.valid ? 'verified' : 'danger'} mono>
                  {contractValidation?.valid
                    ? 'Schema Valid · additionalProperties: false'
                    : 'Schema 校验未通过'}
                </Badge>
              </div>
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between gap-2">
            <Tabs
              value={exportTab}
              onValueChange={(v) => setExportTab(v as 'json' | 'markdown')}
            >
              <TabsList className="h-8">
                <TabsTrigger value="json" className="text-xs">
                  Contract JSON
                </TabsTrigger>
                <TabsTrigger value="markdown" className="text-xs">
                  Markdown 报告
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void handleCopyExport()}
              className="gap-1.5"
            >
              {copiedExport ? (
                <Check className="size-3 text-emerald-500" />
              ) : (
                <Copy className="size-3" />
              )}
              {copiedExport ? '已复制' : '复制内容'}
            </Button>
          </div>

          <div className="pane-scroll min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-zinc-950 p-4">
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-zinc-100">
              {exportTab === 'json' && contractExport
                ? JSON.stringify(contractExport, null, 2)
                : markdownExport}
            </pre>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setExportModalOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleDownloadExport}
              className="gap-1.5"
            >
              <Download className="size-3.5" />
              下载 {exportTab === 'json' ? '.evidence.json' : '.report.md'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function HighlightedQuote({ text, quote }: { text: string; quote: string }) {
  if (!quote || !text.includes(quote)) {
    return (
      <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">
        {text}
      </pre>
    );
  }
  const idx = text.indexOf(quote);
  const before = text.slice(0, idx);
  const after = text.slice(idx + quote.length);
  return (
    <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">
      {before}
      <mark className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1 py-0.5 text-foreground">
        {quote}
      </mark>
      {after}
    </pre>
  );
}
