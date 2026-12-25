import { useState } from 'react';
import { ArrowUp, Bot, ShieldCheck, Sparkles, User } from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import { Badge } from '../components/ui/Primitives';

const STARTERS = [
  '汇总当前所有任务的 L3/L4 实锤漏洞与待审批风险',
  '为什么 FinCore-Prod-Web 的 hyp-004 被 parked 挂起了？',
  '请为 Payments-Whitebox 的 SQL 注入证据生成复测核验说明',
];

export function ConsoleChatView() {
  const { missions, mainAgentMessages, sendHumanGuidance, enterMission } = useAporiaStore();
  const [selectedMissionId, setSelectedMissionId] = useState(missions[0]?.mission_id ?? '');
  const [input, setInput] = useState('');

  const activeMission = missions.find((m) => m.mission_id === selectedMissionId) ?? missions[0];

  const handleSend = () => {
    if (!input.trim()) return;
    sendHumanGuidance(input);
    setInput('');
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Left Conversation / Mission Context List */}
      <aside
        className="pane-scroll hidden h-full w-[264px] shrink-0 flex-col border-r p-3 md:flex"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="mb-2 px-2 label-meta">任务指挥信道</div>
        <div className="space-y-1">
          {missions.map((m) => {
            const active = m.mission_id === activeMission?.mission_id;
            return (
              <button
                key={m.mission_id}
                type="button"
                onClick={() => setSelectedMissionId(m.mission_id)}
                className="w-full p-2.5 text-left ui-radius interactive-surface"
                style={{
                  backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                  border: `1px solid ${active ? 'var(--border-hover)' : 'transparent'}`,
                }}
              >
                <div className="text-[13px] font-medium">{m.name}</div>
                <div className="mt-1 font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  E{m.epoch} · seq #{m.current_seq}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Full-Screen Command Console */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
        <div
          className="flex shrink-0 items-center justify-between border-b px-6 py-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2.5">
            <Sparkles size={15} style={{ color: 'var(--accent-primary)' }} />
            <div>
              <div className="text-[14px] font-semibold">MainAgent 指挥控制台</div>
              <div className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                当前绑定任务：{activeMission?.name} · 所有人工指令写入不可变 EventLog
              </div>
            </div>
          </div>

          {activeMission && (
            <button
              type="button"
              onClick={() => enterMission(activeMission.mission_id, 'sessions')}
              className="h-8 px-3 text-[12px] font-medium ui-radius interactive-surface hover:bg-[var(--bg-elevated)]"
              style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-primary)' }}
            >
              进入完整作战室 →
            </button>
          )}
        </div>

        <div className="pane-scroll flex-1 px-6 py-6">
          <div className="mx-auto max-w-3xl space-y-4">
            {mainAgentMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.sender === 'human' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className="max-w-[85%] p-4 ui-radius"
                  style={{
                    backgroundColor:
                      msg.sender === 'human'
                        ? 'var(--cta-bg)'
                        : msg.sender === 'system'
                          ? 'var(--bg-elevated)'
                          : 'var(--bg-surface)',
                    color: msg.sender === 'human' ? 'var(--cta-fg)' : 'var(--text-primary)',
                    border: msg.sender === 'human' ? 'none' : '1px solid var(--border-hairline)',
                  }}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-4 text-[10px] opacity-75">
                    <span className="inline-flex items-center gap-1.5 font-semibold uppercase">
                      {msg.sender === 'human' ? <User size={11} /> : <Bot size={11} />}
                      {msg.sender === 'human' ? 'Operator' : msg.sender === 'system' ? 'Guardrail' : 'MainAgent'}
                    </span>
                    <span className="font-mono-num">{msg.timestamp}</span>
                  </div>
                  <p className="text-[13px] leading-[1.6]">{msg.text}</p>
                  {msg.injected_fact_id && msg.sender === 'human' && (
                    <div className="mt-2">
                      <Badge tone="accent" mono>fact:{msg.injected_fact_id}</Badge>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          className="shrink-0 border-t px-6 py-4"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="mx-auto max-w-3xl space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => sendHumanGuidance(s)}
                  className="rounded-full px-3 py-1 text-[11px] interactive-surface hover:bg-[var(--bg-hover)]"
                  style={{ border: '1px solid var(--border-hairline)', color: 'var(--text-secondary)' }}
                >
                  {s}
                </button>
              ))}
            </div>

            <div
              className="flex items-end gap-2 p-2 ui-radius"
              style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hover)' }}
            >
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="输入指令与 MainAgent 协同作战（Enter 发送，Shift+Enter 换行）..."
                className="max-h-36 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] outline-none"
              />
              <button
                type="button"
                disabled={!input.trim()}
                onClick={handleSend}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:opacity-30"
                style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
              >
                <ArrowUp size={15} />
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <ShieldCheck size={12} style={{ color: 'var(--sem-verified)' }} />
              <span>MainAgent 无直接工具执行权限，所有探测请求均交由 Go 控制面授权与沙箱 Worker 执行。</span>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
