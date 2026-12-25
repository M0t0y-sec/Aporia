import { expect, test } from 'bun:test';
import { maskApiKey, publicProviderBaseURL, publicProviderProfile, readPublicConfig } from '../src/store/providerPrivacy.ts';

const marker = 'private-config-test-marker';
const incoming = {
  id: 'privacy-test', name: 'Example', protocol: 'openai', model: 'example',
  base_url: 'https://user:' + marker + '@example.invalid/v1?token=' + marker + '#' + marker,
  has_api_key: true, api_key_masked: marker, raw_api_key: marker, api_key: marker,
  last_error: 'test diagnostic ' + marker, headers: { Authorization: marker },
  timeout_sec: 42, is_default: false,
};

test('provider metadata discards credential carriers and keeps ordinary settings', () => {
  const safe = publicProviderProfile(incoming);
  expect(safe).toMatchObject({
    id: 'privacy-test', model: 'example', timeout_sec: 42, is_default: false,
    base_url: 'https://example.invalid/v1', has_api_key: true, api_key_masked: '••••••',
  });
  expect(JSON.stringify(safe)).not.toContain(marker);
  for (const field of ['raw_api_key', 'api_key', 'last_error', 'headers']) {
    expect(Object.hasOwn(safe, field)).toBe(false);
  }
  expect(publicProviderBaseURL('/proxy/v1')).toBe('/proxy/v1');
  expect(publicProviderBaseURL(undefined)).toBe('');
  expect(publicProviderBaseURL({ credential: marker })).toBe('');
  expect(publicProviderBaseURL('//u:' + marker + '@example.invalid/local?key=' + marker)).toBe('//example.invalid/local');
  expect(publicProviderProfile({ ...incoming, model: { private: marker } }).model).toBeUndefined();
  for (const key of ['x', 'xy', '1234567890', marker]) expect(maskApiKey(key)).toBe('••••••');
  expect(maskApiKey(' ')).toBe('');
  expect(publicProviderProfile({ ...incoming, has_api_key: false }).api_key_masked).toBe('');
  expect(publicProviderProfile({ ...incoming, protocol: 'ollama' }).api_key_masked).toBe('local (无需 Key)');
});

test('migrates a legacy label even without a raw-key field, preserving other settings', () => {
  const original = {
    llmProfiles: [{ id: 'old', has_api_key: true, api_key_masked: marker }],
    settings: { theme: 'dark' }, another_section: ['existing value'],
  };
  let contents = JSON.stringify(original);
  let writes = 0;
  const storage = { getItem: () => contents, setItem: (_k, v) => { contents = v; writes++; } };
  const first = readPublicConfig(storage, 'test');
  expect(first).toMatchObject({ settings: original.settings, another_section: original.another_section });
  expect(contents).not.toContain(marker);
  expect(readPublicConfig(storage, 'test')).toEqual(first);
  expect(writes).toBe(1);
  const reordered = { ...first, llmProfiles: [{ api_key_masked: '••••••', id: 'old', has_api_key: true }] };
  contents = JSON.stringify(reordered);
  expect(readPublicConfig(storage, 'test')).toEqual(first);
  expect(writes).toBe(1);
  const readOnly = { getItem: () => JSON.stringify(original), setItem: () => { throw new Error('read-only'); } };
  expect(readPublicConfig(readOnly, 'test')).toEqual(first);
});

test('import, edit, save and export use only public Provider metadata', async () => {
  const mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('unexpected network request'); };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } });
  try {
    const { useAporiaStore } = await import('../src/store/useAporiaStore.ts');
    const previous = useAporiaStore.getState();
    try {
      const profile = { ...previous.llmProfiles[0], ...incoming };
      previous.addLLMProfile({ ...profile, name: 'Created example' });
      const created = useAporiaStore.getState().llmProfiles.find(p => p.name === 'Created example');
      expect(created).toMatchObject({ base_url: 'https://example.invalid/v1', api_key_masked: '••••••' });
      expect(JSON.stringify(created)).not.toContain(marker);
      expect(previous.importConfigBundle(JSON.stringify({ llmProfiles: [profile] })).ok).toBe(true);
      useAporiaStore.getState().updateLLMProfile(profile.id, { raw_api_key: marker, model: 'edited' });
      const current = useAporiaStore.getState();
      const exported = JSON.parse(current.exportConfigBundle());
      expect(current.llmProfiles[0].model).toBe('edited');
      expect(exported.llmProfiles[0].api_key_masked).toBe('••••••');
      expect(mem.size).toBeGreaterThan(0);
      expect(requests).toBe(0);
      for (const text of [JSON.stringify(current.llmProfiles), JSON.stringify(exported.llmProfiles), ...mem.values()]) {
        expect(text).not.toContain(marker);
        expect(text).not.toContain('"raw_api_key"');
      }
    } finally {
      useAporiaStore.setState(previous, true);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else delete globalThis.window;
  }
});
