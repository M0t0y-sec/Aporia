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
const { STORAGE_KEY } = await import('../src/store/storage.ts');

beforeEach(() => {
  mem.clear();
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

test('addLLMProfile, updateLLMProfile, localStorage and exportConfigBundle never leak raw_api_key', () => {
  const secretAdd = 'sk-super-secret-add-999999';
  const secretUpd = 'sk-super-secret-upd-888888';
  const s = useAporiaStore.getState();

  s.addLLMProfile({
    name: 'Test Secret Provider',
    protocol: 'openai',
    base_url: 'https://example.invalid/v1',
    model: 'gpt-4.1-mini',
    raw_api_key: secretAdd,
    in_failover_pool: false,
    prefix_cache_enabled: true,
    context_window: 128000,
    auto_compact_enabled: true,
    auto_compact_threshold_pct: 75,
    compaction_strategy: 'artifact_spill_and_digest',
    keep_recent_turns: 6,
    thinking_type: '',
    reasoning_effort: '',
    max_tokens_field: '',
    max_output_tokens: 4096,
    timeout_sec: 60,
  });

  const created = useAporiaStore.getState().llmProfiles.find((p) => p.name === 'Test Secret Provider');
  expect(created).toBeTruthy();
  expect(created.health).toBe('unverified');
  expect('raw_api_key' in created).toBe(false);

  useAporiaStore.getState().updateLLMProfile(created.id, {
    raw_api_key: secretUpd,
    model: 'gpt-4.1',
  });

  const persistedRaw = mem.get(STORAGE_KEY) ?? '';
  const exportedRaw = useAporiaStore.getState().exportConfigBundle();

  expect(persistedRaw).not.toContain('raw_api_key');
  expect(persistedRaw).not.toContain(secretAdd);
  expect(persistedRaw).not.toContain(secretUpd);
  expect(exportedRaw).not.toContain('raw_api_key');
  expect(exportedRaw).not.toContain(secretAdd);
  expect(exportedRaw).not.toContain(secretUpd);
});

test('testLLMProfile and addMCPServer never fake ok/connected/latency in offline mode', () => {
  const s = useAporiaStore.getState();
  const profileId = s.llmProfiles[0].id;
  s.testLLMProfile(profileId);
  const tested = useAporiaStore.getState().llmProfiles.find((p) => p.id === profileId);
  expect(tested.health).not.toBe('ok');
  expect(tested.last_latency_ms).toBeUndefined();

  s.addMCPServer({
    name: 'offline-mcp-test',
    transport: 'stdio',
    endpoint: 'npx',
    args: '-y test-mcp',
    enabled: true,
    note: 'offline check',
  });
  const mcp = useAporiaStore.getState().mcpServers.find((m) => m.name === 'offline-mcp-test');
  expect(mcp.status).toBe('offline_unverified');
  expect(mcp.tool_count).toBe(0);
});
