import { useState, type FormEvent } from 'react';
import { ChevronDown, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { useCreateMissionMutation, useProvidersQuery } from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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
import { Input } from '@/components/ui/input';
import { SandboxOfflineBanner } from '@/components/ui/Primitives';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { MissionKind } from '@/types/aporia';

const MISSION_KINDS: { value: MissionKind; label: string; hint: string }[] = [
  { value: 'web_blackbox', label: 'Web Blackbox', hint: '黑盒接口/Web 探测' },
  { value: 'whitebox_audit', label: 'Whitebox Audit', hint: '源码污点与逻辑审计' },
  { value: 'binary_analysis', label: 'Binary Analysis', hint: '二进制逆向与崩溃' },
];

export function NewMissionWizard() {
  const {
    newMissionWizardOpen,
    setNewMissionWizardOpen,
    enterMission,
    health,
    settings,
    setGlobalRoute,
  } = useAporiaStore();
  const { providers: llmProfiles } = useProvidersQuery();
  const createMissionMutation = useCreateMissionMutation();
  const isLive = health.mode === 'live';

  const defaultProfile = llmProfiles.find((p) => p.is_default) ?? llmProfiles[0];
  const [target, setTarget] = useState('*.staging.authcore.lab');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<MissionKind>('web_blackbox');
  const [goal, setGoal] = useState(
    '验证授权演练环境下的会话刷新与租户权限边界，高危结论须过 L1–L4 验证门。',
  );
  const [modelProfileId, setModelProfileId] = useState(defaultProfile?.id ?? '');
  const [budgetUsd, setBudgetUsd] = useState(20);
  const [deadlineMinutes, setDeadlineMinutes] = useState(90);
  const [maxConcurrency, setMaxConcurrency] = useState(settings.default_max_concurrency);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedProfileId = modelProfileId || defaultProfile?.id || '';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanTarget = target.trim();
    if (!cleanTarget || !isLive) return;
    const derivedName =
      name.trim() || cleanTarget.replace(/^https?:\/\//, '').split('/')[0] || 'New-Mission';
    setSubmitError(null);
    try {
      const created = await createMissionMutation.mutateAsync({
        name: derivedName,
        kind,
        goal: goal.trim() || `对授权目标 ${cleanTarget} 开展安全研究与证据核验。`,
        target: cleanTarget,
        budget_usd: budgetUsd,
        deadline_minutes: deadlineMinutes,
        max_concurrency: maxConcurrency,
        model_profile_id: selectedProfileId || undefined,
      });
      toast.success(`已创建并启动任务：${created.name}`);
      setNewMissionWizardOpen(false);
      setName('');
      enterMission(created.mission_id, 'sessions');
    } catch (err) {
      const msg = (err as Error).message;
      setSubmitError(msg);
      toast.error(`创建任务失败：${msg}`);
    }
  };

  return (
    <Dialog open={newMissionWizardOpen} onOpenChange={setNewMissionWizardOpen}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>新建授权作战任务</DialogTitle>
          <DialogDescription>
            默认启用 Scope: STRICT (Fail-Closed) 与 429/503 Retry-After 退避策略。
          </DialogDescription>
        </DialogHeader>

        {isLive && health.docker_sandbox === 'offline' && (
          <SandboxOfflineBanner compact />
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              目标地址 / Scope 白名单
            </label>
            <Input
              required
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="https://api.staging.example.com 或 *.target.lab"
              className="font-mono text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">任务类型</label>
            <div className="grid grid-cols-3 gap-2">
              {MISSION_KINDS.map((item) => {
                const active = kind === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setKind(item.value)}
                    className={cn(
                      'rounded-md border px-3 py-2 text-left transition-colors cursor-pointer',
                      active
                        ? 'border-foreground bg-accent text-foreground'
                        : 'border-border bg-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                    )}
                  >
                    <div className="text-xs font-medium">{item.label}</div>
                    <div className="mt-0.5 text-[10px] opacity-80">{item.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              研究目标描述
            </label>
            <Textarea
              rows={3}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="描述本次授权测试重点与边界要求…"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-foreground">主力模型 Provider</label>
              <button
                type="button"
                onClick={() => {
                  setNewMissionWizardOpen(false);
                  setGlobalRoute('fleet');
                }}
                className="text-[11px] text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
              >
                + 管理模型
              </button>
            </div>
            <Select
              value={selectedProfileId}
              onValueChange={setModelProfileId}
              disabled={llmProfiles.length === 0}
            >
              <SelectTrigger>
                <SelectValue placeholder={llmProfiles.length === 0 ? '使用后端默认模型' : '选择模型 Provider'} />
              </SelectTrigger>
              <SelectContent>
                {llmProfiles.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <span className="font-medium">{p.name}</span>
                    <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                      {p.model} · {Math.round(p.context_window / 1000)}K
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between rounded-md border border-border bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <SlidersHorizontal className="size-3.5" />
                  高级配置（名称 / 预算 / 并发 / 时长）
                </span>
                <ChevronDown
                  className={cn('size-4 transition-transform', advancedOpen && 'rotate-180')}
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/20 p-3.5">
              <div className="col-span-2 space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">
                  任务名称（留空则从目标自动提取）
                </label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：AuthCore-Staging-Audit"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">预算上限 (USD)</label>
                <Input
                  type="number"
                  min={1}
                  max={500}
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">单目标并发上限</label>
                <Input
                  type="number"
                  min={1}
                  max={16}
                  value={maxConcurrency}
                  onChange={(e) => setMaxConcurrency(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="col-span-2 space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">墙钟截止时长 (分钟)</label>
                <Input
                  type="number"
                  min={10}
                  max={720}
                  value={deadlineMinutes}
                  onChange={(e) => setDeadlineMinutes(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
              </div>
            </CollapsibleContent>
          </Collapsible>

          {!isLive && (
            <Alert variant="warning">
              <ShieldCheck className="size-4" />
              <AlertDescription>
                当前为 {health.mode === 'replay' ? 'Replay 只读归档' : 'Fixture 本地演示'} 模式，不会伪造任务创建。启动真实任务请连接 Live 控制面。
              </AlertDescription>
            </Alert>
          )}

          {submitError && (
            <Alert variant="destructive">
              <AlertDescription className="font-mono">创建失败：{submitError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setNewMissionWizardOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={!isLive || createMissionMutation.isPending}
            >
              {createMissionMutation.isPending
                ? '正在创建…'
                : isLive
                  ? '创建并进入作战室'
                  : '仅 Live 模式可创建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
