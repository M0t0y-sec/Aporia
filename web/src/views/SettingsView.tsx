import { useRef, useState } from 'react';
import {
  Download,
  FileJson,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { toast } from 'sonner';
import { probeControlPlane } from '@/api/client';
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
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type {
  CompactionStrategy,
  GlobalInterceptRule,
  MCPServerConfig,
} from '@/types/aporia';

type SettingsTab = 'engine' | 'tools_mcp' | 'guardrails' | 'config';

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
  const [probeMsg, setProbeMsg] = useState<{
    tone: 'verified' | 'warning';
    text: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // New MCP server form
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] =
    useState<MCPServerConfig['transport']>('stdio');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpNote, setMcpNote] = useState('');

  // New Global Intercept Rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleAction, setRuleAction] =
    useState<GlobalInterceptRule['action']>('require_approval');
  const [ruleKind, setRuleKind] =
    useState<GlobalInterceptRule['target_kind']>('command_regex');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleNote, setRuleNote] = useState('');

  const handleProbeBackend = async () => {
    setProbing(true);
    setProbeMsg(null);
    const h = await probeControlPlane(settings.api_base_url);
    setHealth(h);
    const label = {
      live: '已连接 Go 控制面',
      replay: '已连接只读归档服务',
      fixture: '健康探测未通过，已回退至 Fixture 模式',
    }[h.mode];
    const msg = `${label} (${settings.api_base_url})`;
    setProbeMsg({ tone: h.mode === 'live' ? 'verified' : 'warning', text: msg });
    if (h.mode === 'live') toast.success(msg);
    else toast.warning(msg);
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
    toast.success('已导出 aporia-config.json（不含任何 API 密钥）');
  };

  const handleImport = async (file: File) => {
    const text = await file.text();
    const res = importConfigBundle(text);
    if (res.ok) {
      toast.success(`已成功导入配置：${file.name}`);
    } else {
      toast.error(`导入失败：${res.error}`);
    }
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
    toast.success(`已登记 MCP 服务器：${mcpName.trim()}`);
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
    toast.success(`已添加全局规则：${ruleName.trim()}`);
    setRuleName('');
    setRulePattern('');
    setRuleNote('');
  };

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1360px] space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              系统设置与自定义扩展
            </h1>
            <p className="text-xs text-muted-foreground">
              管理控制面连接、内置工具权限、外部 MCP 扩展、全局拦截规则与配置备份。
            </p>
          </div>
          <Badge tone={health.mode === 'live' ? 'verified' : 'neutral'} mono>
            mode: {health.mode}
          </Badge>
        </div>

        {/* Hidden shared file input */}
        <input
          ref={fileRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImport(f);
            e.target.value = '';
          }}
        />

        {/* 4 Clean Tabs */}
        <Tabs value={tab} onValueChange={(v) => setTab(v as SettingsTab)}>
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="engine" className="gap-1.5 px-3 py-1.5 text-xs">
              <Settings2 className="size-3.5" />
              控制面连接
            </TabsTrigger>
            <TabsTrigger value="tools_mcp" className="gap-1.5 px-3 py-1.5 text-xs">
              <Plug className="size-3.5" />
              内置工具与 MCP ({mcpServers.length})
            </TabsTrigger>
            <TabsTrigger value="guardrails" className="gap-1.5 px-3 py-1.5 text-xs">
              <ShieldAlert className="size-3.5" />
              全局拦截规则 ({globalInterceptRules.length})
            </TabsTrigger>
            <TabsTrigger value="config" className="gap-1.5 px-3 py-1.5 text-xs">
              <FileJson className="size-3.5" />
              配置导入导出
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* TAB 1: Engine & Network */}
        {tab === 'engine' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-4">
                <CardTitle className="text-sm font-semibold">Go 控制面与代理连接</CardTitle>
                <CardDescription className="text-xs">
                  后端 HTTP/SSE 接口就绪后填入地址即可热切换为 Live 控制面。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">
                    Go Control Plane API Base URL
                  </label>
                  <div className="flex gap-2">
                    <Input
                      value={settings.api_base_url}
                      onChange={(e) =>
                        updateSettings({ api_base_url: e.target.value })
                      }
                      placeholder="http://127.0.0.1:8080/api/v1"
                      className="flex-1 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={probing}
                      onClick={() => void handleProbeBackend()}
                      className="h-9 shrink-0 gap-1.5"
                    >
                      <RefreshCw
                        className={cn('size-3.5', probing && 'animate-spin')}
                      />
                      测试连接
                    </Button>
                  </div>
                  {probeMsg && (
                    <Alert
                      variant={probeMsg.tone === 'verified' ? 'default' : 'warning'}
                      className={cn(
                        'mt-2 py-2',
                        probeMsg.tone === 'verified' &&
                          'border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400',
                      )}
                    >
                      <AlertDescription className="font-mono text-[11px]">
                        {probeMsg.text}
                      </AlertDescription>
                    </Alert>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">
                      MITM 录制监听地址
                    </label>
                    <Input
                      value={settings.mitm_proxy_addr}
                      onChange={(e) =>
                        updateSettings({ mitm_proxy_addr: e.target.value })
                      }
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">
                      上游全局出口代理（可选）
                    </label>
                    <Input
                      value={settings.global_egress_proxy}
                      onChange={(e) =>
                        updateSettings({ global_egress_proxy: e.target.value })
                      }
                      placeholder="socks5://127.0.0.1:1080"
                      className="font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-2.5 pt-1">
                  <SettingSwitch
                    title="启用 MITM 流量录制与 SHA-256 存证"
                    desc="将所有受管 HTTP 交互写入 ArtifactStore 并供 L2 收据核对"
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
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-4">
                <CardTitle className="text-sm font-semibold">并发调度、护栏与操作习惯</CardTitle>
                <CardDescription className="text-xs">
                  新建任务与会话操作默认继承以下参数。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      默认 Worker 数
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={16}
                      value={settings.default_workers}
                      onChange={(e) =>
                        updateSettings({ default_workers: Number(e.target.value) })
                      }
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      单目标并发上限
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={32}
                      value={settings.default_max_concurrency}
                      onChange={(e) =>
                        updateSettings({
                          default_max_concurrency: Number(e.target.value),
                        })
                      }
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">
                      审批超时 (秒)
                    </label>
                    <Input
                      type="number"
                      min={30}
                      max={900}
                      value={settings.fail_closed_timeout_sec}
                      onChange={(e) =>
                        updateSettings({
                          fail_closed_timeout_sec: Number(e.target.value),
                        })
                      }
                      className="font-mono text-xs tabular-nums"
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
                    onChange={(v) =>
                      updateSettings({ llm_pool_failover_enabled: v })
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">
                    会话输入框发送快捷键
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(
                      [
                        ['enter', 'Enter 发送 / Shift+Enter 换行'],
                        ['ctrl_enter', 'Ctrl+Enter 发送 / Enter 换行'],
                      ] as const
                    ).map(([val, label]) => (
                      <Button
                        key={val}
                        type="button"
                        variant={
                          settings.send_shortcut === val ? 'default' : 'outline'
                        }
                        size="sm"
                        onClick={() => updateSettings({ send_shortcut: val })}
                        className="justify-center text-xs"
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Full-width Context Governance Card */}
            <Card className="lg:col-span-2">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-4">
                <div>
                  <CardTitle className="text-sm font-semibold">
                    上下文防爆与自动压缩治理（Aporia ADR-3）
                  </CardTitle>
                  <CardDescription className="mt-0.5 text-xs">
                    大输出先写 SHA-256 ArtifactStore 只向模型暴露预览，结合冷图 Digest 与阈值自动压缩。
                  </CardDescription>
                </div>
                <Badge tone="accent" mono>
                  Spill ≤ {settings.artifact_spill_bytes} B · Auto-Compact @
                  {settings.default_compact_threshold_pct}%
                </Badge>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">
                      默认压缩策略
                    </label>
                    <Select
                      value={settings.default_compaction_strategy}
                      onValueChange={(val) =>
                        updateSettings({
                          default_compaction_strategy: val as CompactionStrategy,
                        })
                      }
                    >
                      <SelectTrigger className="w-full">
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

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">
                      默认自动压缩水位 ({settings.default_compact_threshold_pct}%)
                    </label>
                    <input
                      type="range"
                      min={50}
                      max={92}
                      value={settings.default_compact_threshold_pct}
                      onChange={(e) =>
                        updateSettings({
                          default_compact_threshold_pct: Number(e.target.value),
                        })
                      }
                      className="mt-2.5 w-full accent-emerald-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">
                      大回显落盘预览上限 (UTF-8 Bytes)
                    </label>
                    <Input
                      type="number"
                      min={512}
                      max={4096}
                      step={256}
                      value={settings.artifact_spill_bytes}
                      onChange={(e) =>
                        updateSettings({
                          artifact_spill_bytes: Math.min(
                            4096,
                            Number(e.target.value),
                          ),
                        })
                      }
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <SettingSwitch
                    title="启用自动上下文压缩 (Auto-Compaction)"
                    desc="达到上下文窗口设定水位时自动归档旧轮次，固定前缀不受破坏"
                    checked={settings.auto_compaction_enabled}
                    onChange={(v) => updateSettings({ auto_compaction_enabled: v })}
                  />
                  <SettingSwitch
                    title="启用冷推理节点 Digest 压缩"
                    desc="将已证伪或低频访问的旧节点折叠为摘要，仅保留 SHA-256 引用"
                    checked={settings.cold_graph_digest_enabled}
                    onChange={(v) =>
                      updateSettings({ cold_graph_digest_enabled: v })
                    }
                  />
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* TAB 2: Builtin Tools & MCP */}
        {tab === 'tools_mcp' && (
          <div className="space-y-6">
            <section className="space-y-3">
              <div className="flex items-center gap-2">
                <Wrench className="size-4 text-emerald-500" />
                <h2 className="text-sm font-semibold text-foreground">
                  受管内置工具权限与审批策略
                </h2>
              </div>
              <Card className="overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>工具名</TableHead>
                      <TableHead>类别</TableHead>
                      <TableHead>说明</TableHead>
                      <TableHead className="w-[120px] text-center">强制审批</TableHead>
                      <TableHead className="w-[110px] text-right">启用状态</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {builtinTools.map((t) => (
                      <TableRow key={t.key}>
                        <TableCell className="font-mono text-xs font-medium text-foreground">
                          {t.key}
                        </TableCell>
                        <TableCell>
                          <Badge tone="neutral" mono>
                            {t.category}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {t.description}
                        </TableCell>
                        <TableCell className="text-center">
                          <div className="inline-flex items-center gap-2">
                            <Switch
                              checked={t.require_approval}
                              onCheckedChange={() => toggleBuiltinToolApproval(t.key)}
                              aria-label={`${t.key} 强制审批`}
                            />
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <Switch
                              checked={t.enabled}
                              onCheckedChange={() => toggleBuiltinTool(t.key)}
                              aria-label={`${t.key} 启用`}
                            />
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            </section>

            <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <div className="space-y-3 xl:col-span-7">
                <h2 className="text-sm font-semibold text-foreground">
                  外部 MCP 工具服务器 ({mcpServers.length})
                </h2>

                {health.mode !== 'live' && (
                  <Alert variant="warning">
                    <AlertDescription className="text-xs">
                      当前为离线 Fixture 模式：MCP 配置仅保存在本地浏览器，不会实际启动子进程或建立连接。连接 Go 控制面后方可执行握手与工具发现。
                    </AlertDescription>
                  </Alert>
                )}

                {mcpServers.length === 0 ? (
                  <Card>
                    <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
                      <Plug className="size-5 text-muted-foreground" />
                      <p className="text-xs text-muted-foreground">
                        尚未登记外部 MCP 工具服务器，可使用右侧表单添加。
                      </p>
                    </CardContent>
                  </Card>
                ) : (
                  <div className="space-y-3">
                    {mcpServers.map((m) => {
                      const dotTone =
                        m.status === 'connected'
                          ? 'verified'
                          : m.status === 'offline_unverified'
                            ? 'warning'
                            : m.status === 'error'
                              ? 'danger'
                              : 'muted';
                      const statusLabel =
                        m.status === 'connected'
                          ? '已连接'
                          : m.status === 'offline_unverified'
                            ? '离线待连'
                            : m.status === 'error'
                              ? '连接异常'
                              : '已停用';
                      const toolLabel =
                        m.tool_count > 0
                          ? `${m.tool_count} tools`
                          : m.enabled
                            ? '待控制面握手发现工具'
                            : '0 tools';

                      return (
                        <Card key={m.id}>
                          <CardContent className="flex items-start justify-between gap-4 p-4">
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <StatusDot tone={dotTone} />
                                <span className="font-mono text-xs font-semibold text-foreground">
                                  {m.name}
                                </span>
                                <Badge tone="neutral" mono>
                                  {m.transport}
                                </Badge>
                                <Badge
                                  tone={
                                    dotTone === 'muted' ? 'neutral' : dotTone
                                  }
                                  mono
                                >
                                  {statusLabel}
                                </Badge>
                              </div>
                              <div className="truncate font-mono text-[11px] text-muted-foreground">
                                {m.endpoint} {m.args}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {m.note} · {toolLabel}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <Switch
                                checked={m.enabled}
                                onCheckedChange={() => toggleMCPServer(m.id)}
                                aria-label={`切换 ${m.name}`}
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-7 text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                                onClick={() => {
                                  deleteMCPServer(m.id);
                                  toast.success(`已移除 MCP 服务器：${m.name}`);
                                }}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </div>

              <Card className="xl:col-span-5">
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-semibold">
                    添加自定义 MCP Server
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleAddMCP} className="space-y-3.5">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground">
                        服务名称 *
                      </label>
                      <Input
                        required
                        value={mcpName}
                        onChange={(e) => setMcpName(e.target.value)}
                        placeholder="如 burp-mcp / semgrep-ro"
                        className="font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground">
                        传输协议
                      </label>
                      <Select
                        value={mcpTransport}
                        onValueChange={(v) =>
                          setMcpTransport(v as MCPServerConfig['transport'])
                        }
                      >
                        <SelectTrigger className="w-full font-mono text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="stdio" className="font-mono text-xs">
                            stdio（本地子进程）
                          </SelectItem>
                          <SelectItem
                            value="streamable_http"
                            className="font-mono text-xs"
                          >
                            streamable_http
                          </SelectItem>
                          <SelectItem value="sse" className="font-mono text-xs">
                            sse
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground">
                        {mcpTransport === 'stdio'
                          ? '可执行文件 / 命令 *'
                          : '服务端 URL *'}
                      </label>
                      <Input
                        required
                        value={mcpEndpoint}
                        onChange={(e) => setMcpEndpoint(e.target.value)}
                        placeholder={
                          mcpTransport === 'stdio'
                            ? 'npx / python3 / uvx'
                            : 'http://127.0.0.1:9200/mcp'
                        }
                        className="font-mono text-xs"
                      />
                    </div>
                    {mcpTransport === 'stdio' && (
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-foreground">
                          启动参数
                        </label>
                        <Input
                          value={mcpArgs}
                          onChange={(e) => setMcpArgs(e.target.value)}
                          placeholder="-y @org/mcp-server --readonly"
                          className="font-mono text-xs"
                        />
                      </div>
                    )}
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground">
                        用途说明
                      </label>
                      <Input
                        value={mcpNote}
                        onChange={(e) => setMcpNote(e.target.value)}
                        placeholder="简述该 MCP 提供的工具边界"
                        className="text-xs"
                      />
                    </div>
                    <Button type="submit" size="sm" className="w-full gap-1.5">
                      <Plus className="size-3.5" />
                      注册 MCP 服务器
                    </Button>
                  </form>
                </CardContent>
              </Card>
            </section>
          </div>
        )}

        {/* TAB 3: Global Intercept Rules */}
        {tab === 'guardrails' && (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            <div className="space-y-3 xl:col-span-7">
              <h2 className="text-sm font-semibold text-foreground">
                全局拦截与审批规则 ({globalInterceptRules.length})
              </h2>

              {globalInterceptRules.length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
                    <ShieldAlert className="size-5 text-muted-foreground" />
                    <p className="text-xs text-muted-foreground">
                      暂无自定义全局拦截规则，可使用右侧表单添加。
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-3">
                  {globalInterceptRules.map((r) => (
                    <Card key={r.id}>
                      <CardContent className="flex items-start justify-between gap-4 p-4">
                        <div className="min-w-0 flex-1 space-y-2">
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
                            <Badge tone="neutral" mono>
                              {r.target_kind}
                            </Badge>
                            <span className="text-xs font-semibold text-foreground">
                              {r.name}
                            </span>
                          </div>
                          <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border border-border bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-zinc-100">
                            {r.pattern}
                          </pre>
                          <p className="text-xs text-muted-foreground">{r.note}</p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <Switch
                            checked={r.enabled}
                            onCheckedChange={() => toggleGlobalInterceptRule(r.id)}
                            aria-label={`切换 ${r.name}`}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                            onClick={() => {
                              deleteGlobalInterceptRule(r.id);
                              toast.success(`已删除全局规则：${r.name}`);
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>

            <Card className="xl:col-span-5">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">
                  新增自定义拦截规则
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleAddRule} className="space-y-3.5">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      规则名称 *
                    </label>
                    <Input
                      required
                      value={ruleName}
                      onChange={(e) => setRuleName(e.target.value)}
                      placeholder="例如：禁止扫描生产管理后台"
                      className="text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground">
                        拦截动作
                      </label>
                      <Select
                        value={ruleAction}
                        onValueChange={(v) =>
                          setRuleAction(v as GlobalInterceptRule['action'])
                        }
                      >
                        <SelectTrigger className="w-full text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="deny_fail_closed">
                            直接拒绝 (Fail-Closed)
                          </SelectItem>
                          <SelectItem value="require_approval">
                            挂起人工审批
                          </SelectItem>
                          <SelectItem value="allow">显式白名单放行</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-foreground">
                        匹配维度
                      </label>
                      <Select
                        value={ruleKind}
                        onValueChange={(v) =>
                          setRuleKind(v as GlobalInterceptRule['target_kind'])
                        }
                      >
                        <SelectTrigger className="w-full font-mono text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="command_regex">
                            命令 / 载荷正则
                          </SelectItem>
                          <SelectItem value="domain">域名模式</SelectItem>
                          <SelectItem value="url_prefix">URL 前缀</SelectItem>
                          <SelectItem value="cidr">IP / CIDR 网段</SelectItem>
                          <SelectItem value="tool">工具名</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      匹配表达式 *
                    </label>
                    <Input
                      required
                      value={rulePattern}
                      onChange={(e) => setRulePattern(e.target.value)}
                      placeholder="例如：*.prod-admin.corp 或 (drop|truncate)"
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      说明
                    </label>
                    <Input
                      value={ruleNote}
                      onChange={(e) => setRuleNote(e.target.value)}
                      placeholder="触发后在审批卡与审计链中展示的提示"
                      className="text-xs"
                    />
                  </div>
                  <Button type="submit" size="sm" className="w-full gap-1.5">
                    <Plus className="size-3.5" />
                    添加全局规则
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>
        )}

        {/* TAB 4: Config Import & Export */}
        {tab === 'config' && (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm font-semibold">
                  导出配置包 (aporia-config.json)
                </CardTitle>
                <CardDescription className="text-xs">
                  导出控制面地址、模型公开元数据、角色路由、内置工具策略、MCP 登记与全局拦截规则。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <Alert className="border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck className="size-4" />
                  <AlertDescription className="text-xs">
                    安全红线保障：导出 JSON 经过严格脱敏清洗，绝不包含任何明文 <code>raw_api_key</code> 或认证凭据。
                  </AlertDescription>
                </Alert>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleExport}
                  className="gap-1.5"
                >
                  <Download className="size-3.5" />
                  导出 aporia-config.json
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm font-semibold">导入配置包</CardTitle>
                <CardDescription className="text-xs">
                  从本地 JSON 恢复工作台设置与模型元数据，自动丢弃任何疑似密钥载体字段。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center">
                  <p className="text-xs text-muted-foreground">
                    支持重复选择同名文件导入，校验完成后通过 Toast 即时反馈。
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => fileRef.current?.click()}
                    className="mt-3 gap-1.5"
                  >
                    <Upload className="size-3.5" />
                    选择 JSON 文件导入
                  </Button>
                </div>
              </CardContent>
            </Card>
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
    <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-muted/30 p-3">
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">{title}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">{desc}</div>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} className="shrink-0" />
    </div>
  );
}
