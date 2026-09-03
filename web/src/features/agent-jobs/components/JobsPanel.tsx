import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import {
  CheckCircleIcon,
  CircleNotchIcon,
  ClockIcon,
  PaperPlaneTiltIcon,
  PlugsIcon,
  StopCircleIcon,
  XCircleIcon,
} from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import { scanBlocks } from '@/features/editor/lib/blocks';
import { cancelJob, createJob, fetchJobs, isActive, type AgentJob, type JobStatus } from '@/features/agent-jobs/api/jobs';

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: '排队中',
  running: '进行中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
};

function StatusIcon({ status }: { status: JobStatus }) {
  const cls = 'h-3.5 w-3.5 flex-none';
  if (status === 'running') return <CircleNotchIcon className={`${cls} animate-spin text-ed-primary`} weight="bold" />;
  if (status === 'queued') return <ClockIcon className={`${cls} text-ed-text-faint`} weight="bold" />;
  if (status === 'done') return <CheckCircleIcon className={`${cls} text-ed-success`} weight="fill" />;
  if (status === 'interrupted') return <PlugsIcon className={`${cls} text-ed-warn`} weight="bold" />;
  return <XCircleIcon className={`${cls} text-ed-danger`} weight="fill" />;
}

function elapsed(job: AgentJob): string {
  const end = job.finishedAt ?? Date.now();
  const start = job.startedAt ?? job.createdAt;
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s`;
}

/**
 * 后台任务面板：发起「关掉页面也继续跑」的重活，并看着它们跑完。
 *
 * 与右侧 Agent 面板的分工是任务尺度，不是功能差异——两者跑的是同一个 Agent 主循环。
 * 侧栏适合"改这一段"这种当场看着它做完的活；这里适合"按新术语表把全文对齐"这种
 * 你根本不想守着的活。跑完的产出落在同一张 proposals 表里，回到编辑器照常审阅。
 */
export function JobsPanel({
  open,
  onClose,
  projectId,
  editor,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  editor: Editor | null;
}) {
  const [jobs, setJobs] = useState<AgentJob[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [instruction, setInstruction] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<AgentJob[]> => {
    const list = await fetchJobs(projectId);
    setJobs(list);
    return list;
  }, [projectId]);

  // 只在面板打开、且确实有任务在跑的时候轮询。这个面板常常开着不动（用户去写别的了），
  // 无条件轮询等于给一个静止的列表按秒打接口。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const tick = async (): Promise<void> => {
      const list = await load().catch(() => [] as AgentJob[]);
      if (cancelled) return;
      if (list.some((j) => isActive(j.status))) timerRef.current = setTimeout(() => void tick(), 3000);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [load, open]);

  const onCancelJob = async (job: AgentJob): Promise<void> => {
    setBusy(job.id);
    try {
      await cancelJob(projectId, job.id);
      await load();
    } finally {
      setBusy(null);
    }
  };

  const onSubmit = async (): Promise<void> => {
    const text = instruction.trim();
    if (!text || !editor || submitting) return;
    setSubmitting(true);
    try {
      // 快照在**发起那一刻**取，而不是等轮到它的时候：任务可能几分钟后才开跑，
      // 那时正文早就不是现在这样了。提案回落本来就按"正文快照"打分匹配，快照对得上才落得准。
      const created = await createJob(projectId, text, scanBlocks(editor));
      if (created) {
        setInstruction('');
        await load();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[80vh] w-[min(560px,92vw)] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="flex-none border-b border-ed-border px-4 py-3">
          <DialogTitle className="text-[13.5px]">后台任务</DialogTitle>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-ed-text-secondary">
            交给它要跑很久的活。你可以关掉页面——跑完的改动会作为待审阅提案等着你。
          </p>
        </DialogHeader>

        <div className="flex-none border-b border-ed-border p-3">
          <Textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="例如：按最新的术语表把全文的名词口径统一一遍"
            className="min-h-[64px] resize-none text-[12.5px]"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void onSubmit();
              }
            }}
          />
          <div className="mt-2 flex items-center gap-2">
            <span className="flex-1 text-[11px] text-ed-text-faint">
              以当前正文快照为准（{editor ? scanBlocks(editor).length : 0} 块）· ⌘↩ 发起
            </span>
            <Button type="button" size="xs" disabled={!instruction.trim() || !editor || submitting} onClick={() => void onSubmit()}>
              <PaperPlaneTiltIcon className="h-3 w-3" weight="bold" />
              {submitting ? '提交中…' : '发起任务'}
            </Button>
          </div>
        </div>

        <div className="ed-scroll min-h-0 flex-1 overflow-y-auto">
          {jobs === null ? (
            <p className="px-3 py-6 text-center text-[12px] text-ed-text-faint">加载中…</p>
          ) : jobs.length === 0 ? (
            <p className="px-4 py-8 text-center text-[12px] leading-relaxed text-ed-text-faint">
              还没有后台任务。上面写一句要它做的事就行。
            </p>
          ) : (
            <StaggerList className="flex flex-col gap-1.5 p-2">
              {jobs.map((job) => (
                <StaggerItem key={job.id}>
                  <div className="rounded-lg border border-ed-border bg-ed-panel p-2.5">
                    <div className="mb-1 flex items-center gap-1.5">
                      <StatusIcon status={job.status} />
                      <span className="text-[11px] font-bold text-ed-text-secondary">{STATUS_LABEL[job.status]}</span>
                      <span className="text-[11px] tabular-nums text-ed-text-faint">{elapsed(job)}</span>
                      <span className="flex-1" />
                      {isActive(job.status) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy === job.id}
                          className="h-5 gap-1 px-1.5 text-[11px] text-ed-danger"
                          onClick={() => void onCancelJob(job)}
                        >
                          <StopCircleIcon className="h-3 w-3" weight="bold" />
                          停止
                        </Button>
                      )}
                    </div>

                    <p className="mb-1 line-clamp-2 text-[12.5px] leading-[1.5] text-ed-text">{job.instruction}</p>

                    <div className="flex items-center gap-2 text-[11px] text-ed-text-faint">
                      {job.status === 'done' && (
                        <span>
                          {job.steps} 步 · <b className="text-ed-primary">{job.edits} 处待审阅</b>
                        </span>
                      )}
                      {job.status === 'interrupted' && <span>服务重启时被打断，需要的话请重新发起</span>}
                      {job.error && (
                        <span className="truncate text-ed-danger" title={job.error}>
                          {job.error}
                        </span>
                      )}
                    </div>
                  </div>
                </StaggerItem>
              ))}
            </StaggerList>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
