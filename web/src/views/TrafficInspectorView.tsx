import { useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  FileCode2,
  Link2,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { useMissionsQuery, useTrafficQuery } from '@/api/queries';
import {
  ArtifactPreviewSheet,
  type PreviewableArtifact,
} from '@/components/ui/ArtifactPreviewSheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge, StatusDot } from '@/components/ui/Primitives';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { TrafficExchange } from '@/types/aporia';

const METHODS = ['ALL', 'GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;
const STATUS_BANDS = ['ALL', '2xx', '3xx', '4xx', '5xx'] as const;

function methodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:text-emerald-400';
    case 'POST':
      return 'bg-amber-500/12 text-amber-700 border-amber-500/25 dark:text-amber-400';
    case 'PUT':
    case 'PATCH':
      return 'bg-sky-500/12 text-sky-700 border-sky-500/25 dark:text-sky-400';
    case 'DELETE':
      return 'bg-rose-500/12 text-rose-700 border-rose-500/25 dark:text-rose-400';
    default:
      return 'bg-muted text-foreground border-border';
  }
}

function statusClass(code: number): string {
  if (code >= 500) return 'text-rose-600 dark:text-rose-400';
  if (code >= 400) return 'text-amber-600 dark:text-amber-400';
  if (code >= 300) return 'text-sky-600 dark:text-sky-400';
  return 'text-emerald-600 dark:text-emerald-400';
}

