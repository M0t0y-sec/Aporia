import { useState } from 'react';
import { Check, Copy, FileCode2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  useArchiveArtifactDetailQuery,
  useArtifactContentQuery,
} from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useAporiaStore } from '@/store/useAporiaStore';

export interface PreviewableArtifact {
  artifact_hash: string;
  byte_size?: number;
  redaction_state?: string;
  preview?: string;
}

function LineNumberedCode({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <div className="overflow-auto rounded-lg border border-border bg-zinc-950 font-mono text-[11px] leading-relaxed text-zinc-100">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => (
            <tr key={idx} className="hover:bg-white/[0.03]">
              <td className="w-11 shrink-0 select-none border-r border-zinc-800/80 px-2.5 py-0 text-right align-top text-zinc-500 tabular-nums">
                {idx + 1}
              </td>
              <td className="whitespace-pre-wrap break-words px-3 py-0 align-top">
                {line || ' '}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ArtifactPreviewSheet({
  artifact,
  title = 'Artifact 受控预览',
  onClose,
}: {
  artifact: PreviewableArtifact | null;
  title?: string;
  onClose: () => void;
}) {
  const health = useAporiaStore((s) => s.health);
  const isLive = health.mode === 'live';
  const isReplay = health.mode === 'replay';
  const [copied, setCopied] = useState(false);

  const hash = artifact?.artifact_hash ?? null;
  const contentQuery = useArtifactContentQuery(isLive ? hash : null);
  const archiveQuery = useArchiveArtifactDetailQuery(isReplay ? hash : null);

  const resolvedContent = isLive
    ? contentQuery.data?.content ?? ''
    : artifact?.preview ?? '';

  const handleCopy = async () => {
    if (!resolvedContent) return;
    try {
      await navigator.clipboard.writeText(resolvedContent);
      setCopied(true);
      toast.success('已复制受控预览内容');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  return (
    <Sheet open={Boolean(artifact)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-2xl">
        <SheetHeader className="shrink-0 space-y-2 border-b border-border px-5 py-4 pr-12">
          <div className="flex items-center gap-2">
            <FileCode2 className="size-4 text-emerald-500" />
            <SheetTitle className="text-sm font-semibold">{title}</SheetTitle>
          </div>
          {artifact && (
            <SheetDescription className="truncate font-mono text-[11px] text-muted-foreground">
              sha256:{artifact.artifact_hash}
            </SheetDescription>
          )}
          {artifact && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="success" className="font-mono text-[10px]">
                  {contentQuery.data?.redaction_state ?? artifact.redaction_state ?? 'redacted'}
                </Badge>
                <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                  {contentQuery.data?.byte_size ?? archiveQuery.data?.byte_size ?? artifact.byte_size ?? 0} B
                </Badge>
                {contentQuery.data?.truncated && (
                  <Badge variant="warning" className="font-mono text-[10px]">
                    truncated
                  </Badge>
                )}
                {isLive && (
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    GET /api/v1/artifacts/&#123;hash&#125;/content
                  </Badge>
                )}
              </div>
              {!isReplay && resolvedContent && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void handleCopy()}
                  className="gap-1"
                >
                  {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
                  {copied ? '已复制' : '复制全文'}
                </Button>
              )}
            </div>
          )}
        </SheetHeader>

        <div className="pane-scroll min-h-0 flex-1 space-y-3 p-5">
          {!artifact ? null : isLive ? (
            contentQuery.isFetching ? (
              <div className="space-y-2">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-64 w-full rounded-lg" />
              </div>
            ) : contentQuery.error ? (
              <Alert variant="destructive">
                <AlertDescription className="font-mono text-xs">
                  读取失败：{(contentQuery.error as Error).message}
                </AlertDescription>
              </Alert>
            ) : contentQuery.data ? (
              <LineNumberedCode content={contentQuery.data.content} />
            ) : null
          ) : isReplay ? (
            archiveQuery.isFetching ? (
              <div className="space-y-2">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            ) : archiveQuery.error ? (
              <Alert variant="destructive">
                <AlertDescription className="font-mono text-xs">
                  归档元数据读取失败：{(archiveQuery.error as Error).message}
                </AlertDescription>
              </Alert>
            ) : archiveQuery.data ? (
              <div className="space-y-2.5">
                <div className="text-xs text-muted-foreground">
                  归档引用数：<span className="font-mono text-foreground">{archiveQuery.data.references.length}</span>
                </div>
                <div className="divide-y divide-border rounded-lg border border-border">
                  {archiveQuery.data.references.map((ref) => (
                    <div
                      key={`${ref.run_id}-${ref.event_id}-${ref.sequence}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-[11px]"
                    >
                      <span className="truncate text-foreground">{ref.run_id}</span>
                      <span className="shrink-0 text-muted-foreground">
                        #{ref.sequence} · {ref.event_id}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                暂无归档引用记录。
              </div>
            )
          ) : artifact.preview ? (
            <LineNumberedCode content={artifact.preview} />
          ) : (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              当前为本地演示模式，该 Artifact 未包含内联预览原文。
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
