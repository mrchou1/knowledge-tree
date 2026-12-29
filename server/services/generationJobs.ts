import type { DatabaseSync } from 'node:sqlite';
import {
  mapGenerationJobRow,
  mapLessonRow,
  mapNodeRow,
  newId,
  nowIso,
} from '../db/client.js';
import {
  generateLessonById,
  generateNodeSyllabusById,
  type LessonGenerateResult,
  type NodeSyllabusGenerateResult,
} from '../routes/lessons.js';
import {
  normalizeLessonLevel,
  type GenerationJob,
  type GenerationJobActiveItem,
  type GenerationJobCheckpoint,
  type GenerationJobFailure,
  type GenerationJobMode,
  type GenerationJobPhase,
  type GenerationJobStatus,
  type LessonLevel,
  type NodeLesson,
  type TreeGenerationCoverage,
  type TreeGenerationStatusResponse,
  type TreeNode,
} from '../../shared/types.js';

export interface GenerationJobExecutors {
  generateSyllabus?: (
    db: DatabaseSync,
    nodeId: string,
    opts: {
      level?: LessonLevel;
      useWebSearch?: boolean;
      skipIfExists?: boolean;
      strictAI?: boolean;
      signal?: AbortSignal;
    },
  ) => Promise<NodeSyllabusGenerateResult>;
  generateLesson?: (
    db: DatabaseSync,
    lessonId: string,
    opts: { level?: LessonLevel; useWebSearch?: boolean; signal?: AbortSignal },
  ) => Promise<LessonGenerateResult>;
  retryDelayMs?: number;
  maxRetries?: number;
  syllabusTimeoutMs?: number;
  lessonTimeoutMs?: number;
}

export interface GenerationJobEvent {
  type: 'progress' | 'item_done' | 'done';
  job: GenerationJob;
  coverage: TreeGenerationCoverage;
  item?: {
    stage: 'syllabus' | 'lesson';
    nodeId: string;
    lessonId?: string;
    ok: boolean;
  };
}

interface ActiveJobRuntime {
  jobId: string;
  treeId: string;
  mode: GenerationJobMode;
  desiredStop: null | 'paused' | 'cancelled';
  stopReason: string;
  activeItems: Map<string, GenerationJobActiveItem>;
  activeControllers: Set<AbortController>;
  wakeResolvers: Set<() => void>;
  donePromise: Promise<void>;
}

const activeRuntimes = new Map<string, ActiveJobRuntime>(); // keyed by treeId
const treeListeners = new Map<string, Set<(ev: GenerationJobEvent) => void>>();

let customExecutors: GenerationJobExecutors | null = null;

/** Test-only hook to inject deterministic executors / retry delays */
export function __setGenerationJobExecutorsForTests(exec: GenerationJobExecutors | null): void {
  customExecutors = exec;
}

function getExecutors(): Required<GenerationJobExecutors> {
  return {
    generateSyllabus: customExecutors?.generateSyllabus ?? generateNodeSyllabusById,
    generateLesson: customExecutors?.generateLesson ?? generateLessonById,
    retryDelayMs: customExecutors?.retryDelayMs ?? 1500,
    maxRetries: customExecutors?.maxRetries ?? 1,
    syllabusTimeoutMs: customExecutors?.syllabusTimeoutMs ?? 195_000,
    lessonTimeoutMs: customExecutors?.lessonTimeoutMs ?? 315_000,
  };
}

function clampConcurrency(raw?: number): number {
  const n = Number(raw ?? 2);
  if (!Number.isFinite(n)) return 2;
  return Math.max(1, Math.min(4, Math.round(n)));
}

function treeExists(db: DatabaseSync, treeId: string): boolean {
  try {
    return Boolean(db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId));
  } catch {
    return false;
  }
}

function loadOrderedStudyNodes(db: DatabaseSync, treeId: string): TreeNode[] {
  const rows = db
    .prepare(
      `SELECT * FROM nodes
       WHERE tree_id = ? AND node_type IN ('trunk', 'branch')
       ORDER BY
         CASE node_type WHEN 'trunk' THEN 0 ELSE 1 END ASC,
         CASE WHEN node_type = 'branch' THEN this_week_focus ELSE 0 END DESC,
         sort_order ASC,
         created_at ASC`,
    )
    .all(treeId) as Array<Record<string, unknown>>;
  return rows.map(mapNodeRow);
}

