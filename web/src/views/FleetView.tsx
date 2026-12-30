import { useRef, useState } from 'react';
import {
  Brain,
  Check,
  Cpu,
  Pencil,
  PlugZap,
  Plus,
  Server,
  Star,
  Trash2,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useCreateProviderMutation,
  useDeleteProviderMutation,
  useMissionsQuery,
  usePatchProviderMutation,
  useProvidersQuery,
  useSetDefaultProviderMutation,
  useTestProviderMutation,
} from '@/api/queries';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Badge,
  cacheHitRate,
  formatTokens,
  StatusDot,
} from '@/components/ui/Primitives';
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
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { publicProviderBaseURL } from '@/store/providerPrivacy';
import { useAporiaStore } from '@/store/useAporiaStore';
import type {
  CompactionStrategy,
  LLMProfile,
  LLMProtocol,
  MaxTokensField,
  ReasoningEffort,
  ThinkingMode,
} from '@/types/aporia';

const DEFAULT_SENTINEL = '__default__';
const NONE_SENTINEL = '__none__';

const PROTOCOL_PRESETS: Record<
  LLMProtocol,
  { label: string; baseUrl: string; sampleModel: string }
> = {
  openai: {
    label: 'OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
    sampleModel: 'gpt-4.1',
  },
  anthropic: {
    label: 'Anthropic Messages',
    baseUrl: 'https://api.anthropic.com/v1',
    sampleModel: 'claude-sonnet-4-20250514',
  },
  'openai-responses': {
    label: 'OpenAI Responses API',
    baseUrl: 'https://api.openai.com/v1',
    sampleModel: 'o3-mini',
  },
  gemini: {
    label: 'Google Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    sampleModel: 'gemini-2.5-pro',
  },
  ollama: {
    label: 'Local Ollama / vLLM',
    baseUrl: 'http://127.0.0.1:11434/v1',
    sampleModel: 'qwen3-coder:32b',
  },
};

interface ProfileDraft {
  editingId: string | null;
  name: string;
  protocol: LLMProtocol;
  base_url: string;
  model: string;
  set_default: boolean;
  in_failover_pool: boolean;
  prefix_cache_enabled: boolean;
  context_window: number;
  auto_compact_enabled: boolean;
  auto_compact_threshold_pct: number;
  compaction_strategy: CompactionStrategy;
  keep_recent_turns: number;
  thinking_type: ThinkingMode;
  reasoning_effort: ReasoningEffort;
  max_tokens_field: MaxTokensField;
  max_output_tokens: number;
  timeout_sec: number;
}

const CONTEXT_PRESETS = [
  { label: '32K', value: 32768 },
  { label: '64K', value: 65536 },
  { label: '128K', value: 128000 },
  { label: '200K', value: 200000 },
  { label: '1M', value: 1000000 },
];

function emptyDraft(): ProfileDraft {
  return {
    editingId: null,
    name: '',
    protocol: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: '',
    set_default: false,
    in_failover_pool: true,
    prefix_cache_enabled: true,
    context_window: 128000,
    auto_compact_enabled: true,
    auto_compact_threshold_pct: 75,
    compaction_strategy: 'artifact_spill_and_digest',
    keep_recent_turns: 6,
    thinking_type: '',
    reasoning_effort: '',
    max_tokens_field: '',
    max_output_tokens: 8192,
    timeout_sec: 120,
  };
}

