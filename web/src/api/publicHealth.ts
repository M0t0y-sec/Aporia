import type { SystemHealth } from '../types/aporia';

const components = ['go_control_plane', 'pi_bridge', 'sqlite_wal', 'docker_sandbox'];
const statusFields = [...components, 'mode', 'data_source', 'api_base_url', 'last_checked'];
const archiveFields = [...statusFields, 'run_count', 'trace_integrity'];
const timestamp = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/u;

function validMetadata(h: Record<string, unknown>): boolean {
  if (Object.hasOwn(h, 'api_base_url') && h.api_base_url !== '/api/v1') return false;
  if (!Object.hasOwn(h, 'last_checked')) return true;
  return typeof h.last_checked === 'string'
    && timestamp.test(h.last_checked)
    && Number.isFinite(Date.parse(h.last_checked));
}

// The original four-component response is a read-compatibility case.
export function hasPublicStatusFields(value: object): boolean {
  const h = value as Record<string, unknown>;
  const keys = Object.keys(h);
  if (!components.every(key => Object.hasOwn(h, key))) return false;
  if (!Object.hasOwn(h, 'mode')) return keys.length === components.length;
  return h.mode === 'live' && keys.every(key => statusFields.includes(key))
    && (!Object.hasOwn(h, 'data_source') || h.data_source === 'control_plane')
    && validMetadata(h);
}

type ArchiveStatus = Pick<SystemHealth, 'go_control_plane' | 'pi_bridge' | 'sqlite_wal' | 'docker_sandbox'> & {
  mode: 'replay';
};

export function isArchiveHealth(value: unknown): value is ArchiveStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const h = value as Record<string, unknown>;
  const keys = Object.keys(h);
  return keys.length === archiveFields.length && keys.every(key => archiveFields.includes(key))
    && h.mode === 'replay' && h.data_source === 'benchmark_archive' && h.go_control_plane === 'online'
    && h.pi_bridge === 'offline' && h.sqlite_wal === 'offline' && h.docker_sandbox === 'offline'
    && typeof h.run_count === 'number' && Number.isInteger(h.run_count) && h.run_count >= 0
    && (h.trace_integrity === 'sha256' || h.trace_integrity === 'legacy') && validMetadata(h);
}
