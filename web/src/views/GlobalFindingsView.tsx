import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Lock, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { validateEvidenceContract } from '@/api/contractValidator';
import { useFindingsQuery, useMissionsQuery } from '@/api/queries';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Badge,
  SeverityBadge,
  VerificationBadge,
} from '@/components/ui/Primitives';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { ContractEvidenceFinding } from '@/types/aporia';

export function GlobalFindingsView() {
  const { enterMission, importContractFinding } = useAporiaStore();
  const { findings: rawFindings, source, isLive } = useFindingsQuery();
  const { missions } = useMissionsQuery();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [minLevel, setMinLevel] = useState<'all' | 'verified' | 'l0'>('all');

  const handleImportEvidence = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const report = validateEvidenceContract(parsed);
      if (!report.valid) {
        const reason = report.checks.find((c) => !c.passed)?.detail ?? 'schema invalid';
        toast.error(`导入被门禁拒绝（${file.name}）：${reason}`);
        return;
      }
      const id = importContractFinding(parsed as ContractEvidenceFinding, file.name);
      toast.success(
        `已通过 evidence.schema.json 校验并导入 ${file.name}${id ? ' 至当前作战室' : ''}`,
      );
    } catch (err) {
      toast.error(`JSON 解析失败（${file.name}）：${(err as Error).message}`);
    }
  };

  const missionNameById = useMemo(
    () => new Map(missions.map((m) => [m.mission_id, m.name])),
    [missions],
  );

  const summary = useMemo(() => {
    const total = rawFindings.length;
    const verified = rawFindings.filter((f) => f.verification_level >= 3).length;
    const critHigh = rawFindings.filter(
      (f) => f.severity === 'critical' || f.severity === 'high',
    ).length;
    const l0Count = rawFindings.filter((f) => f.verification_level === 0).length;
    const receiptsCount = rawFindings.reduce((acc, f) => acc + f.receipts.length, 0);
    return { total, verified, critHigh, l0Count, receiptsCount };
  }, [rawFindings]);

  const allFindings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rawFindings
      .map((f) => ({
        ...f,
        missionName: missionNameById.get(f.mission_id) ?? f.mission_id,
      }))
      .filter((f) => {
        if (minLevel === 'verified' && f.verification_level < 3) return false;
        if (minLevel === 'l0' && f.verification_level !== 0) return false;
        if (!q) return true;
        return (
          f.title.toLowerCase().includes(q) ||
          f.cwe.toLowerCase().includes(q) ||
          f.missionName.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.verification_level - a.verification_level);
  }, [minLevel, missionNameById, query, rawFindings]);

  return (
    <div className="pane-scroll h-full w-full bg-background">
      <div className="mx-auto max-w-[1380px] space-y-6 p-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              漏洞发现与证据总库
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>
                所有影响证明（命令回显、脱敏数据切片、文件读取证据）均绑定于对应漏洞的 SHA-256 收据中
              </span>
              <Badge tone={source === 'live_api' ? 'verified' : 'neutral'} mono>
                {isLive ? 'GET /api/v1/findings' : '本地 Fixture'}
              </Badge>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportEvidence(f);
                e.target.value = '';
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              className="gap-1.5"
            >
              <Upload className="size-3.5" />
              导入 evidence.json
            </Button>
          </div>
        </div>

        {/* 4 KPI Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>已验证漏洞 / 总发现</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="flex items-baseline gap-1 font-mono text-2xl font-semibold tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">
                  {summary.verified}
                </span>
                <span className="text-sm font-normal text-muted-foreground">
                  / {summary.total}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">通过 L3/L4 复测与证伪门禁</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>严重与高危</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div
                className={`font-mono text-2xl font-semibold tabular-nums ${
                  summary.critHigh > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-foreground'
                }`}
              >
                {summary.critHigh}
              </div>
              <p className="text-xs text-muted-foreground">优先人工复核与修复跟踪</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>待复核假设 (L0 锁定)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="font-mono text-2xl font-semibold text-foreground tabular-nums">
                {summary.l0Count}
              </div>
              <p className="text-xs text-muted-foreground">无工具收据 · 禁用导出报告</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1.5">
              <CardDescription>关联影响证明与收据</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1">
              <div className="font-mono text-2xl font-semibold text-foreground tabular-nums">
                {summary.receiptsCount}
              </div>
              <p className="text-xs text-muted-foreground">SHA-256 绑定 Artifacts</p>
            </CardContent>
          </Card>
        </section>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            value={minLevel}
            onValueChange={(v) => setMinLevel(v as typeof minLevel)}
          >
            <TabsList>
              <TabsTrigger value="all">全部</TabsTrigger>
              <TabsTrigger value="verified">仅 L3/L4 实锤</TabsTrigger>
              <TabsTrigger value="l0">L0 待核验</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索漏洞标题、CWE 或所属任务…"
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>

        {/* Findings Table */}
        <Card className="overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[180px]">编号 / 级别</TableHead>
                <TableHead>漏洞标题与归属任务</TableHead>
                <TableHead className="w-[160px]">验证门禁</TableHead>
                <TableHead className="w-[130px]">复测状态</TableHead>
                <TableHead className="w-[130px] text-right">核验</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {allFindings.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center text-xs text-muted-foreground">
                    {isLive
                      ? 'Live 控制面暂无漏洞发现记录（发起任务并完成探测后将自动汇聚于此）。'
                      : '当前筛选条件下暂无漏洞发现记录。'}
                  </TableCell>
                </TableRow>
              ) : (
                allFindings.map((f) => (
                  <TableRow
                    key={`${f.mission_id}-${f.finding_id}`}
                    className="cursor-pointer"
                    onClick={() => enterMission(f.mission_id, 'findings')}
                  >
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-medium text-foreground">
                          {f.finding_id}
                        </span>
                        <SeverityBadge severity={f.severity} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="text-xs font-medium text-foreground">{f.title}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                        <span>{f.missionName}</span>
                        <span>·</span>
                        <span>{f.cwe}</span>
                        <span>·</span>
                        <span>{f.receipts.length} 份收据</span>
                        {f.impact_proof && (
                          <Badge tone="accent" mono>
                            impact_proof
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <VerificationBadge level={f.verification_level} />
                        {f.provenance === 'model' && (
                          <span title="model-only 物理禁用导出" className="text-muted-foreground">
                            <Lock className="size-3" />
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        tone={
                          f.retest_status === 'passed'
                            ? 'verified'
                            : f.retest_status === 'needs_human'
                              ? 'warning'
                              : 'neutral'
                        }
                        mono
                      >
                        {f.retest_status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          enterMission(f.mission_id, 'findings');
                        }}
                        className="gap-1"
                      >
                        裁决台
                        <ArrowUpRight className="size-3" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </Card>
      </div>
    </div>
  );
}