export function computeTreeGenerationCoverage(
  db: DatabaseSync,
  treeId: string,
): TreeGenerationCoverage {
  const studyNodes = loadOrderedStudyNodes(db, treeId);
  const studyNodeIds = new Set(studyNodes.map((n) => n.id));

  const lessonRows = db
    .prepare(
      `SELECT node_id, status, LENGTH(TRIM(content_md)) as content_len
       FROM node_lessons WHERE tree_id = ?`,
    )
    .all(treeId) as Array<{ node_id: string; status: string; content_len: number }>;

  const nodesWithLessons = new Set<string>();
  let totalLessons = 0;
  let generatedLessons = 0;

  for (const r of lessonRows) {
    const nid = String(r.node_id);
    if (!studyNodeIds.has(nid)) continue;
    nodesWithLessons.add(nid);
    totalLessons += 1;
    const status = String(r.status ?? 'outlined');
    if (status !== 'outlined' && Number(r.content_len ?? 0) > 0) {
      generatedLessons += 1;
    }
  }

  const totalStudyNodes = studyNodes.length;
  const outlinedNodes = nodesWithLessons.size;
  const missingSyllabusNodes = Math.max(0, totalStudyNodes - outlinedNodes);
  const outlinedLessons = Math.max(0, totalLessons - generatedLessons);

  return {
    totalStudyNodes,
    outlinedNodes,
    missingSyllabusNodes,
    totalLessons,
    generatedLessons,
    outlinedLessons,
  };
}

function attachRuntimeActiveItems(job: GenerationJob | null): GenerationJob | null {
  if (!job) return null;
  const rt = activeRuntimes.get(job.treeId);
  if (rt && rt.jobId === job.id) {
    return {
      ...job,
      mode: rt.mode,
      activeItems: Array.from(rt.activeItems.values()),
    };
  }
  return job;
}