export function FleetView() {
  const {
    roleRoutes,
    settings,
    enterMission,
    setGlobalRoute,
    addLLMProfile,
    updateLLMProfile,
    deleteLLMProfile,
    setDefaultLLMProfile,
    updateRoleRoute,
    updateSettings,
  } = useAporiaStore();
  const { missions } = useMissionsQuery();
  const { providers: llmProfiles, isLive, isFetching: isLoadingProviders } = useProvidersQuery();
  const isLoading = isLoadingProviders && llmProfiles.length === 0;
  const createProviderMutation = useCreateProviderMutation();
  const patchProviderMutation = usePatchProviderMutation();
  const deleteProviderMutation = useDeleteProviderMutation();
  const setDefaultProviderMutation = useSetDefaultProviderMutation();
  const testProviderMutation = useTestProviderMutation();

  // Uncontrolled input ref: raw API key is NEVER kept in React state, Zustand, localStorage, or export bundles.
  const apiKeyInputRef = useRef<HTMLInputElement>(null);

  const isOffline = !isLive;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft());
  const [testedId, setTestedId] = useState<string | null>(null);

  const allWorkers = missions.flatMap((m) =>
    m.workers.map((w) => ({ ...w, missionName: m.name })),
  );

  const clearApiKeyInput = () => {
    if (apiKeyInputRef.current) {
      apiKeyInputRef.current.value = '';
    }
  };

  const openCreate = () => {
    clearApiKeyInput();
    setDraft(emptyDraft());
    setDrawerOpen(true);
  };

  const openEdit = (p: LLMProfile) => {
    clearApiKeyInput();
    setDraft({
      editingId: p.id,
      name: p.name,
      protocol: p.protocol,
      base_url: publicProviderBaseURL(p.base_url),
      model: p.model,
      set_default: p.is_default,
      in_failover_pool: p.in_failover_pool,
      prefix_cache_enabled: p.prefix_cache_enabled,
      context_window: p.context_window,
      auto_compact_enabled: p.auto_compact_enabled,
      auto_compact_threshold_pct: p.auto_compact_threshold_pct,
      compaction_strategy: p.compaction_strategy,
      keep_recent_turns: p.keep_recent_turns,
      thinking_type: p.thinking_type,
      reasoning_effort: p.reasoning_effort,
      max_tokens_field: p.max_tokens_field,
      max_output_tokens: p.max_output_tokens,
      timeout_sec: p.timeout_sec,
    });
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    clearApiKeyInput();
    setDrawerOpen(false);
  };

  const handleProtocolChange = (nextProto: LLMProtocol) => {
    const preset = PROTOCOL_PRESETS[nextProto];
    setDraft((prev) => ({
      ...prev,
      protocol: nextProto,
      base_url: prev.editingId ? prev.base_url : preset.baseUrl,
      model: prev.model || preset.sampleModel,
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const baseURL = publicProviderBaseURL(draft.base_url);
    if (!draft.name.trim() || !draft.model.trim() || !baseURL) return;

    const ephemeralKey =
      isLive && draft.protocol !== 'ollama'
        ? apiKeyInputRef.current?.value.trim() || undefined
        : undefined;
    clearApiKeyInput();

    const commonPayload = {
      name: draft.name.trim(),
      protocol: draft.protocol,
      base_url: baseURL,
      model: draft.model.trim(),
      in_failover_pool: draft.in_failover_pool,
      prefix_cache_enabled: draft.prefix_cache_enabled,
      context_window: draft.context_window,
      auto_compact_enabled: draft.auto_compact_enabled,
      auto_compact_threshold_pct: draft.auto_compact_threshold_pct,
      compaction_strategy: draft.compaction_strategy,
      keep_recent_turns: draft.keep_recent_turns,
      thinking_type: draft.thinking_type,
      reasoning_effort: draft.reasoning_effort,
      max_tokens_field: draft.max_tokens_field,
      max_output_tokens: draft.max_output_tokens,
      timeout_sec: draft.timeout_sec,
    };

    if (draft.editingId) {
      if (isLive) {
        try {
          await patchProviderMutation.mutateAsync({
            id: draft.editingId,
            payload: {
              ...commonPayload,
              ...(ephemeralKey ? { raw_api_key: ephemeralKey } : {}),
            },
          });
          if (draft.set_default) {
            await setDefaultProviderMutation.mutateAsync(draft.editingId);
          }
          toast.success(`已更新 Provider：${commonPayload.name}`);
        } catch (err) {
          toast.error(`更新 Provider 失败：${(err as Error).message}`);
          return;
        }
      } else {
        updateLLMProfile(draft.editingId, commonPayload);
        if (draft.set_default) setDefaultLLMProfile(draft.editingId);
        toast.success(`已在本地演示模式更新：${commonPayload.name}`);
      }
    } else if (isLive) {
      try {
        await createProviderMutation.mutateAsync({
          ...commonPayload,
          set_default: draft.set_default,
          ...(ephemeralKey ? { raw_api_key: ephemeralKey } : {}),
        });
        toast.success(`已创建 Provider：${commonPayload.name}`);
      } catch (err) {
        toast.error(`创建 Provider 失败：${(err as Error).message}`);
        return;
      }
    } else {
      addLLMProfile({
        ...commonPayload,
        set_default: draft.set_default,
      });
      toast.success(`已在本地演示模式添加：${commonPayload.name}`);
    }
    setDrawerOpen(false);
  };

  const handleSetDefault = async (id: string) => {
    if (isLive) {
      try {
        await setDefaultProviderMutation.mutateAsync(id);
        toast.success('已设为全局默认 Provider');
      } catch (err) {
        toast.error(`设为默认失败：${(err as Error).message}`);
      }
      return;
    }
    setDefaultLLMProfile(id);
    toast.success('已在本地演示模式设为默认');
  };

  const handleDelete = async (id: string) => {
    if (isLive) {
      try {
        await deleteProviderMutation.mutateAsync(id);
        toast.success('已删除 Provider 配置');
      } catch (err) {
        toast.error(`删除 Provider 失败：${(err as Error).message}`);
      }
      return;
    }
    deleteLLMProfile(id);
    toast.success('已在本地演示模式删除');
  };

  const handlePing = async (id: string) => {
    if (isOffline) return;
    setTestedId(id);
    try {
      const res = await testProviderMutation.mutateAsync(id);
      if (res.ok) {
        toast.success(
          `连通探测成功：${res.latency_ms !== undefined ? `${res.latency_ms}ms` : 'ok'}`,
        );
      } else {
        toast.error(`连通探测失败：${res.error ?? res.health}`);
      }
    } catch (err) {
      toast.error(`探测异常：${(err as Error).message}`);
    } finally {
      window.setTimeout(() => setTestedId((cur) => (cur === id ? null : cur)), 1600);
    }
  };

  const isSaving = createProviderMutation.isPending || patchProviderMutation.isPending;

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1380px] space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              模型配置与算力调度池
            </h1>
            <p className="text-xs text-muted-foreground">
              {isLive
                ? 'Live 模式 · 同步控制面 /api/v1/providers（密钥仅随请求体直传，绝不写入浏览器）'
                : '本地配置模式 · 连通性探测需连接 Live 控制面'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={settings.llm_pool_failover_enabled ? 'secondary' : 'outline'}
              size="sm"
              onClick={() =>
                updateSettings({
                  llm_pool_failover_enabled: !settings.llm_pool_failover_enabled,
                })
              }
              className="gap-1.5"
            >
              <Zap
                className={cn(
                  'size-3.5',
                  settings.llm_pool_failover_enabled
                    ? 'text-emerald-500'
                    : 'text-muted-foreground',
                )}
              />
              故障转移轮询：{settings.llm_pool_failover_enabled ? '已开启' : '已关闭'}
            </Button>

            <Button type="button" size="sm" onClick={openCreate} className="gap-1.5">
              <Plus className="size-3.5" />
              添加模型配置
            </Button>
          </div>
        </div>

        {/* Section 1: LLM Provider Cards */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Brain className="size-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-foreground">
              已配置模型 Provider ({llmProfiles.length})
            </h2>
          </div>

          {isLoading ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Card key={i}>
                  <CardContent className="space-y-3 p-5">
                    <Skeleton className="h-5 w-40" />
                    <Skeleton className="h-4 w-56" />
                    <Skeleton className="h-12 w-full" />
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {llmProfiles.map((p) => {
                const healthTone =
                  p.health === 'ok'
                    ? 'verified'
                    : p.health === 'degraded'
                      ? 'warning'
                      : p.health === 'tripped'
                        ? 'danger'
                        : 'muted';
                const healthLabel =
                  p.health === 'ok'
                    ? p.last_latency_ms
                      ? `正常 · ${p.last_latency_ms}ms`
                      : '正常'
                    : p.health === 'unverified'
                      ? '待联调核验'
                      : p.health === 'no_key'
                        ? '未配置 Key'
                        : p.health === 'degraded'
                          ? '波动降级'
                          : '已熔断';

                return (
                  <Card
                    key={p.id}
                    className={cn(
                      'flex flex-col justify-between transition-colors',
                      p.is_default && 'border-emerald-500/40',
                    )}
                  >
                    <CardHeader className="space-y-2 pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <CardTitle className="truncate text-sm font-semibold">
                              {p.name}
                            </CardTitle>
                            {p.is_default && (
                              <Badge tone="accent" mono>
                                默认
                              </Badge>
                            )}
                          </div>
                          <CardDescription className="truncate font-mono text-xs text-foreground/85">
                            {p.model}
                          </CardDescription>
                        </div>
                        <Badge
                          tone={healthTone === 'muted' ? 'neutral' : healthTone}
                          mono
                        >
                          <StatusDot tone={healthTone} />
                          {healthLabel}
                        </Badge>
                      </div>
                    </CardHeader>

                    <CardContent className="flex flex-1 flex-col justify-between gap-4">
                      <div className="space-y-3">
                        <div className="space-y-1 font-mono text-[11px] text-muted-foreground">
                          <div className="truncate">
                            URL: {publicProviderBaseURL(p.base_url)}
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span>协议: {p.protocol}</span>
                            <span>
                              凭据:{' '}
                              {p.protocol === 'ollama'
                                ? '本地无需 Key'
                                : p.has_api_key
                                  ? '有配置记录'
                                  : '未记录'}
                            </span>
                          </div>
                          {p.last_error && (
                            <div className="text-amber-600 dark:text-amber-400">
                              Provider 返回错误
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          <Badge tone="neutral" mono>
                            CTX {formatTokens(p.context_window)}
                          </Badge>
                          {p.auto_compact_enabled && (
                            <Badge tone="accent" mono>
                              自动压缩 @{p.auto_compact_threshold_pct}%
                            </Badge>
                          )}
                          {p.in_failover_pool && (
                            <Badge tone="neutral" mono>
                              Failover
                            </Badge>
                          )}
                          {p.prefix_cache_enabled && (
                            <Badge tone="verified" mono>
                              Prefix Cache
                            </Badge>
                          )}
                          {p.thinking_type === 'enabled' && (
                            <Badge tone="neutral" mono>
                              Thinking
                            </Badge>
                          )}
                          {p.reasoning_effort && (
                            <Badge tone="neutral" mono>
                              effort:{p.reasoning_effort}
                            </Badge>
                          )}
                          {p.max_tokens_field && (
                            <Badge tone="neutral" mono>
                              {p.max_tokens_field}
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-border pt-3">
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={isOffline || testProviderMutation.isPending}
                            onClick={() => void handlePing(p.id)}
                            title={
                              isOffline
                                ? '需连接 Go 控制面执行真实连通测试'
                                : '向控制面发起模型连通测试'
                            }
                            className="gap-1"
                          >
                            {!isOffline && testedId === p.id ? (
                              <Check className="size-3 text-emerald-500" />
                            ) : (
                              <PlugZap className="size-3" />
                            )}
                            {isOffline
                              ? '离线不可测'
                              : testedId === p.id
                                ? '已探测'
                                : '测试连通'}
                          </Button>

                          {!p.is_default && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={setDefaultProviderMutation.isPending}
                              onClick={() => void handleSetDefault(p.id)}
                              className="gap-1"
                            >
                              <Star className="size-3" />
                              设为默认
                            </Button>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 text-muted-foreground hover:text-foreground"
                            onClick={() => openEdit(p)}
                            title="编辑模型参数"
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                            disabled={
                              llmProfiles.length <= 1 || deleteProviderMutation.isPending
                            }
                            onClick={() => void handleDelete(p.id)}
                            title="删除配置"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}

              {/* Dashed Add Provider Card */}
              <button
                type="button"
                onClick={openCreate}
                className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-card/40 p-5 text-center transition-colors hover:border-zinc-500 hover:bg-accent/40 cursor-pointer"
              >
                <div className="flex size-9 items-center justify-center rounded-lg bg-muted text-emerald-500">
                  <Plus className="size-4" />
                </div>
                <div className="text-xs font-semibold text-foreground">
                  添加模型配置
                </div>
                <div className="text-[11px] text-muted-foreground">
                  OpenAI · Anthropic · Gemini · 本地 Ollama / vLLM
                </div>
              </button>
            </div>
          )}
        </section>

        {/* Section 2: Role-Based Model Routing Matrix */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              角色异构模型路由绑定
            </h2>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Server className="size-3.5" />
              按角色独立绑定主模型与故障转移备选
            </span>
          </div>

          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[180px]">Agent 角色</TableHead>
                  <TableHead>RPC 通道 &amp; 工具边界</TableHead>
                  <TableHead className="w-[260px]">主模型配置</TableHead>
                  <TableHead className="w-[240px]">故障转移备用</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {roleRoutes.map((row) => (
                  <TableRow key={row.role}>
                    <TableCell>
                      <div className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        {row.role}
                      </div>
                      <div className="mt-0.5 text-xs text-foreground">
                        {row.label}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="font-mono text-[11px] text-foreground/85">
                        {row.rpc_method}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {row.tools_policy}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={row.primary_profile_id}
                        onValueChange={(val) =>
                          updateRoleRoute(row.role, { primary_profile_id: val })
                        }
                      >
                        <SelectTrigger size="sm" className="w-full">
                          <SelectValue placeholder="选择主模型" />
                        </SelectTrigger>
                        <SelectContent>
                          {llmProfiles.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.name} ({p.model})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={row.fallback_profile_id ?? NONE_SENTINEL}
                        onValueChange={(val) =>
                          updateRoleRoute(row.role, {
                            fallback_profile_id: val === NONE_SENTINEL ? null : val,
                          })
                        }
                      >
                        <SelectTrigger size="sm" className="w-full">
                          <SelectValue placeholder="不设备用" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE_SENTINEL}>
                            不设备用（直接报错）
                          </SelectItem>
                          {llmProfiles.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.name} ({p.model})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </section>

        {/* Section 3: Managed Worker Containers */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">
              受管 Docker Worker 算力容器 ({allWorkers.length})
            </h2>
            <span className="text-[11px] text-muted-foreground">
              独立容器 · 租约心跳与限流退避
            </span>
          </div>

          {allWorkers.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-3 py-10 text-center">
                <Cpu className="size-6 text-muted-foreground" />
                <div className="space-y-1">
                  <p className="text-xs font-medium text-foreground">
                    暂无活跃 Worker 容器
                  </p>
                  <p className="text-xs text-muted-foreground">
                    启动作战任务后，控制面将自动挂载受管 Worker 并在本面板上报心跳与 Token。
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setGlobalRoute('missions')}
                >
                  前往作战任务
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {allWorkers.map((w) => {
                const hit = cacheHitRate(
                  w.usage.cached_input_tokens,
                  w.usage.input_tokens,
                );
                const tone =
                  w.status === 'active'
                    ? 'verified'
                    : w.status === 'backoff_429'
                      ? 'warning'
                      : w.status === 'terminated'
                        ? 'danger'
                        : 'muted';
                return (
                  <Card key={w.worker_id}>
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Cpu className="size-3.5 shrink-0 text-emerald-500" />
                            <span className="truncate font-mono text-xs font-semibold text-foreground">
                              {w.worker_id}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => enterMission(w.mission_id, 'sessions')}
                            className="mt-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                          >
                            任务：{w.missionName} →
                          </button>
                        </div>
                        <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                          <StatusDot tone={tone} pulse={w.status === 'active'} />
                          {w.status}
                        </Badge>
                      </div>

                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {w.intent_summary}
                      </p>

                      <div className="grid grid-cols-3 gap-2 border-t border-border pt-3 font-mono text-[11px]">
                        <div>
                          <div className="text-[10px] text-muted-foreground">模型</div>
                          <div className="mt-0.5 truncate text-foreground">
                            {w.model}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground">Cache</div>
                          <div className="mt-0.5 font-medium text-emerald-600 tabular-nums dark:text-emerald-400">
                            {hit}%
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground">Token</div>
                          <div className="mt-0.5 text-foreground tabular-nums">
                            {formatTokens(
                              w.usage.input_tokens + w.usage.output_tokens,
                            )}
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Add / Edit Provider Sheet */}
      <Sheet
        open={drawerOpen}
        onOpenChange={(open) => {
          if (!open) closeDrawer();
        }}
      >
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          <form onSubmit={(e) => void handleSave(e)} className="flex h-full flex-col">
            <SheetHeader className="shrink-0 border-b border-border px-6 py-4 pr-12">
              <SheetTitle className="text-base">
                {draft.editingId ? '编辑模型配置' : '新增自定义模型 Provider'}
              </SheetTitle>
              <SheetDescription>
                支持 OpenAI / Anthropic / Gemini / Ollama 协议与上下文自动压缩策略。
              </SheetDescription>
            </SheetHeader>

            <div className="pane-scroll min-h-0 flex-1 space-y-5 p-6">
              {/* Protocol */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  协议格式 (Protocol)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(PROTOCOL_PRESETS) as LLMProtocol[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleProtocolChange(key)}
                      className={cn(
                        'rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer',
                        draft.protocol === key
                          ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'border-border bg-muted/30 text-muted-foreground hover:bg-accent hover:text-foreground',
                      )}
                    >
                      {PROTOCOL_PRESETS[key].label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  配置显示名称 *
                </label>
                <Input
                  required
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="例如：DeepSeek-R1 主力 / 本地 Qwen3-Coder"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  Base URL *
                </label>
                <Input
                  required
                  value={draft.base_url}
                  onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  Model ID *
                </label>
                <Input
                  required
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  placeholder={PROTOCOL_PRESETS[draft.protocol].sampleModel}
                  className="font-mono text-xs"
                />
              </div>

              {isLive && draft.protocol !== 'ollama' ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">
                    API Key（仅随 Live 请求直传后端，绝不写入浏览器存储）
                  </label>
                  <Input
                    ref={apiKeyInputRef}
                    type="password"
                    autoComplete="off"
                    placeholder={
                      draft.editingId
                        ? '留空表示保持后端现有密钥不变'
                        : '输入密钥直传 Go 控制面保存'
                    }
                    className="font-mono text-xs"
                  />
                </div>
              ) : (
                <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {draft.protocol === 'ollama'
                    ? '本地服务无需 Key。'
                    : 'Provider 密钥请在服务端环境配置（离线模式禁止在浏览器输入或保存密钥）。'}
                </p>
              )}

              {/* Context Window & Auto-Compaction */}
              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">
                    上下文窗口与自动压缩
                  </span>
                  <span className="font-mono text-[11px] text-emerald-600 tabular-nums dark:text-emerald-400">
                    触发点 ≈{' '}
                    {formatTokens(
                      Math.round(
                        (draft.context_window * draft.auto_compact_threshold_pct) /
                          100,
                      ),
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="number"
                    min={4096}
                    max={2000000}
                    step={1024}
                    value={draft.context_window}
                    onChange={(e) =>
                      setDraft({ ...draft, context_window: Number(e.target.value) })
                    }
                    className="w-32 font-mono text-xs tabular-nums"
                  />
                  <div className="flex flex-wrap gap-1">
                    {CONTEXT_PRESETS.map((preset) => (
                      <Button
                        key={preset.label}
                        type="button"
                        variant={
                          draft.context_window === preset.value
                            ? 'secondary'
                            : 'outline'
                        }
                        size="xs"
                        onClick={() =>
                          setDraft({ ...draft, context_window: preset.value })
                        }
                        className="font-mono text-[11px]"
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                </div>

                <SwitchRow
                  label="达到阈值自动压缩上下文（保留固定缓存前缀）"
                  checked={draft.auto_compact_enabled}
                  onChange={(v) => setDraft({ ...draft, auto_compact_enabled: v })}
                />

                {draft.auto_compact_enabled && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] text-muted-foreground">
                        触发水位 ({draft.auto_compact_threshold_pct}%)
                      </label>
                      <input
                        type="range"
                        min={50}
                        max={92}
                        value={draft.auto_compact_threshold_pct}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            auto_compact_threshold_pct: Number(e.target.value),
                          })
                        }
                        className="mt-2 w-full accent-emerald-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-muted-foreground">
                        保留最近完整轮次
                      </label>
                      <Input
                        type="number"
                        min={2}
                        max={24}
                        value={draft.keep_recent_turns}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            keep_recent_turns: Number(e.target.value),
                          })
                        }
                        className="font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div className="col-span-2 space-y-1">
                      <label className="text-[11px] text-muted-foreground">
                        压缩策略 (ADR-3 分层防爆)
                      </label>
                      <Select
                        value={draft.compaction_strategy}
                        onValueChange={(val) =>
                          setDraft({
                            ...draft,
                            compaction_strategy: val as CompactionStrategy,
                          })
                        }
                      >
                        <SelectTrigger size="sm" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="artifact_spill_and_digest">
                            Artifact 落盘 + 冷图 Digest（推荐）
                          </SelectItem>
                          <SelectItem value="rolling_summary">
                            滚动摘要压缩历史轮次
                          </SelectItem>
                          <SelectItem value="hard_truncate">硬截断兜底</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
              </div>

              {/* Advanced Reasoning Params */}
              <div className="space-y-3 border-t border-border pt-4">
                <div className="text-xs font-semibold text-foreground">
                  高级推理与兼容参数
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      Thinking 开关
                    </label>
                    <Select
                      value={draft.thinking_type || DEFAULT_SENTINEL}
                      onValueChange={(val) =>
                        setDraft({
                          ...draft,
                          thinking_type: (val === DEFAULT_SENTINEL
                            ? ''
                            : val) as ThinkingMode,
                        })
                      }
                    >
                      <SelectTrigger size="sm" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_SENTINEL}>
                          不发送（默认）
                        </SelectItem>
                        <SelectItem value="enabled">开启 (enabled)</SelectItem>
                        <SelectItem value="disabled">关闭 (disabled)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      Reasoning Effort
                    </label>
                    <Select
                      value={draft.reasoning_effort || DEFAULT_SENTINEL}
                      onValueChange={(val) =>
                        setDraft({
                          ...draft,
                          reasoning_effort: (val === DEFAULT_SENTINEL
                            ? ''
                            : val) as ReasoningEffort,
                        })
                      }
                    >
                      <SelectTrigger size="sm" className="w-full font-mono text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_SENTINEL}>
                          不发送（默认）
                        </SelectItem>
                        <SelectItem value="low" className="font-mono text-xs">
                          low
                        </SelectItem>
                        <SelectItem value="medium" className="font-mono text-xs">
                          medium
                        </SelectItem>
                        <SelectItem value="high" className="font-mono text-xs">
                          high
                        </SelectItem>
                        <SelectItem value="xhigh" className="font-mono text-xs">
                          xhigh
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      Max Tokens 字段名
                    </label>
                    <Select
                      value={draft.max_tokens_field || DEFAULT_SENTINEL}
                      onValueChange={(val) =>
                        setDraft({
                          ...draft,
                          max_tokens_field: (val === DEFAULT_SENTINEL
                            ? ''
                            : val) as MaxTokensField,
                        })
                      }
                    >
                      <SelectTrigger size="sm" className="w-full font-mono text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_SENTINEL} className="font-mono text-xs">
                          max_tokens（默认）
                        </SelectItem>
                        <SelectItem
                          value="max_completion_tokens"
                          className="font-mono text-xs"
                        >
                          max_completion_tokens
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      最大输出 Token / 超时(s)
                    </label>
                    <div className="flex gap-2">
                      <Input
                        type="number"
                        value={draft.max_output_tokens}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            max_output_tokens: Number(e.target.value),
                          })
                        }
                        className="w-1/2 font-mono text-xs tabular-nums"
                      />
                      <Input
                        type="number"
                        value={draft.timeout_sec}
                        onChange={(e) =>
                          setDraft({ ...draft, timeout_sec: Number(e.target.value) })
                        }
                        className="w-1/2 font-mono text-xs tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <SwitchRow
                    label="参与故障转移轮询池 (Failover Pool)"
                    checked={draft.in_failover_pool}
                    onChange={(v) => setDraft({ ...draft, in_failover_pool: v })}
                  />
                  <SwitchRow
                    label="启用 Prefix Cache 命中计量"
                    checked={draft.prefix_cache_enabled}
                    onChange={(v) => setDraft({ ...draft, prefix_cache_enabled: v })}
                  />
                  <SwitchRow
                    label="设为全局默认模型配置"
                    checked={draft.set_default}
                    onChange={(v) => setDraft({ ...draft, set_default: v })}
                  />
                </div>
              </div>
            </div>

            <SheetFooter className="shrink-0 flex-row justify-end gap-2 border-t border-border px-6 py-4">
              <Button type="button" variant="outline" size="sm" onClick={closeDrawer}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={isSaving}>
                {isSaving ? '保存中…' : draft.editingId ? '保存修改' : '添加模型'}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2.5">
      <span className="text-xs text-foreground">{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
