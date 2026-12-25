import { useRef, useState } from 'react';
import {
  Check,
  Download,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { probeControlPlane } from '../api/client';
import { useAporiaStore } from '../store/useAporiaStore';
import type { CompactionStrategy, GlobalInterceptRule, MCPServerConfig } from '../types/aporia';
import { Badge, StatusDot } from '../components/ui/Primitives';

type SettingsTab = 'engine' | 'tools_mcp' | 'guardrails';

export function SettingsView() {
  const {
    settings,
    health,
    builtinTools,
    mcpServers,
    globalInterceptRules,
    setHealth,
    updateSettings,
    toggleBuiltinTool,
    toggleBuiltinToolApproval,
    addMCPServer,
    toggleMCPServer,
    deleteMCPServer,
    addGlobalInterceptRule,
    toggleGlobalInterceptRule,
    deleteGlobalInterceptRule,
    exportConfigBundle,
    importConfigBundle,
  } = useAporiaStore();

  const [tab, setTab] = useState<SettingsTab>('engine');
  const [probing, setProbing] = useState(false);
  const [probeMsg, setProbeMsg] = useState('');
  const [importStatus, setImportStatus] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  // New MCP server form
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<MCPServerConfig['transport']>('stdio');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpNote, setMcpNote] = useState('');

  // New Global Intercept Rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleAction, setRuleAction] = useState<GlobalInterceptRule['action']>('require_approval');
  const [ruleKind, setRuleKind] = useState<GlobalInterceptRule['target_kind']>('command_regex');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleNote, setRuleNote] = useState('');

  const handleProbeBackend = async () => {
    setProbing(true);
    setProbeMsg('');
    const h = await probeControlPlane(settings.api_base_url);
    setHealth(h);
    const label = {
      live: '已连接 Go 控制面',
      replay: '已连接只读归档服务',
      fixture: '健康探测未通过，使用 Fixture 模式',
    }[h.mode];
    setProbeMsg(`${label} (${settings.api_base_url})`);
    setProbing(false);
  };

  const handleExport = () => {
    const json = exportConfigBundle();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'aporia-config.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (file: File) => {
    const text = await file.text();
    const res = importConfigBundle(text);
    setImportStatus(res.ok ? `已成功导入配置：${file.name}` : `导入失败：${res.error}`);
  };

  const handleAddMCP = (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim() || !mcpEndpoint.trim()) return;
    addMCPServer({
      name: mcpName.trim(),
      transport: mcpTransport,
      endpoint: mcpEndpoint.trim(),
      args: mcpArgs.trim(),
      enabled: true,
      note: mcpNote.trim() || '自定义 MCP 扩展服务',
    });
    setMcpName('');
    setMcpEndpoint('');
    setMcpArgs('');
    setMcpNote('');
  };

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim() || !rulePattern.trim()) return;
    addGlobalInterceptRule({
      name: ruleName.trim(),
      action: ruleAction,
      target_kind: ruleKind,
      pattern: rulePattern.trim(),
      enabled: true,
      note: ruleNote.trim() || '操作员自定义拦截规则',
    });
    setRuleName('');
    setRulePattern('');
    setRuleNote('');
  };

  return (
    <div className="pane-scroll h-full w-full">
      <div className="mx-auto max-w-[1360px] space-y-8 p-6 lg:p-8">
        {/* Header & Config Import/Export */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="label-meta">System Configuration · MCP Extensions · Custom Guardrails</div>
            <h1 className="title-page mt-1.5">系统设置与自定义扩展</h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImport(f);
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-medium interactive-surface hover:bg-[var(--bg-hover)]"
              style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
            >
              <Upload size={13} /> 导入配置 JSON
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-medium"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <Download size={13} /> 导出 aporia-config.json
            </button>
          </div>
        </div>

        {importStatus && (
          <div
            className="p-3 font-mono-num text-[12px] ui-radius"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            {importStatus}
          </div>
        )}

        {/* Section Tabs */}
        <div
          className="inline-flex items-center gap-1 rounded-full p-1"
          style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
        >
          {(
            [
              ['engine', '引擎与网络设置', Settings2],
              ['tools_mcp', `工具与 MCP (${mcpServers.length})`, Plug],
              ['guardrails', `全局拦截规则 (${globalInterceptRules.length})`, ShieldAlert],
            ] as const
          ).map(([id, label, Icon]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className="flex items-center gap-2 rounded-full px-4 py-1.5 text-[12px] font-medium interactive-surface"
                style={{
                  backgroundColor: active ? 'var(--cta-bg)' : 'transparent',
                  color: active ? 'var(--cta-fg)' : 'var(--text-secondary)',
                }}
              >
                <Icon size={13} style={{ color: active ? 'var(--cta-fg)' : 'var(--text-muted)' }} />
                {label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: Engine & Network */}
        {tab === 'engine' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="surface-panel p-5 space-y-5">
              <div>
                <h2 className="title-section">Go 控制面与代理连接</h2>
                <p className="mt-1 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  后端 HTTP/SSE 接口就绪后直接填入地址即可热切换为 Live 实时控制面。
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Go Control Plane API Base URL
                </label>
                <div className="flex gap-2">
                  <input
                    value={settings.api_base_url}
                    onChange={(e) => updateSettings({ api_base_url: e.target.value })}
                    placeholder="http://127.0.0.1:8080/api/v1"
                    className="h-9 flex-1 px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleProbeBackend()}
                    className="flex h-9 items-center gap-1.5 px-3 text-[12px] font-medium ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
                    style={{ border: '1px solid var(--border-hover)' }}
                  >
                    <RefreshCw size={13} className={probing ? 'animate-spin' : ''} />
                    测试连接
                  </button>
                </div>
                {probeMsg && (
                  <div className="mt-2 font-mono-num text-[11px]" style={{ color: health.mode === 'live' ? 'var(--sem-verified)' : 'var(--sem-warning)' }}>
                    {probeMsg}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    MITM 录制监听地址
                  </label>
                  <input
                    value={settings.mitm_proxy_addr}
                    onChange={(e) => updateSettings({ mitm_proxy_addr: e.target.value })}
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    上游全局出口代理（可选）
                  </label>
                  <input
                    value={settings.global_egress_proxy}
                    onChange={(e) => updateSettings({ global_egress_proxy: e.target.value })}
                    placeholder="socks5://127.0.0.1:1080"
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <SettingSwitch
                  title="启用 MITM 流量录制与 SHA-256 存证"
                  desc="将所有受管 HTTP 交互自动写入 ArtifactStore 并供 L2 收据核对"
                  checked={settings.traffic_capture}
                  onChange={(v) => updateSettings({ traffic_capture: v })}
                />
                <SettingSwitch
                  title="Agent 自动绑定流量归属"
                  desc="为每个 Worker 注入独立会话标头以精确归因每条 HTTP 请求"
                  checked={settings.agent_traffic_binding}
                  onChange={(v) => updateSettings({ agent_traffic_binding: v })}
                />
              </div>
            </div>

            <div className="surface-panel p-5 space-y-5">
              <div>
                <h2 className="title-section">并发调度、护栏与操作习惯</h2>
                <p className="mt-1 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  新建任务与会话操作默认继承以下参数。
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    默认 Worker 数
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={settings.default_workers}
                    onChange={(e) => updateSettings({ default_workers: Number(e.target.value) })}
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    单目标并发上限
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={32}
                    value={settings.default_max_concurrency}
                    onChange={(e) => updateSettings({ default_max_concurrency: Number(e.target.value) })}
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    审批超时 (秒)
                  </label>
                  <input
                    type="number"
                    min={30}
                    max={900}
                    value={settings.fail_closed_timeout_sec}
                    onChange={(e) => updateSettings({ fail_closed_timeout_sec: Number(e.target.value) })}
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <SettingSwitch
                  title="强制遵守 429 / 503 Retry-After 退避"
                  desc="目标限流时自动降速并记录事件，禁止绕过或高频重试"
                  checked={settings.enforce_retry_after_429}
                  onChange={(v) => updateSettings({ enforce_retry_after_429: v })}
                />
                <SettingSwitch
                  title="启用全局 LLM 故障转移轮询池"
                  desc="额度耗尽或限流时自动按池序切换备用模型"
                  checked={settings.llm_pool_failover_enabled}
                  onChange={(v) => updateSettings({ llm_pool_failover_enabled: v })}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  会话输入框发送快捷键
                </label>
                <div className="flex gap-2">
                  {(
                    [
                      ['enter', 'Enter 发送 / Shift+Enter 换行'],
                      ['ctrl_enter', 'Ctrl+Enter 发送 / Enter 换行'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateSettings({ send_shortcut: val })}
                      className="flex-1 px-3 py-2 text-[12px] font-medium ui-radius interactive-surface"
                      style={{
                        backgroundColor: settings.send_shortcut === val ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        border: `1px solid ${settings.send_shortcut === val ? 'var(--accent-border)' : 'var(--border-hairline)'}`,
                        color: settings.send_shortcut === val ? 'var(--accent-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Full-Width Context Window & Auto-Compaction Governance Card (Aporia ADR-3) */}
            <div className="surface-panel p-5 space-y-5 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="title-section">上下文防爆与自动压缩治理（Aporia ADR-3）</h2>
                  <p className="mt-1 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                    大输出先写 SHA-256 ArtifactStore 只向模型暴露预览，结合冷图 Digest 与阈值自动压缩，防止回显爆炸与上下文失忆。
                  </p>
                </div>
                <Badge tone="accent" mono>
                  Spill ≤ {settings.artifact_spill_bytes} B · Auto-Compact @{settings.default_compact_threshold_pct}%
                </Badge>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    默认压缩策略
                  </label>
                  <select
                    value={settings.default_compaction_strategy}
                    onChange={(e) =>
                      updateSettings({ default_compaction_strategy: e.target.value as CompactionStrategy })
                    }
                    className="h-9 w-full px-2.5 text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  >
                    <option value="artifact_spill_and_digest">Artifact 落盘 + 冷图 Digest（推荐）</option>
                    <option value="rolling_summary">滚动摘要压缩历史轮次</option>
                    <option value="hard_truncate">硬截断兜底（最后防线）</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    默认自动压缩水位 ({settings.default_compact_threshold_pct}% Context Window)
                  </label>
                  <input
                    type="range"
                    min={50}
                    max={92}
                    value={settings.default_compact_threshold_pct}
                    onChange={(e) =>
                      updateSettings({ default_compact_threshold_pct: Number(e.target.value) })
                    }
                    className="mt-2.5 w-full accent-[var(--accent-primary)]"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    大回显落盘预览上限 (UTF-8 Bytes)
                  </label>
                  <input
                    type="number"
                    min={512}
                    max={4096}
                    step={256}
                    value={settings.artifact_spill_bytes}
                    onChange={(e) =>
                      updateSettings({ artifact_spill_bytes: Math.min(4096, Number(e.target.value)) })
                    }
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <SettingSwitch
                  title="启用自动上下文压缩 (Auto-Compaction)"
                  desc="当会话 Token 达到模型上下文窗口设定水位时自动归档旧轮次，固定 System/Schema 前缀不受破坏"
                  checked={settings.auto_compaction_enabled}
                  onChange={(v) => updateSettings({ auto_compaction_enabled: v })}
                />
                <SettingSwitch
                  title="启用冷推理节点 Digest 压缩"
                  desc="将已证伪或低频访问的旧 Fact/Hypothesis 折叠为摘要节点，仅保留 SHA-256 原文引用"
                  checked={settings.cold_graph_digest_enabled}
                  onChange={(v) => updateSettings({ cold_graph_digest_enabled: v })}
                />
              </div>

              <div
                className="p-3 text-[12px] ui-radius"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                <strong>实现边界说明：</strong>当前本地 v0.1 Go/TS 后端已强制落盘 <code>ArtifactRef.preview ≤ 4096 UTF-8 bytes</code>；自动压缩触发器与冷图 Digest 投影属于 v0.2 内核演进能力，此处配置会随 <code>aporia-config.json</code> 导出供后端直接读取，且在「实时会话」顶栏已支持手动一键触发压缩演示。
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Builtin Tools & Custom MCP Servers */}
        {tab === 'tools_mcp' && (
          <div className="space-y-8">
            {/* Built-in Tools Policy */}
            <section className="space-y-3">
              <div className="flex items-center gap-2">
                <Wrench size={14} style={{ color: 'var(--accent-primary)' }} />
                <h2 className="title-section">受管内置工具权限与审批策略</h2>
              </div>
              <div className="overflow-hidden surface-panel">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr
                      className="border-b label-meta"
                      style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <th className="px-4 py-3">工具名</th>
                      <th className="px-4 py-3">类别</th>
                      <th className="px-4 py-3">说明</th>
                      <th className="px-4 py-3 text-center">强制审批</th>
                      <th className="px-4 py-3 text-right">启用状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {builtinTools.map((t) => (
                      <tr key={t.key} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-hairline)' }}>
                        <td className="px-4 py-3 font-mono-num text-[12px] font-semibold">{t.key}</td>
                        <td className="px-4 py-3"><Badge tone="neutral" mono>{t.category}</Badge></td>
                        <td className="px-4 py-3 text-[12px]" style={{ color: 'var(--text-secondary)' }}>{t.description}</td>
                        <td className="px-4 py-3 text-center">
                          <button
                            type="button"
                            onClick={() => toggleBuiltinToolApproval(t.key)}
                            className="px-2.5 py-1 font-mono-num text-[11px] ui-radius"
                            style={{
                              backgroundColor: t.require_approval ? 'var(--sem-warning-soft)' : 'var(--bg-elevated)',
                              color: t.require_approval ? 'var(--sem-warning)' : 'var(--text-muted)',
                            }}
                          >
                            {t.require_approval ? '需人工审批' : '自动放行'}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => toggleBuiltinTool(t.key)}
                            className="px-2.5 py-1 font-mono-num text-[11px] font-medium ui-radius"
                            style={{
                              backgroundColor: t.enabled ? 'var(--sem-verified-soft)' : 'var(--bg-elevated)',
                              color: t.enabled ? 'var(--sem-verified)' : 'var(--text-muted)',
                            }}
                          >
                            {t.enabled ? '已启用' : '已禁用'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Custom MCP Servers */}
            <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
              <div className="space-y-3 xl:col-span-7">
                <h2 className="title-section">外部 MCP 工具服务器 ({mcpServers.length})</h2>
                <div className="space-y-3">
                  {mcpServers.map((m) => (
                    <div key={m.id} className="surface-panel p-4 flex items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusDot tone={m.enabled ? 'verified' : 'muted'} />
                          <span className="font-mono-num text-[13px] font-semibold">{m.name}</span>
                          <Badge tone="neutral" mono>{m.transport}</Badge>
                          <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {m.tool_count} tools
                          </span>
                        </div>
                        <div className="font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {m.endpoint} {m.args}
                        </div>
                        <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                          {m.note}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => toggleMCPServer(m.id)}
                          className="h-7 px-2.5 text-[11px] font-medium ui-radius"
                          style={{
                            backgroundColor: m.enabled ? 'var(--sem-verified-soft)' : 'var(--bg-elevated)',
                            color: m.enabled ? 'var(--sem-verified)' : 'var(--text-muted)',
                          }}
                        >
                          {m.enabled ? '运行中' : '已停用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteMCPServer(m.id)}
                          className="flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
                          style={{ color: 'var(--sem-danger)' }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <form onSubmit={handleAddMCP} className="surface-panel p-5 space-y-4 xl:col-span-5">
                <h3 className="title-section">添加自定义 MCP Server</h3>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>服务名称 *</label>
                  <input
                    required
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    placeholder="如 burp-mcp / semgrep-ro"
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>传输协议</label>
                  <select
                    value={mcpTransport}
                    onChange={(e) => setMcpTransport(e.target.value as MCPServerConfig['transport'])}
                    className="h-9 w-full px-3 text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  >
                    <option value="stdio">stdio（本地子进程命令）</option>
                    <option value="streamable_http">streamable_http（HTTP Endpoint）</option>
                    <option value="sse">sse（Server-Sent Events）</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {mcpTransport === 'stdio' ? '可执行文件 / 命令 *' : '服务端 URL *'}
                  </label>
                  <input
                    required
                    value={mcpEndpoint}
                    onChange={(e) => setMcpEndpoint(e.target.value)}
                    placeholder={mcpTransport === 'stdio' ? 'npx / python3 / uvx' : 'http://127.0.0.1:9200/mcp'}
                    className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
                {mcpTransport === 'stdio' && (
                  <div>
                    <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>启动参数</label>
                    <input
                      value={mcpArgs}
                      onChange={(e) => setMcpArgs(e.target.value)}
                      placeholder="-y @org/mcp-server --readonly"
                      className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                      style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                    />
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>用途说明</label>
                  <input
                    value={mcpNote}
                    onChange={(e) => setMcpNote(e.target.value)}
                    placeholder="简述该 MCP 提供的工具边界"
                    className="h-9 w-full px-3 text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  />
                </div>
                <button
                  type="submit"
                  className="flex h-9 w-full items-center justify-center gap-1.5 text-[12px] font-semibold ui-radius"
                  style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                >
                  <Plus size={14} /> 注册 MCP 服务器
                </button>
              </form>
            </section>
          </div>
        )}

        {/* TAB 3: Custom Global Fail-Closed Intercept Rules */}
        {tab === 'guardrails' && (
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <div className="space-y-3 xl:col-span-7">
              <h2 className="title-section">全局拦截与审批规则 ({globalInterceptRules.length})</h2>
              <div className="space-y-3">
                {globalInterceptRules.map((r) => (
                  <div key={r.id} className="surface-panel p-4 flex items-start justify-between gap-4">
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          tone={
                            r.action === 'deny_fail_closed'
                              ? 'danger'
                              : r.action === 'require_approval'
                                ? 'warning'
                                : 'verified'
                          }
                          mono
                        >
                          {r.action}
                        </Badge>
                        <Badge tone="neutral" mono>{r.target_kind}</Badge>
                        <span className="text-[13px] font-semibold">{r.name}</span>
                      </div>
                      <pre
                        className="overflow-x-auto px-3 py-1.5 font-mono-num text-[11px] ui-radius"
                        style={{ backgroundColor: 'var(--bg-code)', color: '#e4e4e7' }}
                      >
                        {r.pattern}
                      </pre>
                      <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        {r.note}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleGlobalInterceptRule(r.id)}
                        className="flex h-7 items-center gap-1 px-2.5 text-[11px] font-medium ui-radius"
                        style={{
                          backgroundColor: r.enabled ? 'var(--sem-verified-soft)' : 'var(--bg-elevated)',
                          color: r.enabled ? 'var(--sem-verified)' : 'var(--text-muted)',
                        }}
                      >
                        {r.enabled && <Check size={11} />}
                        {r.enabled ? '生效' : '停用'}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteGlobalInterceptRule(r.id)}
                        className="flex h-7 w-7 items-center justify-center ui-radius hover:bg-[var(--bg-elevated)]"
                        style={{ color: 'var(--sem-danger)' }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleAddRule} className="surface-panel p-5 space-y-4 xl:col-span-5">
              <h3 className="title-section">新增自定义拦截规则</h3>
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>规则名称 *</label>
                <input
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="例如：禁止扫描生产管理后台"
                  className="h-9 w-full px-3 text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>拦截动作</label>
                  <select
                    value={ruleAction}
                    onChange={(e) => setRuleAction(e.target.value as GlobalInterceptRule['action'])}
                    className="h-9 w-full px-2.5 text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  >
                    <option value="deny_fail_closed">直接拒绝 (Fail-Closed)</option>
                    <option value="require_approval">挂起人工审批</option>
                    <option value="allow">显式白名单放行</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>匹配维度</label>
                  <select
                    value={ruleKind}
                    onChange={(e) => setRuleKind(e.target.value as GlobalInterceptRule['target_kind'])}
                    className="h-9 w-full px-2.5 text-[12px] ui-radius"
                    style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                  >
                    <option value="command_regex">命令 / 载荷正则</option>
                    <option value="domain">域名模式</option>
                    <option value="url_prefix">URL 前缀</option>
                    <option value="cidr">IP / CIDR 网段</option>
                    <option value="tool">工具名</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>匹配表达式 *</label>
                <input
                  required
                  value={rulePattern}
                  onChange={(e) => setRulePattern(e.target.value)}
                  placeholder="例如：*.prod-admin.corp 或 (drop|truncate)"
                  className="h-9 w-full px-3 font-mono-num text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>说明</label>
                <input
                  value={ruleNote}
                  onChange={(e) => setRuleNote(e.target.value)}
                  placeholder="触发后在审批卡与审计链中展示的提示"
                  className="h-9 w-full px-3 text-[12px] ui-radius"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
                />
              </div>
              <button
                type="submit"
                className="flex h-9 w-full items-center justify-center gap-1.5 text-[12px] font-semibold ui-radius"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                <Plus size={14} /> 添加全局规则
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}

function SettingSwitch({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 p-3 surface-elevated">
      <div>
        <div className="text-[12px] font-semibold">{title}</div>
        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {desc}
        </div>
      </div>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
      />
    </label>
  );
}
