import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Link2,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useApprovalsQuery, useDecideApprovalMutation } from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { Badge, RiskBadge } from '@/components/ui/Primitives';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { ApprovalRequest } from '@/types/aporia';

export function ApprovalsView({ missionId }: { missionId?: string }) {
  const { auditChain, health } = useAporiaStore();
  const { approvals: scoped, isLive, error: loadError } = useApprovalsQuery(missionId);
  const decideMutation = useDecideApprovalMutation();
  const [actionError, setActionError] = useState<string | null>(null);

  const pending = useMemo(() => scoped.filter((a) => a.status === 'pending'), [scoped]);
  const resolved = useMemo(() => scoped.filter((a) => a.status !== 'pending'), [scoped]);

  const auditRows = isLive
    ? resolved.map((item) => ({
        index: null,
        approval_id: item.approval_id,
        action: item.status,
        entry_hash: item.audit_hash,
      }))
    : auditChain.filter((entry) => !missionId || entry.mission_id === missionId);

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [criticalConfirm, setCriticalConfirm] = useState<ApprovalRequest | null>(null);

  const clampedIdx = Math.min(selectedIdx, Math.max(0, pending.length - 1));
  const currentItem = pending[clampedIdx] ?? null;

  const submitDecision = async (
    approvalId: string,
    decision: 'approved' | 'denied',
    note?: string,
  ) => {
    if (!isLive) {
      toast.warning('仅 Live 控制面模式可提交真实审批裁决');
      return;
    }
    setActionError(null);
    try {
      await decideMutation.mutateAsync({ approvalId, decision, note });
      toast.success(
        decision === 'approved'
          ? `已放行审批单：${approvalId}`
          : `已拒绝并标记死路：${approvalId}`,
      );
    } catch (err) {
      const msg = (err as Error).message;
      setActionError(msg);
      toast.error(`审批提交失败：${msg}`);
    }
  };

  const triggerApprove = (item: ApprovalRequest) => {
    if (!isLive || !item.scope_check.passed) return;
    if (item.risk === 'CRITICAL') {
      setCriticalConfirm(item);
    } else {
      void submitDecision(item.approval_id, 'approved');
    }
  };

  // Full keyboard flow: J/K navigate, A approve, D deny (gated to live), Enter expand context
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (criticalConfirm) {
        if (e.key === 'Escape') setCriticalConfirm(null);
        return;
      }
      if (!currentItem) return;

      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(pending.length - 1, i + 1));
      } else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        if (!isLive) {
          toast.warning('仅 Live 控制面模式可提交审批放行');
          return;
        }
        triggerApprove(currentItem);
      } else if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        if (!isLive) {
          toast.warning('仅 Live 控制面模式可提交审批拒绝');
          return;
        }
        void submitDecision(
          currentItem.approval_id,
          'denied',
          'operator_keyboard_deny_dead_end',
        );
      } else if (e.key === 'Enter') {
        e.preventDefault();
        setExpandedId((prev) =>
          prev === currentItem.approval_id ? null : currentItem.approval_id,
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [criticalConfirm, currentItem, isLive, pending.length]);

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1280px] space-y-6 p-6">
        {/* Header & Keyboard Legend */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              {missionId ? 'Mission Approval Gate' : 'Global Fail-Closed Approval Center'}
            </p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-foreground">
              高危动作人工裁决队列
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <KeyCap k="J / K" label="切换" />
            <KeyCap k="A" label="批准" />
            <KeyCap k="D" label="拒绝" />
            <KeyCap k="Enter" label="展开参数" />
          </div>
        </div>

        {!isLive && (
          <Alert variant="warning">
            <AlertDescription className="text-xs">
              当前为 {health.mode === 'replay' ? 'Replay 只读归档模式' : 'Fixture 本地演示模式'}，审批按钮与 A/D 快捷键已禁用；连接 Live 控制面后通过 <code>POST /api/v1/approvals/&#123;id&#125;/decision</code> 提交真实裁决。
            </AlertDescription>
          </Alert>
        )}

        {(actionError || loadError) && (
          <Alert variant="destructive">
            <AlertDescription className="font-mono text-xs">
              {actionError ?? (loadError as Error).message}
            </AlertDescription>
          </Alert>
        )}

        {/* Pending Queue */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">
              待裁决请求 ({pending.length})
            </h2>
            <span className="font-mono text-[11px] text-rose-600 dark:text-rose-400">
              Fail-Closed · 超时自动拒绝
            </span>
          </div>

          {pending.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center">
                <CheckCircle2 className="mx-auto size-6 text-emerald-500" />
                <div className="mt-2.5 text-sm font-medium text-foreground">
                  当前无待审批高危操作
                </div>
                <p className="mt-1 text-xs text-muted-foreground">审批队列为空。</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {pending.map((item, idx) => {
                const selected = idx === clampedIdx;
                const expanded = expandedId === item.approval_id;
                const isHigh = item.risk === 'CRITICAL' || item.risk === 'HIGH';
                const pct =
                  item.timeout_seconds > 0
                    ? Math.max(0, Math.min(100, (item.remaining_seconds / item.timeout_seconds) * 100))
                    : 0;
                const urgent = item.remaining_seconds <= 60;

                return (
                  <Card
                    key={item.approval_id}
                    onClick={() => setSelectedIdx(idx)}
                    className={cn(
                      'overflow-hidden border-l-4 transition-colors',
                      isHigh ? 'border-l-rose-500' : 'border-l-amber-500',
                      selected && 'ring-1 ring-ring',
                    )}
                  >
                    <CardContent className="space-y-3 p-4">
                      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
                        <div className="min-w-0 flex-1 space-y-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <RiskBadge risk={item.risk} />
                            <Badge tone="neutral" mono>
                              {item.mission_name}
                            </Badge>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {item.worker_id} · tool:{item.tool_name}
                            </span>
                          </div>

                          <div className="text-sm font-medium text-foreground">
                            {item.action_summary}
                          </div>

                          <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-zinc-950 p-3 font-mono text-xs text-zinc-100">
                            {item.proposed_command}
                          </pre>

                          {/* Scope Whitelist Result */}
                          <div className="flex flex-wrap items-center gap-2.5 text-xs">
                            {item.scope_check.passed ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                                <ShieldCheck className="size-3.5" />
                                Scope 白名单核对通过
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 font-semibold text-rose-600 dark:text-rose-400">
                                <XCircle className="size-3.5" />
                                Scope 规则拒绝（禁止放行）
                              </span>
                            )}
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {item.scope_check.matched_rule}
                            </span>
                          </div>
                        </div>

                        {/* Right Action Column */}
                        <div className="flex shrink-0 flex-col gap-2 lg:w-44">
                          <Button
                            type="button"
                            size="sm"
                            disabled={!isLive || !item.scope_check.passed || decideMutation.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerApprove(item);
                            }}
                            className="w-full"
                          >
                            批准放行 (A)
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!isLive || decideMutation.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              void submitDecision(item.approval_id, 'denied', 'marked_dead_end');
                            }}
                            className="w-full border-rose-500/40 text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400 dark:hover:text-rose-400"
                          >
                            拒绝拦截 (D)
                          </Button>
                        </div>
                      </div>

                      {/* Countdown Progress Bar + Collapsible Arguments */}
                      <div className="space-y-2 border-t border-border pt-2.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-muted-foreground">
                            超时自动拒绝 · Fail-Closed
                          </span>
                          <span
                            className={cn(
                              'font-mono font-medium tabular-nums',
                              urgent
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-600 dark:text-amber-400',
                            )}
                          >
                            {item.remaining_seconds}s / {item.timeout_seconds}s
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn(
                              'h-full rounded-full transition-all',
                              urgent ? 'bg-rose-500' : 'bg-amber-500',
                            )}
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        <Collapsible
                          open={expanded}
                          onOpenChange={(open) => setExpandedId(open ? item.approval_id : null)}
                        >
                          <CollapsibleTrigger
                            onClick={(e) => e.stopPropagation()}
                            className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            {expanded ? (
                              <ChevronDown className="size-3.5" />
                            ) : (
                              <ChevronRight className="size-3.5" />
                            )}
                            完整 JSON-RPC 参数
                          </CollapsibleTrigger>
                          <CollapsibleContent className="pt-2">
                            <pre className="overflow-x-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-[11px] text-foreground/90">
                              {JSON.stringify(item.arguments, null, 2)}
                            </pre>
                          </CollapsibleContent>
                        </Collapsible>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </section>

        {/* Resolved Decisions & Immutable Audit Hash Chain */}
        <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="space-y-3 xl:col-span-5">
            <h2 className="text-sm font-semibold text-foreground">
              近期已裁决 ({resolved.length})
            </h2>
            <Card className="overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>审批单</TableHead>
                    <TableHead className="w-[100px] text-right">状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {resolved.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={2} className="py-8 text-center text-xs text-muted-foreground">
                        本会话尚未产生人工裁决记录。
                      </TableCell>
                    </TableRow>
                  ) : (
                    resolved.map((r) => (
                      <TableRow key={r.approval_id}>
                        <TableCell>
                          <div className="font-mono text-xs font-medium text-foreground">
                            {r.approval_id}
                          </div>
                          <div className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                            {r.action_summary}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Badge
                            tone={r.status === 'approved' ? 'verified' : 'danger'}
                            mono
                          >
                            {r.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Card>
          </div>

          <div className="space-y-3 xl:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">
                不可篡改审批审计哈希链
              </h2>
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                <Link2 className="size-3" />
                {isLive ? '控制面审批记录' : 'SHA-256 Chained'}
              </span>
            </div>

            <Card className="overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[56px]">#</TableHead>
                    <TableHead>审批单</TableHead>
                    <TableHead className="w-[110px]">裁决</TableHead>
                    <TableHead>Entry Hash</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {auditRows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="py-8 text-center text-xs text-muted-foreground">
                        {loadError ? '审批记录读取失败' : '暂无审批决策记录'}
                      </TableCell>
                    </TableRow>
                  ) : (
                    auditRows.map((entry) => (
                      <TableRow key={entry.approval_id} className="font-mono text-[11px]">
                        <TableCell className="text-muted-foreground tabular-nums">
                          {entry.index ?? '—'}
                        </TableCell>
                        <TableCell className="text-foreground">{entry.approval_id}</TableCell>
                        <TableCell>
                          <Badge
                            tone={entry.action === 'approved' ? 'verified' : 'danger'}
                            mono
                          >
                            {entry.action}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {entry.entry_hash ? (
                            <span title={entry.entry_hash}>
                              {entry.entry_hash.slice(0, 20)}…
                            </span>
                          ) : (
                            '未记录哈希'
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Card>
          </div>
        </section>
      </div>

      {/* CRITICAL Secondary Confirmation Dialog */}
      <Dialog
        open={Boolean(criticalConfirm)}
        onOpenChange={(open) => {
          if (!open) setCriticalConfirm(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/12 text-rose-500">
                <ShieldAlert className="size-4" />
              </div>
              <div>
                <DialogTitle className="text-base">CRITICAL 级操作二次确认</DialogTitle>
                <DialogDescription className="mt-1">
                  即将放行{' '}
                  <span className="font-mono font-medium text-foreground">
                    {criticalConfirm?.approval_id}
                  </span>
                  ：{criticalConfirm?.action_summary}。本次批准将永久写入审计哈希链。
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setCriticalConfirm(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                if (criticalConfirm) {
                  void submitDecision(
                    criticalConfirm.approval_id,
                    'approved',
                    'critical_confirmed',
                  );
                }
                setCriticalConfirm(null);
              }}
            >
              确认放行并签名落账
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function KeyCap({ k, label }: { k: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
        {k}
      </kbd>
      <span>{label}</span>
    </span>
  );
}
