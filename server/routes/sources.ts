import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, newId, nowIso, touchTree } from '../db/client.js';
import { loadTreeDetail } from './trees.js';
import {
  chunkParsedDoc,
  parseMarkdownOrText,
  parseUploadedFile,
  parseWebUrl,
  type ParsedSourceDoc,
} from '../sources/parser.js';
import {
  analyzeTreeSources,
  loadSourceChunksByIds,
  loadTreeSourceChunks,
  loadTreeSources,
  retrieveNodeGroundedChunks,
  retrieveRelevantChunks,
} from '../sources/analyzer.js';
import {
  DEFAULT_STAGE_STATES,
  normalizeCognitiveLevel,
  normalizeGenerationMode,
  normalizeLessonLevel,
  normalizeStudyPace,
  type CognitiveLevel,
  type GenerationMode,
  type LessonLevel,
  type SourceTreeCreateResult,
  type StudyPace,
} from '../../shared/types.js';
import {
  cancelActiveTreeGenerationJob,
  startTreeGenerationJob,
} from '../services/generationJobs.js';

export const sourcesRoutes = new Hono();

const MAX_FILE_BYTES = 35 * 1024 * 1024; // 35 MB per file (covers thick PDFs/EPUBs)

function persistParsedDoc(db: DatabaseSync, treeId: string, doc: ParsedSourceDoc): string {
  const sourceId = newId('src');
  const chunks = chunkParsedDoc(doc);
  const outlineSummary = doc.sections
    .slice(0, 40)
    .map((s) => s.chapterTitle)
    .filter(Boolean)
    .join(' / ')
    .slice(0, 1200);

  db.prepare(
    `INSERT INTO tree_sources (
      id, tree_id, title, format, source_ref, char_count, chapter_count, outline_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sourceId,
    treeId,
    doc.title,
    doc.format,
    doc.sourceRef,
    doc.totalChars,
    doc.sections.length,
    outlineSummary,
    nowIso(),
  );

  const insertChunk = db.prepare(
    `INSERT INTO source_chunks (
      id, source_id, tree_id, chunk_index, chapter_title, location_label, content, summary
    ) VALUES (?, ?, ?, ?, ?, ?, ?, '')`,
  );
  for (const ch of chunks) {
    insertChunk.run(
      newId('chk'),
      sourceId,
      treeId,
      ch.chunkIndex,
      ch.chapterTitle,
      ch.locationLabel,
      ch.content,
    );
  }
  return sourceId;
}

async function extractInputsFromRequest(
  req: Request,
): Promise<{
  docs: ParsedSourceDoc[];
  warnings: string[];
  title: string;
  readingGoal: string;
  level?: LessonLevel;
  cognitiveLevel?: CognitiveLevel;
  studyPace: StudyPace;
  generationMode: GenerationMode;
  priorKnowledgeNote: string;
  reanalyze: boolean;
}> {
  const contentType = req.headers.get('content-type') ?? '';
  const docs: ParsedSourceDoc[] = [];
  const warnings: string[] = [];
  let title = '';
  let readingGoal = '';
  let level: LessonLevel | undefined;
  let cognitiveLevel: CognitiveLevel | undefined;
  let studyPace: StudyPace = 'auto';
  let generationMode: GenerationMode = 'on_demand';
  let priorKnowledgeNote = '';
  let reanalyze = true;
  let urls: string[] = [];
  let rawText = '';
  const uploadedFiles: File[] = [];

  if (contentType.includes('multipart/form-data')) {
    const fd = await req.formData();
    title = String(fd.get('title') ?? '').trim();
    readingGoal = String(fd.get('readingGoal') ?? '').trim();
    priorKnowledgeNote = String(fd.get('priorKnowledgeNote') ?? '').trim();
    const lv = String(fd.get('level') ?? '');
    if (lv === 'beginner' || lv === 'intermediate' || lv === 'advanced') {
      level = normalizeLessonLevel(lv);
    }
    const cl = String(fd.get('cognitiveLevel') ?? '');
    if (cl === 'novice' || cl === 'intermediate' || cl === 'expert') {
      cognitiveLevel = cl;
    }
    const sp = String(fd.get('studyPace') ?? '');
    if (sp) studyPace = normalizeStudyPace(sp);
    const gm = String(fd.get('generationMode') ?? '');
    if (gm) generationMode = normalizeGenerationMode(gm);
    if (String(fd.get('reanalyze') ?? 'true') === 'false') reanalyze = false;

    rawText = String(fd.get('rawText') ?? '').trim();
    const urlsRaw = String(fd.get('urls') ?? '').trim();
    if (urlsRaw) {
      try {
        const parsedUrls = JSON.parse(urlsRaw);
        if (Array.isArray(parsedUrls)) {
          urls = parsedUrls.map((u) => String(u).trim()).filter(Boolean);
        }
      } catch {
        urls = urlsRaw
          .split(/[\n,]/)
          .map((u) => u.trim())
          .filter(Boolean);
      }
    }

    for (const entry of fd.getAll('files')) {
      if (entry instanceof File && entry.size > 0) uploadedFiles.push(entry);
    }
    const singleFile = fd.get('file');
    if (singleFile instanceof File && singleFile.size > 0) uploadedFiles.push(singleFile);
  } else {
    const body = (await req.json().catch(() => ({}))) as {
      title?: string;
      readingGoal?: string;
      level?: LessonLevel;
      cognitiveLevel?: CognitiveLevel;
      studyPace?: StudyPace;
      generationMode?: GenerationMode;
      priorKnowledgeNote?: string;
      urls?: string[];
      rawText?: string;
      reanalyze?: boolean;
    };
    title = (body.title ?? '').trim();
    readingGoal = (body.readingGoal ?? '').trim();
    priorKnowledgeNote = (body.priorKnowledgeNote ?? '').trim();
    if (body.level === 'beginner' || body.level === 'intermediate' || body.level === 'advanced') {
      level = body.level;
    }
    if (
      body.cognitiveLevel === 'novice' ||
      body.cognitiveLevel === 'intermediate' ||
      body.cognitiveLevel === 'expert'
    ) {
      cognitiveLevel = body.cognitiveLevel;
    }
    if (body.studyPace) studyPace = normalizeStudyPace(body.studyPace);
    if (body.generationMode) generationMode = normalizeGenerationMode(body.generationMode);
    if (body.reanalyze === false) reanalyze = false;
    urls = (body.urls ?? []).map((u) => String(u).trim()).filter(Boolean);
    rawText = (body.rawText ?? '').trim();
  }

  for (const file of uploadedFiles.slice(0, 8)) {
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`文件「${file.name}」超过 35MB 上限，请拆分后上传。`);
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const doc = await parseUploadedFile(file.name, buf);
    if (doc.warning) warnings.push(doc.warning);
    docs.push(doc);
  }

  for (const u of urls.slice(0, 6)) {
    const doc = await parseWebUrl(u);
    if (doc.warning) warnings.push(doc.warning);
    docs.push(doc);
  }

  if (rawText.length >= 20) {
    docs.push(parseMarkdownOrText(rawText, title, 'text', '手动粘贴'));
  }

  return {
    docs,
    warnings,
    title,
    readingGoal,
    level,
    cognitiveLevel,
    studyPace,
    generationMode,
    priorKnowledgeNote,
    reanalyze,
  };
}

sourcesRoutes.post('/sources/create-tree', async (c) => {
  const { db } = getDb();
  const wantsSSE = (c.req.header('accept') ?? '').includes('text/event-stream');

  let extracted: Awaited<ReturnType<typeof extractInputsFromRequest>>;
  try {
    extracted = await extractInputsFromRequest(c.req.raw);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }

  if (extracted.docs.length === 0) {
    return c.json({ error: '请至少上传 1 份文档/电子书、填写 1 个文章链接或粘贴一段正文' }, 400);
  }

  const runPipeline = async (
    emit?: (step: number, message: string) => void,
  ): Promise<SourceTreeCreateResult> => {
    const totalChars = extracted.docs.reduce((sum, d) => sum + d.totalChars, 0);
    const singleHighConf =
      extracted.docs.length === 1 && extracted.docs[0].titleConfidence === 'high';
    const allowAutoTitle = !extracted.title && !singleHighConf;
    const defaultTitle = extracted.title
      ? extracted.title.slice(0, 36)
      : singleHighConf
        ? extracted.docs[0].title.slice(0, 36)
        : extracted.docs.length === 1
          ? extracted.docs[0].title.slice(0, 36)
          : `${extracted.docs[0].title.slice(0, 18)} 等 ${extracted.docs.length} 份资料精读`;

    emit?.(
      1,
      `已解析 ${extracted.docs.length} 份资料（约 ${Math.max(1, Math.round(totalChars / 1000))}k 字），正在建立章节切片索引…`,
    );

    const treeId = newId('tree');
    const now = nowIso();
    const initStates = { ...DEFAULT_STAGE_STATES, roots: 'verified' as const };
    const explicitReadingGoal = extracted.readingGoal.trim();

    const resolvedCog: CognitiveLevel = extracted.cognitiveLevel
      ? extracted.cognitiveLevel
      : extracted.level
        ? normalizeCognitiveLevel(extracted.level)
        : 'novice';

    db.prepare(
      `INSERT INTO trees (
        id, title, topic, tree_kind, cognitive_level, study_pace, prior_knowledge_note,
        root_goal, root_deadline, root_project,
        current_stage, stage_states_json, cycle_count, created_at, updated_at, last_active_at
      ) VALUES (?, ?, ?, 'source', ?, ?, ?, ?, ?, '', 'trunk', ?, 1, ?, ?, ?)`,
    ).run(
      treeId,
      defaultTitle,
      defaultTitle,
      resolvedCog,
      extracted.studyPace,
      extracted.priorKnowledgeNote,
      explicitReadingGoal,
      new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10),
      JSON.stringify(initStates),
      now,
      now,
      now,
    );

    for (const doc of extracted.docs) {
      persistParsedDoc(db, treeId, doc);
    }

    const res = await analyzeTreeSources(db, treeId, {
      readingGoal: explicitReadingGoal,
      cognitiveLevel: resolvedCog,
      studyPace: extracted.studyPace,
      level: extracted.level,
      allowAutoTitle,
      onProgress: (msg) => emit?.(2, msg),
    });

    let generationJob = null;
    if (extracted.generationMode !== 'on_demand') {
      generationJob = startTreeGenerationJob(db, treeId, {
        mode: extracted.generationMode,
        concurrency: 2,
        level: extracted.level,
      });
      emit?.(
        3,
        extracted.generationMode === 'outline_all'
          ? '核心观点总览已就绪，后台正在为你生成完整课程目录…'
          : '核心观点总览已就绪，后台已启动 2 路并发预备全套微课…',
      );
    } else {
      emit?.(3, '核心观点总览与伴读知识树已就绪！');
    }
    return { detail: res.detail, warnings: extracted.warnings, generationJob };
  };

  if (!wantsSSE) {
    try {
      const result = await runPipeline();
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: `精读建树失败：${err instanceof Error ? err.message : String(err)}` },
        502,
      );
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        const result = await runPipeline((step, message) => send('progress', { step, message }));
        send('done', result);
      } catch (err) {
        send('error', {
          error: `精读建树失败：${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        controller.close();
      }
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

sourcesRoutes.get('/trees/:id/sources', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  return c.json({
    sources: loadTreeSources(db, treeId),
    digest: detail.tree.sourceDigest,
  });
});

sourcesRoutes.get('/trees/:id/sources/chunks', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const sourceId = c.req.query('sourceId') || undefined;
  const q = (c.req.query('q') || '').trim();
  const nodeId = c.req.query('nodeId') || undefined;
  const idsParam = (c.req.query('ids') || '').trim();
  const limit = Math.min(120, Math.max(1, Number(c.req.query('limit') ?? 40)));

  if (idsParam) {
    const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
    return c.json(loadSourceChunksByIds(db, treeId, ids));
  }
  if (q) {
    return c.json(retrieveRelevantChunks(db, treeId, q, Math.min(limit, 16), true));
  }
  if (nodeId && !sourceId) {
    const detail = loadTreeDetail(db, treeId);
    const node = detail?.nodes.find((n) => n.id === nodeId);
    if (detail && node) {
      return c.json(
        retrieveNodeGroundedChunks(
          db,
          detail,
          node,
          `${node.title} ${node.summary} ${node.example}`,
          8,
        ),
      );
    }
  }
  return c.json(loadTreeSourceChunks(db, treeId, { sourceId, limit }));
});

