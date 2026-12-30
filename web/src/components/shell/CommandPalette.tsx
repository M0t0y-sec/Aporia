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
  Settings2,
  SquareTerminal,
  Sun,
  Target,
} from 'lucide-react';
import { useMissionsQuery } from '@/api/queries';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import { useAporiaStore } from '@/store/useAporiaStore';

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    health,
    theme,
    liveSimActive,
    enterMission,
    setGlobalRoute,
    setNewMissionWizardOpen,
    toggleTheme,
    toggleLiveSim,
  } = useAporiaStore();
  const { missions } = useMissionsQuery();

  const run = (fn: () => void) => {
    setCommandPaletteOpen(false);
    fn();
  };

  return (
    <CommandDialog open={commandPaletteOpen} onOpenChange={setCommandPaletteOpen}>
      <CommandInput placeholder="搜索任务、视图或控制面命令…" />
      <CommandList>
        <CommandEmpty>未找到匹配的命令或任务。</CommandEmpty>

        <CommandGroup heading="快捷操作">
          <CommandItem onSelect={() => run(() => setNewMissionWizardOpen(true))}>
            <Plus />
            <span>新建授权作战任务</span>
            <CommandShortcut>向导</CommandShortcut>
          </CommandItem>
          {health.mode === 'fixture' && (
            <CommandItem onSelect={() => run(toggleLiveSim)}>
              <Radio />
              <span>{liveSimActive ? '暂停本地实时模拟流' : '开启本地实时模拟流'}</span>
              <CommandShortcut>Fixture</CommandShortcut>
            </CommandItem>
          )}
          <CommandItem onSelect={() => run(toggleTheme)}>
            {theme === 'dark' ? <Sun /> : <Moon />}
            <span>切换至{theme === 'dark' ? '浅色' : '深色'}模式</span>
            <CommandShortcut>Theme</CommandShortcut>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="作战与监控">
          <CommandItem onSelect={() => run(() => setGlobalRoute('dashboard'))}>
            <LayoutDashboard />
            <span>仪表盘</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('missions'))}>
            <Target />
            <span>作战任务</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('console'))}>
            <SquareTerminal />
            <span>对话指挥</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('findings'))}>
            <Bug />
            <span>漏洞发现</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('traffic'))}>
            <Activity />
            <span>HTTP 流量</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('approvals'))}>
            <CheckSquare />
            <span>拦截审批</span>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="平台">
          <CommandItem onSelect={() => run(() => setGlobalRoute('fleet'))}>
            <Cpu />
            <span>模型算力</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('knowledge'))}>
            <BookOpen />
            <span>知识库</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('benchmarks'))}>
            <FlaskConical />
            <span>评测基准</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('replay'))}>
            <History />
            <span>离线回放</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => setGlobalRoute('settings'))}>
            <Settings2 />
            <span>系统设置</span>
          </CommandItem>
        </CommandGroup>

        {missions.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="作战室">
              {missions.map((m) => (
                <CommandItem
                  key={m.mission_id}
                  onSelect={() => run(() => enterMission(m.mission_id, 'sessions'))}
                >
                  <Target />
                  <span className="truncate">{m.name}</span>
                  <CommandShortcut>E{m.epoch} · #{m.current_seq}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
