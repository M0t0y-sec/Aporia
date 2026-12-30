import { useState } from 'react';
import { KeyRound, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAddScopeRuleMutation, useDeleteScopeRuleMutation } from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge, StatusDot } from '@/components/ui/Primitives';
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
import { useAporiaStore } from '@/store/useAporiaStore';
import type { Mission, MissionIdentity, ScopeRule } from '@/types/aporia';

export function RoeIdentitiesView({ mission }: { mission: Mission }) {
  const {
    health,
    addMissionScopeRule,
    deleteMissionScopeRule,
    upsertMissionHeader,
    deleteMissionHeader,
    addMissionIdentity,
  } = useAporiaStore();
  const addScopeMutation = useAddScopeRuleMutation();
  const deleteScopeMutation = useDeleteScopeRuleMutation();
  const isLive = health.mode === 'live';
  const isReplay = health.mode === 'replay';

  // Add scope rule form
  const [effect, setEffect] = useState<ScopeRule['effect']>('allow');
  const [kind, setKind] = useState<ScopeRule['kind']>('domain');
  const [pattern, setPattern] = useState('');
  const [note, setNote] = useState('');

  // Add header form
  const [hdrKey, setHdrKey] = useState('');
  const [hdrVal, setHdrVal] = useState('');

  // Add identity form
  const [idRole, setIdRole] = useState<MissionIdentity['role']>('user_b');
  const [idLabel, setIdLabel] = useState('');
  const [idExpires, setIdExpires] = useState(() =>
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  );

  const handleAddScope = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pattern.trim() || isReplay) return;
    const rule = {
      effect,
      kind,
      pattern: pattern.trim(),
      note: note.trim() || '操作员动态添加',
    };

    if (isLive) {
      try {
        await addScopeMutation.mutateAsync({ missionId: mission.mission_id, rule });
        setPattern('');
        setNote('');
        toast.success(`已添加 Scope 规则：${rule.pattern}`);
      } catch (err) {
        toast.error(`新增规则失败：${(err as Error).message}`);
      }
      return;
    }

    addMissionScopeRule(mission.mission_id, rule);
    setPattern('');
    setNote('');
    toast.success(`已在演示模式添加规则：${rule.pattern}`);
  };

  const handleDeleteScope = async (ruleId: string) => {
    if (isReplay) return;
    if (isLive) {
      try {
        await deleteScopeMutation.mutateAsync({ missionId: mission.mission_id, ruleId });
        toast.success(`已移除规则：${ruleId}`);
      } catch (err) {
        toast.error(`删除规则失败：${(err as Error).message}`);
      }
      return;
    }
    deleteMissionScopeRule(mission.mission_id, ruleId);
    toast.success(`已在演示模式移除规则：${ruleId}`);
  };

  const handleAddHeader = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hdrKey.trim() || !hdrVal.trim()) return;
    upsertMissionHeader(mission.mission_id, hdrKey.trim(), hdrVal.trim());
    toast.success(`已更新 Header：${hdrKey.trim()}`);
    setHdrKey('');
    setHdrVal('');
  };

  const handleAddIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    if (!idLabel.trim()) return;
    addMissionIdentity(mission.mission_id, {
      role: idRole,
      label: idLabel.trim(),
      expiresAt: idExpires.trim(),
    });
    toast.success(`已登记凭据标签：${idLabel.trim()}`);
    setIdLabel('');
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1320px] space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              Rules of Engagement &amp; Identity Vault
            </p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-foreground">
              授权边界与多身份凭据池
            </h1>
          </div>
          <Badge tone="verified" mono>
            <ShieldCheck className="size-3.5" />
            Fail-Closed · {mission.roe.mode}
          </Badge>
        </div>

        {health.mode !== 'live' && (
          <Alert variant="warning">
            <AlertDescription className="text-xs">
              {isReplay
                ? 'Replay 只读归档模式 · 授权边界规则与凭据池只读不可修改。'
                : 'Fixture 本地演示模式 · 变更仅作用于本地演示内存，连接 Live 控制面后通过 POST/DELETE /api/v1/missions/{id}/scope-rules 真实生效。'}
            </AlertDescription>
          </Alert>
        )}

        {/* Policy Guardrails Summary */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <PolicyCard label="默认策略" value="Fail-Closed" sub="未命中白名单一律拒绝" />
          <PolicyCard
            label="单目标并发上限"
            value={`${mission.roe.max_concurrency_per_target} req`}
            sub="防止目标服务过载"
          />
          <PolicyCard
            label="429 / 503 退避"
            value={mission.roe.respect_retry_after_429 ? '强制遵守' : '关闭'}
            sub="遵守 Retry-After 并留痕"
          />
          <PolicyCard
            label="预算 / 墙钟上限"
            value={`$${mission.roe.max_budget_usd} / ${mission.roe.deadline_minutes}m`}
            sub={`已用 $${mission.roe.spent_usd.toFixed(2)} · ${mission.roe.elapsed_minutes}m`}
          />
        </section>

        {/* Scope Rules Table + Inline Add Form */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-foreground">
            Scope 规则集（Go 控制面机械执行）
          </h2>
          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[120px]">规则 ID</TableHead>
                  <TableHead className="w-[96px]">动作</TableHead>
                  <TableHead className="w-[116px]">维度</TableHead>
                  <TableHead>匹配模式</TableHead>
                  <TableHead>说明</TableHead>
                  <TableHead className="w-[72px] text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mission.roe.rules.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-xs text-muted-foreground">
                      暂无 Scope 规则，请使用下方表单添加白名单或黑名单规则。
                    </TableCell>
                  </TableRow>
                ) : (
                  mission.roe.rules.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {r.id}
                      </TableCell>
                      <TableCell>
                        <Badge tone={r.effect === 'allow' ? 'verified' : 'danger'} mono>
                          {r.effect.toUpperCase()}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {r.kind}
                      </TableCell>
                      <TableCell className="font-mono text-xs font-medium text-foreground">
                        {r.pattern}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {r.note}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          disabled={isReplay || deleteScopeMutation.isPending}
                          onClick={() => void handleDeleteScope(r.id)}
                          className="size-7 text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                          title={isReplay ? 'Replay 只读归档模式不可删除' : '移除规则'}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>

            <form
              onSubmit={(e) => void handleAddScope(e)}
              className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 p-3"
            >
              <Select
                value={effect}
                disabled={isReplay}
                onValueChange={(v) => setEffect(v as ScopeRule['effect'])}
              >
                <SelectTrigger size="sm" className="w-[108px] shrink-0 font-mono text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="allow" className="font-mono text-xs">
                    ALLOW
                  </SelectItem>
                  <SelectItem value="deny" className="font-mono text-xs">
                    DENY
                  </SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={kind}
                disabled={isReplay}
                onValueChange={(v) => setKind(v as ScopeRule['kind'])}
              >
                <SelectTrigger size="sm" className="w-[132px] shrink-0 font-mono text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="domain" className="font-mono text-xs">domain</SelectItem>
                  <SelectItem value="url_prefix" className="font-mono text-xs">url_prefix</SelectItem>
                  <SelectItem value="cidr" className="font-mono text-xs">cidr</SelectItem>
                  <SelectItem value="port" className="font-mono text-xs">port</SelectItem>
                  <SelectItem value="tool" className="font-mono text-xs">tool</SelectItem>
                </SelectContent>
              </Select>

              <Input
                value={pattern}
                disabled={isReplay}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="匹配模式（如 *.api.lab 或 10.0.0.0/8）"
                className="h-8 min-w-[220px] flex-1 font-mono text-xs"
              />
              <Input
                value={note}
                disabled={isReplay}
                onChange={(e) => setNote(e.target.value)}
                placeholder="备注说明"
                className="h-8 w-44 shrink-0 text-xs"
              />
              <Button
                type="submit"
                size="sm"
                disabled={isReplay || addScopeMutation.isPending}
                className="h-8 shrink-0 gap-1 whitespace-nowrap px-3 text-xs"
              >
                <Plus className="size-3.5" />
                {addScopeMutation.isPending ? '提交中…' : '添加规则'}
              </Button>
            </form>
          </Card>
        </section>

        {/* Header Profile + Identity Vault */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <div>
                <CardTitle className="text-sm font-semibold">出网请求 Header Profile</CardTitle>
                <CardDescription className="mt-0.5 text-xs">
                  自定义请求头 · 如实标识
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                {Object.entries(mission.roe.header_profile).length === 0 ? (
                  <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    暂无自定义请求头
                  </div>
                ) : (
                  Object.entries(mission.roe.header_profile).map(([k, v]) => (
                    <div
                      key={k}
                      className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-xs"
                    >
                      <div className="min-w-0 flex-1 truncate">
                        <span className="text-emerald-600 dark:text-emerald-400">{k}: </span>
                        <span className="text-foreground">{v}</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={isReplay}
                        onClick={() => deleteMissionHeader(mission.mission_id, k)}
                        className="size-6 shrink-0 text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleAddHeader} className="flex flex-wrap items-center gap-2 pt-1">
                <Input
                  value={hdrKey}
                  disabled={isReplay}
                  onChange={(e) => setHdrKey(e.target.value)}
                  placeholder="Header 键名"
                  className="h-8 w-40 shrink-0 font-mono text-xs"
                />
                <Input
                  value={hdrVal}
                  disabled={isReplay}
                  onChange={(e) => setHdrVal(e.target.value)}
                  placeholder="Header 值"
                  className="h-8 min-w-[140px] flex-1 font-mono text-xs"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={isReplay}
                  className="h-8 shrink-0 whitespace-nowrap px-3 text-xs"
                >
                  添加
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <div>
                <CardTitle className="text-sm font-semibold">多身份凭据池</CardTitle>
                <CardDescription className="mt-0.5 text-xs">
                  受控 Artifact 引用，绝不写入明文 Prompt
                </CardDescription>
              </div>
              <KeyRound className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-2">
                {mission.identities.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    暂无登记测试身份凭据
                  </div>
                ) : (
                  mission.identities.map((id) => (
                    <div
                      key={id.id}
                      className="rounded-md border border-border bg-muted/30 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-mono text-xs font-medium text-foreground">
                          <StatusDot
                            tone={
                              id.health === 'healthy'
                                ? 'verified'
                                : id.health === 'expiring'
                                  ? 'warning'
                                  : 'danger'
                            }
                          />
                          {id.role} · {id.label}
                        </span>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          过期: {id.expires_at}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                        auth_artifact: sha256:{id.auth_artifact_id.slice(0, 24)}…
                      </div>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleAddIdentity} className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={idRole}
                    disabled={isReplay}
                    onValueChange={(v) => setIdRole(v as MissionIdentity['role'])}
                  >
                    <SelectTrigger size="sm" className="w-[120px] shrink-0 font-mono text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unauth" className="font-mono text-xs">unauth</SelectItem>
                      <SelectItem value="user_a" className="font-mono text-xs">user_a</SelectItem>
                      <SelectItem value="user_b" className="font-mono text-xs">user_b</SelectItem>
                      <SelectItem value="admin" className="font-mono text-xs">admin</SelectItem>
                      <SelectItem value="service" className="font-mono text-xs">service</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    value={idLabel}
                    disabled={isReplay}
                    onChange={(e) => setIdLabel(e.target.value)}
                    placeholder="测试账号标签（如 tenant_beta_user）"
                    className="h-8 min-w-[160px] flex-1 text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={idExpires}
                    disabled={isReplay}
                    onChange={(e) => setIdExpires(e.target.value)}
                    aria-label="凭据过期时间"
                    placeholder="过期时间 (ISO-8601)"
                    className="h-8 min-w-[210px] flex-1 font-mono text-xs"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={isReplay}
                    className="h-8 shrink-0 whitespace-nowrap px-3 text-xs"
                  >
                    注入凭据
                  </Button>
                </div>
              </form>

              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <ShieldAlert className="size-3.5 shrink-0" />
                <span>凭据由 Go 控制面加密保管并按引用注入，绝不以明文复制进普通 Prompt 或日志。</span>
              </div>
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}

function PolicyCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
        <div className="font-mono text-base font-semibold text-foreground tabular-nums">
          {value}
        </div>
        <div className="text-xs text-muted-foreground">{sub}</div>
      </CardContent>
    </Card>
  );
}