sourcesRoutes.post('/trees/:id/sources/add', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  let extracted: Awaited<ReturnType<typeof extractInputsFromRequest>>;
  try {
    extracted = await extractInputsFromRequest(c.req.raw);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
  if (extracted.docs.length === 0) {
    return c.json({ error: '请至少选择 1 份文档或输入 1 个链接' }, 400);
  }

  for (const doc of extracted.docs) {
    persistParsedDoc(db, treeId, doc);
  }
  db.prepare("UPDATE trees SET tree_kind = 'source', source_map_cache_json = '' WHERE id = ?").run(
    treeId,
  );
  touchTree(db, treeId);

  if (extracted.reanalyze) {
    const analyzed = await analyzeTreeSources(db, treeId, {
      readingGoal: extracted.readingGoal || detail.tree.rootGoal,
      level: extracted.level,
    });
    return c.json({
      addedCount: extracted.docs.length,
      warnings: extracted.warnings,
      detail: analyzed.detail,
    });
  }

  return c.json({
    addedCount: extracted.docs.length,
    warnings: extracted.warnings,
    detail: loadTreeDetail(db, treeId),
  });
});

sourcesRoutes.delete('/trees/:id/sources/:sourceId', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const sourceId = c.req.param('sourceId');
  const res = db
    .prepare('DELETE FROM tree_sources WHERE id = ? AND tree_id = ?')
    .run(sourceId, treeId);
  if (res.changes === 0) return c.json({ error: '找不到该资料' }, 404);
  db.prepare("UPDATE trees SET source_map_cache_json = '' WHERE id = ?").run(treeId);
  touchTree(db, treeId);
  return c.json({ ok: true, detail: loadTreeDetail(db, treeId) });
});

