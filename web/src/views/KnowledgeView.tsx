import { useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge as ShadBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/Primitives';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { KnowledgeEntry, KnowledgeTier } from '@/types/aporia';

const TIERS: { id: KnowledgeTier; label: string; shortLabel: string; desc: string }[] = [
  {
    id: 'expert',
    label: 'Expert（决策判据）',
    shortLabel: 'Expert 决策判据',
    desc: '高权威 · 可证伪 criteria，可参与 L4 Refuter 裁决',
  },
  {
    id: 'intel',
    label: 'Intel（外部线索）',
    shortLabel: 'Intel 外部线索',
    desc: '中权威 · 仅启发探索方向，禁止直接作为结论依据',
  },
  {
    id: 'memory',
    label: 'Memory（历史参考）',
    shortLabel: 'Memory 历史参考',
    desc: '低权威 · 过往运行特征与限流记录，不进入裁决层',
  },
];

export function KnowledgeView() {
  const { knowledge, enterMission, addKnowledgeEntry, deleteKnowledgeEntry } =
    useAporiaStore();
  const [tier, setTier] = useState<KnowledgeTier>('expert');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<KnowledgeEntry | null>(null);

  // New entry draft
  const [draftTier, setDraftTier] = useState<KnowledgeTier>('expert');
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

  const openCreate = () => {
    setDraftTier(tier);
    setCreateOpen(true);
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !summary.trim()) return;
    addKnowledgeEntry({
      tier: draftTier,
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
    setTier(draftTier);
    setTitle('');
    setSummary('');
    setCriteriaRaw('');
    setNegCriteriaRaw('');
    setCreateOpen(false);
    toast.success(`已新增 ${draftTier.toUpperCase()} 知识条目`);
  };

  const handleDelete = (entry: KnowledgeEntry) => {
    deleteKnowledgeEntry(entry.entry_id);
    if (selectedEntry?.entry_id === entry.entry_id) setSelectedEntry(null);
    toast.success(`已删除知识条目：${entry.entry_id}`);
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1360px] space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              三权威级物理隔离知识库
            </h1>
            <p className="text-xs text-muted-foreground">
              Expert / Intel / Memory 物理隔离，按焦点邻域确定性打分注入，避免污染裁决层。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="检索 domain、标签或标题…"
                className="h-8 w-64 pl-8 text-xs"
              />
            </div>

            <Button type="button" size="sm" onClick={openCreate} className="gap-1.5">
              <Plus className="size-3.5" />
              新增知识条目
            </Button>
          </div>
        </div>

        {/* 3-Tier Physical Isolation Tabs */}
        <div className="space-y-3">
          <Tabs value={tier} onValueChange={(v) => setTier(v as KnowledgeTier)}>
            <TabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
              {TIERS.map((t) => {
                const count = knowledge.filter((k) => k.tier === t.id).length;
                return (
                  <TabsTrigger key={t.id} value={t.id} className="gap-2 px-3 py-1.5 text-xs">
                    <span>{t.shortLabel}</span>
                    <ShadBadge variant="secondary" className="h-4 min-w-4 px-1 font-mono text-[10px] tabular-nums">
                      {count}
                    </ShadBadge>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>

          <Alert>
            <ShieldCheck className="size-4 text-emerald-500" />
            <AlertDescription className="text-xs">
              当前隔离域：<strong className="text-foreground">{activeTierMeta.label}</strong> —{' '}
              {activeTierMeta.desc}
            </AlertDescription>
          </Alert>
        </div>

        {/* Entries Grid */}
        {filtered.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <BookOpen className="size-6 text-muted-foreground" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  当前隔离域暂无匹配知识条目
                </p>
                <p className="text-xs text-muted-foreground">
                  可调整搜索词，或为 {activeTierMeta.label} 新增可审计判据。
                </p>
              </div>
              <Button type="button" size="sm" onClick={openCreate} className="gap-1.5">
                <Plus className="size-3.5" />
                新增知识条目
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {filtered.map((entry) => (
              <Card
                key={entry.entry_id}
                onClick={() => setSelectedEntry(entry)}
                className="flex cursor-pointer flex-col justify-between transition-colors hover:border-zinc-400/60 dark:hover:border-zinc-600"
              >
                <CardHeader className="space-y-2 pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        tone={entry.tier === 'expert' ? 'accent' : 'neutral'}
                        mono
                      >
                        {entry.entry_id}
                      </Badge>
                      <Badge tone="neutral" mono>
                        {entry.domain}
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(entry);
                      }}
                      title="删除知识条目"
                      className="size-7 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-500"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                  <CardTitle className="text-sm font-semibold text-foreground">
                    {entry.title}
                  </CardTitle>
                  <CardDescription className="line-clamp-2 text-xs leading-relaxed">
                    {entry.summary}
                  </CardDescription>
                </CardHeader>

                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {entry.applicability.map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-border bg-muted/50 px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center justify-between border-t border-border pt-2.5 font-mono text-[11px] text-muted-foreground">
                    <div className="flex items-center gap-3 tabular-nums">
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="size-3" />
                        {entry.criteria.length} 成立判据
                      </span>
                      <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                        <XCircle className="size-3" />
                        {entry.negative_criteria.length} 排除条件
                      </span>
                    </div>
                    <span>{entry.recent_hits.length} 次命中 · 详情 →</span>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* Entry Detail Sheet */}
      <Sheet
        open={Boolean(selectedEntry)}
        onOpenChange={(open) => {
          if (!open) setSelectedEntry(null);
        }}
      >
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
          {selectedEntry && (
            <>
              <SheetHeader className="shrink-0 space-y-2 border-b border-border px-6 py-4 pr-12">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge
                    tone={selectedEntry.tier === 'expert' ? 'accent' : 'neutral'}
                    mono
                  >
                    {selectedEntry.entry_id}
                  </Badge>
                  <Badge tone="neutral" mono>
                    {selectedEntry.domain}
                  </Badge>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {selectedEntry.version_hash}
                  </span>
                </div>
                <SheetTitle className="text-base">{selectedEntry.title}</SheetTitle>
                <SheetDescription className="text-xs leading-relaxed">
                  {selectedEntry.summary}
                </SheetDescription>
              </SheetHeader>

              <div className="pane-scroll min-h-0 flex-1 space-y-5 p-6">
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    Applicability 触发标签
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedEntry.applicability.map((tag) => (
                      <Badge key={tag} tone="neutral" mono>
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-4">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    成立判据 (Criteria)
                  </div>
                  {selectedEntry.criteria.length === 0 ? (
                    <p className="text-xs text-muted-foreground">未填写</p>
                  ) : (
                    selectedEntry.criteria.map((c, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-xs">
                        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                        <span className="text-foreground">{c}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-4">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    排除条件 / 负面知识 (Negative Criteria)
                  </div>
                  {selectedEntry.negative_criteria.length === 0 ? (
                    <p className="text-xs text-muted-foreground">未填写</p>
                  ) : (
                    selectedEntry.negative_criteria.map((nc, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-xs">
                        <XCircle className="mt-0.5 size-3.5 shrink-0 text-rose-500" />
                        <span className="text-muted-foreground">{nc}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    最近确定性命中注入记录 ({selectedEntry.recent_hits.length})
                  </div>
                  {selectedEntry.recent_hits.length === 0 ? (
                    <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                      暂无注入命中记录
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {selectedEntry.recent_hits.map((hit, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedEntry(null);
                                enterMission(hit.mission_id, 'sessions');
                              }}
                              className="font-medium text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
                            >
                              {hit.mission_name}
                            </button>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              E{hit.epoch} · #{hit.seq}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              focus: {hit.matched_focus}
                            </span>
                          </div>
                          <Badge tone="verified" mono>
                            score {hit.score.toFixed(2)}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* Create Knowledge Entry Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-base">新增自定义知识条目</DialogTitle>
            <DialogDescription>
              条目将严格写入所选权威隔离层，并生成本地版本哈希记录。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreate} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">权威隔离层</label>
                <Select
                  value={draftTier}
                  onValueChange={(v) => setDraftTier(v as KnowledgeTier)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="expert">Expert（决策判据）</SelectItem>
                    <SelectItem value="intel">Intel（外部线索）</SelectItem>
                    <SelectItem value="memory">Memory（历史参考）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">Domain 路由域</label>
                <Input
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">条目标题 *</label>
              <Input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：GraphQL 批处理接口别名绕过限流判据"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">摘要说明 *</label>
              <Textarea
                required
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                Applicability 触发关键词（逗号分隔）
              </label>
              <Input
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                className="font-mono text-xs"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  成立判据（每行一条）
                </label>
                <Textarea
                  rows={3}
                  value={criteriaRaw}
                  onChange={(e) => setCriteriaRaw(e.target.value)}
                  placeholder="单次 HTTP 请求内执行多次变更并返回独立结果…"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  排除条件（每行一条）
                </label>
                <Textarea
                  rows={3}
                  value={negCriteriaRaw}
                  onChange={(e) => setNegCriteriaRaw(e.target.value)}
                  placeholder="服务端已配置查询深度与别名上限…"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" size="sm">
                保存条目
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
