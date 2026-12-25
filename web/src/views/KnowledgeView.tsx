import { useMemo, useState } from 'react';
import { CheckCircle2, Plus, Search, ShieldCheck, Trash2, X, XCircle } from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type { KnowledgeTier } from '../types/aporia';
import { Badge } from '../components/ui/Primitives';

const TIERS: { id: KnowledgeTier; label: string; desc: string }[] = [
  { id: 'expert', label: 'Expert（决策判据）', desc: '高权威 · 可证伪 criteria，可参与 L4 Refuter 裁决' },
  { id: 'intel', label: 'Intel（外部线索）', desc: '中权威 · 仅启发探索方向，禁止直接作为结论依据' },
  { id: 'memory', label: 'Memory（历史参考）', desc: '低权威 · 过往运行特征与限流记录，不进入裁决层' },
];

export function KnowledgeView() {
  const { knowledge, enterMission, addKnowledgeEntry, deleteKnowledgeEntry } = useAporiaStore();
  const [tier, setTier] = useState<KnowledgeTier>('expert');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  // New entry draft
  const [title, setTitle] = useState('');
  const [domain, setDomain] = useState('web/authz/custom');
  const [summary, setSummary] = useState('');
  const [tagsRaw, setTagsRaw] = useState('rest_api, jwt');
  const [criteriaRaw, setCriteriaRaw] = useState('');
  const [negCriteriaRaw, setNegCriteriaRaw] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return knowledge.filter((k) => {
      if (k.tier !== tier) return false;
      if (!q) return true;
      return (
        k.title.toLowerCase().includes(q) ||
        k.domain.toLowerCase().includes(q) ||
        k.applicability.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [knowledge, query, tier]);

  const activeTierMeta = TIERS.find((t) => t.id === tier)!;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !summary.trim()) return;
    addKnowledgeEntry({
      tier,
      title: title.trim(),
      domain: domain.trim() || 'custom/general',
      summary: summary.trim(),
      applicability: tagsRaw
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
      criteria: criteriaRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      negative_criteria: negCriteriaRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    });
    setTitle('');
    setSummary('');
    setCriteriaRaw('');
    setNegCriteriaRaw('');
    setCreateOpen(false);
  };

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1360px] space-y-8 p-6 lg:p-8">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">Knowledge Base &amp; Deterministic Injection Provenance</div>
            <h1 className="title-page mt-1.5">三权威级物理隔离知识库</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="检索 domain、applicability 或条目名..."
                className="h-9 w-64 pl-9 pr-3 text-[13px] ui-radius"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-hairline)',
                }}
              />
            </div>

            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-medium"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <Plus size={14} /> 新增知识条目
            </button>
          </div>
        </div>

        {/* 3-Tier Authority Tabs */}
        <section className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {TIERS.map((t) => {
              const active = tier === t.id;
              const count = knowledge.filter((k) => k.tier === t.id).length;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTier(t.id)}
                  className="p-4 text-left surface-panel interactive-surface"
                  style={{
                    borderColor: active ? 'var(--accent-primary)' : 'var(--border-hairline)',
                    backgroundColor: active ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-[13px] font-semibold"
                      style={{ color: active ? 'var(--accent-primary)' : 'var(--text-primary)' }}
                    >
                      {t.label}
                    </span>
                    <span className="font-mono-num text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      {count}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    {t.desc}
                  </p>
                </button>
              );
            })}
          </div>

          <div
            className="flex items-center gap-2 px-3 py-2 text-[12px] ui-radius"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
          >
            <ShieldCheck size={14} style={{ color: 'var(--sem-verified)' }} />
            <span>
              当前隔离域：<strong>{activeTierMeta.label}</strong> — 按焦点邻域确定性打分注入，禁止将全量知识塞入 System Prompt。
            </span>
          </div>
        </section>

        {/* Entries List */}
        <section className="space-y-4">
          {filtered.map((entry) => (
            <article key={entry.entry_id} className="surface-panel p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={entry.tier === 'expert' ? 'accent' : 'neutral'} mono>
                      {entry.entry_id}
                    </Badge>
                    <Badge tone="neutral" mono>{entry.domain}</Badge>
                    <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {entry.version_hash}
                    </span>
                  </div>
                  <h2 className="mt-2.5 text-[15px] font-semibold">{entry.title}</h2>
                  <p className="mt-1.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    {entry.summary}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {entry.applicability.map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-1 font-mono-num text-[11px] ui-radius"
                        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteKnowledgeEntry(entry.entry_id)}
                    title="删除该知识条目"
                    className="flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              {/* Criteria vs Negative Criteria */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="p-4 surface-elevated space-y-2">
                  <div className="label-meta">成立判据 (Criteria)</div>
                  {entry.criteria.length === 0 ? (
                    <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>未填写</span>
                  ) : (
                    entry.criteria.map((c, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-[12px]">
                        <CheckCircle2 size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--sem-verified)' }} />
                        <span style={{ color: 'var(--text-primary)' }}>{c}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="p-4 surface-elevated space-y-2">
                  <div className="label-meta">排除条件 / 负面知识 (Negative Criteria)</div>
                  {entry.negative_criteria.length === 0 ? (
                    <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>未填写</span>
                  ) : (
                    entry.negative_criteria.map((nc, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-[12px]">
                        <XCircle size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--sem-danger)' }} />
                        <span style={{ color: 'var(--text-secondary)' }}>{nc}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Transparent Injection Hit History */}
              {entry.recent_hits.length > 0 && (
                <div className="border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
                  <div className="mb-2.5 label-meta">最近确定性命中注入记录 (Auditable Provenance)</div>
                  <div className="space-y-2">
                    {entry.recent_hits.map((hit, idx) => (
                      <div
                        key={idx}
                        className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-[12px] surface-elevated"
                      >
                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={() => enterMission(hit.mission_id, 'sessions')}
                            className="font-medium hover:underline"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            {hit.mission_name}
                          </button>
                          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            E{hit.epoch} · seq #{hit.seq}
                          </span>
                          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            focus: {hit.matched_focus}
                          </span>
                        </div>
                        <Badge tone="verified" mono>
                          score {hit.score.toFixed(2)}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </article>
          ))}
        </section>
      </div>

      {/* Add Custom Knowledge Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="animate-overlay-in w-full max-w-xl surface-panel p-6 space-y-4"
            style={{ boxShadow: 'var(--shadow-overlay)' }}
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="label-meta">Custom Knowledge Entry · {tier.toUpperCase()}</div>
                <h2 className="mt-0.5 text-[16px] font-semibold">新增自定义知识条目</h2>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="flex h-8 w-8 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>权威隔离层</label>
                <select
                  value={tier}
                  onChange={(e) => setTier(e.target.value as KnowledgeTier)}
                  className="h-9 w-full px-2.5 text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                >
                  <option value="expert">Expert（决策判据）</option>
                  <option value="intel">Intel（外部线索）</option>
                  <option value="memory">Memory（历史参考）</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>Domain 路由域</label>
                <input
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>条目标题 *</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：GraphQL 批处理接口别名绕过限流判据"
                className="h-9 w-full px-3 text-[13px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>摘要说明 *</label>
              <textarea
                required
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="w-full p-2.5 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Applicability 触发关键词（逗号分隔）
              </label>
              <input
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  成立判据 Criteria（每行一条）
                </label>
                <textarea
                  rows={3}
                  value={criteriaRaw}
                  onChange={(e) => setCriteriaRaw(e.target.value)}
                  placeholder="单次 HTTP 请求内执行多次变更并返回独立结果..."
                  className="w-full p-2.5 text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  排除条件 Negative Criteria（每行一条）
                </label>
                <textarea
                  rows={3}
                  value={negCriteriaRaw}
                  onChange={(e) => setNegCriteriaRaw(e.target.value)}
                  placeholder="服务端已配置查询深度与别名上限..."
                  className="w-full p-2.5 text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-9 px-4 text-[12px] font-medium ui-radius hover:bg-[var(--bg-elevated)]"
                style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="submit"
                className="h-9 px-5 text-[12px] font-semibold ui-radius"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                保存条目
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