sourcesRoutes.post('/trees/:id/sources/reanalyze', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const wantsSSE = (c.req.header('accept') ?? '').includes('text/event-stream');
  const body = (await c.req.json().catch(() => ({}))) as {
    readingGoal?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
    replaceSkeleton?: boolean;
    forceRemap?: boolean;
  };
  if (
    body.priorKnowledgeNote !== undefined ||
    body.cognitiveLevel !== undefined ||
    body.studyPace !== undefined
  ) {
    const detail = loadTreeDetail(db, treeId);
    if (detail) {
      db.prepare(
        'UPDATE trees SET cognitive_level = ?, study_pace = ?, prior_knowledge_note = ?, updated_at = ? WHERE id = ?',
      ).run(
        body.cognitiveLevel ?? detail.tree.cognitiveLevel,
        body.studyPace !== undefined ? normalizeStudyPace(body.studyPace) : detail.tree.studyPace,
        body.priorKnowledgeNote !== undefined
          ? body.priorKnowledgeNote.trim()
          : detail.tree.priorKnowledgeNote,
        nowIso(),
        treeId,
      );
    }
  }

  const runOpts = {
    ...body,
    replaceSkeleton: body.replaceSkeleton !== false,
    forceRemap: Boolean(body.forceRemap),
  };

  if (runOpts.replaceSkeleton) {
    cancelActiveTreeGenerationJob(db, treeId, '已触发按新视角重新提炼骨架，原批量生成任务已自动取消');
  }

  if (!wantsSSE) {
    try {
      const res = await analyzeTreeSources(db, treeId, runOpts);
      return c.json({ detail: res.detail, digest: res.digest });
    } catch (err) {
      return c.json(
        { error: `重新提炼失败：${err instanceof Error ? err.message : String(err)}` },
        502,
      );
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        const res = await analyzeTreeSources(db, treeId, {
          ...runOpts,
          onProgress: (message) => send('progress', { message }),
        });
        send('done', { detail: res.detail, digest: res.digest });
      } catch (err) {
        send('error', {
          error: `重新提炼失败：${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        controller.close();
      }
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
