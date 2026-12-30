import { useState } from 'react';
import { ArrowUp, Bot, ShieldCheck, Sparkles, User } from 'lucide-react';
import { toast } from 'sonner';
import { postSessionSteer } from '@/api/client';
import { useMissionSessionsQuery, useMissionsQuery } from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/Primitives';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAporiaStore } from '@/store/useAporiaStore';

const STARTERS = [
  '汇总当前所有任务的 L3/L4 实锤漏洞与待审批风险',
  '为什么当前任务中有假设被 parked 挂起了？',
  '请为最新高危证据生成复测核验说明',
];

export function ConsoleChatView() {
  const { health, settings, mainAgentMessages, sendHumanGuidance, enterMission } =
    useAporiaStore();
  const { missions, isLive } = useMissionsQuery();
  const [selectedMissionId, setSelectedMissionId] = useState('');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const activeMission =
    missions.find((m) => m.mission_id === selectedMissionId) ?? missions[0];
  const { sessions } = useMissionSessionsQuery(
    activeMission?.mission_id ?? null,
    activeMission?.run_id,
  );
  const isReplay = health.mode === 'replay';

  const submitMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !activeMission || isReplay) return;

    if (isLive) {
      const targetSession =
        sessions.find(
          (s) => s.mission_id === activeMission.mission_id && s.role === 'main',
        ) ?? sessions.find((s) => s.mission_id === activeMission.mission_id);
      const sessionId = targetSession?.session_id ?? 'main';
      setSending(true);
      try {
        await postSessionSteer(
          activeMission.run_id,
          sessionId,
          trimmed,
          settings.api_base_url,
        );
        setInput('');
        toast.success(`已向 ${activeMission.name} (${sessionId}) 下发指令`);
      } catch (err) {
        toast.error(`下发失败：${(err as Error).message}`);
      } finally {
        setSending(false);
      }
      return;
    }

    sendHumanGuidance(trimmed, activeMission.mission_id);
    setInput('');
    toast.success(`已在本地演示会话追加指令（${activeMission.name}）`);
  };

  const handleSend = () => {
    void submitMessage(input);
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-background">
      {/* Left Mission Context List */}
      <aside className="pane-scroll hidden h-full w-[248px] shrink-0 flex-col border-r border-border bg-sidebar p-3 md:flex">
        <div className="mb-2 px-2 text-[11px] font-medium text-muted-foreground">
          任务指挥信道
        </div>
        <div className="space-y-1">
          {missions.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
              {isLive ? 'Live 控制面暂无任务。' : '暂无任务。'}
            </div>
          ) : (
            missions.map((m) => {
              const active = m.mission_id === activeMission?.mission_id;
              return (
                <button
                  key={m.mission_id}
                  type="button"
                  onClick={() => setSelectedMissionId(m.mission_id)}
                  className={cn(
                    'w-full rounded-md px-2.5 py-2 text-left transition-colors cursor-pointer',
                    active
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <div className="truncate text-xs font-medium text-foreground">
                    {m.name}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                    E{m.epoch} · seq #{m.current_seq}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Command Console */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-6 py-3">
          <div className="flex items-center gap-2.5">
            <Sparkles className="size-4 text-emerald-500" />
            <div>
              <h1 className="text-sm font-semibold text-foreground">
                MainAgent 指挥控制台
              </h1>
              <p className="font-mono text-[11px] text-muted-foreground">
                当前绑定：{activeMission?.name ?? '未选择任务'} · 指令写入不可变 EventLog
              </p>
            </div>
          </div>

          {activeMission && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => enterMission(activeMission.mission_id, 'sessions')}
            >
              进入完整作战室 →
            </Button>
          )}
        </div>

        <div className="pane-scroll flex-1 px-6 py-6">
          <div className="mx-auto max-w-3xl space-y-4">
            {mainAgentMessages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  'flex',
                  msg.sender === 'human' ? 'justify-end' : 'justify-start',
                )}
              >
                <div
                  className={cn(
                    'max-w-[85%] rounded-xl px-4 py-3',
                    msg.sender === 'human'
                      ? 'bg-primary text-primary-foreground'
                      : msg.sender === 'system'
                        ? 'border border-border bg-muted/50 text-foreground'
                        : 'border border-border bg-card text-foreground',
                  )}
                >
                  <div className="mb-1 flex items-center justify-between gap-4 text-[10px] opacity-75">
                    <span className="inline-flex items-center gap-1.5 font-medium uppercase">
                      {msg.sender === 'human' ? (
                        <User className="size-3" />
                      ) : (
                        <Bot className="size-3" />
                      )}
                      {msg.sender === 'human'
                        ? 'Operator'
                        : msg.sender === 'system'
                          ? 'Guardrail'
                          : 'MainAgent'}
                    </span>
                    <span className="font-mono tabular-nums">{msg.timestamp}</span>
                  </div>
                  <p className="text-xs leading-relaxed">{msg.text}</p>
                  {(msg.mission_name ||
                    (msg.injected_fact_id && msg.sender === 'human')) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {msg.mission_name && (
                        <Badge tone="neutral" mono>
                          {msg.mission_name}
                        </Badge>
                      )}
                      {msg.injected_fact_id && msg.sender === 'human' && (
                        <Badge tone="accent" mono>
                          fact:{msg.injected_fact_id}
                        </Badge>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="shrink-0 border-t border-border bg-background px-6 py-4">
          <div className="mx-auto max-w-3xl space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {STARTERS.map((s) => (
                <Button
                  key={s}
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isReplay || sending || !activeMission}
                  onClick={() => void submitMessage(s)}
                  className="h-6 rounded-full px-2.5 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  {s}
                </Button>
              ))}
            </div>

            {isReplay && (
              <Alert variant="warning" className="py-2">
                <AlertDescription className="text-xs">
                  Replay 只读归档模式禁止下发纠偏指令；请切换至 Live 控制面或离线演示模式。
                </AlertDescription>
              </Alert>
            )}

            <div className="flex items-end gap-2 rounded-xl border border-border bg-card p-2 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
              <Textarea
                rows={1}
                disabled={isReplay || sending || !activeMission}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={
                  isReplay
                    ? 'Replay 只读归档模式禁止发送纠偏指令…'
                    : '输入指令与 MainAgent 协同作战（Enter 发送，Shift+Enter 换行）…'
                }
                className="max-h-36 min-h-[36px] flex-1 resize-none border-0 bg-transparent px-2 py-1.5 text-xs shadow-none focus-visible:ring-0"
              />
              <Button
                type="button"
                size="icon"
                disabled={
                  isReplay || sending || !activeMission || !input.trim()
                }
                onClick={handleSend}
                className="size-8 shrink-0 rounded-lg"
                aria-label="发送指令"
              >
                <ArrowUp className="size-4" />
              </Button>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <ShieldCheck className="size-3.5 text-emerald-500" />
              <span>
                MainAgent 无直接工具执行权限，所有探测请求均交由 Go 控制面授权与沙箱 Worker 执行。
              </span>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
