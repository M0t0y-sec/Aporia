import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge as UiBadge, type badgeVariants } from '@/components/ui/badge';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import type {
  ApprovalRisk,
  FindingSeverity,
  Mission,
  MissionKind,
  MissionStatus,
  StorageEvent,
  VerificationLevel,
} from '../../types/aporia';

export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function cacheHitRate(cached: number, input: number): number {
  if (input <= 0) return 0;
  return Math.round((cached / input) * 100);
}

/** Terminal mission states where pause/resume/abort controls must be hidden or disabled. */
export function isTerminalMissionStatus(status: MissionStatus | string | undefined | null): boolean {
  return status === 'failed' || status === 'completed' || status === 'aborted';
}

/**
 * Extracts the most recent backend failure / abort reason from mission metadata
 * or persisted EventLog entries (`mission.status_changed`, `mission.failed`, `controller.*`).
 */
export function getMissionFailureReason(
  mission: Pick<Mission, 'status' | 'events' | 'failure_reason' | 'last_error' | 'status_reason'>,
  extraEvents?: StorageEvent[],
): string | null {
  if (typeof mission.status_reason === 'string' && mission.status_reason.trim()) {
    return mission.status_reason.trim();
  }
  if (typeof mission.failure_reason === 'string' && mission.failure_reason.trim()) {
    return mission.failure_reason.trim();
  }
  if (typeof mission.last_error === 'string' && mission.last_error.trim()) {
    return mission.last_error.trim();
  }

  const combined = [...(extraEvents ?? []), ...(mission.events ?? [])];
  if (combined.length === 0) return null;

  combined.sort((a, b) => (b.sequence ?? 0) - (a.sequence ?? 0));
  for (const ev of combined) {
    const type = ev.event_type ?? '';
    const p = ev.payload ?? {};
    const status = typeof p.status === 'string' ? p.status : '';
    const matchesFailure =
      (type === 'mission.status_changed' && (status === 'failed' || status === 'aborted')) ||
      type === 'mission.failed' ||
      type.startsWith('controller.');
    if (!matchesFailure) continue;

    for (const key of ['reason', 'error', 'message', 'detail'] as const) {
      const val = p[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
  }
  return null;
}

export function SandboxOfflineBanner({ compact = false }: { compact?: boolean }) {
  return (
    <Alert variant="warning" className={cn(compact && 'py-2 text-[11px]')}>
      <AlertTriangle className="size-4" />
      <AlertDescription className={cn(compact && 'text-[11px]')}>
        当前沙箱离线，仅支持 HTTP 探测，命令执行工具将不可用，请启动 Docker 或以{' '}
        <code className="rounded bg-amber-500/15 px-1 py-0.5 font-mono text-[11px]">
          -lab-local
        </code>{' '}
        启动后端
      </AlertDescription>
    </Alert>
  );
}

export function StatusDot({
  tone,
  pulse = false,
}: {
  tone: 'verified' | 'warning' | 'danger' | 'accent' | 'muted' | string;
  pulse?: boolean;
}) {
  const colorMap: Record<string, string> = {
    verified: 'var(--sem-verified)',
    warning: 'var(--sem-warning)',
    danger: 'var(--sem-danger)',
    accent: 'var(--accent-primary)',
    muted: 'var(--text-muted)',
  };
  const dotColor = colorMap[tone] ?? 'var(--text-muted)';

  return (
    <span className="relative inline-flex h-2 w-2 shrink-0 items-center justify-center">
      {pulse && (
        <span
          className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-45"
          style={{ backgroundColor: dotColor, animationDuration: '2.2s' }}
        />
      )}
      <span
        className="relative inline-flex h-2 w-2 rounded-full"
        style={{ backgroundColor: dotColor }}
      />
    </span>
  );
}

type UiBadgeVariant = VariantProps<typeof badgeVariants>['variant'];

const TONE_TO_VARIANT: Record<string, UiBadgeVariant> = {
  neutral: 'secondary',
  accent: 'success',
  verified: 'success',
  warning: 'warning',
  danger: 'destructive',
};

export function Badge({
  children,
  tone = 'neutral',
  mono = false,
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'verified' | 'warning' | 'danger' | string;
  mono?: boolean;
  className?: string;
}) {
  const variant = TONE_TO_VARIANT[tone] ?? 'secondary';
  return (
    <UiBadge
      variant={variant}
      className={cn('rounded-full px-2 py-0.5', mono && 'font-mono tabular-nums', className)}
    >
      {children}
    </UiBadge>
  );
}

export function SeverityBadge({ severity }: { severity: FindingSeverity | string }) {
  const map: Record<string, { label: string; tone: 'danger' | 'warning' | 'neutral' }> = {
    critical: { label: 'CRITICAL', tone: 'danger' },
    high: { label: 'HIGH', tone: 'warning' },
    medium: { label: 'MEDIUM', tone: 'neutral' },
    low: { label: 'LOW', tone: 'neutral' },
    info: { label: 'INFO', tone: 'neutral' },
  };
  const cfg = map[severity] ?? {
    label: String(severity ?? 'UNKNOWN').toUpperCase(),
    tone: 'neutral' as const,
  };
  return (
    <Badge tone={cfg.tone} mono>
      {cfg.label}
    </Badge>
  );
}

export function RiskBadge({ risk }: { risk: ApprovalRisk | string }) {
  const normalized = String(risk ?? 'UNKNOWN');
  const tone =
    normalized === 'CRITICAL'
      ? 'danger'
      : normalized === 'HIGH'
        ? 'warning'
        : normalized === 'MEDIUM'
          ? 'accent'
          : 'neutral';
  return (
    <Badge tone={tone} mono>
      {normalized}
    </Badge>
  );
}

export function VerificationBadge({ level }: { level: VerificationLevel | number }) {
  const labels: Record<number, { text: string; tone: 'neutral' | 'warning' | 'verified' }> = {
    0: { text: 'L0 HYPOTHESIS', tone: 'neutral' },
    1: { text: 'L1 PROVENANCE', tone: 'neutral' },
    2: { text: 'L2 RECEIPT', tone: 'warning' },
    3: { text: 'L3 RETESTED', tone: 'verified' },
    4: { text: 'L4 REFUTED-OK', tone: 'verified' },
  };
  const cfg = labels[level] ?? {
    text: `L${String(level ?? '?')} UNKNOWN`,
    tone: 'neutral' as const,
  };
  return (
    <Badge tone={cfg.tone} mono>
      {cfg.text}
    </Badge>
  );
}

export function MissionKindLabel(kind: MissionKind | string): string {
  switch (kind) {
    case 'web_blackbox':
      return 'Web Blackbox';
    case 'whitebox_audit':
      return 'Whitebox Audit';
    case 'binary_analysis':
      return 'Binary Analysis';
    default:
      return String(kind ?? 'Unknown');
  }
}

export function MissionStatusIndicator({ status }: { status: MissionStatus | string }) {
  const map: Record<
    string,
    { label: string; tone: 'verified' | 'warning' | 'danger' | 'muted'; badge: UiBadgeVariant; pulse?: boolean }
  > = {
    running: { label: '运行中', tone: 'verified', badge: 'success', pulse: true },
    awaiting_approval: { label: '待审批', tone: 'warning', badge: 'warning', pulse: true },
    paused: { label: '已暂停', tone: 'muted', badge: 'outline' },
    completed: { label: '已完成', tone: 'verified', badge: 'secondary' },
    aborted: { label: '已熔断', tone: 'danger', badge: 'destructive' },
    failed: { label: '执行失败', tone: 'danger', badge: 'destructive' },
  };
  const cfg = map[status] ?? {
    label: String(status ?? 'unknown'),
    tone: 'muted' as const,
    badge: 'outline' as const,
  };
  return (
    <UiBadge variant={cfg.badge} className="gap-1.5 rounded-full px-2 py-0.5 font-normal">
      <StatusDot tone={cfg.tone} pulse={cfg.pulse} />
      <span>{cfg.label}</span>
    </UiBadge>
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
  const safePct = Number.isFinite(pct) ? pct : 0;
  const clamped = Math.max(0, Math.min(100, safePct));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="var(--border)"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={clamped >= 75 ? 'var(--sem-verified)' : 'var(--foreground)'}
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
        rx="7"
        fill="var(--card)"
        stroke="var(--border)"
        strokeWidth="1.2"
      />
      <path
        d="M8.5 20L13.1 8.2"
        stroke="var(--foreground)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M19.5 20L14.9 8.2"
        stroke="var(--foreground)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M14 6.5V21.5"
        stroke="var(--sem-verified)"
        strokeWidth="1.4"
        strokeDasharray="2.5 2"
        strokeLinecap="round"
      />
      <path
        d="M10.4 16H17.6"
        stroke="var(--sem-verified)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
