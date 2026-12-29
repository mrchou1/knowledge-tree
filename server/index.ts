import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb } from './db/client.js';
import { seedIfEmpty } from './db/seed.js';
import { treesRoutes } from './routes/trees.js';
import { pruningRoutes } from './routes/pruning.js';
import { soilRoutes } from './routes/soil.js';
import { aiRoutes } from './routes/ai.js';
import { exportRoutes } from './routes/export.js';
import { settingsRoutes } from './routes/settings.js';
import { inboxRoutes } from './routes/inbox.js';
import { forestRoutes } from './routes/forest.js';
import { lessonsRoutes } from './routes/lessons.js';
import { blueprintRoutes } from './routes/blueprint.js';
import { studyRoutes } from './routes/study.js';
import { sourcesRoutes } from './routes/sources.js';
import { notesRoutes } from './routes/notes.js';
import { jobsRoutes } from './routes/jobs.js';

export function createApp(): Hono {
  const { db } = getDb();
  seedIfEmpty(db);

  const app = new Hono();

  app.get('/api/health', (c) => c.json({ ok: true, name: 'knowledge-tree', version: '5.2.0' }));

  app.route('/api', treesRoutes);
  app.route('/api', pruningRoutes);
  app.route('/api', soilRoutes);
  app.route('/api', aiRoutes);
  app.route('/api', exportRoutes);
  app.route('/api', settingsRoutes);
  app.route('/api', inboxRoutes);
  app.route('/api', forestRoutes);
  app.route('/api', lessonsRoutes);
  app.route('/api', blueprintRoutes);
  app.route('/api', studyRoutes);
  app.route('/api', sourcesRoutes);
  app.route('/api', notesRoutes);
  app.route('/api', jobsRoutes);

  // Serve built frontend in production mode (or whenever dist/ exists)
  const distDir = path.join(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use('/assets/*', serveStatic({ root: './dist' }));
    app.use('/manifest.webmanifest', serveStatic({ root: './dist' }));
    app.use('/icon.svg', serveStatic({ root: './dist' }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api')) {
        return c.json({ error: 'Not Found' }, 404);
      }
      const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf-8');
      return c.html(indexHtml);
    });
  }

  return app;
}

function getLanIp(): string | null {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return null;
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server/index.ts') || process.argv[1].endsWith('server/index.js'));

if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3721);
  const host = process.env.HOST?.trim() || '0.0.0.0';
  const app = createApp();
  serve({ fetch: app.fetch, port, hostname: host }, () => {
    const lan = host === '0.0.0.0' || host === '::' ? getLanIp() : null;
    console.log(`\n🌳 知树 · Knowledge Tree 服务已启动`);
    console.log(`   本机访问：http://localhost:${port}`);
    if (lan) {
      console.log(`   手机同局域网访问：http://${lan}:${port}`);
    }
    console.log(`   本地数据库：${getDb().dbPath}\n`);
  });
}
