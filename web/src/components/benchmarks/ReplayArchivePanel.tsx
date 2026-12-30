import { useEffect, useRef, useState } from 'react';
import { Archive, CheckCircle2, Play, RefreshCw, Square } from 'lucide-react';
import { subscribeRunEvents } from '@/api/client';
import {
  useArchiveArtifactDetailQuery,
  useArchiveArtifactsQuery,
  useArchiveRunDetailQuery,
  useArchiveRunsQuery,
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
import { Badge, formatTokens } from '@/components/ui/Primitives';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { StorageEvent } from '@/types/aporia';

export function ReplayArchivePanel({
  onOpenInReplay,
}: {
  onOpenInReplay?: () => void;
}) {
  const health = useAporiaStore((s) => s.health);
  const apiBase = useAporiaStore((s) => s.settings.api_base_url);

  const runsQuery = useArchiveRunsQuery();
  const artifactsQuery = useArchiveArtifactsQuery();
  const runs = runsQuery.data ?? [];
  const artifacts = artifactsQuery.data ?? [];

  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [selectedHash, setSelectedHash] = useState<string>('');
  const [lastEventIdInput, setLastEventIdInput] = useState<string>('');
  const [streamStatus, setStreamStatus] = useState<
    'idle' | 'streaming' | 'ended' | 'error'
  >('idle');
  const [streamedEvents, setStreamedEvents] = useState<StorageEvent[]>([]);
  const [endedLastSeq, setEndedLastSeq] = useState<number | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  const activeRunId = runs.some((r) => r.run_id === selectedRunId)
    ? selectedRunId
    : (runs[0]?.run_id ?? '');
  const activeHash = artifacts.some((a) => a.artifact_hash === selectedHash)
    ? selectedHash
    : (artifacts[0]?.artifact_hash ?? '');

  const runDetail = useArchiveRunDetailQuery(activeRunId || null);
  const artifactDetail = useArchiveArtifactDetailQuery(activeHash || null);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
    };
  }, []);

  const startStream = () => {
    if (!activeRunId) return;
    unsubRef.current?.();
    setStreamedEvents([]);
    setEndedLastSeq(null);
    setStreamStatus('streaming');

    const resumeId = lastEventIdInput.trim();
    unsubRef.current = subscribeRunEvents(
      activeRunId,
      (ev) => {
        setStreamedEvents((prev) =>
          prev.some((x) => x.event_id === ev.event_id) ? prev : [...prev, ev],
        );
      },
      undefined,
      {
        apiBase,
        ...(resumeId ? { lastEventId: resumeId } : {}),
        onStatusChange: (st) => {
          setStreamStatus(st === 'connected' ? 'streaming' : st);
        },
        onEnd: (payload) => {
          setEndedLastSeq(payload.last_sequence);
          setStreamStatus('ended');
          unsubRef.current = null;
        },
      },
    );
  };

  const stopStream = () => {
    unsubRef.current?.();
    unsubRef.current = null;
    setStreamStatus('idle');
  };

  if (health.mode !== 'replay') return null;

  const displayedEvents =
    streamedEvents.length > 0 ? streamedEvents : runDetail.events;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-4">
        <div className="flex items-center gap-2.5">
          <Archive className="size-4 text-emerald-500" />
          <div>
            <CardTitle className="text-sm font-semibold">
              归档服务只读回放 (aporia serve)
            </CardTitle>
            <CardDescription className="mt-0.5 font-mono text-[11px]">
              data_source: {health.data_source ?? 'benchmark_archive'} ·
              trace_integrity: {health.trace_integrity ?? 'unknown'} ·{' '}
              {runs.length} runs · {artifacts.length} artifacts
            </CardDescription>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              void runsQuery.refetch();
              void artifactsQuery.refetch();
              if (activeRunId) runDetail.refetch();
            }}
            className="gap-1.5"
          >
            <RefreshCw className="size-3" />
            刷新归档
          </Button>
          {onOpenInReplay && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={onOpenInReplay}
            >
              在回放页打开
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[240px] flex-1">
              <Select value={activeRunId} onValueChange={setSelectedRunId}>
                <SelectTrigger size="sm" className="w-full font-mono text-xs">
                  <SelectValue placeholder="选择归档 Run…" />
                </SelectTrigger>
                <SelectContent>
                  {runs.map((r) => (
                    <SelectItem
                      key={r.run_id}
                      value={r.run_id}
                      className="font-mono text-xs"
                    >
                      [{r.passed ? 'PASS' : 'FAIL'}] {r.scenario_id} ({r.run_id})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Input
              value={lastEventIdInput}
              onChange={(e) => setLastEventIdInput(e.target.value)}
              placeholder="Last-Event-ID"
              className="h-8 w-32 font-mono text-[11px]"
            />

            {streamStatus === 'streaming' ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={stopStream}
                className="h-8 gap-1.5"
              >
                <Square className="size-3" />
                停止
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={!activeRunId}
                onClick={startStream}
                className="h-8 gap-1.5"
              >
                <Play className="size-3" />
                SSE 流回放
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <Badge
              tone={
                streamStatus === 'ended'
                  ? 'verified'
                  : streamStatus === 'streaming'
                    ? 'accent'
                    : streamStatus === 'error'
                      ? 'danger'
                      : 'neutral'
              }
              mono
            >
              {streamStatus === 'ended' && <CheckCircle2 className="size-3" />}
              {streamStatus === 'ended'
                ? `回放完成 (event: end · last_seq=${endedLastSeq ?? 0})`
                : streamStatus === 'streaming'
                  ? `SSE 回放中 · ${streamedEvents.length} 条`
                  : streamStatus === 'error'
                    ? 'SSE 流错误'
                    : 'SSE 待启动'}
            </Badge>
            {runDetail.run && (
              <Badge tone="neutral" mono>
                IN {formatTokens(runDetail.run.ledger.usage.input_tokens)} · OUT{' '}
                {formatTokens(runDetail.run.ledger.usage.output_tokens)}
              </Badge>
            )}
          </div>

          <div className="pane-scroll max-h-56 space-y-1 rounded-md border border-border bg-background p-2">
            {runDetail.isFetching ? (
              <div className="space-y-1.5 p-2">
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-5/6" />
              </div>
            ) : displayedEvents.length === 0 ? (
              <div className="p-4 text-center text-xs text-muted-foreground">
                当前运行无归档事件
              </div>
            ) : (
              displayedEvents.map((ev) => (
                <div
                  key={`${ev.event_id}-${ev.sequence}`}
                  className="flex items-center justify-between gap-3 rounded px-2.5 py-1.5 font-mono text-[11px] hover:bg-muted/50"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-muted-foreground tabular-nums">
                      #{ev.sequence}
                    </span>
                    <span className="truncate font-medium text-foreground">
                      {ev.event_type}
                    </span>
                    <span className="truncate text-muted-foreground">
                      {ev.event_id}
                    </span>
                  </div>
                  <span className="shrink-0 text-muted-foreground">
                    {String(ev.payload?.actor ?? 'archive')}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="space-y-2.5 lg:col-span-5">
          <div className="text-[11px] font-medium text-muted-foreground">
            归档 Artifacts ({artifacts.length})
          </div>
          <div className="pane-scroll max-h-40 space-y-1 rounded-md border border-border bg-background p-2">
            {artifacts.length === 0 ? (
              <div className="p-3 text-center text-xs text-muted-foreground">
                无归档 Artifact 引用
              </div>
            ) : (
              artifacts.map((art) => (
                <button
                  key={art.artifact_hash}
                  type="button"
                  onClick={() => setSelectedHash(art.artifact_hash)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors cursor-pointer',
                    activeHash === art.artifact_hash
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:bg-muted/50',
                  )}
                >
                  <span className="truncate">{art.artifact_hash.slice(0, 20)}…</span>
                  <span className="shrink-0 text-[10px] tabular-nums">
                    {art.byte_size} B · {art.references.length} refs
                  </span>
                </button>
              ))
            )}
          </div>

          {artifactDetail.data && (
            <div className="space-y-1 rounded-md border border-border bg-muted/30 p-3 font-mono text-[11px]">
              <div className="truncate font-medium text-foreground">
                sha256:{artifactDetail.data.artifact_hash}
              </div>
              <div className="text-muted-foreground">
                {artifactDetail.data.byte_size} B ·{' '}
                {artifactDetail.data.references.length} 个引用
              </div>
              {artifactDetail.data.references.slice(0, 3).map((ref) => (
                <div
                  key={`${ref.run_id}-${ref.event_id}-${ref.sequence}`}
                  className="truncate text-muted-foreground"
                >
                  {ref.run_id} · #{ref.sequence} · {ref.event_id}
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
