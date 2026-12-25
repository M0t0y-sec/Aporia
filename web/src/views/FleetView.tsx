import { useState } from 'react';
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
  X,
  Zap,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type {
  CompactionStrategy,
  LLMProfile,
  LLMProtocol,
  MaxTokensField,
  ReasoningEffort,
  ThinkingMode,
} from '../types/aporia';
import { Badge, cacheHitRate, formatTokens, StatusDot } from '../components/ui/Primitives';

const PROTOCOL_PRESETS: Record<LLMProtocol, { label: string; baseUrl: string; sampleModel: string }> = {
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
  raw_api_key: string;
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
    raw_api_key: '',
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
    missions,
    llmProfiles,
    roleRoutes,
    settings,
    enterMission,
    addLLMProfile,
    updateLLMProfile,
    deleteLLMProfile,
    setDefaultLLMProfile,
    testLLMProfile,
    updateRoleRoute,
    updateSettings,
  } = useAporiaStore();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft());
  const [testedId, setTestedId] = useState<string | null>(null);

  const allWorkers = missions.flatMap((m) =>
    m.workers.map((w) => ({ ...w, missionName: m.name })),
  );

  const openCreate = () => {
    setDraft(emptyDraft());
    setDrawerOpen(true);
  };

  const openEdit = (p: LLMProfile) => {
    setDraft({
      editingId: p.id,
      name: p.name,
      protocol: p.protocol,
      base_url: p.base_url,
      model: p.model,
      raw_api_key: '',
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

  const handleProtocolChange = (nextProto: LLMProtocol) => {
    const preset = PROTOCOL_PRESETS[nextProto];
    setDraft((prev) => ({
      ...prev,
      protocol: nextProto,
      base_url: prev.editingId ? prev.base_url : preset.baseUrl,
      model: prev.model || preset.sampleModel,
    }));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.model.trim() || !draft.base_url.trim()) return;

    if (draft.editingId) {
      updateLLMProfile(draft.editingId, {
        name: draft.name.trim(),
        protocol: draft.protocol,
        base_url: draft.base_url.trim(),
        model: draft.model.trim(),
        raw_api_key: draft.raw_api_key || undefined,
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
      });
      if (draft.set_default) setDefaultLLMProfile(draft.editingId);
    } else {
      addLLMProfile({
        name: draft.name.trim(),
        protocol: draft.protocol,
        base_url: draft.base_url.trim(),
        model: draft.model.trim(),
        raw_api_key: draft.raw_api_key,
        set_default: draft.set_default,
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
      });
    }
    setDrawerOpen(false);
  };

  const handlePing = (id: string) => {
    testLLMProfile(id);
    setTestedId(id);
    window.setTimeout(() => setTestedId((cur) => (cur === id ? null : cur)), 1600);
  };

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1440px] space-y-8 p-6 lg:p-8">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">LLM Providers · Failover Pool · Role Routing · Worker Containers</div>
            <h1 className="title-page mt-1.5">模型配置与算力调度池</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() =>
                updateSettings({ llm_pool_failover_enabled: !settings.llm_pool_failover_enabled })
              }
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-medium interactive-surface"
              style={{
                backgroundColor: settings.llm_pool_failover_enabled ? 'var(--accent-soft)' : 'var(--bg-surface)',
                border: `1px solid ${settings.llm_pool_failover_enabled ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
                color: settings.llm_pool_failover_enabled ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              <Zap size={13} />
              故障转移轮询：{settings.llm_pool_failover_enabled ? '已开启' : '已关闭'}
            </button>

            <button
              type="button"
              onClick={openCreate}
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[13px] font-medium"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <Plus size={15} />
              添加模型配置
            </button>
          </div>
        </div>

        {/* Section 1: Custom LLM Provider Profiles */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Brain size={15} style={{ color: 'var(--accent-primary)' }} />
              <h2 className="title-section">已配置模型 Provider ({llmProfiles.length})</h2>
            </div>
            <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              自动持久化至本地配置 · 支持 OpenAI / Anthropic / Gemini / Ollama 兼容接口
            </span>
          </div>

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
                  : p.health === 'no_key'
                    ? '未配置 Key'
                    : p.health === 'degraded'
                      ? '波动降级'
                      : '已熔断';
              return (
                <article
                  key={p.id}
                  className="flex flex-col justify-between surface-panel p-5 interactive-surface"
                  style={{
                    borderColor: p.is_default ? 'var(--accent-border)' : 'var(--border-hairline)',
                  }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-[14px] font-semibold">{p.name}</h3>
                          {p.is_default && (
                            <Badge tone="accent" mono>默认</Badge>
                          )}
                        </div>
                        <div className="mt-1 font-mono-num text-[12px]" style={{ color: 'var(--text-primary)' }}>
                          {p.model}
                        </div>
                      </div>
                      <Badge tone={healthTone === 'muted' ? 'neutral' : healthTone} mono>
                        <StatusDot tone={healthTone} />
                        {healthLabel}
                      </Badge>
                    </div>

                    <div className="mt-3 space-y-1.5 font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <div className="truncate">URL: {p.base_url}</div>
                      <div className="flex items-center justify-between">
                        <span>协议: {p.protocol}</span>
                        <span>Key: {p.api_key_masked || '未填写'}</span>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <Badge tone="neutral" mono>CTX {formatTokens(p.context_window)}</Badge>
                      {p.auto_compact_enabled && (
                        <Badge tone="accent" mono>自动压缩 @{p.auto_compact_threshold_pct}%</Badge>
                      )}
                      {p.in_failover_pool && <Badge tone="neutral" mono>Failover Pool</Badge>}
                      {p.prefix_cache_enabled && <Badge tone="verified" mono>Prefix Cache</Badge>}
                      {p.thinking_type === 'enabled' && <Badge tone="neutral" mono>Thinking</Badge>}
                      {p.reasoning_effort && (
                        <Badge tone="neutral" mono>effort:{p.reasoning_effort}</Badge>
                      )}
                      {p.max_tokens_field && (
                        <Badge tone="neutral" mono>{p.max_tokens_field}</Badge>
                      )}
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div
                    className="mt-5 flex items-center justify-between border-t pt-3.5"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handlePing(p.id)}
                        className="flex h-7 items-center gap-1 px-2.5 text-[11px] font-medium ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
                        style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
                      >
                        {testedId === p.id ? <Check size={12} style={{ color: 'var(--sem-verified)' }} /> : <PlugZap size={12} />}
                        {testedId === p.id ? '已测速' : '测试连通'}
                      </button>

                      {!p.is_default && (
                        <button
                          type="button"
                          onClick={() => setDefaultLLMProfile(p.id)}
                          className="flex h-7 items-center gap-1 px-2.5 text-[11px] font-medium ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
                          style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
                        >
                          <Star size={12} /> 设为默认
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(p)}
                        title="编辑模型参数"
                        className="flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={llmProfiles.length <= 1}
                        onClick={() => deleteLLMProfile(p.id)}
                        title="删除配置"
                        className="flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                        style={{ color: 'var(--sem-danger)' }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}

            {/* Balanced dashed Add Provider Card */}
            <button
              type="button"
              onClick={openCreate}
              className="flex min-h-[196px] flex-col items-center justify-center gap-2 p-5 text-center ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
              style={{
                border: '1px dashed var(--border-hover)',
                color: 'var(--text-secondary)',
              }}
            >
              <div
                className="flex h-9 w-9 items-center justify-center ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--accent-primary)' }}
              >
                <Plus size={18} />
              </div>
              <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                添加模型配置
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                OpenAI · Anthropic · Gemini · 本地 Ollama / vLLM
              </div>
            </button>
          </div>
        </section>

        {/* Section 2: Interactive Role-Based Model Routing Matrix */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="title-section">角色异构模型路由绑定（实时生效）</h2>
            <span className="inline-flex items-center gap-1.5 label-meta">
              <Server size={12} />
              按角色独立绑定主模型与故障转移备选
            </span>
          </div>

          <div className="overflow-hidden surface-panel">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr
                  className="border-b label-meta"
                  style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                >
                  <th className="px-4 py-3">Agent 角色</th>
                  <th className="px-4 py-3">RPC 通道 &amp; 工具边界</th>
                  <th className="px-4 py-3">主模型配置</th>
                  <th className="px-4 py-3">故障转移备用</th>
                </tr>
              </thead>
              <tbody>
                {roleRoutes.map((row) => (
                  <tr
                    key={row.role}
                    className="border-b last:border-b-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td className="px-4 py-3.5">
                      <div className="font-mono-num text-[12px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                        {row.role}
                      </div>
                      <div className="mt-0.5 text-[12px]" style={{ color: 'var(--text-primary)' }}>
                        {row.label}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-mono-num text-[11px]">{row.rpc_method}</div>
                      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {row.tools_policy}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <select
                        value={row.primary_profile_id}
                        onChange={(e) =>
                          updateRoleRoute(row.role, { primary_profile_id: e.target.value })
                        }
                        className="h-9 w-64 px-2.5 text-[12px] ui-radius"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          border: '1px solid var(--border-hover)',
                        }}
                      >
                        {llmProfiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3.5">
                      <select
                        value={row.fallback_profile_id ?? ''}
                        onChange={(e) =>
                          updateRoleRoute(row.role, {
                            fallback_profile_id: e.target.value || null,
                          })
                        }
                        className="h-9 w-56 px-2.5 text-[12px] ui-radius"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          border: '1px solid var(--border-hairline)',
                        }}
                      >
                        <option value="">不设备用（直接报错）</option>
                        {llmProfiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Section 3: Managed Worker Containers */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="title-section">受管 Docker Worker 算力容器 ({allWorkers.length})</h2>
            <span className="label-meta">独立容器 · 租约心跳与限流退避</span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {allWorkers.map((w) => {
              const hit = cacheHitRate(w.usage.cached_input_tokens, w.usage.input_tokens);
              const tone =
                w.status === 'active'
                  ? 'verified'
                  : w.status === 'backoff_429'
                    ? 'warning'
                    : w.status === 'terminated'
                      ? 'danger'
                      : 'muted';
              return (
                <div key={w.worker_id} className="surface-panel p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <Cpu size={14} style={{ color: 'var(--accent-primary)' }} />
                        <span className="font-mono-num text-[13px] font-semibold">{w.worker_id}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => enterMission(w.mission_id, 'sessions')}
                        className="mt-1 text-[12px] hover:underline"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        任务：{w.missionName} →
                      </button>
                    </div>
                    <Badge tone={tone === 'muted' ? 'neutral' : tone} mono>
                      <StatusDot tone={tone} pulse={w.status === 'active'} />
                      {w.status}
                    </Badge>
                  </div>

                  <p className="mt-3 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    {w.intent_summary}
                  </p>

                  <div
                    className="mt-4 grid grid-cols-3 gap-2 border-t pt-3 font-mono-num text-[11px]"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>模型</div>
                      <div className="mt-0.5 truncate font-medium">{w.model}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>Cache</div>
                      <div className="mt-0.5 font-medium" style={{ color: 'var(--sem-verified)' }}>
                        {hit}%
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>Token</div>
                      <div className="mt-0.5 font-medium">
                        {formatTokens(w.usage.input_tokens + w.usage.output_tokens)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Add / Edit LLM Profile Slide-Over Sheet */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60"
          onClick={() => setDrawerOpen(false)}
        >
          <form
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
            className="animate-drawer-in flex h-full w-full max-w-lg flex-col border-l surface-panel"
            style={{
              borderRadius: 0,
              borderColor: 'var(--border-hover)',
              boxShadow: 'var(--shadow-overlay)',
            }}
          >
            <div
              className="flex items-center justify-between border-b px-6 py-4"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="label-meta">pi-bridge Model Provider</div>
                <h2 className="mt-0.5 text-[16px] font-semibold">
                  {draft.editingId ? '编辑模型配置' : '新增自定义模型 Provider'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="flex h-8 w-8 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="pane-scroll flex-1 space-y-5 p-6">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  协议格式 (Protocol)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(PROTOCOL_PRESETS) as LLMProtocol[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleProtocolChange(key)}
                      className="px-3 py-2 text-left text-[12px] font-medium ui-radius interactive-surface"
                      style={{
                        backgroundColor: draft.protocol === key ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        border: `1px solid ${draft.protocol === key ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
                        color: draft.protocol === key ? 'var(--accent-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      {PROTOCOL_PRESETS[key].label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  配置显示名称 *
                </label>
                <input
                  required
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="例如：DeepSeek-R1 主力 / 本地 Qwen3-Coder"
                  className="h-9 w-full px-3 text-[13px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Base URL *
                </label>
                <input
                  required
                  value={draft.base_url}
                  onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                  className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Model ID *
                </label>
                <input
                  required
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  placeholder={PROTOCOL_PRESETS[draft.protocol].sampleModel}
                  className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  API Key {draft.editingId ? '（留空保持原 Key 不变）' : draft.protocol === 'ollama' ? '（本地无需 Key）' : ''}
                </label>
                <input
                  type="password"
                  value={draft.raw_api_key}
                  onChange={(e) => setDraft({ ...draft, raw_api_key: e.target.value })}
                  placeholder={draft.protocol === 'ollama' ? 'local' : 'sk-...'}
                  className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>

              {/* Context Window & Auto-Compaction Policy */}
              <div
                className="space-y-3.5 border-t pt-4"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="label-meta">上下文窗口与自动压缩 (Context &amp; Compaction)</span>
                  <span className="font-mono-num text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                    触发点 ≈ {formatTokens(Math.round((draft.context_window * draft.auto_compact_threshold_pct) / 100))}
                  </span>
                </div>

                <div>
                  <label className="mb-1.5 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    上下文窗口上限 (Context Window Tokens)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={4096}
                      max={2000000}
                      step={1024}
                      value={draft.context_window}
                      onChange={(e) => setDraft({ ...draft, context_window: Number(e.target.value) })}
                      className="h-9 w-36 px-3 font-mono-num text-[12px] ui-radius"
                      style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                    />
                    <div className="flex flex-wrap gap-1">
                      {CONTEXT_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => setDraft({ ...draft, context_window: preset.value })}
                          className="h-7 px-2 font-mono-num text-[11px] ui-radius interactive-surface"
                          style={{
                            backgroundColor:
                              draft.context_window === preset.value ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            color:
                              draft.context_window === preset.value ? 'var(--accent-primary)' : 'var(--text-muted)',
                            border: `1px solid ${draft.context_window === preset.value ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
                          }}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <ToggleRow
                  label="达到阈值自动压缩上下文（防止上下文爆炸 / 保留固定缓存前缀）"
                  checked={draft.auto_compact_enabled}
                  onChange={(v) => setDraft({ ...draft, auto_compact_enabled: v })}
                />

                {draft.auto_compact_enabled && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        自动压缩触发水位 ({draft.auto_compact_threshold_pct}%)
                      </label>
                      <input
                        type="range"
                        min={50}
                        max={92}
                        value={draft.auto_compact_threshold_pct}
                        onChange={(e) =>
                          setDraft({ ...draft, auto_compact_threshold_pct: Number(e.target.value) })
                        }
                        className="mt-2 w-full accent-[var(--accent-primary)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        保留最近完整轮次
                      </label>
                      <input
                        type="number"
                        min={2}
                        max={24}
                        value={draft.keep_recent_turns}
                        onChange={(e) => setDraft({ ...draft, keep_recent_turns: Number(e.target.value) })}
                        className="h-9 w-full px-2.5 font-mono-num text-[12px] ui-radius"
                        style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        压缩策略 (ADR-3 分层防爆)
                      </label>
                      <select
                        value={draft.compaction_strategy}
                        onChange={(e) =>
                          setDraft({ ...draft, compaction_strategy: e.target.value as CompactionStrategy })
                        }
                        className="h-9 w-full px-2.5 text-[12px] ui-radius"
                        style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                      >
                        <option value="artifact_spill_and_digest">
                          Artifact 落盘 + 冷图 Digest（Aporia 推荐 · 原文 SHA-256 可召回）
                        </option>
                        <option value="rolling_summary">滚动摘要压缩历史轮次（保留近期完整对话）</option>
                        <option value="hard_truncate">硬截断兜底（仅最后防线，不推荐作主策略）</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* Advanced Reasoning & Compatibility Parameters (ARTEX-grade) */}
              <div
                className="space-y-4 border-t pt-4"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="label-meta">高级推理与兼容参数</div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      Thinking 开关
                    </label>
                    <select
                      value={draft.thinking_type}
                      onChange={(e) => setDraft({ ...draft, thinking_type: e.target.value as ThinkingMode })}
                      className="h-9 w-full px-2.5 text-[12px] ui-radius"
                      style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                    >
                      <option value="">不发送（默认）</option>
                      <option value="enabled">开启 (enabled)</option>
                      <option value="disabled">关闭 (disabled)</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      Reasoning Effort
                    </label>
                    <select
                      value={draft.reasoning_effort}
                      onChange={(e) =>
                        setDraft({ ...draft, reasoning_effort: e.target.value as ReasoningEffort })
                      }
                      className="h-9 w-full px-2.5 text-[12px] ui-radius"
                      style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                    >
                      <option value="">不发送（默认）</option>
                      <option value="low">low</option>
                      <option value="medium">medium</option>
                      <option value="high">high</option>
                      <option value="xhigh">xhigh</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      Max Tokens 字段名
                    </label>
                    <select
                      value={draft.max_tokens_field}
                      onChange={(e) =>
                        setDraft({ ...draft, max_tokens_field: e.target.value as MaxTokensField })
                      }
                      className="h-9 w-full px-2.5 text-[12px] ui-radius"
                      style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                    >
                      <option value="">max_tokens (默认)</option>
                      <option value="max_completion_tokens">max_completion_tokens (o/GPT-5)</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      最大输出 Token / 超时(s)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        value={draft.max_output_tokens}
                        onChange={(e) => setDraft({ ...draft, max_output_tokens: Number(e.target.value) })}
                        className="h-9 w-1/2 px-2.5 font-mono-num text-[12px] ui-radius"
                        style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                      />
                      <input
                        type="number"
                        value={draft.timeout_sec}
                        onChange={(e) => setDraft({ ...draft, timeout_sec: Number(e.target.value) })}
                        className="h-9 w-1/2 px-2.5 font-mono-num text-[12px] ui-radius"
                        style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 pt-1">
                  <ToggleRow
                    label="参与故障转移轮询池 (Failover Pool)"
                    checked={draft.in_failover_pool}
                    onChange={(v) => setDraft({ ...draft, in_failover_pool: v })}
                  />
                  <ToggleRow
                    label="启用 Prefix Cache 命中计量"
                    checked={draft.prefix_cache_enabled}
                    onChange={(v) => setDraft({ ...draft, prefix_cache_enabled: v })}
                  />
                  <ToggleRow
                    label="设为全局默认模型配置"
                    checked={draft.set_default}
                    onChange={(v) => setDraft({ ...draft, set_default: v })}
                  />
                </div>
              </div>
            </div>

            <div
              className="flex items-center justify-end gap-2 border-t px-6 py-4"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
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
                {draft.editingId ? '保存修改' : '添加模型'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 p-2.5 surface-elevated">
      <span className="text-[12px] font-medium">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-[var(--accent-primary)]"
      />
    </label>
  );
}
