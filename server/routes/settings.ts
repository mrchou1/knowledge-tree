import { Hono } from 'hono';
import { getDb } from '../db/client.js';
import {
  completeOnce,
  getPublicSettings,
  getRawSettings,
  saveSettings,
  testWebSearchSettings,
} from '../ai/providers.js';
import type { AISettingsUpdate } from '../../shared/types.js';

export const settingsRoutes = new Hono();

settingsRoutes.get('/settings', (c) => {
  const { db } = getDb();
  return c.json(getPublicSettings(db));
});

settingsRoutes.put('/settings', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as AISettingsUpdate;
  const updated = saveSettings(db, body);
  return c.json(updated);
});

settingsRoutes.post('/settings/test', async (c) => {
  const { db } = getDb();
  const settings = getRawSettings(db);
  const started = Date.now();
  try {
    const reply = await completeOnce({
      settings,
      systemPrompt: '你是一个连通性测试助手，只回复“连接成功”四个字即可。',
      userPrompt: '测试连接',
    });
    return c.json({
      ok: true,
      latencyMs: Date.now() - started,
      reply: reply.trim().slice(0, 80),
      model: settings.model,
      provider: settings.provider,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      },
      400,
    );
  }
});

settingsRoutes.post('/settings/test-search', async (c) => {
  const { db } = getDb();
  const settings = getRawSettings(db);
  const started = Date.now();
  try {
    const result = await testWebSearchSettings(settings);
    return c.json(result);
  } catch (err) {
    return c.json(
      {
        ok: false,
        latencyMs: Date.now() - started,
        usedWebSearch: false,
        strategyLabel: '',
        citationCount: 0,
        citations: [],
        searchNote: '',
        error: err instanceof Error ? err.message : String(err),
      },
      400,
    );
  }
});
