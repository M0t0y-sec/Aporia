import { create } from 'zustand';
import { createConfigSlice } from './slices/configSlice';
import { createMissionSlice } from './slices/missionSlice';
import { createOpsSlice } from './slices/opsSlice';
import { createUiSlice } from './slices/uiSlice';
import type { AporiaState } from './types';

export type {
  AporiaState,
  DensityMode,
  GlobalRoute,
  MissionSubView,
  SseStatusSnapshot,
  ThemeMode,
} from './types';

export const useAporiaStore = create<AporiaState>()((...a) => ({
  ...createUiSlice(...a),
  ...createMissionSlice(...a),
  ...createOpsSlice(...a),
  ...createConfigSlice(...a),
}));
