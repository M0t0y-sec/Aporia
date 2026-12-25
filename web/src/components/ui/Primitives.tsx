import type { ReactNode } from 'react';
import type {
  ApprovalRisk,
  FindingSeverity,
  MissionKind,
  MissionStatus,
  VerificationLevel,
} from '../../types/aporia';

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function cacheHitRate(cached: number, input: number): number {
  if (input <= 0) return 0;
  return Math.round((cached / input) * 100);
}

export function StatusDot({
  tone,
  pulse = false,
}: {
  tone: 'verified' | 'warning' | 'danger' | 'accent' | 'muted';
  pulse?: boolean;
}) {
  const colorMap = {
    verified: 'var(--sem-verified)',
    warning: 'var(--sem-warning)',
    danger: 'var(--sem-danger)',
    accent: 'var(--accent-primary)',
    muted: 'var(--text-muted)',
  };

  return (
    <span className="relative inline-flex h-2 w-2 shrink-0 items-center justify-center">
      {pulse && (
        <span
          className="absolute inline-flex h-full w-full rounded-full opacity-40 animate-ping"
          style={{ backgroundColor: colorMap[tone], animationDuration: '2.2s' }}
        />
      )}
      <span
        className="relative inline-flex h-2 w-2 rounded-full"
        style={{ backgroundColor: colorMap[tone] }}
      />
    </span>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  mono = false,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'verified' | 'warning' | 'danger';
  mono?: boolean;
}) {
  const styles: Record<string, { bg: string; color: string; border: string }> = {
    neutral: {
      bg: 'var(--bg-elevated)',
      color: 'var(--text-secondary)',
      border: 'var(--border-hairline)',
    },
    accent: {
      bg: 'var(--accent-soft)',
      color: 'var(--accent-primary)',
      border: 'var(--accent-border)',
    },
    verified: {
      bg: 'var(--sem-verified-soft)',
      color: 'var(--sem-verified)',
      border: 'transparent',
    },
    warning: {
      bg: 'var(--sem-warning-soft)',
      color: 'var(--sem-warning)',
      border: 'transparent',
    },
    danger: {
      bg: 'var(--sem-danger-soft)',
      color: 'var(--sem-danger)',
      border: 'transparent',
    },
  };

  const s = styles[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium leading-4 ${
        mono ? 'font-mono-num' : ''
      }`}
      style={{
        backgroundColor: s.bg,
        color: s.color,
        border: `1px solid ${s.border}`,
      }}
    >
      {children}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  const map: Record<FindingSeverity, { label: string; tone: 'danger' | 'warning' | 'neutral' }> = {
    critical: { label: 'CRITICAL', tone: 'danger' },
    high: { label: 'HIGH', tone: 'warning' },
    medium: { label: 'MEDIUM', tone: 'neutral' },
    low: { label: 'LOW', tone: 'neutral' },
    info: { label: 'INFO', tone: 'neutral' },
  };
  const cfg = map[severity];
  return (
    <Badge tone={cfg.tone} mono>
      {cfg.label}
    </Badge>
  );
}

export function RiskBadge({ risk }: { risk: ApprovalRisk }) {
  const tone =
    risk === 'CRITICAL'
      ? 'danger'
      : risk === 'HIGH'
        ? 'warning'
        : risk === 'MEDIUM'
          ? 'accent'
          : 'neutral';
  return (
    <Badge tone={tone} mono>
      {risk}
    </Badge>
  );
}

export function VerificationBadge({ level }: { level: VerificationLevel }) {
  const labels: Record<VerificationLevel, { text: string; tone: 'neutral' | 'warning' | 'verified' }> = {
    0: { text: 'L0 HYPOTHESIS', tone: 'neutral' },
    1: { text: 'L1 PROVENANCE', tone: 'neutral' },
    2: { text: 'L2 RECEIPT', tone: 'warning' },
    3: { text: 'L3 RETESTED', tone: 'verified' },
    4: { text: 'L4 REFUTED-OK', tone: 'verified' },
  };
  const cfg = labels[level];
  return (
    <Badge tone={cfg.tone} mono>
      {cfg.text}
    </Badge>
  );
}

export function MissionKindLabel(kind: MissionKind): string {
  switch (kind) {
    case 'web_blackbox':
      return 'Web Blackbox';
    case 'whitebox_audit':
      return 'Whitebox Audit';
    case 'binary_analysis':
      return 'Binary Analysis';
  }
}

export function MissionStatusIndicator({ status }: { status: MissionStatus }) {
  const map: Record<
    MissionStatus,
    { label: string; tone: 'verified' | 'warning' | 'danger' | 'muted'; pulse?: boolean }
  > = {
    running: { label: '运行中', tone: 'verified', pulse: true },
    awaiting_approval: { label: '待审批', tone: 'warning', pulse: true },
    paused: { label: '已暂停', tone: 'muted' },
    completed: { label: '已完成', tone: 'verified' },
    aborted: { label: '已熔断', tone: 'danger' },
  };
  const cfg = map[status];
  return (
    <span className="inline-flex items-center gap-2 text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
      <StatusDot tone={cfg.tone} pulse={cfg.pulse} />
      {cfg.label}
    </span>
  );
}

export function CoverageRing({
  pct,
  size = 24,
  stroke = 2.5,
}: {
  pct: number;
  size?: number;
  stroke?: number;
}) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="var(--border-hairline)"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={clamped >= 75 ? 'var(--accent-primary)' : 'var(--text-primary)'}
        strokeWidth={stroke}
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AporiaLogo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="26"
        height="26"
        rx="8"
        fill="var(--bg-surface)"
        stroke="var(--border-hairline)"
        strokeWidth="1.2"
      />
      {/* Aporia "悖隙" split-prism mark: deep ink facets separated by #10a37f fissure */}
      <path
        d="M8.5 20L13.1 8.2"
        stroke="var(--text-primary)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M19.5 20L14.9 8.2"
        stroke="var(--text-primary)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M14 6.5V21.5"
        stroke="var(--accent-primary)"
        strokeWidth="1.4"
        strokeDasharray="2.5 2"
        strokeLinecap="round"
      />
      <path
        d="M10.4 16H17.6"
        stroke="var(--accent-primary)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
