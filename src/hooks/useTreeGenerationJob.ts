import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GenerationJob,
  GenerationJobMode,
  LessonLevel,
  TreeGenerationCoverage,
  TreeGenerationStatusResponse,
} from '../../shared/types';
import { api } from '../api/client';
import { useToast } from '../components/Toast';

export interface TreeGenerationJobController {
  treeId: string | null;
  job: GenerationJob | null;
  coverage: TreeGenerationCoverage | null;
  loading: boolean;
  busyAction: 'start' | 'pause' | 'resume' | 'cancel' | null;
  isRunning: boolean;
  hasRemainingWork: boolean;
  hasMissingSyllabus: boolean;
  revision: number;
  dismissedJobId: string | null;
  lastCompletedItem: {
    stage: 'syllabus' | 'lesson';
    nodeId: string;
    lessonId?: string;
    ok: boolean;
    at: number;
  } | null;
  refresh: () => Promise<void>;
  startJob: (
    mode: GenerationJobMode,
    opts?: { concurrency?: number; level?: LessonLevel; useWebSearch?: boolean; retryOnly?: boolean },
  ) => Promise<void>;
  pauseJob: () => Promise<void>;
  resumeJob: (opts?: { retryOnly?: boolean; mode?: GenerationJobMode }) => Promise<void>;
  cancelJob: () => Promise<void>;
  dismissBanner: () => void;
}

