import { useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Link2,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useAporiaStore } from '../store/useAporiaStore';
import type { TrafficExchange } from '../types/aporia';
import { Badge, StatusDot } from '../components/ui/Primitives';

const METHODS = ['ALL', 'GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;
const STATUS_BANDS = ['ALL', '2xx', '3xx', '4xx', '5xx'] as const;

function statusToneColor(code: number): string {
  if (code >= 500) return 'var(--sem-danger)';
  if (code >= 400) return 'var(--sem-warning)';
  if (code >= 300) return 'var(--accent-primary)';
  return 'var(--sem-verified)';
}

export function TrafficInspectorView({ missionId }: { missionId?: string }) {
  const { traffic, liveSimActive, enterMission } = useAporiaStore();
  const [query, setQuery] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('ALL');
  const [statusBand, setStatusBand] = useState<(typeof STATUS_BANDS)[number]>('ALL');
  const [selectedId, setSelectedId] = useState<string>(traffic[0]?.flow_id ?? '');
  const [copiedCurl, setCopiedCurl] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return traffic.filter((t) => {
      if (missionId && t.mission_id !== missionId) return false;
      if (method !== 'ALL' && t.method !== method) return false;
      if (statusBand !== 'ALL') {
        const prefix = statusBand[0];
        if (!String(t.status_code).startsWith(prefix)) return false;
      }
      if (!q) return true;
      return (
        t.host.toLowerCase().includes(q) ||
        t.path.toLowerCase().includes(q) ||
        t.response_raw.toLowerCase().includes(q) ||
        t.worker_id.toLowerCase().includes(q)
      );
    });
  }, [method, missionId, query, statusBand, traffic]);

  const selected: TrafficExchange | null =
    filtered.find((f) => f.flow_id === selectedId) ?? filtered[0] ?? null;

  const copyAsCurl = (flow: TrafficExchange) => {
    const cmd = `curl -i -X ${flow.method} "https://${flow.host}${flow.path}" -H "X-Aporia-Flow: ${flow.flow_id}"`;
    navigator.clipboard?.writeText(cmd);
    setCopiedCurl(true);
    window.setTimeout(() => setCopiedCurl(false), 1500);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Top Burp/ARTEX Filter Bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 Host / Path / Worker..."
              className="h-8 w-60 pl-8 pr-3 text-[12px] ui-radius"
              style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
            />
          </div>

          <div
            className="flex items-center rounded-full p-0.5"
            style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
          >
            {METHODS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className="rounded-full px-2.5 py-1 font-mono-num text-[11px] font-medium"
                style={{
                  backgroundColor: method === m ? 'var(--cta-bg)' : 'transparent',
                  color: method === m ? 'var(--cta-fg)' : 'var(--text-muted)',
                }}
              >
                {m}
              </button>
            ))}
          </div>

          <div
            className="flex items-center rounded-full p-0.5"
            style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-hairline)' }}
          >
            {STATUS_BANDS.map((sb) => (
              <button
                key={sb}
                type="button"
                onClick={() => setStatusBand(sb)}
                className="rounded-full px-2.5 py-1 font-mono-num text-[11px] font-medium"
                style={{
                  backgroundColor: statusBand === sb ? 'var(--cta-bg)' : 'transparent',
                  color: statusBand === sb ? 'var(--cta-fg)' : 'var(--text-muted)',
                }}
              >
                {sb}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          <StatusDot tone={liveSimActive ? 'accent' : 'verified'} pulse={liveSimActive} />
          <Activity size={13} />
          <span>{filtered.length} 条录制交互 · SHA-256 脱敏存证</span>
        </div>
      </div>

      {/* Upper Table (50%) + Lower Split Raw HTTP Inspector (50%) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* HTTP Flows Table */}
        <div className="pane-scroll h-[46%] border-b" style={{ borderColor: 'var(--border-hairline)' }}>
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10">
              <tr
                className="border-b label-meta"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
              >
                <th className="px-4 py-2.5">Seq</th>
                <th className="px-3 py-2.5">Method</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Host &amp; Path</th>
                <th className="px-3 py-2.5">Identity</th>
                <th className="px-3 py-2.5">Worker</th>
                <th className="px-3 py-2.5 text-right">Size</th>
                <th className="px-4 py-2.5 text-right">Latency</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((flow) => {
                const active = selected?.flow_id === flow.flow_id;
                return (
                  <tr
                    key={flow.flow_id}
                    onClick={() => setSelectedId(flow.flow_id)}
                    className="cursor-pointer border-b font-mono-num text-[12px]"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                    }}
                  >
                    <td className="px-4 py-2" style={{ color: 'var(--text-muted)' }}>
                      #{flow.seq}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className="px-1.5 py-0.5 text-[10px] font-semibold ui-radius"
                        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                      >
                        {flow.method}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-semibold" style={{ color: statusToneColor(flow.status_code) }}>
                      {flow.status_code}
                    </td>
                    <td className="max-w-[420px] truncate px-3 py-2">
                      <span style={{ color: 'var(--text-muted)' }}>{flow.host}</span>
                      <span style={{ color: 'var(--text-primary)' }}>{flow.path}</span>
                      {flow.linked_finding_id && (
                        <span className="ml-2">
                          <Badge tone="verified" mono>
                            {flow.linked_finding_id}
                          </Badge>
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2" style={{ color: 'var(--text-secondary)' }}>
                      {flow.identity_role}
                    </td>
                    <td className="px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                      {flow.worker_id}
                    </td>
                    <td className="px-3 py-2 text-right" style={{ color: 'var(--text-secondary)' }}>
                      {flow.resp_bytes} B
                    </td>
                    <td className="px-4 py-2 text-right" style={{ color: 'var(--text-muted)' }}>
                      {flow.latency_ms} ms
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Lower Split Request / Response Raw Viewer */}
        {selected ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-5 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="flex flex-wrap items-center gap-2.5 font-mono-num text-[11px]">
                <Badge tone="verified" mono>
                  <ShieldCheck size={12} />
                  sha256:{selected.artifact_hash.slice(0, 14)}… ({selected.redaction_state})
                </Badge>
                <span style={{ color: 'var(--text-secondary)' }}>
                  {selected.flow_id} · {selected.timestamp}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {selected.linked_finding_id && (
                  <button
                    type="button"
                    onClick={() => enterMission(selected.mission_id, 'findings')}
                    className="flex h-7 items-center gap-1.5 px-2.5 text-[11px] font-medium ui-radius"
                    style={{ backgroundColor: 'var(--sem-verified-soft)', color: 'var(--sem-verified)' }}
                  >
                    <Link2 size={12} />
                    查看关联证据 {selected.linked_finding_id}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => copyAsCurl(selected)}
                  className="flex h-7 items-center gap-1.5 px-2.5 text-[11px] font-medium ui-radius interactive-surface"
                  style={{ border: '1px solid var(--border-hover)', color: 'var(--text-primary)' }}
                >
                  {copiedCurl ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCurl ? '已复制 cURL' : '复制 cURL'}
                </button>
              </div>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-1 divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="pane-scroll p-4">
                <div className="mb-2 label-meta">Raw HTTP Request</div>
                <pre
                  className="whitespace-pre-wrap p-3.5 font-mono-num text-[12px] leading-[1.6] ui-radius"
                  style={{ backgroundColor: 'var(--bg-code)', color: '#e4e4e7' }}
                >
                  {selected.request_raw}
                </pre>
              </div>
              <div className="pane-scroll p-4">
                <div className="mb-2 label-meta">Raw HTTP Response</div>
                <pre
                  className="whitespace-pre-wrap p-3.5 font-mono-num text-[12px] leading-[1.6] ui-radius"
                  style={{ backgroundColor: 'var(--bg-code)', color: '#d4d4d8' }}
                >
                  {selected.response_raw}
                </pre>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            没有匹配的 MITM 流量记录。
          </div>
        )}
      </div>
    </div>
  );
}
