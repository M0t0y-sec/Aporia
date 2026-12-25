import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Lock,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  generateFindingMarkdownReport,
  toContractEvidenceFinding,
  validateEvidenceContract,
} from '../api/contractValidator';
import { useAporiaStore } from '../store/useAporiaStore';
import type { EvidenceFinding, Mission } from '../types/aporia';
import { Badge, SeverityBadge, VerificationBadge } from '../components/ui/Primitives';

const SEVERITY_ORDER: Record<EvidenceFinding['severity'], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const GATE_STEPS = [
  { level: 1, key: 'L1', title: 'Provenance', desc: '工具溯源门（排除纯模型编造）' },
  { level: 2, key: 'L2', title: 'Receipt', desc: '原始流量/源码 SHA-256 收据' },
  { level: 3, key: 'L3', title: 'Retest', desc: '隔离 PoC-Oracle 复测' },
  { level: 4, key: 'L4', title: 'Refuter', desc: '独立 Criteria 证伪核验' },
] as const;

export function FindingsView({ mission }: { mission: Mission }) {
  const { markFindingHumanVerified } = useAporiaStore();

  const sortedFindings = useMemo(() => {
    return [...mission.findings].sort((a, b) => {
      if (b.verification_level !== a.verification_level) {
        return b.verification_level - a.verification_level;
      }
      return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    });
  }, [mission.findings]);

  const [selectedId, setSelectedId] = useState<string>(sortedFindings[0]?.finding_id ?? '');
  const [focusedGate, setFocusedGate] = useState<number>(2);
  const [copied, setCopied] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportTab, setExportTab] = useState<'json' | 'markdown'>('json');
  const [copiedExport, setCopiedExport] = useState(false);

  const selected =
    sortedFindings.find((f) => f.finding_id === selectedId) ?? sortedFindings[0] ?? null;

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

  const handleCopyCommand = (cmd: string) => {
    navigator.clipboard?.writeText(cmd);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleDownloadExport = () => {
    if (!selected || !contractExport || selected.provenance === 'model' || selected.verification_level === 0) return;
    const content =
      exportTab === 'json' ? JSON.stringify(contractExport, null, 2) : markdownExport;
    const mime = exportTab === 'json' ? 'application/json' : 'text/markdown;charset=utf-8';
    const ext = exportTab === 'json' ? 'evidence.json' : 'report.md';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${mission.name}-${selected.finding_id}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyExport = () => {
    if (!contractExport) return;
    const content =
      exportTab === 'json' ? JSON.stringify(contractExport, null, 2) : markdownExport;
    navigator.clipboard?.writeText(content);
    setCopiedExport(true);
    window.setTimeout(() => setCopiedExport(false), 1600);
  };

  if (!selected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-[13px]" style={{ color: 'var(--text-muted)' }}>
        当前任务尚未产生任何 Finding 提案。
      </div>
    );
  }

  const isModelOnly = selected.provenance === 'model' || selected.verification_level === 0;

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left Master List */}
      <aside
        className="pane-scroll flex h-full w-[332px] shrink-0 flex-col border-r p-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="mb-3 flex items-center justify-between px-2">
          <span className="label-meta">证据裁决队列 ({sortedFindings.length})</span>
          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
            L4 → L0
          </span>
        </div>

        <div className="space-y-2">
          {sortedFindings.map((f) => {
            const active = f.finding_id === selected.finding_id;
            return (
              <button
                key={f.finding_id}
                type="button"
                onClick={() => {
                  setSelectedId(f.finding_id);
                  setFocusedGate(Math.max(1, f.verification_level));
                }}
                className="w-full p-3.5 text-left ui-radius interactive-surface"
                style={{
                  backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                  border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <SeverityBadge severity={f.severity} />
                    <VerificationBadge level={f.verification_level} />
                  </div>
                  <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {f.finding_id}
                  </span>
                </div>
                <div
                  className="mt-2.5 line-clamp-2 text-[13px] font-medium leading-[1.45]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {f.title}
                </div>
                <div className="mt-2 flex items-center justify-between font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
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
          })}
        </div>
      </aside>

      {/* Right Detail Adjudication Sheet */}
      <main className="pane-scroll flex-1">
        <div className="mx-auto max-w-[1040px] space-y-8 p-6 lg:p-8">
          {/* L0 Model-Only Lock Banner */}
          {isModelOnly && (
            <div
              className="flex items-center justify-between gap-4 p-4 ui-radius"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-strong)',
              }}
            >
              <div className="flex items-center gap-3">
                <Lock size={16} style={{ color: 'var(--text-muted)' }} />
                <div>
                  <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    L0 零误报门禁锁定 · provenance == model
                  </div>
                  <div className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    该条目仅来自模型推理假设，尚未绑定任何受控工具 SHA-256 收据，物理禁用报告导出与 Verified 晋升。
                  </div>
                </div>
              </div>
              <Badge tone="neutral" mono>
                EXPORT LOCKED
              </Badge>
            </div>
          )}

          {/* Header & Export CTA */}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono-num text-[12px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  {selected.finding_id}
                </span>
                <SeverityBadge severity={selected.severity} />
                <VerificationBadge level={selected.verification_level} />
                <Badge tone="neutral" mono>{selected.cwe}</Badge>
              </div>
              <h1 className="title-page mt-2.5">{selected.title}</h1>
              <p className="mt-2 text-[13px] leading-[1.5]" style={{ color: 'var(--text-secondary)' }}>
                {selected.summary}
              </p>
            </div>

            <button
              type="button"
              disabled={isModelOnly}
              onClick={() => setExportModalOpen(true)}
              title={
                isModelOnly
                  ? 'provenance == model (L0) 物理禁止导出报告'
                  : '预览并导出 evidence.schema.json 或 Markdown 取证报告'
              }
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                backgroundColor: isModelOnly ? 'var(--bg-subtle)' : 'var(--cta-bg)',
                color: isModelOnly ? 'var(--text-muted)' : 'var(--cta-fg)',
              }}
            >
              {isModelOnly ? <Lock size={13} /> : <Download size={13} />}
              导出取证报告
            </button>
          </div>

          {/* Section 1: 4-Stage Verification Gate Stepper (L1 - L4) */}
          <section className="space-y-3">
            <div className="label-meta">1 · 四级验证门进度 (L1–L4)</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {GATE_STEPS.map((g) => {
                const passed = selected.verification_level >= g.level;
                const active = focusedGate === g.level;
                return (
                  <button
                    key={g.key}
                    type="button"
                    onClick={() => setFocusedGate(g.level)}
                    className="p-4 text-left ui-radius interactive-surface"
                    style={{
                      backgroundColor: passed ? 'var(--bg-surface)' : 'var(--bg-canvas)',
                      border: `1px solid ${
                        passed
                          ? active
                            ? 'var(--accent-primary)'
                            : 'var(--sem-verified)'
                          : active
                            ? 'var(--border-strong)'
                            : 'var(--border-hairline)'
                      }`,
                      opacity: passed ? 1 : 0.72,
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-mono-num text-[12px] font-semibold"
                        style={{ color: passed ? 'var(--sem-verified)' : 'var(--text-muted)' }}
                      >
                        {g.key} · {g.title}
                      </span>
                      {passed ? (
                        <CheckCircle2 size={15} style={{ color: 'var(--sem-verified)' }} />
                      ) : (
                        <span className="h-3.5 w-3.5 rounded-full border" style={{ borderColor: 'var(--border-strong)' }} />
                      )}
                    </div>
                    <div className="mt-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {g.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Section 2: Forensic Receipt Viewer */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="label-meta">2 · 取证收据核对器 (Forensic Receipt Viewer)</div>
              {selected.receipts[0] && (
                <Badge tone="verified" mono>
                  <ShieldCheck size={12} />
                  SHA-256 Verified · {selected.receipts[0].artifact_ref.redaction_state ?? 'raw'}
                </Badge>
              )}
            </div>

            {selected.receipts.length === 0 ? (
              <div className="surface-panel p-6 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                暂无工具取证收据（ArtifactRef 为空）。
              </div>
            ) : (
              selected.receipts.map((rcpt) => (
                <div key={rcpt.receipt_id} className="overflow-hidden surface-panel">
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <span className="text-[12px] font-semibold">{rcpt.title}</span>
                    <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      sha256:{rcpt.artifact_ref.artifact_hash.slice(0, 16)}… · {rcpt.artifact_ref.byte_size} B
                    </span>
                  </div>

                  {/* Polymorphic Viewers */}
                  {rcpt.kind === 'http_pair' && (
                    <div className="grid grid-cols-1 divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0" style={{ borderColor: 'var(--border-hairline)' }}>
                      <div className="p-4">
                        <div className="mb-2 label-meta">HTTP Request</div>
                        <pre className="overflow-x-auto whitespace-pre-wrap font-mono-num text-[12px] leading-[1.55]" style={{ color: 'var(--text-secondary)' }}>
                          {rcpt.request_raw}
                        </pre>
                      </div>
                      <div className="p-4">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="label-meta">HTTP Response (quote_offset 高亮)</span>
                          <span className="font-mono-num text-[10px]" style={{ color: 'var(--accent-primary)' }}>
                            offset {rcpt.quote_offset.start}..{rcpt.quote_offset.end}
                          </span>
                        </div>
                        <HighlightedQuote text={rcpt.response_raw ?? ''} quote={rcpt.quote_offset.quote} />
                      </div>
                    </div>
                  )}

                  {rcpt.kind === 'code_flow' && rcpt.source_lines && (
                    <div className="p-4">
                      <div className="mb-2 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {rcpt.source_file}
                      </div>
                      <div className="overflow-x-auto font-mono-num text-[12px]">
                        {rcpt.source_lines.map((row) => (
                          <div
                            key={row.line}
                            className="flex gap-4 px-2 py-0.5 ui-radius"
                            style={{
                              backgroundColor: row.tainted ? 'var(--sem-danger-soft)' : 'transparent',
                            }}
                          >
                            <span className="w-8 select-none text-right" style={{ color: 'var(--text-muted)' }}>
                              {row.line}
                            </span>
                            <span style={{ color: row.tainted ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                              {row.text}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(rcpt.kind === 'crash_dump' || rcpt.kind === 'cli_trace') && (
                    <div className="space-y-3 p-4 font-mono-num text-[12px]">
                      <div className="p-2.5 surface-elevated" style={{ color: 'var(--text-primary)' }}>
                        $ {rcpt.cli_command}
                      </div>
                      <HighlightedQuote text={rcpt.cli_output ?? ''} quote={rcpt.quote_offset.quote} />
                    </div>
                  )}

                  {rcpt.kind === 'synthetic_fixture' && (
                    <div className="space-y-2.5 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px]">
                        <Badge tone="neutral" mono>synthetic_fixture</Badge>
                        <span style={{ color: 'var(--text-muted)' }}>
                          offset {rcpt.quote_offset.start}..{rcpt.quote_offset.end}
                        </span>
                      </div>
                      <pre
                        className="overflow-x-auto whitespace-pre-wrap p-3 font-mono-num text-[12px] surface-elevated"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {rcpt.artifact_ref.preview || rcpt.quote_offset.quote}
                      </pre>
                    </div>
                  )}
                </div>
              ))
            )}
          </section>

          {/* Section 3: PoC & Isolated Retest Panel */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="label-meta">3 · PoC 与隔离复测面板 (ReproductionSpec)</div>
              <div className="flex items-center gap-2">
                <Badge tone="neutral" mono>mode: {selected.reproduction_spec.mode}</Badge>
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
            </div>

            <div className="surface-panel p-5 space-y-4">
              {selected.retest_status === 'needs_human' && (
                <div
                  className="flex flex-wrap items-center justify-between gap-4 p-4 ui-radius"
                  style={{ backgroundColor: 'var(--sem-warning-soft)', border: '1px solid transparent' }}
                >
                  <div className="flex items-start gap-3">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0" style={{ color: 'var(--sem-warning)' }} />
                    <div>
                      <div className="text-[13px] font-semibold" style={{ color: 'var(--sem-warning)' }}>
                        NEEDS_HUMAN · 非幂等 PoC 无清理脚本（拒绝误判为假洞）
                      </div>
                      <div className="mt-1 text-[12px]" style={{ color: 'var(--text-primary)' }}>
                        ReproductionSpec 为 stateful_mutating 且 cleanup 为空，系统按策略挂起自动重跑，请人工核验下游状态后裁决。
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => markFindingHumanVerified(mission.mission_id, selected.finding_id, 'passed')}
                      className="px-3 py-1.5 text-[12px] font-semibold text-white ui-radius"
                      style={{ backgroundColor: 'var(--sem-verified)' }}
                    >
                      人工核验通过 (L3)
                    </button>
                    <button
                      type="button"
                      onClick={() => markFindingHumanVerified(mission.mission_id, selected.finding_id, 'refuted')}
                      className="px-3 py-1.5 text-[12px] font-medium ui-radius"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--sem-danger)' }}
                    >
                      判定为误报
                    </button>
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="label-meta">复现命令</span>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand(selected.reproduction_spec.command)}
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    {copied ? '已复制' : '复制命令'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3.5 font-mono-num text-[12px] surface-elevated">
                  {selected.reproduction_spec.command}
                </pre>
              </div>

              <div className="grid grid-cols-1 gap-4 text-[12px] md:grid-cols-2">
                <div>
                  <div className="label-meta">成功判据 (Success Criteria)</div>
                  <p className="mt-1.5" style={{ color: 'var(--text-primary)' }}>
                    {selected.reproduction_spec.success_criteria}
                  </p>
                </div>
                <div>
                  <div className="label-meta">隔离重跑输出哈希</div>
                  <p className="mt-1.5 break-all font-mono-num" style={{ color: 'var(--text-secondary)' }}>
                    {selected.reproduction_spec.last_rerun_hash
                      ? `sha256:${selected.reproduction_spec.last_rerun_hash}`
                      : '尚未执行隔离重跑'}
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Section 4: Refuter Verification Log */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="label-meta">4 · L4 Refuter 独立证伪核对清单</div>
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
            </div>

            <div className="surface-panel p-5">
              {selected.refuter_checks.length === 0 ? (
                <div className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
                  尚未触发 L4 Refuter 证伪流程（需先完成前置证据收据与隔离复测）。
                </div>
              ) : (
                <div className="space-y-3">
                  {selected.refuter_checks.map((chk, idx) => (
                    <div key={idx} className="flex items-start gap-3 p-3.5 surface-elevated">
                      {chk.passed ? (
                        <CheckCircle2 size={16} className="mt-0.5 shrink-0" style={{ color: 'var(--sem-verified)' }} />
                      ) : (
                        <XCircle size={16} className="mt-0.5 shrink-0" style={{ color: 'var(--sem-warning)' }} />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          {chk.criterion}
                        </div>
                        <div className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                          {chk.detail}
                        </div>
                        {chk.negative_knowledge_id && (
                          <div className="mt-2">
                            <Badge tone="neutral" mono>
                              knowledge:{chk.negative_knowledge_id}
                            </Badge>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>

      {/* Export Report Preview Modal (evidence.schema.json + Markdown) */}
      {exportModalOpen && contractExport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setExportModalOpen(false)}
        >
          <div
            className="animate-overlay-in flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden surface-panel"
            style={{ boxShadow: 'var(--shadow-overlay)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="text-[15px] font-medium">导出取证报告：{selected.finding_id}</div>
                <div className="mt-1 flex items-center gap-2">
                  <Badge tone={contractValidation?.valid ? 'verified' : 'danger'} mono>
                    {contractValidation?.valid
                      ? 'Schema Valid · additionalProperties: false'
                      : 'Schema 校验未通过'}
                  </Badge>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
              >
                <X size={15} />
              </button>
            </div>

            <div
              className="flex items-center justify-between gap-3 border-b px-5 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setExportTab('json')}
                  className="rounded-full px-3 py-1 text-[12px] font-medium"
                  style={{
                    backgroundColor: exportTab === 'json' ? 'var(--cta-bg)' : 'transparent',
                    color: exportTab === 'json' ? 'var(--cta-fg)' : 'var(--text-secondary)',
                  }}
                >
                  Contract JSON (evidence.schema.json)
                </button>
                <button
                  type="button"
                  onClick={() => setExportTab('markdown')}
                  className="rounded-full px-3 py-1 text-[12px] font-medium"
                  style={{
                    backgroundColor: exportTab === 'markdown' ? 'var(--cta-bg)' : 'transparent',
                    color: exportTab === 'markdown' ? 'var(--cta-fg)' : 'var(--text-secondary)',
                  }}
                >
                  Markdown 报告 (.md)
                </button>
              </div>
              <button
                type="button"
                onClick={handleCopyExport}
                className="flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ border: '1px solid var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
              >
                {copiedExport ? <Check size={12} style={{ color: 'var(--accent-primary)' }} /> : <Copy size={12} />}
                {copiedExport ? '已复制' : '复制内容'}
              </button>
            </div>

            <div className="pane-scroll flex-1 p-5">
              <pre
                className="overflow-x-auto whitespace-pre-wrap break-words p-4 font-mono-num text-[12px] leading-[1.6] ui-card-radius"
                style={{ backgroundColor: 'var(--bg-code)', color: '#e5e5e5' }}
              >
                {exportTab === 'json' ? JSON.stringify(contractExport, null, 2) : markdownExport}
              </pre>
            </div>

            <div
              className="flex items-center justify-end gap-2 border-t px-5 py-3.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="rounded-full px-4 py-1.5 text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleDownloadExport}
                className="flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                <Download size={13} />
                下载 {exportTab === 'json' ? '.evidence.json' : '.report.md'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function HighlightedQuote({ text, quote }: { text: string; quote: string }) {
  if (!quote || !text.includes(quote)) {
    return (
      <pre className="overflow-x-auto whitespace-pre-wrap font-mono-num text-[12px] leading-[1.55]" style={{ color: 'var(--text-secondary)' }}>
        {text}
      </pre>
    );
  }
  const idx = text.indexOf(quote);
  const before = text.slice(0, idx);
  const after = text.slice(idx + quote.length);
  return (
    <pre className="overflow-x-auto whitespace-pre-wrap font-mono-num text-[12px] leading-[1.55]" style={{ color: 'var(--text-secondary)' }}>
      {before}
      <mark
        className="px-1 py-0.5 ui-radius"
        style={{
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--text-primary)',
          border: '1px solid var(--accent-border)',
        }}
      >
        {quote}
      </mark>
      {after}
    </pre>
  );
}