export function useTreeGenerationJob(treeId: string | null): TreeGenerationJobController {
  const { notify } = useToast();
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [coverage, setCoverage] = useState<TreeGenerationCoverage | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<'start' | 'pause' | 'resume' | 'cancel' | null>(null);
  const [revision, setRevision] = useState(0);
  const [dismissedJobId, setDismissedJobId] = useState<string | null>(null);
  const [lastCompletedItem, setLastCompletedItem] =
    useState<TreeGenerationJobController['lastCompletedItem']>(null);

  const prevStatusRef = useRef<string | null>(null);
  const treeIdRef = useRef<string | null>(treeId);
  treeIdRef.current = treeId;

  const applyStatus = useCallback(
    (res: TreeGenerationStatusResponse, opts?: { bumpRevision?: boolean; allowToast?: boolean }) => {
      const nextJob = res.job;
      const prevStatus = prevStatusRef.current;
      prevStatusRef.current = nextJob?.status ?? null;

      setJob(nextJob);
      setCoverage(res.coverage);

      if (opts?.bumpRevision) {
        setRevision((r) => r + 1);
      }

      if (
        opts?.allowToast &&
        nextJob &&
        (prevStatus === 'running' || prevStatus === 'queued') &&
        (nextJob.status === 'completed' || nextJob.status === 'completed_with_errors')
      ) {
        if (nextJob.status === 'completed') {
          const msg =
            nextJob.mode === 'outline_all'
              ? `📑 完整课程目录已就绪（共 ${res.coverage.totalLessons} 节微课目录）`
              : `🎉 全套 ${res.coverage.generatedLessons} 节微课已全部生成完毕，可零等待连读或导出离线书！`;
          notify(msg);
        } else {
          notify(
            `⚠️ 批量生成已结束，${nextJob.failedCount} 项失败，可在进度条查看明细并一键重试`,
            'gold',
          );
        }
      }
    },
    [notify],
  );

  const refresh = useCallback(async () => {
    const id = treeIdRef.current;
    if (!id) {
      setJob(null);
      setCoverage(null);
      return;
    }
    try {
      const res = await api.getTreeGenerationJob(id);
      if (treeIdRef.current !== id) return;
      applyStatus(res);
    } catch {
      // ignore transient network errors
    }
  }, [applyStatus]);

  // Initial load on tree switch
  useEffect(() => {
    prevStatusRef.current = null;
    setDismissedJobId(null);
    setLastCompletedItem(null);
    if (!treeId) {
      setJob(null);
      setCoverage(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .getTreeGenerationJob(treeId)
      .then((res) => {
        if (cancelled) return;
        applyStatus(res);
      })
      .catch(() => {
        if (!cancelled) {
          setJob(null);
          setCoverage(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [treeId, applyStatus]);

  const isRunning = Boolean(job && (job.status === 'queued' || job.status === 'running'));

  // Subscribe to SSE stream while job is queued/running (with automatic polling fallback)
  useEffect(() => {
    if (!treeId || !isRunning) return;

    let closed = false;
    let pollTimer: number | null = null;
    let es: EventSource | null = null;

    const startFallbackPoll = () => {
      if (pollTimer !== null || closed) return;
      pollTimer = window.setInterval(() => {
        if (closed) return;
        api
          .getTreeGenerationJob(treeId)
          .then((res) => {
            if (closed) return;
            applyStatus(res, { bumpRevision: true, allowToast: true });
          })
          .catch(() => {});
      }, 3000);
    };

    try {
      es = new EventSource(`/api/trees/${encodeURIComponent(treeId)}/generation-jobs/stream`);

      const handlePayload = (raw: string, isItemDone: boolean, allowToast: boolean) => {
        if (closed) return;
        try {
          const data = JSON.parse(raw) as TreeGenerationStatusResponse & {
            item?: { stage: 'syllabus' | 'lesson'; nodeId: string; lessonId?: string; ok: boolean };
          };
          if (data.item) {
            setLastCompletedItem({ ...data.item, at: Date.now() });
          }
          applyStatus(
            { job: data.job, coverage: data.coverage },
            { bumpRevision: isItemDone || allowToast, allowToast },
          );
        } catch {
          // ignore malformed frames
        }
      };

      es.addEventListener('snapshot', (ev) =>
        handlePayload((ev as MessageEvent).data, false, false),
      );
      es.addEventListener('progress', (ev) =>
        handlePayload((ev as MessageEvent).data, false, false),
      );
      es.addEventListener('item_done', (ev) =>
        handlePayload((ev as MessageEvent).data, true, false),
      );
      es.addEventListener('done', (ev) => {
        handlePayload((ev as MessageEvent).data, true, true);
        es?.close();
      });
      es.onerror = () => {
        es?.close();
        es = null;
        startFallbackPoll();
      };
    } catch {
      startFallbackPoll();
    }

    return () => {
      closed = true;
      es?.close();
      if (pollTimer !== null) window.clearInterval(pollTimer);
    };
  }, [treeId, isRunning, job?.id, applyStatus]);

  const startJob = useCallback(
    async (
      mode: GenerationJobMode,
      opts?: {
        concurrency?: number;
        level?: LessonLevel;
        useWebSearch?: boolean;
        retryOnly?: boolean;
      },
    ) => {
      const id = treeIdRef.current;
      if (!id) return;
      setBusyAction('start');
      setDismissedJobId(null);
      try {
        const res = await api.startTreeGenerationJob(id, {
          mode,
          concurrency: opts?.concurrency ?? 2,
          level: opts?.level,
          useWebSearch: opts?.useWebSearch,
          retryOnly: opts?.retryOnly,
        });
        applyStatus(res, { bumpRevision: true });
        if (res.job?.status === 'completed') {
          notify('✓ 当前知识树课程已全部就绪，无需额外生成');
        } else {
          notify(
            mode === 'outline_all'
              ? '📑 已启动后台补齐全部课程目录（并发 2）'
              : '📚 已启动后台批量预备全套微课（并发 2），你可以边读边等',
          );
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'brick');
      } finally {
        setBusyAction(null);
      }
    },
    [applyStatus, notify],
  );

  const pauseJob = useCallback(async () => {
    const id = treeIdRef.current;
    if (!id || !job) return;
    setBusyAction('pause');
    try {
      const res = await api.pauseTreeGenerationJob(id, job.id);
      applyStatus(res);
      notify('⏸ 已请求暂停，当前进行中的课时写入后会平滑保留断点');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setBusyAction(null);
    }
  }, [job, applyStatus, notify]);

  const resumeJob = useCallback(
    async (opts?: { retryOnly?: boolean; mode?: GenerationJobMode }) => {
      const id = treeIdRef.current;
      if (!id || !job) return;
      setBusyAction('resume');
      setDismissedJobId(null);
      try {
        const res = await api.resumeTreeGenerationJob(id, job.id, opts);
        applyStatus(res, { bumpRevision: true });
        notify(
          opts?.retryOnly
            ? '🔄 正在定向重试失败的目录/课时…'
            : '▶️ 已从断点继续后台生成剩余课程',
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'brick');
      } finally {
        setBusyAction(null);
      }
    },
    [job, applyStatus, notify],
  );

  const cancelJob = useCallback(async () => {
    const id = treeIdRef.current;
    if (!id || !job) return;
    setBusyAction('cancel');
    try {
      const res = await api.cancelTreeGenerationJob(id, job.id);
      applyStatus(res, { bumpRevision: true });
      notify('已取消后台批量生成（已生成的课时均已保留）');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setBusyAction(null);
    }
  }, [job, applyStatus, notify]);

  const dismissBanner = useCallback(() => {
    if (job) setDismissedJobId(job.id);
  }, [job]);

  const hasMissingSyllabus = Boolean(coverage && coverage.missingSyllabusNodes > 0);
  const hasRemainingWork = Boolean(
    coverage && (coverage.missingSyllabusNodes > 0 || coverage.outlinedLessons > 0),
  );

  return {
    treeId,
    job,
    coverage,
    loading,
    busyAction,
    isRunning,
    hasRemainingWork,
    hasMissingSyllabus,
    revision,
    dismissedJobId,
    lastCompletedItem,
    refresh,
    startJob,
    pauseJob,
    resumeJob,
    cancelJob,
    dismissBanner,
  };
}
