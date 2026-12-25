import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bug,
  CheckSquare,
  Cpu,
  FlaskConical,
  History,
  LayoutDashboard,
  Moon,
  Plus,
  Radio,
  Search,
  Settings2,
  SquareTerminal,
  Target,
} from 'lucide-react';
import { useAporiaStore } from '../../store/useAporiaStore';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: typeof Target;
  action: () => void;
}

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    missions,
    liveSimActive,
    enterMission,
    setGlobalRoute,
    setNewMissionWizardOpen,
    toggleTheme,
    toggleLiveSim,
  } = useAporiaStore();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: 'new-mission',
        group: '操作',
        label: '新建授权作战任务 (Mission & RoE 向导)',
        icon: Plus,
        action: () => setNewMissionWizardOpen(true),
      },
      {
        id: 'toggle-sim',
        group: '操作',
        label: liveSimActive ? '暂停实时模拟流' : '开启实时模拟流（模拟 Worker 与 MITM 捕获）',
        icon: Radio,
        action: toggleLiveSim,
      },
      {
        id: 'toggle-theme',
        group: '外观',
        label: '切换深色 / 浅色模式',
        icon: Moon,
        action: toggleTheme,
      },
      {
        id: 'nav-dashboard',
        group: '工作台',
        label: '总览仪表盘 (Dashboard)',
        icon: LayoutDashboard,
        action: () => setGlobalRoute('dashboard'),
      },
      {
        id: 'nav-console',
        group: '工作台',
        label: 'MainAgent 对话指挥控制台',
        icon: SquareTerminal,
        action: () => setGlobalRoute('console'),
      },
      {
        id: 'nav-missions',
        group: '工作台',
        label: '作战任务矩阵 (Missions)',
        icon: Target,
        action: () => setGlobalRoute('missions'),
      },
      {
        id: 'nav-findings',
        group: '工作台',
        label: '全局漏洞证据总库 (Findings)',
        icon: Bug,
        action: () => setGlobalRoute('findings'),
      },
      {
        id: 'nav-traffic',
        group: '工作台',
        label: 'MITM HTTP 流量监测 (Traffic)',
        icon: Activity,
        action: () => setGlobalRoute('traffic'),
      },
      {
        id: 'nav-approvals',
        group: '工作台',
        label: 'Fail-Closed 审批中心',
        icon: CheckSquare,
        action: () => setGlobalRoute('approvals'),
      },
      {
        id: 'nav-knowledge',
        group: '引擎',
        label: '专家知识与溯源库',
        icon: BookOpen,
        action: () => setGlobalRoute('knowledge'),
      },
      {
        id: 'nav-fleet',
        group: '引擎',
        label: '模型配置与算力调度池 (添加/切换 LLM)',
        icon: Cpu,
        action: () => setGlobalRoute('fleet'),
      },
      {
        id: 'nav-settings',
        group: '引擎',
        label: '系统设置、MCP 服务器与自定义拦截规则',
        icon: Settings2,
        action: () => setGlobalRoute('settings'),
      },
      {
        id: 'nav-benchmarks',
        group: '引擎',
        label: '评测基准与契约门禁 (Benchmarks · 12 场景)',
        icon: FlaskConical,
        action: () => setGlobalRoute('benchmarks'),
      },
      {
        id: 'nav-replay',
        group: '引擎',
        label: '离线 Trace Replay 与前缀缓存诊断',
        icon: History,
        action: () => setGlobalRoute('replay'),
      },
    ];

    for (const m of missions) {
      list.push({
        id: `mission-${m.mission_id}`,
        group: '作战室',
        label: `进入实时会话 · ${m.name}`,
        hint: `E${m.epoch} · #${m.current_seq}`,
        icon: Target,
        action: () => enterMission(m.mission_id, 'sessions'),
      });
    }
    return list;
  }, [
    enterMission,
    liveSimActive,
    missions,
    setGlobalRoute,
    setNewMissionWizardOpen,
    toggleLiveSim,
    toggleTheme,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, commandPaletteOpen]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCommandPaletteOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((idx) => (idx + 1) % Math.max(1, filtered.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((idx) => (idx - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length));
      } else if (e.key === 'Enter' && filtered[selectedIndex]) {
        e.preventDefault();
        filtered[selectedIndex].action();
        setCommandPaletteOpen(false);
        setQuery('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commandPaletteOpen, filtered, selectedIndex, setCommandPaletteOpen]);

  if (!commandPaletteOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-[14vh] p-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="animate-overlay-in w-full max-w-xl overflow-hidden surface-glass ui-radius"
        style={{
          border: '1px solid var(--border-hover)',
          boxShadow: 'var(--shadow-overlay)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-3 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <Search size={16} style={{ color: 'var(--text-muted)' }} />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务、流量、漏洞或控制面命令..."
            className="flex-1 bg-transparent text-[14px] outline-none"
          />
          <kbd
            className="font-mono-num text-[11px] px-1.5 py-0.5 ui-radius"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
          >
            ESC
          </kbd>
        </div>

        <div className="pane-scroll max-h-80 p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              未找到匹配命令
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    item.action();
                    setCommandPaletteOpen(false);
                    setQuery('');
                  }}
                  className="flex w-full items-center justify-between px-3 py-2.5 text-left ui-radius"
                  style={{
                    backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <span className="flex items-center gap-3">
                    <Icon
                      size={15}
                      style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                    />
                    <span className="text-[13px] font-medium">{item.label}</span>
                  </span>
                  <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {item.hint ?? item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
