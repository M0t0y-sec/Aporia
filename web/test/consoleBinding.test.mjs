import { beforeEach, expect, test } from 'bun:test';

const mem = new Map();
const mockStorage = {
  getItem: (k) => mem.get(k) ?? null,
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => { mem.clear(); },
};
globalThis.localStorage = mockStorage;
globalThis.window = { localStorage: mockStorage };

const { useAporiaStore } = await import('../src/store/useAporiaStore.ts');

beforeEach(() => {
  useAporiaStore.setState({
    health: {
      mode: 'fixture',
      data_source: 'local_fixture',
      go_control_plane: 'offline_fixture',
      pi_bridge: 'mock_only',
      sqlite_wal: 'offline',
      docker_sandbox: 'disabled_v01',
      api_base_url: '/api/v1',
      last_checked: '2026-12-25T10:00:00.000Z',
    },
  });
});

test('sendHumanGuidance binds strictly to the selected targetMissionId', () => {
  const before = useAporiaStore.getState().missions;
  expect(before.length).toBeGreaterThanOrEqual(2);
  const firstMission = before[0];
  const secondMission = before[1];
  const firstSeqBefore = firstMission.current_seq;
  const secondSeqBefore = secondMission.current_seq;

  useAporiaStore.getState().sendHumanGuidance('优先核验第二个任务的鉴权边界', secondMission.mission_id);

  const after = useAporiaStore.getState().missions;
  const afterFirst = after.find((m) => m.mission_id === firstMission.mission_id);
  const afterSecond = after.find((m) => m.mission_id === secondMission.mission_id);
  const lastMsg = useAporiaStore.getState().mainAgentMessages.at(-1);

  expect(afterFirst.current_seq).toBe(firstSeqBefore);
  expect(afterSecond.current_seq).toBe(secondSeqBefore + 1);
  expect(lastMsg.mission_id).toBe(secondMission.mission_id);
  expect(lastMsg.mission_name).toBe(secondMission.name);
});

test('live mode blocks fake local seq increments and fakeSha256 writes in store mutators', () => {
  useAporiaStore.setState({
    health: {
      mode: 'live',
      data_source: 'control_plane',
      go_control_plane: 'online',
      pi_bridge: 'ready',
      sqlite_wal: 'healthy',
      docker_sandbox: 'active',
      api_base_url: '/api/v1',
      last_checked: '2026-12-25T10:00:00.000Z',
    },
  });

  const target = useAporiaStore.getState().missions[0];
  const seqBefore = target.current_seq;
  const idsBefore = target.identities.length;

  useAporiaStore.getState().toggleMissionPause(target.mission_id);
  useAporiaStore.getState().sendHumanGuidance('live should not fabricate seq', target.mission_id);
  useAporiaStore.getState().addMissionIdentity(target.mission_id, {
    role: 'user_a',
    label: 'should_block',
    expiresAt: '2026-12-30T00:00:00Z',
  });

  const after = useAporiaStore.getState().missions[0];
  expect(after.current_seq).toBe(seqBefore);
  expect(after.identities.length).toBe(idsBefore);
});