function absoluteHttpUrl(value?: string): URL | undefined {
  if (!value || !/^https?:\/\//i.test(value)) return;
  try {
    return new URL(value);
  } catch {
    return;
  }
}

export function trafficRequestUrl(
  flow: TrafficExchange,
  targets: string[] = [],
): string | undefined {
  const rawTarget = /^\S+\s+(\S+)/.exec(flow.request_raw)?.[1];
  const absolute =
    absoluteHttpUrl(rawTarget) ??
    absoluteHttpUrl(flow.url) ??
    absoluteHttpUrl(flow.path);
  if (absolute) return absolute.href;

  const hostUrl = absoluteHttpUrl(flow.host);
  const host = hostUrl?.host ?? flow.host;
  if (!host || /[\s\/@?#\\]/.test(host)) return;
  const explicitTarget = targets
    .map(absoluteHttpUrl)
    .find((url) => url?.host.toLowerCase() === host.toLowerCase());
  const recordedScheme =
    flow.scheme ?? /^:scheme:\s*(https?)\s*$/im.exec(flow.request_raw)?.[1];
  const scheme =
    (recordedScheme === 'http' || recordedScheme === 'https'
      ? recordedScheme + ':'
      : undefined) ??
    hostUrl?.protocol ??
    explicitTarget?.protocol ??
    (host.endsWith(':80') ? 'http:' : host.endsWith(':443') ? 'https:' : undefined);
  if (!scheme) return;
  const path = rawTarget?.startsWith('/') ? rawTarget : flow.path;
  return absoluteHttpUrl(scheme + '//' + host + '/' + path.replace(/^\/+/, ''))?.href;
}

export function TrafficInspectorView({ missionId }: { missionId?: string }) {
  const { liveSimActive, enterMission } = useAporiaStore();
  const { missions } = useMissionsQuery();
  const { flows, source, isLive, isFetching, refetch } = useTrafficQuery(missionId);
  const [query, setQuery] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('ALL');
  const [statusBand, setStatusBand] = useState<(typeof STATUS_BANDS)[number]>('ALL');
  const [selectedId, setSelectedId] = useState<string>(flows[0]?.flow_id ?? '');
  const [inspectorTab, setInspectorTab] = useState<'request' | 'response' | 'split'>('split');
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState<PreviewableArtifact | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return flows.filter((t) => {
      if (missionId && t.mission_id !== missionId) return false;
      if (method !== 'ALL' && t.method !== method) return false;
      if (statusBand !== 'ALL') {
        const prefix = statusBand[0];
        if (!String(t.status_code).startsWith(prefix)) return false;
      }
      if (!q) return true;
      return (
        t.host.toLowerCase().includes(q) ||
        t.path.toLowerCase().includes(q) ||
        t.response_raw.toLowerCase().includes(q) ||
        t.worker_id.toLowerCase().includes(q)
      );
    });
  }, [flows, method, missionId, query, statusBand]);

  const selected: TrafficExchange | null =
    filtered.find((f) => f.flow_id === selectedId) ?? filtered[0] ?? null;

  const mission = missions.find((m) => m.mission_id === selected?.mission_id);
  const requestUrl =
    selected &&
    trafficRequestUrl(selected, [
      mission?.target ?? '',
      ...(mission?.assets ?? []).map((asset) => asset.address),
    ]);

  const copyAsCurl = async (flow: TrafficExchange) => {
    if (!requestUrl) return;
    const header = /^[\w.-]+$/.test(flow.flow_id)
      ? ` -H 'X-Aporia-Flow: ${flow.flow_id}'`
      : '';
    if (!/^[A-Z]+$/.test(flow.method)) return;
    const cmd = `curl -i -X ${flow.method} '${requestUrl.replace(/'/g, '%27')}'${header}`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCurl(true);
      toast.success('已复制 cURL 命令');
      window.setTimeout(() => setCopiedCurl(false), 1500);
    } catch {
      toast.error('复制 cURL 失败，请重试');
    }
  };

  const copyBlock = async (label: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      toast.success(`已复制 ${label}`);
    } catch {
      toast.error(`复制 ${label} 失败`);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background">
      {/* Top DevTools/Burp Filter Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-border bg-background px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 Host / Path / Worker…"
              className="h-8 w-56 pl-8 text-xs"
            />
          </div>

          <div className="flex items-center rounded-md border border-border bg-muted/40 p-0.5">
            {METHODS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={cn(
                  'rounded px-2 py-0.5 font-mono text-[11px] font-medium transition-colors cursor-pointer',
                  method === m
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded-md border border-border bg-muted/40 p-0.5">
            {STATUS_BANDS.map((sb) => (
              <button
                key={sb}
                type="button"
                onClick={() => setStatusBand(sb)}
                className={cn(
                  'rounded px-2 py-0.5 font-mono text-[11px] font-medium transition-colors cursor-pointer',
                  statusBand === sb
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {sb}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <Badge tone={source === 'live_api' ? 'verified' : 'neutral'} mono>
            <StatusDot
              tone={
                source === 'live_api'
                  ? 'verified'
                  : liveSimActive
                    ? 'accent'
                    : 'muted'
              }
              pulse={source === 'live_api' || liveSimActive}
            />
            {source === 'live_api' ? 'Live REST + SSE' : 'Fixture 本地录制'}
          </Badge>
          {isLive && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void refetch()}
              className="gap-1"
            >
              <RefreshCw className={cn('size-3', isFetching && 'animate-spin')} />
              刷新
            </Button>
          )}
          <span className="inline-flex items-center gap-1 tabular-nums">
            <Activity className="size-3.5" />
            {filtered.length} 条交互
          </span>
        </div>
      </div>

      {/* Upper Table (46%) + Lower Tabbed Raw HTTP Inspector (54%) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="pane-scroll h-[46%] border-b border-border">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-muted/80 backdrop-blur-xs">
              <TableRow>
                <TableHead className="w-[64px]">Seq</TableHead>
                <TableHead className="w-[76px]">Method</TableHead>
                <TableHead className="w-[72px]">Status</TableHead>
                <TableHead>Host &amp; Path</TableHead>
                <TableHead className="w-[116px] whitespace-nowrap">Identity</TableHead>
                <TableHead className="w-[132px] whitespace-nowrap">Worker</TableHead>
                <TableHead className="w-[84px] whitespace-nowrap text-right">Size</TableHead>
                <TableHead className="w-[88px] whitespace-nowrap text-right">Latency</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-10 text-center text-xs text-muted-foreground">
                    没有匹配的 HTTP 流量记录。
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((flow) => {
                  const active = selected?.flow_id === flow.flow_id;
                  return (
                    <TableRow
                      key={flow.flow_id}
                      data-state={active ? 'selected' : undefined}
                      onClick={() => setSelectedId(flow.flow_id)}
                      className={cn(
                        'cursor-pointer font-mono text-[11px]',
                        active && 'bg-accent/70',
                      )}
                    >
                      <TableCell className="py-2 text-muted-foreground tabular-nums">
                        #{flow.seq}
                      </TableCell>
                      <TableCell className="py-2">
                        <span
                          className={cn(
                            'inline-flex rounded border px-1.5 py-0 text-[10px] font-semibold',
                            methodBadgeClass(flow.method),
                          )}
                        >
                          {flow.method}
                        </span>
                      </TableCell>
                      <TableCell className={cn('py-2 font-semibold tabular-nums', statusClass(flow.status_code))}>
                        {flow.status_code}
                      </TableCell>
                      <TableCell className="max-w-[420px] truncate py-2">
                        <span className="text-muted-foreground">{flow.host}</span>
                        <span className="text-foreground">{flow.path}</span>
                        {flow.linked_finding_id && (
                          <span className="ml-2">
                            <Badge tone="verified" mono>
                              {flow.linked_finding_id}
                            </Badge>
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap py-2 text-muted-foreground">
                        {flow.identity_role}
                      </TableCell>
                      <TableCell className="whitespace-nowrap py-2 text-muted-foreground">
                        {flow.worker_id}
                      </TableCell>
                      <TableCell className="whitespace-nowrap py-2 text-right text-muted-foreground tabular-nums">
                        {flow.resp_bytes} B
                      </TableCell>
                      <TableCell className="whitespace-nowrap py-2 text-right text-muted-foreground tabular-nums">
                        {flow.latency_ms} ms
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>

        {/* Lower Inspector */}
        {selected ? (
          <Tabs
            value={inspectorTab}
            onValueChange={(v) => setInspectorTab(v as typeof inspectorTab)}
            className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden bg-card"
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2">
              <div className="flex flex-wrap items-center gap-3">
                <TabsList className="h-7">
                  <TabsTrigger value="split" className="h-6 px-2.5 text-[11px]">
                    并排对比
                  </TabsTrigger>
                  <TabsTrigger value="request" className="h-6 px-2.5 text-[11px]">
                    Request
                  </TabsTrigger>
                  <TabsTrigger value="response" className="h-6 px-2.5 text-[11px]">
                    Response
                  </TabsTrigger>
                </TabsList>

                <div className="hidden items-center gap-2 font-mono text-[10px] text-muted-foreground md:flex">
                  <Badge tone="verified" mono>
                    <ShieldCheck className="size-3" />
                    sha256:{selected.artifact_hash.slice(0, 12)}… ({selected.redaction_state})
                  </Badge>
                  <span>
                    {selected.flow_id} · {selected.timestamp}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {selected.linked_finding_id && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => enterMission(selected.mission_id, 'findings')}
                    className="gap-1 text-emerald-600 dark:text-emerald-400"
                  >
                    <Link2 className="size-3" />
                    {selected.linked_finding_id}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    setPreviewArtifact({
                      artifact_hash: selected.artifact_hash,
                      byte_size: selected.resp_bytes,
                      redaction_state: selected.redaction_state,
                      preview: `${selected.request_raw}\n\n---\n\n${selected.response_raw}`,
                    })
                  }
                  className="gap-1"
                >
                  <FileCode2 className="size-3 text-emerald-500" />
                  关联 Artifact
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!requestUrl}
                  title={requestUrl ?? '流量记录与任务目标均未注明请求协议'}
                  onClick={() => void copyAsCurl(selected)}
                  className="gap-1"
                >
                  {copiedCurl ? (
                    <Check className="size-3 text-emerald-500" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                  {!requestUrl ? '协议未记录' : copiedCurl ? '已复制' : '复制 cURL'}
                </Button>
              </div>
            </div>

            <TabsContent value="split" className="min-h-0 flex-1 overflow-hidden">
              <div className="grid h-full grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                <div className="pane-scroll h-full p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      Raw HTTP Request
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void copyBlock('Request', selected.request_raw)}
                      className="h-6 px-2 text-[10px]"
                    >
                      复制
                    </Button>
                  </div>
                  <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-zinc-950 p-3.5 font-mono text-[11px] leading-relaxed text-zinc-100">
                    {selected.request_raw}
                  </pre>
                </div>
                <div className="pane-scroll h-full p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      Raw HTTP Response
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void copyBlock('Response', selected.response_raw)}
                      className="h-6 px-2 text-[10px]"
                    >
                      复制
                    </Button>
                  </div>
                  <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-zinc-950 p-3.5 font-mono text-[11px] leading-relaxed text-zinc-200">
                    {selected.response_raw}
                  </pre>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="request" className="pane-scroll min-h-0 flex-1 p-4">
              <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100">
                {selected.request_raw}
              </pre>
            </TabsContent>

            <TabsContent value="response" className="pane-scroll min-h-0 flex-1 p-4">
              <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200">
                {selected.response_raw}
              </pre>
            </TabsContent>
          </Tabs>
        ) : (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            选择上方任意一条请求以检查原始报文。
          </div>
        )}
      </div>

      <ArtifactPreviewSheet
        artifact={previewArtifact}
        title="HTTP 交互 Artifact 预览"
        onClose={() => setPreviewArtifact(null)}
      />
    </div>
  );
}