export function getGenerationJobById(db: DatabaseSync, jobId: string): GenerationJob | null {
  const row = db.prepare('SELECT * FROM generation_jobs WHERE id = ?').get(jobId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return attachRuntimeActiveItems(mapGenerationJobRow(row));
}

export function getLatestGenerationJob(db: DatabaseSync, treeId: string): GenerationJob | null {
  const row = db
    .prepare(
      `SELECT * FROM generation_jobs
       WHERE tree_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(treeId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return attachRuntimeActiveItems(mapGenerationJobRow(row));
}

export function getTreeGenerationStatus(
  db: DatabaseSync,
  treeId: string,
): TreeGenerationStatusResponse {
  return {
    job: getLatestGenerationJob(db, treeId),
    coverage: computeTreeGenerationCoverage(db, treeId),
  };
}

export function subscribeTreeGenerationEvents(
  treeId: string,
  listener: (ev: GenerationJobEvent) => void,
): () => void {
  let set = treeListeners.get(treeId);
  if (!set) {
    set = new Set();
    treeListeners.set(treeId, set);
  }
  set.add(listener);
  return () => {
    const cur = treeListeners.get(treeId);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) treeListeners.delete(treeId);
  };
}

function emitTreeEvent(
  db: DatabaseSync,
  treeId: string,
  jobId: string,
  type: GenerationJobEvent['type'],
  item?: GenerationJobEvent['item'],
): void {
  const listeners = treeListeners.get(treeId);
  if (!listeners || listeners.size === 0) return;
  if (!treeExists(db, treeId)) return;
  const job = getGenerationJobById(db, jobId);
  if (!job) return;
  const coverage = computeTreeGenerationCoverage(db, treeId);
  const payload: GenerationJobEvent = { type, job, coverage, item };
  for (const fn of listeners) {
    try {
      fn(payload);
    } catch {
      // ignore closed stream errors
    }
  }
}

function updateJobRow(
  db: DatabaseSync,
  jobId: string,
  patch: {
    mode?: GenerationJobMode;
    status?: GenerationJobStatus;
    phase?: GenerationJobPhase;
    totalNodes?: number;
    outlinedNodes?: number;
    totalLessons?: number;
    completedLessons?: number;
    failedCount?: number;
    skippedCount?: number;
    failures?: GenerationJobFailure[];
    checkpoint?: GenerationJobCheckpoint | null;
    errorMessage?: string;
    startedAt?: string | null;
    finishedAt?: string | null;
  },
): void {
  const sets: string[] = [];
  const vals: unknown[] = [];

  if (patch.mode !== undefined) {
    sets.push('mode = ?');
    vals.push(patch.mode);
  }
  if (patch.status !== undefined) {
    sets.push('status = ?');
    vals.push(patch.status);
  }
  if (patch.phase !== undefined) {
    sets.push('phase = ?');
    vals.push(patch.phase);
  }
  if (patch.totalNodes !== undefined) {
    sets.push('total_nodes = ?');
    vals.push(patch.totalNodes);
  }
  if (patch.outlinedNodes !== undefined) {
    sets.push('outlined_nodes = ?');
    vals.push(patch.outlinedNodes);
  }
  if (patch.totalLessons !== undefined) {
    sets.push('total_lessons = ?');
    vals.push(patch.totalLessons);
  }
  if (patch.completedLessons !== undefined) {
    sets.push('completed_lessons = ?');
    vals.push(patch.completedLessons);
  }
  if (patch.failedCount !== undefined) {
    sets.push('failed_count = ?');
    vals.push(patch.failedCount);
  }
  if (patch.skippedCount !== undefined) {
    sets.push('skipped_count = ?');
    vals.push(patch.skippedCount);
  }
  if (patch.failures !== undefined) {
    sets.push('failures_json = ?');
    vals.push(JSON.stringify(patch.failures));
  }
  if (patch.checkpoint !== undefined) {
    sets.push('checkpoint_json = ?');
    vals.push(JSON.stringify(patch.checkpoint));
  }
  if (patch.errorMessage !== undefined) {
    sets.push('error_message = ?');
    vals.push(patch.errorMessage);
  }
  if (patch.startedAt !== undefined) {
    sets.push('started_at = ?');
    vals.push(patch.startedAt);
  }
  if (patch.finishedAt !== undefined) {
    sets.push('finished_at = ?');
    vals.push(patch.finishedAt);
  }

  sets.push('updated_at = ?');
  vals.push(nowIso());
  vals.push(jobId);

  try {
    db.prepare(`UPDATE generation_jobs SET ${sets.join(', ')} WHERE id = ?`).run(
      ...(vals as Array<string | number | null>),
    );
  } catch {
    // Tree/job may have been deleted concurrently
  }
}

function sleepInterruptible(rt: ActiveJobRuntime, ms: number): Promise<void> {
  if (ms <= 0 || rt.desiredStop) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      rt.wakeResolvers.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    rt.wakeResolvers.add(wake);
  });
}

function wakeRuntime(rt: ActiveJobRuntime): void {
  for (const fn of Array.from(rt.wakeResolvers)) {
    fn();
  }
}

function abortActiveControllers(rt: ActiveJobRuntime, reason: string): void {
  const err = new Error(reason || '批量生成任务已中断');
  for (const ac of Array.from(rt.activeControllers)) {
    if (!ac.signal.aborted) {
      ac.abort(err);
    }
  }
}

async function runWithRetry<T>(
  rt: ActiveJobRuntime,
  fn: (signal: AbortSignal) => Promise<T>,
  maxRetries: number,
  retryDelayMs: number,
  itemTimeoutMs: number,
): Promise<
  | { ok: true; value: T; attempts: number }
  | { ok: false; error: string; attempts: number; abortedByStop?: boolean }
> {
  let attempts = 0;
  let lastErr = '';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (rt.desiredStop) {
      return { ok: false, error: rt.stopReason || '任务已停止', attempts, abortedByStop: true };
    }
    attempts = attempt + 1;
    const ac = new AbortController();
    rt.activeControllers.add(ac);

    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const attemptPromise = fn(ac.signal);
      // Prevent unhandled rejection if watchdog wins the race first
      attemptPromise.catch(() => {});

      const guardPromise = new Promise<never>((_resolve, reject) => {
        const onAbort = () => {
          const raw = ac.signal.reason;
          const msg =
            raw instanceof Error ? raw.message : typeof raw === 'string' && raw ? raw : '请求已中断';
          reject(new Error(msg));
        };
        if (ac.signal.aborted) {
          onAbort();
          return;
        }
        ac.signal.addEventListener('abort', onAbort, { once: true });

        if (itemTimeoutMs > 0) {
          watchdogTimer = setTimeout(() => {
            const sec = Math.max(1, Math.round(itemTimeoutMs / 1000));
            const timeoutErr = new Error(`单节生成超过 ${sec} 秒无响应，已自动超时中断`);
            ac.abort(timeoutErr);
            reject(timeoutErr);
          }, itemTimeoutMs);
        }
      });

      const value = await Promise.race([attemptPromise, guardPromise]);
      return { ok: true, value, attempts };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (rt.desiredStop) {
        return { ok: false, error: lastErr, attempts, abortedByStop: true };
      }
      if (attempt < maxRetries && !rt.desiredStop) {
        await sleepInterruptible(rt, retryDelayMs * (attempt + 1));
        if (rt.desiredStop) {
          return { ok: false, error: lastErr, attempts, abortedByStop: true };
        }
      }
    } finally {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
      }
      rt.activeControllers.delete(ac);
    }
  }
  return { ok: false, error: lastErr || '生成失败', attempts };
}

function syncCoverageIntoJob(db: DatabaseSync, jobId: string, treeId: string): TreeGenerationCoverage {
  const cov = computeTreeGenerationCoverage(db, treeId);
  updateJobRow(db, jobId, {
    totalNodes: cov.totalStudyNodes,
    outlinedNodes: cov.outlinedNodes,
    totalLessons: cov.totalLessons,
    completedLessons: cov.generatedLessons,
  });
  return cov;
}

async function executeJobLoop(opts: {
  db: DatabaseSync;
  rt: ActiveJobRuntime;
  jobId: string;
  treeId: string;
  concurrency: number;
  level?: LessonLevel;
  useWebSearch?: boolean;
  retryOnly?: boolean;
  retryTargets?: { syllabusNodeIds: Set<string>; lessonIds: Set<string> };
}): Promise<void> {
  const { db, rt, jobId, treeId, concurrency, level, useWebSearch, retryOnly, retryTargets } = opts;
  const executors = getExecutors();

  let failures: GenerationJobFailure[] = [];
  let skippedCount = 0;
  let lastCheckpoint: GenerationJobCheckpoint | null = null;

  // Preserve existing unresolved failures if we are doing a partial retry?
  // No: when retrying failed items, we clear the old list and re-record any that still fail.
  const existingRow = getGenerationJobById(db, jobId);
  if (existingRow) {
    skippedCount = existingRow.skippedCount;
    lastCheckpoint = existingRow.lastCheckpoint;
    if (!retryOnly) {
      // Keep failures only for items not retried (none when doing full resume)
      failures = [];
    }
  }

  const pushFailure = (fail: Omit<GenerationJobFailure, 'id' | 'failedAt'>) => {
    const rec: GenerationJobFailure = {
      id: newId('gfail'),
      ...fail,
      failedAt: nowIso(),
    };
    failures = [...failures, rec];
    updateJobRow(db, jobId, {
      failedCount: failures.length,
      failures,
    });
  };

  try {
    if (!treeExists(db, treeId)) {
      return;
    }

    const now = nowIso();
    updateJobRow(db, jobId, {
      status: 'running',
      phase: 'syllabus',
      failedCount: failures.length,
      failures,
      errorMessage: '',
      startedAt: existingRow?.startedAt ?? now,
      finishedAt: null,
    });
    syncCoverageIntoJob(db, jobId, treeId);
    emitTreeEvent(db, treeId, jobId, 'progress');

    // =========================================================================
    // STEP A: Syllabus phase (generate missing syllabi with bounded concurrency)
    // =========================================================================
    const studyNodes = loadOrderedStudyNodes(db, treeId);
    const existingLessonNodeRows = db
      .prepare('SELECT DISTINCT node_id FROM node_lessons WHERE tree_id = ?')
      .all(treeId) as Array<{ node_id: string }>;
    const outlinedNodeSet = new Set(existingLessonNodeRows.map((r) => String(r.node_id)));

    const nodesNeedingSyllabus = studyNodes.filter((n) => {
      if (outlinedNodeSet.has(n.id)) return false;
      if (retryOnly && retryTargets) {
        return retryTargets.syllabusNodeIds.has(n.id);
      }
      return true;
    });

    const newlyOutlinedNodeIds = new Set<string>();
    let sylCursor = 0;

    const syllabusWorker = async () => {
      while (!rt.desiredStop) {
        if (!treeExists(db, treeId)) return;
        const idx = sylCursor++;
        if (idx >= nodesNeedingSyllabus.length) return;
        const node = nodesNeedingSyllabus[idx];
        const activeKey = `syl:${node.id}`;

        rt.activeItems.set(activeKey, {
          stage: 'syllabus',
          nodeId: node.id,
          nodeTitle: node.title,
        });
        emitTreeEvent(db, treeId, jobId, 'progress');

        const outcome = await runWithRetry(
          rt,
          (signal) =>
            executors.generateSyllabus(db, node.id, {
              level,
              useWebSearch,
              skipIfExists: true,
              strictAI: true,
              signal,
            }),
          executors.maxRetries,
          executors.retryDelayMs,
          executors.syllabusTimeoutMs,
        );

        rt.activeItems.delete(activeKey);
        if (!treeExists(db, treeId)) return;

        if (!outcome.ok && outcome.abortedByStop) {
          return;
        }

        lastCheckpoint = {
          phase: 'syllabus',
          nodeId: node.id,
          nodeTitle: node.title,
          lessonId: null,
          lessonTitle: '',
          updatedAt: nowIso(),
        };

        if (outcome.ok) {
          newlyOutlinedNodeIds.add(node.id);
          updateJobRow(db, jobId, { checkpoint: lastCheckpoint });
          syncCoverageIntoJob(db, jobId, treeId);
          emitTreeEvent(db, treeId, jobId, 'item_done', {
            stage: 'syllabus',
            nodeId: node.id,
            ok: true,
          });
        } else {
          pushFailure({
            stage: 'syllabus',
            nodeId: node.id,
            nodeTitle: node.title,
            lessonId: null,
            lessonTitle: '课程目录编排',
            error: outcome.error,
            attempts: outcome.attempts,
          });
          updateJobRow(db, jobId, { checkpoint: lastCheckpoint });
          syncCoverageIntoJob(db, jobId, treeId);
          emitTreeEvent(db, treeId, jobId, 'item_done', {
            stage: 'syllabus',
            nodeId: node.id,
            ok: false,
          });
        }
      }
    };

    if (nodesNeedingSyllabus.length > 0 && !rt.desiredStop) {
      const workerCount = Math.min(concurrency, nodesNeedingSyllabus.length);
      await Promise.all(Array.from({ length: workerCount }, () => syllabusWorker()));
    }

    if (!treeExists(db, treeId)) return;

    // Check if paused/cancelled after syllabus stage
    if (rt.desiredStop) {
      const finalStopStatus: GenerationJobStatus =
        rt.desiredStop === 'cancelled' ? 'cancelled' : 'paused';
      syncCoverageIntoJob(db, jobId, treeId);
      updateJobRow(db, jobId, {
        status: finalStopStatus,
        errorMessage: rt.stopReason,
        checkpoint: lastCheckpoint,
        finishedAt: finalStopStatus === 'cancelled' ? nowIso() : null,
      });
      emitTreeEvent(db, treeId, jobId, 'done');
      return;
    }

    // =========================================================================
    // STEP B: Lesson content phase (only for mode === 'full_all')
    // Node-level concurrency (default 2), strict sequential order within each node
    // so priorLessonsSummary context inheritance stays 100% intact!
    // =========================================================================
    if (rt.mode === 'full_all') {
      updateJobRow(db, jobId, { phase: 'lessons' });
      syncCoverageIntoJob(db, jobId, treeId);
      emitTreeEvent(db, treeId, jobId, 'progress');

      const latestNodes = loadOrderedStudyNodes(db, treeId);
      const nodeMap = new Map(latestNodes.map((n) => [n.id, n]));

      const outlinedRows = db
        .prepare(
          `SELECT * FROM node_lessons
           WHERE tree_id = ? AND status = 'outlined'
           ORDER BY sort_order ASC, created_at ASC`,
        )
        .all(treeId) as Array<Record<string, unknown>>;

      const lessonsByNode = new Map<string, NodeLesson[]>();
      for (const r of outlinedRows) {
        const les = mapLessonRow(r);
        if (!nodeMap.has(les.nodeId)) continue;
        if (retryOnly && retryTargets) {
          const isFailedLesson = retryTargets.lessonIds.has(les.id);
          const isFromRetriedSyllabus = newlyOutlinedNodeIds.has(les.nodeId);
          if (!isFailedLesson && !isFromRetriedSyllabus) continue;
        }
        const list = lessonsByNode.get(les.nodeId) ?? [];
        list.push(les);
        lessonsByNode.set(les.nodeId, list);
      }

      const nodeQueues: Array<{ node: TreeNode; lessons: NodeLesson[] }> = [];
      for (const node of latestNodes) {
        const list = lessonsByNode.get(node.id);
        if (list && list.length > 0) {
          nodeQueues.push({ node, lessons: list });
        }
      }

      let queueCursor = 0;

      const lessonNodeWorker = async () => {
        while (!rt.desiredStop) {
          if (!treeExists(db, treeId)) return;
          const qIdx = queueCursor++;
          if (qIdx >= nodeQueues.length) return;
          const { node, lessons } = nodeQueues[qIdx];

          // Strict sequential order within the same node (L1 -> L2 -> L3)
          for (const les of lessons) {
            if (rt.desiredStop || !treeExists(db, treeId)) return;

            // Check live DB status in case user already generated it manually
            const freshRow = db
              .prepare('SELECT status, LENGTH(TRIM(content_md)) as content_len FROM node_lessons WHERE id = ?')
              .get(les.id) as { status: string; content_len: number } | undefined;
            if (!freshRow) continue;
            if (freshRow.status !== 'outlined' && Number(freshRow.content_len ?? 0) > 0) {
              skippedCount += 1;
              updateJobRow(db, jobId, { skippedCount });
              continue;
            }

            const activeKey = `les:${les.id}`;
            rt.activeItems.set(activeKey, {
              stage: 'lesson',
              nodeId: node.id,
              nodeTitle: node.title,
              lessonId: les.id,
              lessonTitle: les.title,
            });
            emitTreeEvent(db, treeId, jobId, 'progress');

            const outcome = await runWithRetry(
              rt,
              (signal) =>
                executors.generateLesson(db, les.id, {
                  level,
                  useWebSearch,
                  signal,
                }),
              executors.maxRetries,
              executors.retryDelayMs,
              executors.lessonTimeoutMs,
            );

            rt.activeItems.delete(activeKey);
            if (!treeExists(db, treeId)) return;

            if (!outcome.ok && outcome.abortedByStop) {
              return;
            }

            lastCheckpoint = {
              phase: 'lessons',
              nodeId: node.id,
              nodeTitle: node.title,
              lessonId: les.id,
              lessonTitle: les.title,
              updatedAt: nowIso(),
            };

            if (outcome.ok) {
              updateJobRow(db, jobId, { checkpoint: lastCheckpoint });
              syncCoverageIntoJob(db, jobId, treeId);
              emitTreeEvent(db, treeId, jobId, 'item_done', {
                stage: 'lesson',
                nodeId: node.id,
                lessonId: les.id,
                ok: true,
              });
            } else {
              pushFailure({
                stage: 'lesson',
                nodeId: node.id,
                nodeTitle: node.title,
                lessonId: les.id,
                lessonTitle: les.title,
                error: outcome.error,
                attempts: outcome.attempts,
              });
              updateJobRow(db, jobId, { checkpoint: lastCheckpoint });
              syncCoverageIntoJob(db, jobId, treeId);
              emitTreeEvent(db, treeId, jobId, 'item_done', {
                stage: 'lesson',
                nodeId: node.id,
                lessonId: les.id,
                ok: false,
              });
            }
          }
        }
      };

      if (nodeQueues.length > 0 && !rt.desiredStop) {
        const workerCount = Math.min(concurrency, nodeQueues.length);
        await Promise.all(Array.from({ length: workerCount }, () => lessonNodeWorker()));
      }
    }

    if (!treeExists(db, treeId)) return;

    syncCoverageIntoJob(db, jobId, treeId);

    if (rt.desiredStop) {
      const finalStopStatus: GenerationJobStatus =
        rt.desiredStop === 'cancelled' ? 'cancelled' : 'paused';
      updateJobRow(db, jobId, {
        status: finalStopStatus,
        errorMessage: rt.stopReason,
        checkpoint: lastCheckpoint,
        finishedAt: finalStopStatus === 'cancelled' ? nowIso() : null,
      });
      emitTreeEvent(db, treeId, jobId, 'done');
      return;
    }

    const finalStatus: GenerationJobStatus =
      failures.length > 0 ? 'completed_with_errors' : 'completed';
    updateJobRow(db, jobId, {
      status: finalStatus,
      phase: 'done',
      failedCount: failures.length,
      failures,
      checkpoint: lastCheckpoint,
      errorMessage:
        failures.length > 0 ? `有 ${failures.length} 项生成失败，可查看明细并一键仅重试失败项` : '',
      finishedAt: nowIso(),
    });
    emitTreeEvent(db, treeId, jobId, 'done');
  } catch (err) {
    if (!treeExists(db, treeId)) return;
    const msg = err instanceof Error ? err.message : String(err);
    updateJobRow(db, jobId, {
      status: 'failed',
      errorMessage: msg,
      checkpoint: lastCheckpoint,
      finishedAt: nowIso(),
    });
    emitTreeEvent(db, treeId, jobId, 'done');
  } finally {
    if (activeRuntimes.get(treeId) === rt) {
      activeRuntimes.delete(treeId);
    }
  }
}

function launchJobRuntime(opts: {
  db: DatabaseSync;
  jobId: string;
  treeId: string;
  mode: GenerationJobMode;
  concurrency: number;
  level?: LessonLevel;
  useWebSearch?: boolean;
  retryOnly?: boolean;
  retryTargets?: { syllabusNodeIds: Set<string>; lessonIds: Set<string> };
}): ActiveJobRuntime {
  const rt: ActiveJobRuntime = {
    jobId: opts.jobId,
    treeId: opts.treeId,
    mode: opts.mode,
    desiredStop: null,
    stopReason: '',
    activeItems: new Map(),
    activeControllers: new Set(),
    wakeResolvers: new Set(),
    donePromise: Promise.resolve(),
  };
  activeRuntimes.set(opts.treeId, rt);
  rt.donePromise = executeJobLoop({
    db: opts.db,
    rt,
    jobId: opts.jobId,
    treeId: opts.treeId,
    concurrency: opts.concurrency,
    level: opts.level,
    useWebSearch: opts.useWebSearch,
    retryOnly: opts.retryOnly,
    retryTargets: opts.retryTargets,
  });
  return rt;
}

export function startTreeGenerationJob(
  db: DatabaseSync,
  treeId: string,
  opts: {
    mode: GenerationJobMode;
    concurrency?: number;
    level?: LessonLevel;
    useWebSearch?: boolean;
    retryOnly?: boolean;
  },
): GenerationJob {
  if (!treeExists(db, treeId)) {
    throw new Error('找不到该知识树');
  }

  // If a job is already running for this tree, deduplicate or upgrade outline_all -> full_all
  const runningRt = activeRuntimes.get(treeId);
  if (runningRt && !runningRt.desiredStop) {
    if (opts.mode === 'full_all' && runningRt.mode === 'outline_all') {
      runningRt.mode = 'full_all';
      updateJobRow(db, runningRt.jobId, { mode: 'full_all' });
      emitTreeEvent(db, treeId, runningRt.jobId, 'progress');
    }
    const existing = getGenerationJobById(db, runningRt.jobId);
    if (existing) return existing;
  }

  const concurrency = clampConcurrency(opts.concurrency);
  const mode: GenerationJobMode = opts.mode === 'outline_all' ? 'outline_all' : 'full_all';
  const level = opts.level ? normalizeLessonLevel(opts.level) : null;
  const useWebSearch = opts.useWebSearch !== undefined ? opts.useWebSearch : null;

  const cov = computeTreeGenerationCoverage(db, treeId);
  const now = nowIso();
  const jobId = newId('gjob');

  const alreadyComplete =
    !opts.retryOnly &&
    (mode === 'outline_all'
      ? cov.missingSyllabusNodes === 0
      : cov.missingSyllabusNodes === 0 && cov.outlinedLessons === 0);

  if (alreadyComplete) {
    db.prepare(
      `INSERT INTO generation_jobs (
        id, tree_id, mode, status, phase, concurrency, level, use_web_search,
        total_nodes, outlined_nodes, total_lessons, completed_lessons,
        failed_count, skipped_count, failures_json, checkpoint_json, error_message,
        created_at, started_at, updated_at, finished_at
      ) VALUES (?, ?, ?, 'completed', 'done', ?, ?, ?, ?, ?, ?, ?, 0, 0, '[]', 'null', '', ?, ?, ?, ?)`,
    ).run(
      jobId,
      treeId,
      mode,
      concurrency,
      level,
      useWebSearch === null ? null : useWebSearch ? 1 : 0,
      cov.totalStudyNodes,
      cov.outlinedNodes,
      cov.totalLessons,
      cov.generatedLessons,
      now,
      now,
      now,
      now,
    );
    return getGenerationJobById(db, jobId)!;
  }

  // If retryOnly, inspect latest job's failures
  let retryTargets: { syllabusNodeIds: Set<string>; lessonIds: Set<string> } | undefined;
  if (opts.retryOnly) {
    const prev = getLatestGenerationJob(db, treeId);
    const syllabusNodeIds = new Set<string>();
    const lessonIds = new Set<string>();
    for (const f of prev?.failures ?? []) {
      if (f.stage === 'syllabus') syllabusNodeIds.add(f.nodeId);
      if (f.stage === 'lesson' && f.lessonId) lessonIds.add(f.lessonId);
    }
    retryTargets = { syllabusNodeIds, lessonIds };
  }

  db.prepare(
    `INSERT INTO generation_jobs (
      id, tree_id, mode, status, phase, concurrency, level, use_web_search,
      total_nodes, outlined_nodes, total_lessons, completed_lessons,
      failed_count, skipped_count, failures_json, checkpoint_json, error_message,
      created_at, started_at, updated_at, finished_at
    ) VALUES (?, ?, ?, 'queued', 'syllabus', ?, ?, ?, ?, ?, ?, ?, 0, 0, '[]', 'null', '', ?, ?, ?, NULL)`,
  ).run(
    jobId,
    treeId,
    mode,
    concurrency,
    level,
    useWebSearch === null ? null : useWebSearch ? 1 : 0,
    cov.totalStudyNodes,
    cov.outlinedNodes,
    cov.totalLessons,
    cov.generatedLessons,
    now,
    now,
    now,
  );

  launchJobRuntime({
    db,
    jobId,
    treeId,
    mode,
    concurrency,
    level: level ?? undefined,
    useWebSearch: useWebSearch ?? undefined,
    retryOnly: opts.retryOnly,
    retryTargets,
  });

  return getGenerationJobById(db, jobId)!;
}

export function pauseTreeGenerationJob(
  db: DatabaseSync,
  treeId: string,
  jobId?: string,
  reason = '已手动暂停，随时可从当前断点继续生成',
): GenerationJob | null {
  const rt = activeRuntimes.get(treeId);
  const targetJobId = jobId || rt?.jobId || getLatestGenerationJob(db, treeId)?.id;
  if (!targetJobId) return null;

  if (rt && rt.jobId === targetJobId) {
    const alreadyPausing = rt.desiredStop === 'paused';
    rt.desiredStop = 'paused';
    rt.stopReason = reason;
    wakeRuntime(rt);
    if (alreadyPausing) {
      // Second click on Pause while still waiting: immediately abort hung requests!
      abortActiveControllers(rt, reason);
    }
    if (rt.activeItems.size === 0 || alreadyPausing) {
      updateJobRow(db, targetJobId, { status: 'paused', errorMessage: reason });
      emitTreeEvent(db, treeId, targetJobId, 'progress');
    } else {
      updateJobRow(db, targetJobId, {
        errorMessage: '正在等待当前节写入后平滑暂停（再点一次暂停或点取消可立即中断）…',
      });
      emitTreeEvent(db, treeId, targetJobId, 'progress');
    }
    return getGenerationJobById(db, targetJobId);
  }

  const job = getGenerationJobById(db, targetJobId);
  if (!job || job.treeId !== treeId) return null;
  if (job.status === 'queued' || job.status === 'running') {
    updateJobRow(db, targetJobId, { status: 'paused', errorMessage: reason });
    emitTreeEvent(db, treeId, targetJobId, 'done');
  }
  return getGenerationJobById(db, targetJobId);
}

export function cancelTreeGenerationJob(
  db: DatabaseSync,
  treeId: string,
  jobId?: string,
  reason = '已取消后台批量生成（已完成的课时均已完整保留）',
): GenerationJob | null {
  const rt = activeRuntimes.get(treeId);
  const targetJobId = jobId || rt?.jobId || getLatestGenerationJob(db, treeId)?.id;
  if (!targetJobId) return null;

  if (rt && rt.jobId === targetJobId) {
    rt.desiredStop = 'cancelled';
    rt.stopReason = reason;
    wakeRuntime(rt);
    abortActiveControllers(rt, reason);
    updateJobRow(db, targetJobId, {
      status: 'cancelled',
      errorMessage: reason,
      finishedAt: nowIso(),
    });
    emitTreeEvent(db, treeId, targetJobId, 'done');
    return getGenerationJobById(db, targetJobId);
  }

  const job = getGenerationJobById(db, targetJobId);
  if (!job || job.treeId !== treeId) return null;
  if (job.status === 'queued' || job.status === 'running' || job.status === 'paused') {
    updateJobRow(db, targetJobId, {
      status: 'cancelled',
      errorMessage: reason,
      finishedAt: nowIso(),
    });
    emitTreeEvent(db, treeId, targetJobId, 'done');
  }
  return getGenerationJobById(db, targetJobId);
}

export function cancelActiveTreeGenerationJob(
  db: DatabaseSync,
  treeId: string,
  reason = '骨架已更新，旧批量生成任务已自动停止',
): void {
  const rt = activeRuntimes.get(treeId);
  if (rt) {
    cancelTreeGenerationJob(db, treeId, rt.jobId, reason);
  }
}

export function resumeTreeGenerationJob(
  db: DatabaseSync,
  treeId: string,
  jobId: string,
  opts: { retryOnly?: boolean; mode?: GenerationJobMode } = {},
): GenerationJob {
  const job = getGenerationJobById(db, jobId);
  if (!job || job.treeId !== treeId) {
    throw new Error('找不到该批量生成任务');
  }

  const runningRt = activeRuntimes.get(treeId);
  if (runningRt && runningRt.jobId === jobId && !runningRt.desiredStop) {
    return getGenerationJobById(db, jobId)!;
  }
  if (runningRt && runningRt.jobId !== jobId && !runningRt.desiredStop) {
    throw new Error('当前知识树已有正在运行的批量生成任务');
  }

  const nextMode: GenerationJobMode = opts.mode ?? job.mode;
  let retryTargets: { syllabusNodeIds: Set<string>; lessonIds: Set<string> } | undefined;
  if (opts.retryOnly) {
    const syllabusNodeIds = new Set<string>();
    const lessonIds = new Set<string>();
    for (const f of job.failures) {
      if (f.stage === 'syllabus') syllabusNodeIds.add(f.nodeId);
      if (f.stage === 'lesson' && f.lessonId) lessonIds.add(f.lessonId);
    }
    retryTargets = { syllabusNodeIds, lessonIds };
  }

  updateJobRow(db, jobId, {
    mode: nextMode,
    status: 'queued',
    errorMessage: '',
    failures: [],
    failedCount: 0,
    finishedAt: null,
  });

  launchJobRuntime({
    db,
    jobId,
    treeId,
    mode: nextMode,
    concurrency: job.concurrency,
    level: job.level ?? undefined,
    useWebSearch: job.useWebSearch ?? undefined,
    retryOnly: opts.retryOnly,
    retryTargets,
  });

  return getGenerationJobById(db, jobId)!;
}

/** Await completion of the active job for a tree (used in deterministic tests) */
export async function waitForTreeGenerationJobIdle(treeId: string): Promise<void> {
  const rt = activeRuntimes.get(treeId);
  if (rt) {
    await rt.donePromise;
  }
}
