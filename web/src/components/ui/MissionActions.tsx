import { useState, type FormEvent } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  useContinueRunMutation,
  useDeleteMissionMutation,
  useMissionControlMutation,
  useRetryMissionMutation,
} from '@/api/queries';
import { useAporiaStore } from '@/store/useAporiaStore';
import type { Mission } from '@/types/aporia';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { isTerminalMissionStatus } from './Primitives';

export function MissionActions({ mission }: { mission: Mission }) {
  const live = useAporiaStore((s) => s.health.mode === 'live');
  const base = useAporiaStore((s) => s.settings.api_base_url);
  const activeMissionId = useAporiaStore((s) => s.activeMissionId);
  const enterMission = useAporiaStore((s) => s.enterMission);

  const control = useMissionControlMutation();
  const continueRun = useContinueRunMutation();
  const retryMission = useRetryMissionMutation();
  const remove = useDeleteMissionMutation();

  const [continueOpen, setContinueOpen] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [additionalSteps, setAdditionalSteps] = useState('');
  const [deadlineMinutes, setDeadlineMinutes] = useState('');

  const pending =
    useIsMutating({
      mutationKey: ['mission-action', base],
      predicate: ({ state }) => {
        const vars = state.variables as
          | { runId?: string; run_id?: string; missionId?: string; mission_id?: string }
          | undefined;
        return (
          (vars?.runId ?? vars?.run_id) === mission.run_id ||
          (vars?.missionId ?? vars?.mission_id) === mission.mission_id
        );
      },
    }) > 0;

  const moving = mission.status === 'running' || mission.status === 'awaiting_approval';
  const paused = mission.status === 'paused';
  const terminal = isTerminalMissionStatus(mission.status);
  const error = control.error ?? continueRun.error ?? retryMission.error ?? remove.error;
  const disabled = !live || pending;

  const handleControl = (action: 'pause' | 'resume' | 'abort') => {
    control.mutate(
      { runId: mission.run_id, action },
      {
        onSuccess: () => {
          const labels = { pause: '已暂停任务', resume: '已恢复任务', abort: '已紧急中止任务' };
          toast.success(`${labels[action]}：${mission.name}`);
        },
        onError: (err) => {
          toast.error(`操作失败：${err.message}`);
        },
      },
    );
  };

  const handleContinueSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!live || pending) return;
    const stepsNum = Number(additionalSteps.trim());
    const deadlineNum = Number(deadlineMinutes.trim());
    const payload = {
      ...(guidance.trim() ? { guidance: guidance.trim() } : {}),
      ...(additionalSteps.trim() && Number.isInteger(stepsNum) && stepsNum > 0
        ? { additional_steps: stepsNum }
        : {}),
      ...(deadlineMinutes.trim() && Number.isInteger(deadlineNum) && deadlineNum > 0
        ? { deadline_minutes: deadlineNum }
        : {}),
    };
    try {
      const continued = await continueRun.mutateAsync({
        runId: mission.run_id,
        missionId: mission.mission_id,
        payload,
      });
      toast.success(`已从断点续跑：${continued.name} (Epoch ${continued.epoch})`);
      setContinueOpen(false);
      setGuidance('');
      setAdditionalSteps('');
      setDeadlineMinutes('');
      if (activeMissionId !== continued.mission_id) {
        enterMission(continued.mission_id, 'sessions');
      }
    } catch (err) {
      toast.error(`断点继续失败：${(err as Error).message}`);
    }
  };

  const handleRetry = async () => {
    if (!live || pending) return;
    try {
      const created = await retryMission.mutateAsync({
        missionId: mission.mission_id,
        runId: mission.run_id,
      });
      toast.success(`已创建重试任务：${created.name}`);
      enterMission(created.mission_id, 'sessions');
    } catch (err) {
      toast.error(`重试失败：${(err as Error).message}`);
    }
  };

  const handleDelete = () => {
    if (!window.confirm(`确认删除任务“${mission.name}”？`)) return;
    remove.mutate(mission, {
      onSuccess: () => toast.success(`已删除任务：${mission.name}`),
      onError: (err) => toast.error(`删除失败：${err.message}`),
    });
  };

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      title={live ? undefined : '任务控制需要 Live 控制面'}
    >
      {moving && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => handleControl('pause')}>
          暂停
        </Button>
      )}
      {paused && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => handleControl('resume')}>
          恢复
        </Button>
      )}
      {(paused || terminal) && (
        <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => setContinueOpen(true)}>
          断点继续
        </Button>
      )}
      {terminal && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => void handleRetry()}>
          重试
        </Button>
      )}
      {(moving || paused) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          className="text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400 dark:hover:text-rose-400"
          onClick={() => {
            if (window.confirm(`确认紧急中止“${mission.name}”？`)) handleControl('abort');
          }}
        >
          紧急中止
        </Button>
      )}
      {(paused || terminal) && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className="text-muted-foreground hover:text-rose-600 disabled:opacity-65 dark:hover:text-rose-400"
          onClick={handleDelete}
        >
          删除
        </Button>
      )}
      {error && (
        <span role="alert" className="basis-full break-words text-xs text-rose-500">
          {error.message}
        </span>
      )}

      <Dialog open={continueOpen} onOpenChange={setContinueOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>断点继续任务 · {mission.name}</DialogTitle>
            <DialogDescription>
              保留当前认知图、事实与已发现证据，在原任务上递增 Epoch 续跑。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleContinueSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                补充指导词（可选）
              </label>
              <Textarea
                rows={3}
                value={guidance}
                onChange={(e) => setGuidance(e.target.value)}
                placeholder="例如：跳过静态资源，重点排查鉴权绕过与导出接口参数…"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  追加步数（可选）
                </label>
                <Input
                  type="number"
                  min={1}
                  max={500}
                  value={additionalSteps}
                  onChange={(e) => setAdditionalSteps(e.target.value)}
                  placeholder="默认沿用"
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  截止时间/分钟（可选）
                </label>
                <Input
                  type="number"
                  min={1}
                  max={1440}
                  value={deadlineMinutes}
                  onChange={(e) => setDeadlineMinutes(e.target.value)}
                  placeholder="默认沿用"
                  className="font-mono tabular-nums"
                />
              </div>
            </div>

            {continueRun.error && (
              <div role="alert" className="rounded-md bg-rose-500/10 px-3 py-2 font-mono text-xs text-rose-500">
                {continueRun.error.message}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setContinueOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={!live || continueRun.isPending}>
                {continueRun.isPending ? '提交中…' : '确认继续运行'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
