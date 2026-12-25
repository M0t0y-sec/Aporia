import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Lock, Search, Upload } from 'lucide-react';
import { validateEvidenceContract } from '../api/contractValidator';
import { useAporiaStore } from '../store/useAporiaStore';
import type { ContractEvidenceFinding } from '../types/aporia';
import { Badge, SeverityBadge, VerificationBadge } from '../components/ui/Primitives';

export function GlobalFindingsView() {
  const { missions, enterMission, importContractFinding } = useAporiaStore();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [minLevel, setMinLevel] = useState<'all' | 'verified' | 'l0'>('all');
  const [importStatus, setImportStatus] = useState<{
    tone: 'verified' | 'danger';
    text: string;
  } | null>(null);

  const handleImportEvidence = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const report = validateEvidenceContract(parsed);
      if (!report.valid) {
        const reason = report.checks.find((c) => !c.passed)?.detail ?? 'schema invalid';
        setImportStatus({
          tone: 'danger',
          text: `导入被门禁拒绝（${file.name}）：${reason}`,
        });
        return;
      }
      const id = importContractFinding(parsed as ContractEvidenceFinding, file.name);
      setImportStatus({
        tone: 'verified',
        text: `已通过 evidence.schema.json 校验并导入 ${file.name}${id ? ` 至当前作战室` : ''}。`,
      });
    } catch (err) {
      setImportStatus({
        tone: 'danger',
        text: `JSON 解析失败（${file.name}）：${(err as Error).message}`,
      });
    }
  };

  const allFindings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return missions
      .flatMap((m) => m.findings.map((f) => ({ ...f, missionName: m.name })))
      .filter((f) => {
        if (minLevel === 'verified' && f.verification_level < 3) return false;
        if (minLevel === 'l0' && f.verification_level !== 0) return false;
        if (!q) return true;
        return (
          f.title.toLowerCase().includes(q) ||
          f.cwe.toLowerCase().includes(q) ||
          f.missionName.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.verification_level - a.verification_level);
  }, [minLevel, missions, query]);

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1440px] space-y-8 p-6 lg:p-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">Cross-Mission Findings Registry · Zero-FP Gate</div>
            <h1 className="title-page mt-1.5">全局漏洞证据总库</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportEvidence(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              <Upload size={13} />
              导入 evidence.json
            </button>

            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索漏洞标题、CWE 或所属任务..."
                className="h-9 w-64 pl-8 pr-3 text-[13px] ui-radius"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
              />
            </div>

            <div
              className="flex items-center rounded-full p-1"
              style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
            >
              {(
                [
                  ['all', '全部'],
                  ['verified', '仅 L3/L4 实锤'],
                  ['l0', 'L0 待核验'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setMinLevel(val)}
                  className="rounded-full px-3 py-1 text-[12px] font-medium"
                  style={{
                    backgroundColor: minLevel === val ? 'var(--cta-bg)' : 'transparent',
                    color: minLevel === val ? 'var(--cta-fg)' : 'var(--text-muted)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {importStatus && (
          <div
            className="flex items-center justify-between gap-3 ui-card-radius px-4 py-3 text-[12px]"
            style={{
              backgroundColor:
                importStatus.tone === 'verified' ? 'var(--accent-soft)' : 'var(--sem-danger-soft)',
              color:
                importStatus.tone === 'verified' ? 'var(--accent-primary)' : 'var(--sem-danger)',
            }}
          >
            <span>{importStatus.text}</span>
            <button
              type="button"
              onClick={() => setImportStatus(null)}
              className="text-[11px] font-medium hover:underline"
            >
              关闭
            </button>
          </div>
        )}

        <div className="overflow-hidden surface-panel">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr
                className="border-b label-meta"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
              >
                <th className="px-4 py-3">编号 / 级别</th>
                <th className="px-4 py-3">漏洞标题与归属任务</th>
                <th className="px-4 py-3">验证门禁</th>
                <th className="px-4 py-3">复测状态</th>
                <th className="px-4 py-3 text-right">核验</th>
              </tr>
            </thead>
            <tbody>
              {allFindings.map((f) => (
                <tr
                  key={`${f.mission_id}-${f.finding_id}`}
                  className="border-b last:border-b-0 interactive-surface hover:bg-[var(--bg-elevated)]"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-num text-[12px] font-semibold">{f.finding_id}</span>
                      <SeverityBadge severity={f.severity} />
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="text-[13px] font-medium">{f.title}</div>
                    <div className="mt-1 flex items-center gap-2 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span>{f.missionName}</span>
                      <span>·</span>
                      <span>{f.cwe}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2">
                      <VerificationBadge level={f.verification_level} />
                      {f.provenance === 'model' && (
                        <span title="model-only 物理禁用导出" style={{ color: 'var(--text-muted)' }}>
                          <Lock size={13} />
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <Badge
                      tone={
                        f.retest_status === 'passed'
                          ? 'verified'
                          : f.retest_status === 'needs_human'
                            ? 'warning'
                            : 'neutral'
                      }
                      mono
                    >
                      {f.retest_status}
                    </Badge>
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => enterMission(f.mission_id, 'findings')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-medium ui-radius"
                      style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hover)' }}
                    >
                      进入裁决台 <ArrowUpRight size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
