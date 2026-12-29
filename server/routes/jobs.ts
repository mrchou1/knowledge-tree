import { Hono } from 'hono';
import { getDb } from '../db/client.js';
import {
  cancelTreeGenerationJob,
  getTreeGenerationStatus,
  pauseTreeGenerationJob,
  resumeTreeGenerationJob,
  startTreeGenerationJob,
  subscribeTreeGenerationEvents,
} from '../services/generationJobs.js';
import type { GenerationJobMode, LessonLevel } from '../../shared/types.js';

export const jobsRoutes = new Hono();

jobsRoutes.get('/trees/:treeId/generation-job', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);
  return c.json(getTreeGenerationStatus(db, treeId));
});

jobsRoutes.post('/trees/:treeId/generation-jobs', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    mode?: GenerationJobMode;
    concurrency?: number;
    level?: LessonLevel;
    useWebSearch?: boolean;
    retryOnly?: boolean;
  };

  const mode: GenerationJobMode = body.mode === 'outline_all' ? 'outline_all' : 'full_all';
  try {
    const job = startTreeGenerationJob(db, treeId, {
      mode,
      concurrency: body.concurrency ?? 2,
      level: body.level,
      useWebSearch: body.useWebSearch,
      retryOnly: Boolean(body.retryOnly),
    });
    return c.json({ job, coverage: getTreeGenerationStatus(db, treeId).coverage }, 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

jobsRoutes.post('/trees/:treeId/generation-jobs/:jobId/pause', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  const jobId = c.req.param('jobId');
  const job = pauseTreeGenerationJob(db, treeId, jobId);
  if (!job) return c.json({ error: '找不到该批量生成任务' }, 404);
  return c.json({ job, coverage: getTreeGenerationStatus(db, treeId).coverage });
});

jobsRoutes.post('/trees/:treeId/generation-jobs/:jobId/cancel', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  const jobId = c.req.param('jobId');
  const job = cancelTreeGenerationJob(db, treeId, jobId);
  if (!job) return c.json({ error: '找不到该批量生成任务' }, 404);
  return c.json({ job, coverage: getTreeGenerationStatus(db, treeId).coverage });
});

jobsRoutes.post('/trees/:treeId/generation-jobs/:jobId/resume', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  const jobId = c.req.param('jobId');
  const body = (await c.req.json().catch(() => ({}))) as {
    retryOnly?: boolean;
    mode?: GenerationJobMode;
  };
  try {
    const job = resumeTreeGenerationJob(db, treeId, jobId, {
      retryOnly: Boolean(body.retryOnly),
      mode: body.mode,
    });
    return c.json({ job, coverage: getTreeGenerationStatus(db, treeId).coverage });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

jobsRoutes.get('/trees/:treeId/generation-jobs/stream', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const closeSafely = () => {
        if (closed) return;
        closed = true;
        cleanup?.();
        cleanup = null;
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closeSafely();
        }
      };

      const initial = getTreeGenerationStatus(db, treeId);
      send('snapshot', initial);

      const isActive =
        initial.job && (initial.job.status === 'queued' || initial.job.status === 'running');
      if (!isActive) {
        send('done', initial);
        closeSafely();
        return;
      }

      const unsub = subscribeTreeGenerationEvents(treeId, (ev) => {
        send(ev.type, { job: ev.job, coverage: ev.coverage, item: ev.item });
        if (ev.type === 'done') {
          closeSafely();
        }
      });

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          closeSafely();
        }
      }, 15_000);

      cleanup = () => {
        clearInterval(heartbeat);
        unsub();
      };

      c.req.raw.signal.addEventListener('abort', closeSafely, { once: true });
    },
    cancel() {
      cleanup?.();
      cleanup = null;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
});
