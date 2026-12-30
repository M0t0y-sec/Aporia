import type { StateCreator } from 'zustand';
import { INITIAL_SYSTEM_HEALTH } from '../../data/fixtures';
import type { AporiaState, DensityMode, ThemeMode, UiSlice } from '../types';

const THEME_STORAGE_KEY = 'aporia.theme';

function readInitialTheme(): ThemeMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
    }
  } catch {
    // ignore storage access issues
  }
  return 'dark';
}

export const createUiSlice: StateCreator<AporiaState, [], [], UiSlice> = (set) => ({
  globalRoute: 'dashboard',
  activeMissionId: null,
  missionView: 'sessions',
  sidebarCollapsed: false,

  theme: readInitialTheme(),
  density: 'compact',
  liveSimActive: false,
  commandPaletteOpen: false,
  mainAgentOpen: false,
  newMissionWizardOpen: false,

  health: INITIAL_SYSTEM_HEALTH,
  healthProbing: true,
  sse: {
    state: 'offline_fixture',
    runId: null,
    lastSeq: null,
    lastEventAt: null,
  },

  setGlobalRoute: (route) => set({ globalRoute: route, activeMissionId: null }),
  enterMission: (missionId, view = 'sessions') =>
    set({ activeMissionId: missionId, missionView: view }),
  exitMission: () => set({ activeMissionId: null, globalRoute: 'missions' }),
  setMissionView: (view) => set({ missionView: view }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  toggleTheme: () =>
    set((s) => {
      const next: ThemeMode = s.theme === 'dark' ? 'light' : 'dark';
      if (typeof document !== 'undefined') {
        const root = document.documentElement;
        root.classList.add('theme-switching');
        root.classList.toggle('dark', next === 'dark');
        void root.offsetHeight;
        window.requestAnimationFrame(() => root.classList.remove('theme-switching'));
      }
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore quota errors
      }
      return { theme: next };
    }),

  toggleDensity: () =>
    set((s) => {
      const next: DensityMode = s.density === 'compact' ? 'comfortable' : 'compact';
      document.documentElement.setAttribute('data-density', next);
      return { density: next };
    }),

  toggleLiveSim: () => set((s) => ({ liveSimActive: !s.liveSimActive })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setMainAgentOpen: (open) => set({ mainAgentOpen: open }),
  setNewMissionWizardOpen: (open) => set({ newMissionWizardOpen: open }),
  setHealth: (health) => set({ health, healthProbing: false }),
  setHealthProbing: (healthProbing) => set({ healthProbing }),
  setSseStatus: (patch) => set((s) => ({ sse: { ...s.sse, ...patch } })),
});
