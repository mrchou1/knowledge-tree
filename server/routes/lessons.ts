import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDb,
  mapInboxRow,
  mapLessonRow,
  mapNodeRow,
  mapPruningRow,
  mapSourceChunkRow,
  newId,
  nowIso,
  touchTree,
} from '../db/client.js';
import { loadTreeDetail } from './trees.js';
import { retrieveNodeGroundedChunks } from '../sources/analyzer.js';
import { completeOnce, completeWithSearch, getRawSettings, isAIConfigured } from '../ai/providers.js';
import {
  buildLessonContentPrompt,
  buildLessonRedTeamPrompt,
  buildLessonSyllabusPrompt,
} from '../ai/prompts.js';
import { computeNodeSyllabusBudget } from '../ai/sizing.js';
import { extractJsonObject, verifyAndFixQuizAnswerIndex } from '../ai/structured.js';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  normalizeLessonLevel,
  type CourseOutlineLessonItem,
  type LessonCheckQuiz,
  type LessonGlossaryTerm,
  type LessonLevel,
  type LessonRedTeamAudit,
  type LessonRedTeamCategory,
  type LessonRedTeamIssue,
  type LessonRedTeamSeverity,
  type LessonTakeawayLeaf,
  type NodeLesson,
  type TreeCourseOutline,
  type TreeNode,
} from '../../shared/types.js';

export const lessonsRoutes = new Hono();

interface RawLessonJsonShape {
  tldr?: string;
  contentMd?: string;
  analogyBoundary?: string;
  projectExample?: string;
  misconception?: string;
  verifyHints?: string[];
  citedChunkTags?: string[];
  checkQuiz?: {
    scenario?: string;
    options?: string[];
    correctOptionText?: string;
    answerIndex?: number;
    explanation?: string;
  };
  takeawayLeaves?: Array<{ title?: string; summary?: string; example?: string }>;
  glossary?: Array<{ term?: string; plain?: string; analogy?: string }>;
}

export function normalizeLessonGlossary(
  raw: unknown,
  level: LessonLevel,
  contentMd: string,
): LessonGlossaryTerm[] {
  if (lessonToCognitiveLevel(level) === 'expert') return [];
  if (!Array.isArray(raw)) return [];
  const lowerContent = contentMd.toLowerCase();
  const seen = new Set<string>();
  const matched: LessonGlossaryTerm[] = [];
  const fallback: LessonGlossaryTerm[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const term = String(rec.term ?? '').trim();
    const plain = String(rec.plain ?? '').trim();
    const analogy = String(rec.analogy ?? '').trim();
    if (term.length < 2 || term.length > 32 || plain.length < 4) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const clean: LessonGlossaryTerm = {
      term,
      plain: plain.slice(0, 120),
      ...(analogy ? { analogy: analogy.slice(0, 70) } : {}),
    };
    if (lowerContent.includes(key)) {
      matched.push(clean);
    } else {
      fallback.push(clean);
    }
  }
  return [...matched, ...fallback].slice(0, 6);
}

function unescapeJsonStringFragment(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Field-level salvage fallback if a model returns severely broken/truncated JSON for a lesson.
 */
function salvageLessonFieldsFromRawText(raw: string): RawLessonJsonShape | null {
  const parsed = extractJsonObject<RawLessonJsonShape>(raw);
  if (parsed && typeof parsed.contentMd === 'string' && parsed.contentMd.trim()) {
    return parsed;
  }
  const mdMatch = raw.match(
    /"contentMd"\s*:\s*"([\s\S]*?)"\s*,\s*"(?:analogyBoundary|projectExample|misconception|verifyHints|citedChunkTags|checkQuiz|takeawayLeaves)"/,
  );
  if (!mdMatch) return null;
  const tldrMatch = raw.match(/"tldr"\s*:\s*"([\s\S]*?)"\s*,\s*"contentMd"/);
  const boundaryMatch = raw.match(
    /"analogyBoundary"\s*:\s*"([\s\S]*?)"\s*,\s*"(?:projectExample|misconception)"/,
  );
  const projMatch = raw.match(
    /"projectExample"\s*:\s*"([\s\S]*?)"\s*,\s*"(?:misconception|verifyHints|checkQuiz)"/,
  );
  const miscMatch = raw.match(
    /"misconception"\s*:\s*"([\s\S]*?)"\s*,\s*"(?:verifyHints|citedChunkTags|checkQuiz|takeawayLeaves)"/,
  );
  return {
    tldr: tldrMatch ? unescapeJsonStringFragment(tldrMatch[1]) : '',
    contentMd: unescapeJsonStringFragment(mdMatch[1]),
    analogyBoundary: boundaryMatch ? unescapeJsonStringFragment(boundaryMatch[1]) : '',
    projectExample: projMatch ? unescapeJsonStringFragment(projMatch[1]) : '',
    misconception: miscMatch ? unescapeJsonStringFragment(miscMatch[1]) : '',
  };
}

/**
 * Transparently heals any previously saved lesson whose contentMd accidentally stored raw JSON
 * (e.g. due to unescaped ASCII quotes inside Chinese text). Pure non-destructive mapping!
 */
export function healRawJsonLesson(lesson: NodeLesson): NodeLesson {
  const raw = lesson.contentMd?.trim() ?? '';
  if (!raw || (!raw.startsWith('{') && !raw.startsWith('```'))) return lesson;
  if (!raw.includes('"contentMd"')) return lesson;

  const parsed = salvageLessonFieldsFromRawText(raw);
  if (!parsed || !parsed.contentMd?.trim()) return lesson;

  let healedQuiz = lesson.checkQuiz;
  if (
    !healedQuiz &&
    parsed.checkQuiz?.scenario &&
    Array.isArray(parsed.checkQuiz.options) &&
    parsed.checkQuiz.options.length >= 2
  ) {
    const optsList = parsed.checkQuiz.options.slice(0, 4).map((o) => String(o).trim());
    const explanation = String(parsed.checkQuiz.explanation ?? '').trim();
    healedQuiz = {
      scenario: parsed.checkQuiz.scenario.trim(),
      options: optsList,
      answerIndex: verifyAndFixQuizAnswerIndex(
        optsList,
        parsed.checkQuiz.answerIndex,
        parsed.checkQuiz.correctOptionText,
        explanation,
      ),
      explanation,
    };
  }

  let healedLeaves = lesson.takeawayLeaves;
  if (healedLeaves.length === 0 && Array.isArray(parsed.takeawayLeaves)) {
    healedLeaves = parsed.takeawayLeaves
      .filter((l) => l.title?.trim())
      .slice(0, 3)
      .map((l, idx) => ({
        id: `tlf_heal_${lesson.id}_${idx}`,
        title: String(l.title).trim(),
        summary: String(l.summary ?? '').trim(),
        example: String(l.example ?? '').trim(),
        harvestedLeafId: null,
      }));
  }

  return {
    ...lesson,
    tldr: lesson.tldr || String(parsed.tldr ?? '').trim(),
    contentMd: parsed.contentMd.trim(),
    analogyBoundary: lesson.analogyBoundary || String(parsed.analogyBoundary ?? '').trim(),
    projectExample: lesson.projectExample || String(parsed.projectExample ?? '').trim(),
    misconception: lesson.misconception || String(parsed.misconception ?? '').trim(),
    verifyHints:
      lesson.verifyHints.length > 0
        ? lesson.verifyHints
        : Array.isArray(parsed.verifyHints)
          ? parsed.verifyHints.map(String).filter(Boolean).slice(0, 3)
          : [],
    checkQuiz: healedQuiz,
    takeawayLeaves: healedLeaves,
    glossary:
      lesson.glossary.length > 0
        ? lesson.glossary
        : normalizeLessonGlossary(parsed.glossary, lesson.level, parsed.contentMd.trim()),
  };
}

export function loadNodeLessons(db: DatabaseSync, nodeId: string): NodeLesson[] {
  const rows = db
    .prepare('SELECT * FROM node_lessons WHERE node_id = ? ORDER BY sort_order ASC, created_at ASC')
    .all(nodeId) as Array<Record<string, unknown>>;
  return rows.map((r) => healRawJsonLesson(mapLessonRow(r)));
}

function loadAttachedInboxMaterials(
  db: DatabaseSync,
  inboxIds: string[],
): Array<{ title: string; rawContent: string }> {
  if (!Array.isArray(inboxIds) || inboxIds.length === 0) return [];
  const out: Array<{ title: string; rawContent: string }> = [];
  for (const id of inboxIds.slice(0, 3)) {
    const row = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (row) {
      const item = mapInboxRow(row);
      out.push({ title: item.title, rawContent: item.rawContent });
    }
  }
  return out;
}

export interface NodeSyllabusGenerateResult {
  generatedBy: 'ai' | 'local';
  usedWebSearch: boolean;
  searchNote: string;
  lessons: NodeLesson[];
}

export interface LessonGenerateResult {
  generatedBy: 'ai' | 'local';
  lesson: NodeLesson;
}

// Process-wide in-flight deduplication locks: prevents double billing & race writes
// when background batch generation and manual user clicks target the same node/lesson.
const inFlightSyllabus = new Map<string, Promise<NodeSyllabusGenerateResult>>();
const inFlightLessonGen = new Map<
  string,
  { level?: LessonLevel; promise: Promise<LessonGenerateResult> }
>();

export function isLessonGenerationInFlight(lessonId: string): boolean {
  return inFlightLessonGen.has(lessonId);
}

lessonsRoutes.get('/nodes/:nodeId/lessons', (c) => {
  const { db } = getDb();
  return c.json(loadNodeLessons(db, c.req.param('nodeId')));
});

lessonsRoutes.post('/nodes/:nodeId/lessons', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return c.json({ error: '找不到该节点' }, 404);
  const node = mapNodeRow(nodeRow);

  const body = (await c.req.json()) as { title: string; goal?: string; level?: LessonLevel };
  const title = (body.title ?? '').trim();
  if (!title) return c.json({ error: '请输入微课课时标题' }, 400);

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM node_lessons WHERE node_id = ?')
    .get(nodeId) as { m: number };
  const id = newId('les');
  const now = nowIso();
  const detail = loadTreeDetail(db, node.treeId);
  const inheritedLevel = cognitiveToLessonLevel(
    node.cognitiveOverride ?? detail?.tree.cognitiveLevel ?? 'novice',
  );
  const level: LessonLevel = body.level ? normalizeLessonLevel(body.level) : inheritedLevel;

  db.prepare(
    `INSERT INTO node_lessons (
      id, tree_id, node_id, sort_order, title, goal, level, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'outlined', ?, ?)`,
  ).run(id, node.treeId, nodeId, Number(maxRow.m) + 1, title, (body.goal ?? '').trim(), level, now, now);

  touchTree(db, node.treeId);
  const created = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapLessonRow(created), 201);
});

export async function generateNodeSyllabusById(
  db: DatabaseSync,
  nodeId: string,
  opts: {
    level?: LessonLevel;
    useWebSearch?: boolean;
    inboxIds?: string[];
    replaceExisting?: boolean;
    skipIfExists?: boolean;
    strictAI?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<NodeSyllabusGenerateResult> {
  if (!opts.replaceExisting) {
    const existingFlight = inFlightSyllabus.get(nodeId);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const run = async (): Promise<NodeSyllabusGenerateResult> => {
    const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
      | Record<string, unknown>
      | undefined;
    if (!nodeRow) throw new Error('找不到该节点');

    const node = mapNodeRow(nodeRow);
    const detail = loadTreeDetail(db, node.treeId);
    if (!detail) throw new Error('找不到所属知识树');

    if (opts.skipIfExists && !opts.replaceExisting) {
      const existingLessons = loadNodeLessons(db, nodeId);
      if (existingLessons.length > 0) {
        return {
          generatedBy: 'local',
          usedWebSearch: false,
          searchNote: '已有课程目录，已自动复用',
          lessons: existingLessons,
        };
      }
    }

    const settings = getRawSettings(db);
    const inheritedCog = node.cognitiveOverride ?? detail.tree.cognitiveLevel;
    const level: LessonLevel = opts.level
      ? normalizeLessonLevel(opts.level)
      : cognitiveToLessonLevel(inheritedCog);
    const useWebSearch =
      opts.useWebSearch !== undefined ? opts.useWebSearch : settings.webSearchEnabled;
    const attached = loadAttachedInboxMaterials(db, opts.inboxIds ?? []);
    const sourceChunks = retrieveNodeGroundedChunks(
      db,
      detail,
      node,
      `${node.title} ${node.summary} ${node.example}`,
      4,
    );
    const groundedMaterials = [
      ...sourceChunks.map((ch) => ({
        title: `《${ch.sourceTitle}》${ch.chapterTitle} (${ch.locationLabel})`,
        rawContent: ch.content,
      })),
      ...attached,
    ];
    const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
    const sourceMetrics =
      detail.sources && detail.sources.length > 0
        ? {
            totalChars: detail.sources.reduce((s, x) => s + x.charCount, 0),
            sourceCount: detail.sources.length,
            chapterCount: detail.sources.reduce((s, x) => s + Math.max(1, x.chapterCount), 0),
          }
        : null;
    const { lessonRange, isBranch } = computeNodeSyllabusBudget({
      tree: detail.tree,
      node,
      level,
      sourceMetrics,
    });

    let syllabusItems: Array<{ title: string; goal: string }> = [];
    let usedWebSearch = false;
    let searchNote = '';
    let generatedBy: 'ai' | 'local' = 'local';

    if (isAIConfigured(settings)) {
      try {
        const prompt = buildLessonSyllabusPrompt(
          detail.tree,
          node,
          trunks,
          level,
          groundedMaterials,
          lessonRange,
        );
        const res = await completeWithSearch({
          settings,
          useWebSearch: sourceChunks.length > 0 ? false : useWebSearch,
          searchQuery: `${detail.tree.topic} ${node.title} 核心概念 体系 入门指南`,
          systemPrompt: prompt.system,
          userPrompt: prompt.user,
          signal: opts.signal,
          timeoutMs: 180_000,
        });
        usedWebSearch = res.usedWebSearch;
        searchNote =
          sourceChunks.length > 0
            ? `📚 已锚定上传原文（参考 ${sourceChunks.length} 段原书/文档章节）`
            : res.searchNote;
        const parsed = extractJsonObject<{
          lessons?: Array<{ title?: string; goal?: string }>;
        }>(res.text);
        if (parsed && Array.isArray(parsed.lessons) && parsed.lessons.length > 0) {
          syllabusItems = parsed.lessons
            .filter((l) => l.title?.trim())
            .slice(0, lessonRange[1])
            .map((l) => ({
              title: String(l.title).replace(/^\d+[.、\s]+/, '').trim(),
              goal: String(l.goal ?? '').trim(),
            }));
          generatedBy = 'ai';
        } else if (opts.strictAI) {
          throw new Error('模型返回空目录或结构异常，未能解析课程大纲（请稍后重试）');
        }
      } catch (err) {
        if (opts.signal?.aborted || opts.strictAI) throw err;
        // fall through to clean local syllabus
      }
    }

    if (syllabusItems.length === 0) {
      const cog = lessonToCognitiveLevel(level);
      const baseOffline = isBranch
        ? [
            {
              title: `「${node.title}」最小实战与套用`,
              goal: `结合树干原理，在「${detail.tree.topic}」中跑通落地动作`,
            },
            {
              title: `实战排障与边界检查`,
              goal: `梳理最容易翻车的 2 个现场坑与自检清单`,
            },
          ]
        : cog === 'expert'
          ? [
              {
                title: `「${node.title}」的成立前提与边界`,
                goal: `界定该机制在何种隐含假设下成立、何时失效`,
              },
              {
                title: `主流方案权衡与硬代价`,
                goal: `对比不同路径在复杂度、成本与极端工况下的取舍`,
              },
              {
                title: `边界反例与可证伪实验设计`,
                goal: `围绕「${detail.tree.topic}」构造能打穿当前方案的检验用例`,
              },
            ]
          : cog === 'intermediate'
            ? [
                {
                  title: `打通「${node.title}」的因果链`,
                  goal: `跳过入门定义，看清决定结果的核心触发关系`,
                },
                {
                  title: `高频易混概念与边界辨析`,
                  goal: `拆清平时容易混用的做法及其适用边界`,
                },
                {
                  title: `实战排障与项目套用`,
                  goal: `在「${detail.tree.topic}」项目里做一次完整根因排查`,
                },
              ]
            : [
                {
                  title: `「${node.title}」到底在解决什么问题`,
                  goal: `先建立清晰第一直觉，不被术语名词绕晕`,
                },
                {
                  title: `「${node.title}」的核心构成与边界`,
                  goal: `分清不同子模块各自负责什么`,
                },
                {
                  title: `新手最常踩的 2 个直觉坑`,
                  goal: `避开最容易搞混的错误认知`,
                },
                {
                  title: `落到「${detail.tree.topic}」项目怎么用`,
                  goal: `走一遍贴合当前项目的最小实战案例`,
                },
              ];
      syllabusItems = baseOffline.slice(0, Math.max(1, lessonRange[1]));
      searchNote = '（离线预设大纲）配置 AI 密钥后可按你的认知起点与节奏定制专属微课目录';
    }

    // Re-check node still exists (e.g. tree wasn't deleted during AI call)
    const stillExists = db.prepare('SELECT id FROM nodes WHERE id = ?').get(nodeId);
    if (!stillExists) throw new Error('节点已被删除');

    if (opts.skipIfExists && !opts.replaceExisting) {
      const existingAfterAi = loadNodeLessons(db, nodeId);
      if (existingAfterAi.length > 0) {
        return {
          generatedBy,
          usedWebSearch,
          searchNote,
          lessons: existingAfterAi,
        };
      }
    }

    if (opts.replaceExisting) {
      db.prepare('DELETE FROM node_lessons WHERE node_id = ?').run(nodeId);
    }

    const maxRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM node_lessons WHERE node_id = ?')
      .get(nodeId) as { m: number };
    const baseOrder = Number(maxRow.m);
    const now = nowIso();

    const insert = db.prepare(
      `INSERT INTO node_lessons (
        id, tree_id, node_id, sort_order, title, goal, level,
        used_web_search, search_note, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'outlined', ?, ?)`,
    );

    syllabusItems.forEach((item, idx) => {
      insert.run(
        newId('les'),
        node.treeId,
        nodeId,
        baseOrder + idx + 1,
        item.title,
        item.goal,
        level,
        usedWebSearch ? 1 : 0,
        searchNote,
        now,
        now,
      );
    });

    touchTree(db, node.treeId);
    return {
      generatedBy,
      usedWebSearch,
      searchNote,
      lessons: loadNodeLessons(db, nodeId),
    };
  };

  if (opts.replaceExisting) {
    return run();
  }

  const promise = run().finally(() => {
    if (inFlightSyllabus.get(nodeId) === promise) {
      inFlightSyllabus.delete(nodeId);
    }
  });
  inFlightSyllabus.set(nodeId, promise);
  return promise;
}

lessonsRoutes.post('/nodes/:nodeId/lessons/syllabus', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return c.json({ error: '找不到该节点' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    level?: LessonLevel;
    useWebSearch?: boolean;
    inboxIds?: string[];
    replaceExisting?: boolean;
  };

  try {
    const result = await generateNodeSyllabusById(db, nodeId, body);
    return c.json(result, 201);
  } catch (err) {
    return c.json(
      { error: `目录编排失败：${err instanceof Error ? err.message : String(err)}` },
      502,
    );
  }
});

export function createAutoPruningIfMissing(
  db: DatabaseSync,
  opts: {
    treeId: string;
    nodeId: string;
    weaknessSummary: string;
    beforeText: string;
    critiqueRaw: string;
    verifyMethod: string;
  },
): boolean {
  const existing = db
    .prepare(
      `SELECT id FROM pruning_records WHERE tree_id = ? AND node_id = ? AND resolved = 0 AND weakness_summary = ? LIMIT 1`,
    )
    .get(opts.treeId, opts.nodeId, opts.weaknessSummary) as { id: string } | undefined;
  if (existing) return false;

  db.prepare(
    `INSERT INTO pruning_records (
      id, tree_id, node_id, source, before_text, critique_raw,
      weakness_summary, verify_method, after_text, resolved, created_at
    ) VALUES (?, ?, ?, 'ai_redteam', ?, ?, ?, ?, '', 0, ?)`,
  ).run(
    newId('prune'),
    opts.treeId,
    opts.nodeId,
    opts.beforeText.slice(0, 260),
    opts.critiqueRaw.slice(0, 600),
    opts.weaknessSummary.slice(0, 140),
    opts.verifyMethod.slice(0, 220),
    nowIso(),
  );
  return true;
}

export async function generateLessonById(
  db: DatabaseSync,
  lessonId: string,
  opts: {
    level?: LessonLevel;
    useWebSearch?: boolean;
    inboxIds?: string[];
    signal?: AbortSignal;
  } = {},
): Promise<LessonGenerateResult> {
  const existingFlight = inFlightLessonGen.get(lessonId);
  if (existingFlight) {
    if (!opts.level || !existingFlight.level || existingFlight.level === opts.level) {
      return existingFlight.promise;
    }
    // User explicitly requested a different cognitive level while a job is in flight:
    // wait for the in-flight write to settle before regenerating cleanly.
    await existingFlight.promise.catch(() => {});
  }

  const run = async (): Promise<LessonGenerateResult> => {
    const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error('找不到该微课课时');

    const lesson = mapLessonRow(row);
    const detail = loadTreeDetail(db, lesson.treeId);
    const node = detail?.nodes.find((n) => n.id === lesson.nodeId);
    if (!detail || !node) throw new Error('找不到所属知识树或节点');

    const settings = getRawSettings(db);
    const inheritedLevel = cognitiveToLessonLevel(
      node.cognitiveOverride ?? detail.tree.cognitiveLevel,
    );
    const effectiveLesson: NodeLesson = {
      ...lesson,
      level: opts.level ? normalizeLessonLevel(opts.level) : lesson.level || inheritedLevel,
    };
    const useWebSearch =
      opts.useWebSearch !== undefined ? opts.useWebSearch : settings.webSearchEnabled;
    const attached = loadAttachedInboxMaterials(db, opts.inboxIds ?? []);
    const sourceChunks = retrieveNodeGroundedChunks(
      db,
      detail,
      node,
      `${node.title} ${effectiveLesson.title} ${effectiveLesson.goal} ${node.summary}`,
      4,
    );
    const indexedSourceChunks = sourceChunks.map((ch, idx) => ({
      tag: `C${idx + 1}`,
      chunkId: ch.id,
      label: `《${ch.sourceTitle}》${ch.chapterTitle} (${ch.locationLabel})`,
      content: ch.content,
    }));

    const allLessons = loadNodeLessons(db, lesson.nodeId);
    const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');

    // Prior-lesson context inheritance: prevent re-explaining already covered fundamentals!
    const priorLessonsSummary = allLessons
      .filter((l) => l.sortOrder < effectiveLesson.sortOrder && l.status !== 'outlined')
      .slice(-4)
      .map((l) => ({
        title: l.title,
        tldr: l.tldr || l.goal || l.contentMd.slice(0, 110).replace(/\n/g, ' '),
      }));

    // Unresolved 07 Pruning blind spots on this node -> subtly weave corrective clarity into the lesson!
    const openPrunings = detail.pruningRecords
      .filter((p) => !p.resolved && (!p.nodeId || p.nodeId === node.id))
      .slice(0, 3)
      .map((p) => p.weaknessSummary);

    let tldr = '';
    let contentMd = '';
    let analogyBoundary = '';
    let projectExample = '';
    let misconception = '';
    let verifyHints: string[] = [];
    let checkQuiz: LessonCheckQuiz | null = null;
    let takeawayLeaves: LessonTakeawayLeaf[] = [];
    let glossary: LessonGlossaryTerm[] = [];
    let citations = lesson.citations;
    let sourceChunkIds: string[] = sourceChunks.map((c) => c.id);
    let usedWebSearch = false;
    let searchNote = '';
    let generatedBy: 'ai' | 'local' = 'local';

    if (isAIConfigured(settings)) {
      const prompt = buildLessonContentPrompt(
        detail.tree,
        node,
        effectiveLesson,
        allLessons,
        trunks,
        attached,
        {
          priorLessonsSummary,
          openPrunings,
          indexedSourceChunks: indexedSourceChunks.map(({ tag, label, content }) => ({
            tag,
            label,
            content,
          })),
        },
      );
      const res = await completeWithSearch({
        settings,
        useWebSearch: sourceChunks.length > 0 ? false : useWebSearch,
        searchQuery: `${detail.tree.topic} ${node.title} ${effectiveLesson.title}`,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
        signal: opts.signal,
        timeoutMs: 300_000,
      });
      usedWebSearch = res.usedWebSearch;
      searchNote =
        sourceChunks.length > 0
          ? `📚 锚定上传原文精讲（已引用 ${sourceChunks.length} 段原文切片：${sourceChunks.map((c) => c.locationLabel).slice(0, 3).join(' / ')}）`
          : res.searchNote;
      citations = res.citations;

      const parsed = salvageLessonFieldsFromRawText(res.text);

      if (parsed && parsed.contentMd?.trim()) {
        tldr = String(parsed.tldr ?? '').trim();
        contentMd = parsed.contentMd.trim();
        analogyBoundary = String(parsed.analogyBoundary ?? '').trim();
        projectExample = String(parsed.projectExample ?? '').trim();
        misconception = String(parsed.misconception ?? '').trim();
        verifyHints = Array.isArray(parsed.verifyHints)
          ? parsed.verifyHints.map(String).filter(Boolean).slice(0, 3)
          : [];

        // Keep sourceChunkIds strictly aligned to [C1]..[CN] tag indices so inline 原文1/原文2 clicks map 1:1!
        if (Array.isArray(parsed.citedChunkTags) && parsed.citedChunkTags.length > 0) {
          let maxCitedNum = 0;
          for (const rawTag of parsed.citedChunkTags) {
            const m = String(rawTag).match(/\d+/);
            if (m) maxCitedNum = Math.max(maxCitedNum, Number(m[0]));
          }
          if (maxCitedNum > 0) {
            sourceChunkIds = indexedSourceChunks
              .slice(0, Math.min(indexedSourceChunks.length, maxCitedNum))
              .map((c) => c.chunkId);
          }
        }

        if (
          parsed.checkQuiz?.scenario &&
          Array.isArray(parsed.checkQuiz.options) &&
          parsed.checkQuiz.options.length >= 2
        ) {
          const optsList = parsed.checkQuiz.options.slice(0, 4).map((o) => String(o).trim());
          const explanation = String(parsed.checkQuiz.explanation ?? '').trim();
          const verifiedIndex = verifyAndFixQuizAnswerIndex(
            optsList,
            parsed.checkQuiz.answerIndex,
            parsed.checkQuiz.correctOptionText,
            explanation,
          );
          checkQuiz = {
            scenario: parsed.checkQuiz.scenario.trim(),
            options: optsList,
            answerIndex: verifiedIndex,
            explanation,
          };
        }
        takeawayLeaves = (parsed.takeawayLeaves ?? [])
          .filter((l) => l.title?.trim())
          .slice(0, 3)
          .map((l) => ({
            id: newId('tlf'),
            title: String(l.title).trim(),
            summary: String(l.summary ?? '').trim(),
            example: String(l.example ?? '').trim(),
            harvestedLeafId: null,
          }));
        glossary = normalizeLessonGlossary(parsed.glossary, effectiveLesson.level, contentMd);
        generatedBy = 'ai';
      } else if (res.text.trim() && !res.text.trim().startsWith('{')) {
        contentMd = res.text.trim();
        generatedBy = 'ai';
      }

      // Never silently downgrade an AI-configured empty/corrupted response into an offline placeholder lesson!
      if (!contentMd) {
        throw new Error('模型返回空内容或结构异常，未能生成有效微课讲义（请稍后重试）');
      }
    }

    if (!contentMd) {
      const cog = lessonToCognitiveLevel(effectiveLesson.level);
      tldr =
        cog === 'expert'
          ? `先界定「${effectiveLesson.title}」的成立前提与失效边界，再决定取舍。`
          : `抓住「${effectiveLesson.title}」的输入约束与因果链，细节自然就能对号入座。`;
      contentMd =
        cog === 'expert'
          ? `### 1. 命题与隐含前提\n\n处理「${detail.tree.topic}」中的 **${node.title}** 时，决定上限的往往不是参数微调，而是前置假设是否仍然成立。${node.summary || '一旦输入分布或规模越过边界，常规经验就会静默失效。'}\n\n\`\`\`mermaid\nflowchart LR\n  A["输入分布边界"] --> B["核心机制假设"]\n  B --> C{"是否越界？"}\n  C -->|"稳态内"| D["常规优化生效"]\n  C -->|"越过临界点"| E["静默退化/失效"]\n\`\`\`\n\n:::think 先想 3 秒：你的当前方案里，哪一条默认前提在规模放大 10 倍后最先崩掉？\n优先排查无界队列、隐式同步假设与单点状态锁，它们在低负载下几乎不可见，却是越界后的头号故障源。\n:::\n\n### 2. 方案权衡速览\n\n| 路径 | 优势 | 隐性代价 |\n| :--- | :--- | :--- |\n| 保守基线 | 边界可控、易定位 | 峰值收益受限 |\n| 激进优化 | 局部指标跃升 | 边界失效难排查 |\n\n> 配置 DeepSeek / Gemini / Claude 密钥后点击「重新精讲」，可获取专家级边界推演与反例拆解。`
          : `### 1. 先看清「${effectiveLesson.title}」要解决什么\n\n接触「${detail.tree.topic}」里的 **${node.title}** 时，先别急着背名词。核心是建立清晰的**第一性原理**与**因果链**：${node.summary || '抓住它的输入条件和输出变化，后面的细节就能串起来。'}\n\n\`\`\`mermaid\nflowchart LR\n  A["明确输入约束"] --> B["看清因果链"]\n  B --> C["用反例验边界"]\n  C --> D["落到最小实战"]\n\`\`\`\n\n:::think 先想 3 秒：如果把「${node.title}」拆给完全没听过它的朋友，你会先讲哪个输入条件？\n别从定义背起，先说「少了这个条件，结果一定会怎样翻车」——因果一立住，细节就有了挂钩。\n:::\n\n### 2. 两种做法对比\n\n| 维度 | 容易走弯路 | 更稳的做法 |\n| :--- | :--- | :--- |\n| 入手顺序 | 先收藏一堆零散技巧 | 先弄清因果与边界 |\n| 检验标准 | 觉得自己看懂了 | 能挑出反例并讲清原因 |\n\n> 配置 DeepSeek / Gemini / Claude 密钥后，点击「重新精讲」即可生成针对当前认知起点的无 AI 味精讲。`;
      analogyBoundary =
        cog === 'novice'
          ? '类比只帮你建立第一直觉；落到真实项目时，务必回到具体输入约束做验证。'
          : '';
      projectExample = `围绕「${detail.tree.rootProject || detail.tree.rootGoal || detail.tree.topic}」，挑 1 个最小真实样本，按「${effectiveLesson.title}」写下 1 条可验证的判断记录。`;
      misconception = `把“听说过这个概念”当成“能在真实边界条件下做出判断”——一定要用正反两个小例子各试一次。`;
      verifyHints = [`${detail.tree.topic} ${node.title} 官方最新规范`];
      glossary =
        cog === 'expert'
          ? []
          : [
              {
                term: '第一性原理',
                plain:
                  '把复杂问题一路拆到不能再拆的基本事实，从底层重新推演，而不是照抄别人现成经验。',
                analogy: '就像算电池成本不看市场报价，而是直接算原料金属价格。',
              },
              {
                term: '因果链',
                plain: '弄清「哪个条件一变，结果必然跟着变」，而不是只记住表面现象。',
                analogy: '像顺着电路找开关，按哪颗键灯才会亮。',
              },
            ];
      checkQuiz = {
        scenario: `在你的「${detail.tree.topic}」项目里推进「${effectiveLesson.title}」时，下面哪一步最能帮你真正排除盲区？`,
        options: [
          '先明确它的成立前提与 1 个边界反例，再落到具体检查动作',
          '先对比多篇教程的写法差异，整理成完整笔记后再动手',
          '沿用最常见的高赞默认配置，等后续出现问题再回查原理',
        ],
        answerIndex: 0,
        explanation:
          '选 A：先用边界反例验证前提，才能确认自己真的懂而非照搬。B 容易陷入资料整理拖延；C 遇到异常时缺少定位根因的抓手。',
      };
      takeawayLeaves = [
        {
          id: newId('tlf'),
          title: `${effectiveLesson.title}判断法则`,
          summary: `先明确前提边界与反例，再落到具体项目检查动作。`,
          example: projectExample.slice(0, 80),
          harvestedLeafId: null,
        },
      ];
      searchNote = '（离线演示讲义）配置 AI 模型密钥后可由 DeepSeek / 联网模型实时精讲';
    }

    // Re-check lesson still exists before writing
    const stillExists = db.prepare('SELECT id FROM node_lessons WHERE id = ?').get(lessonId);
    if (!stillExists) throw new Error('该微课课时已被删除');

    const now = nowIso();
    db.prepare(
      `UPDATE node_lessons SET
        level = ?, tldr = ?, content_md = ?, analogy_boundary = ?,
        project_example = ?, misconception = ?,
        verify_hints_json = ?, check_quiz_json = ?, takeaway_leaves_json = ?,
        glossary_json = ?, redteam_audit_json = 'null',
        citations_json = ?, source_chunk_ids_json = ?, used_web_search = ?, search_note = ?,
        status = 'generated', updated_at = ?
       WHERE id = ?`,
    ).run(
      effectiveLesson.level,
      tldr,
      contentMd,
      analogyBoundary,
      projectExample,
      misconception,
      JSON.stringify(verifyHints),
      JSON.stringify(checkQuiz),
      JSON.stringify(takeawayLeaves),
      JSON.stringify(glossary),
      JSON.stringify(citations),
      JSON.stringify(sourceChunkIds),
      usedWebSearch ? 1 : 0,
      searchNote,
      now,
      lessonId,
    );

    touchTree(db, lesson.treeId);
    const updated = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as Record<
      string,
      unknown
    >;
    return { generatedBy, lesson: mapLessonRow(updated) };
  };

  const entry: { level?: LessonLevel; promise: Promise<LessonGenerateResult> } = {
    level: opts.level,
    promise: Promise.resolve(null as unknown as LessonGenerateResult),
  };
  const promise = run().finally(() => {
    if (inFlightLessonGen.get(lessonId) === entry) {
      inFlightLessonGen.delete(lessonId);
    }
  });
  entry.promise = promise;
  inFlightLessonGen.set(lessonId, entry);
  return promise;
}

lessonsRoutes.post('/lessons/:lessonId/generate', async (c) => {
  const { db } = getDb();
  const lessonId = c.req.param('lessonId');
  const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId);
  if (!row) return c.json({ error: '找不到该微课课时' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    level?: LessonLevel;
    useWebSearch?: boolean;
    inboxIds?: string[];
  };

  try {
    const result = await generateLessonById(db, lessonId, body);
    return c.json(result);
  } catch (err) {
    return c.json(
      { error: `AI 精讲调用失败：${err instanceof Error ? err.message : String(err)}` },
      502,
    );
  }
});

lessonsRoutes.post('/lessons/:lessonId/answer', async (c) => {
  const { db } = getDb();
  const lessonId = c.req.param('lessonId');
  const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该微课课时' }, 404);

  const lesson = healRawJsonLesson(mapLessonRow(row));
  if (!lesson.checkQuiz) return c.json({ error: '该课时暂无随堂检核题' }, 400);

  const body = (await c.req.json()) as { userIndex: number };
  const userIndex = Number(body.userIndex);
  const passed = userIndex === lesson.checkQuiz.answerIndex;
  const nextQuiz: LessonCheckQuiz = { ...lesson.checkQuiz, userIndex, passed };
  const now = nowIso();

  db.prepare(
    `UPDATE node_lessons SET check_quiz_json = ?, status = 'completed', updated_at = ? WHERE id = ?`,
  ).run(JSON.stringify(nextQuiz), now, lessonId);

  // Gently bump parent node mastery from 'none' -> 'partial' once a lesson is completed
  db.prepare(
    `UPDATE nodes SET mastery = 'partial', updated_at = ? WHERE id = ? AND mastery = 'none'`,
  ).run(now, lesson.nodeId);

  // Auto-log wrong check-quiz answer into 07 Pruning without interrupting study flow
  let autoPruned = false;
  if (!passed) {
    const picked = lesson.checkQuiz.options[userIndex] ?? `选项 ${userIndex + 1}`;
    const correct = lesson.checkQuiz.options[lesson.checkQuiz.answerIndex] ?? '';
    autoPruned = createAutoPruningIfMissing(db, {
      treeId: lesson.treeId,
      nodeId: lesson.nodeId,
      weaknessSummary: `微课《${lesson.title}》随堂误区：${lesson.checkQuiz.scenario.slice(0, 68)}`,
      beforeText: `随堂题误选：${picked}`,
      critiqueRaw: `正确答案应为「${correct}」。讲师解析：${lesson.checkQuiz.explanation}`,
      verifyMethod: `回看微课《${lesson.title}》并用自己的话重新解释为什么不能选「${picked.slice(0, 36)}」`,
    });
  }

  touchTree(db, lesson.treeId);

  const updated = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as Record<
    string,
    unknown
  >;
  return c.json({ passed, autoPruned, lesson: healRawJsonLesson(mapLessonRow(updated)) });
});

lessonsRoutes.post('/lessons/:lessonId/harvest', async (c) => {
  const { db } = getDb();
  const lessonId = c.req.param('lessonId');
  const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该微课课时' }, 404);

  const lesson = healRawJsonLesson(mapLessonRow(row));
  const body = (await c.req.json()) as { takeawayId: string };
  const target = lesson.takeawayLeaves.find((t) => t.id === body.takeawayId);
  if (!target) return c.json({ error: '找不到该精华叶子卡片' }, 404);

  const now = nowIso();
  const leafId = newId('node_leaf');
  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM nodes WHERE tree_id = ? AND node_type = 'leaf'`)
    .get(lesson.treeId) as { m: number };

  db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, created_at, updated_at
    ) VALUES (?, ?, ?, 'leaf', ?, ?, ?, 'partial', ?, 1, ?, ?)`,
  ).run(
    leafId,
    lesson.treeId,
    lesson.nodeId,
    target.title,
    target.summary,
    target.example || `来自微课《${lesson.title}》`,
    Number(maxRow.m) + 1,
    now,
    now,
  );

  const nextTakeaways = lesson.takeawayLeaves.map((t) =>
    t.id === target.id ? { ...t, harvestedLeafId: leafId } : t,
  );
  db.prepare('UPDATE node_lessons SET takeaway_leaves_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextTakeaways),
    now,
    lessonId,
  );
  touchTree(db, lesson.treeId);

  const updated = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as Record<
    string,
    unknown
  >;
  return c.json(
    {
      leafId,
      lesson: healRawJsonLesson(mapLessonRow(updated)),
      detail: loadTreeDetail(db, lesson.treeId),
    },
    201,
  );
});

lessonsRoutes.patch('/lessons/:lessonId', async (c) => {
  const { db } = getDb();
  const lessonId = c.req.param('lessonId');
  const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该微课课时' }, 404);
  const cur = mapLessonRow(row);
  const body = (await c.req.json()) as Partial<{ title: string; goal: string; status: NodeLesson['status'] }>;

  db.prepare('UPDATE node_lessons SET title = ?, goal = ?, status = ?, updated_at = ? WHERE id = ?').run(
    body.title !== undefined ? body.title.trim() || cur.title : cur.title,
    body.goal !== undefined ? body.goal.trim() : cur.goal,
    body.status ?? cur.status,
    nowIso(),
    lessonId,
  );
  const updated = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as Record<
    string,
    unknown
  >;
  return c.json(mapLessonRow(updated));
});

lessonsRoutes.delete('/lessons/:lessonId', (c) => {
  const { db } = getDb();
  const res = db.prepare('DELETE FROM node_lessons WHERE id = ?').run(c.req.param('lessonId'));
  if (res.changes === 0) return c.json({ error: '找不到该微课课时' }, 404);
  return c.json({ ok: true });
});

const SEVERITY_ORDER: Record<LessonRedTeamSeverity, number> = { high: 0, medium: 1, low: 2 };
const VALID_CATEGORIES = new Set<LessonRedTeamCategory>([
  'factual',
  'hidden_assumption',
  'formula_code',
  'oversimplification',
  'ambiguity',
]);

function buildLocalHeuristicRedTeamAudit(lesson: NodeLesson, node: TreeNode): LessonRedTeamAudit {
  const issues: LessonRedTeamIssue[] = [];
  const fullText = `${lesson.tldr}\n${lesson.contentMd}\n${lesson.projectExample}\n${lesson.misconception}`;

  // 1. Check unclosed fenced code blocks or display math fences
  const fenceCount = (lesson.contentMd.match(/^```/gm) ?? []).length;
  if (fenceCount % 2 !== 0) {
    issues.push({
      id: newId('rt'),
      severity: 'high',
      category: 'formula_code',
      quote: '讲义内检测到未闭合的代码或图示围栏（```）',
      issue: '代码块或 Mermaid 图示围栏未成对闭合，可能导致后半段内容被误解析或图示渲染断裂。',
      correction: '点击「重新精讲」或核对代码块首尾的 ``` 标记是否成对出现。',
      verifyMethod: '检查讲义中所有代码/流程图块是否都能正常渲染显示。',
      prunedRecordId: null,
    });
  }

  const displayMathFenceCount = (lesson.contentMd.match(/^\$\$\s*$/gm) ?? []).length;
  if (displayMathFenceCount % 2 !== 0) {
    issues.push({
      id: newId('rt'),
      severity: 'high',
      category: 'formula_code',
      quote: '讲义内检测到未闭合的独立数学公式块（$$）',
      issue: '公式定界符未成对闭合，会影响公式可读性。',
      correction: '核对公式起止 $$ 标记，确认符号与推导逻辑完整。',
      verifyMethod: '对照讲义公式区，检查每个公式是否清晰渲染无报错。',
      prunedRecordId: null,
    });
  }

  // 2. Check overly absolute claims without boundary qualifiers
  const absMatch = fullText.match(
    /[^。！？\n]{0,24}(?:绝对不会|永远不会|100%|百分百|彻底杜绝|唯一正确|绝无可能)[^。！？\n]{0,24}/,
  );
  if (absMatch) {
    issues.push({
      id: newId('rt'),
      severity: 'medium',
      category: 'hidden_assumption',
      quote: absMatch[0].trim(),
      issue: '出现绝对化断言，现实工程或学科规律通常依赖特定前提条件与边界约束。',
      correction: '请补充该论断成立的前置条件（如输入分布、规模阈值或适用范围），避免一概而论。',
      verifyMethod: '试着构造 1 个极端反例，看该论断在什么边界下会被打破。',
      prunedRecordId: null,
    });
  }

  // 3. Check novice/intermediate analogies lacking boundary guard
  const usesAnalogy = /就像|好比|打个比方|如同/.test(lesson.contentMd);
  if (
    lessonToCognitiveLevel(lesson.level) !== 'expert' &&
    usesAnalogy &&
    !lesson.analogyBoundary.trim()
  ) {
    issues.push({
      id: newId('rt'),
      severity: 'medium',
      category: 'oversimplification',
      quote: '正文使用了生活类比，但尚未明示类比失效边界',
      issue: '生活类比有助于入门建直觉，但如果忘了它在哪一步与真实机制不同，后续实战容易按类比错误外推。',
      correction: '追问一句：这个比喻只映射了核心机制的哪一面？真实系统里哪一环不能照搬？',
      verifyMethod: '用右侧私教发问：「刚才那个类比在什么条件下会失效？」',
      prunedRecordId: null,
    });
  }

  // 4. Check quiz structure sanity
  if (lesson.checkQuiz) {
    const { options, answerIndex } = lesson.checkQuiz;
    if (!Array.isArray(options) || options.length < 2 || answerIndex < 0 || answerIndex >= options.length) {
      issues.push({
        id: newId('rt'),
        severity: 'high',
        category: 'ambiguity',
        quote: lesson.checkQuiz.scenario.slice(0, 60),
        issue: '随堂检核题的答案索引越界或选项结构异常。',
        correction: '点击「重新精讲」刷新随堂题，确保答案与解析严格对应。',
        verifyMethod: '核对选项与讲师解析中提到的正确项是否一致。',
        prunedRecordId: null,
      });
    }
  }

  // 5. Gentle verification cue when offline and verifyHints exist
  if (issues.length === 0 && lesson.verifyHints.length > 0 && !lesson.usedWebSearch) {
    issues.push({
      id: newId('rt'),
      severity: 'low',
      category: 'factual',
      quote: `待核对前沿条目：${lesson.verifyHints.join(' / ')}`,
      issue: '本节未接入实时联网检索，涉及具体版本参数、规范数值或最新变更时仍需核对一手文档。',
      correction: '实践落地前按前沿核对关键词查阅最新官方文档或源码。',
      verifyMethod: `检索「${lesson.verifyHints[0]}」核实当前生效版本的细节差异。`,
      prunedRecordId: null,
    });
  }

  const hasHigh = issues.some((i) => i.severity === 'high');
  const hasMed = issues.some((i) => i.severity === 'medium');
  const verdict: LessonRedTeamAudit['verdict'] = hasHigh
    ? 'flawed'
    : hasMed
      ? 'caution'
      : 'solid';
  const confidenceScore = hasHigh ? 58 : hasMed ? 78 : 88;

  return {
    verdict,
    confidenceScore,
    summary: hasHigh
      ? `发现 ${issues.length} 处高风险结构或严谨性问题，建议先核实后再作为结论沉淀（离线启发式体检）。`
      : hasMed
        ? `主干方向围绕「${node.title}」基本清晰，但有 ${issues.length} 处隐含边界值得留意（配置 AI/红队模型可做深度事实核查）。`
        : `结构与表述自洽，未检出明显硬伤；配置 AI 密钥或独立红队模型（pruningModel）后可进行深度事实审校。`,
    issues: issues.slice(0, 4),
    strengths: [
      lesson.tldr ? '开篇已给出核心结论锚点，主线清晰' : `围绕「${node.title}」聚焦核心机制讲解`,
      lesson.checkQuiz ? '配有随堂场景检核题，支持即时检验盲区' : '短段结构紧凑，便于快速梳理',
    ],
    auditedModel: 'offline-heuristic',
    auditedBy: 'local',
    auditedAt: nowIso(),
  };
}

lessonsRoutes.post('/lessons/:lessonId/redteam', async (c) => {
  const { db } = getDb();
  const lessonId = c.req.param('lessonId');
  const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该微课课时' }, 404);

  const lesson = healRawJsonLesson(mapLessonRow(row));
  if (lesson.status === 'outlined' || !lesson.contentMd.trim()) {
    return c.json({ error: '请先生成本节微课讲义后再执行红队体检' }, 400);
  }

  const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
  const force = body.force !== false;
  if (!force && lesson.redTeamAudit) {
    return c.json({ cached: true, audit: lesson.redTeamAudit, lesson });
  }

  const detail = loadTreeDetail(db, lesson.treeId);
  const node = detail?.nodes.find((n) => n.id === lesson.nodeId);
  if (!detail || !node) return c.json({ error: '找不到所属知识树或节点' }, 404);

  const settings = getRawSettings(db);
  const auditModel = (settings.pruningModel?.trim() || settings.model || 'ai').trim();

  // Fetch exact grounded source excerpts if this lesson anchored source chunks
  const sourceExcerpts: Array<{ label: string; content: string }> = [];
  if (lesson.sourceChunkIds.length > 0) {
    const placeholders = lesson.sourceChunkIds.map(() => '?').join(',');
    const chunkRows = db
      .prepare(
        `SELECT c.*, s.title as source_title
         FROM source_chunks c
         JOIN tree_sources s ON s.id = c.source_id
         WHERE c.id IN (${placeholders})`,
      )
      .all(...lesson.sourceChunkIds) as Array<Record<string, unknown>>;
    for (const cr of chunkRows) {
      const ch = mapSourceChunkRow(cr);
      sourceExcerpts.push({
        label: `《${ch.sourceTitle}》${ch.chapterTitle} (${ch.locationLabel})`,
        content: ch.content,
      });
    }
  }

  let audit: LessonRedTeamAudit | null = null;

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildLessonRedTeamPrompt(detail.tree, node, lesson, sourceExcerpts);
      const raw = await completeOnce({
        settings,
        modelOverride: auditModel,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{
        verdict?: string;
        confidenceScore?: number;
        summary?: string;
        strengths?: string[];
        issues?: Array<{
          severity?: string;
          category?: string;
          quote?: string;
          issue?: string;
          correction?: string;
          verifyMethod?: string;
        }>;
      }>(raw);

      if (parsed && (parsed.summary || Array.isArray(parsed.issues))) {
        const issues: LessonRedTeamIssue[] = (parsed.issues ?? [])
          .filter((it) => it && String(it.issue ?? '').trim())
          .slice(0, 4)
          .map((it) => {
            const sevRaw = String(it.severity ?? 'medium').toLowerCase();
            const severity: LessonRedTeamSeverity =
              sevRaw === 'high' || sevRaw === 'low' ? sevRaw : 'medium';
            const catRaw = String(it.category ?? 'factual').toLowerCase() as LessonRedTeamCategory;
            const category: LessonRedTeamCategory = VALID_CATEGORIES.has(catRaw)
              ? catRaw
              : 'factual';
            return {
              id: newId('rt'),
              severity,
              category,
              quote: String(it.quote ?? '').trim().slice(0, 120),
              issue: String(it.issue ?? '').trim().slice(0, 240),
              correction: String(it.correction ?? '').trim().slice(0, 240),
              verifyMethod: String(it.verifyMethod ?? '').trim().slice(0, 180),
              prunedRecordId: null,
            };
          })
          .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

        const rawVerdict = String(parsed.verdict ?? '').toLowerCase();
        const hasHigh = issues.some((i) => i.severity === 'high');
        const hasMed = issues.some((i) => i.severity === 'medium');
        const verdict: LessonRedTeamAudit['verdict'] =
          rawVerdict === 'solid' || rawVerdict === 'caution' || rawVerdict === 'flawed'
            ? rawVerdict
            : hasHigh
              ? 'flawed'
              : hasMed
                ? 'caution'
                : 'solid';

        const scoreNum = Number(parsed.confidenceScore);
        const confidenceScore = Number.isFinite(scoreNum)
          ? Math.max(0, Math.min(100, Math.round(scoreNum)))
          : verdict === 'solid'
            ? 90
            : verdict === 'caution'
              ? 76
              : 54;

        audit = {
          verdict,
          confidenceScore,
          summary:
            String(parsed.summary ?? '').trim() ||
            (issues.length === 0
              ? '经红队逐项审校，本节逻辑与事实表述整体扎实可靠。'
              : `红队审校发现 ${issues.length} 处需补充边界或核实的要点。`),
          issues,
          strengths: Array.isArray(parsed.strengths)
            ? parsed.strengths.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
            : [],
          auditedModel: auditModel,
          auditedBy: 'ai',
          auditedAt: nowIso(),
        };
      }
    } catch (err) {
      return c.json(
        { error: `红队审校调用失败：${err instanceof Error ? err.message : String(err)}` },
        502,
      );
    }
  }

  if (!audit) {
    audit = buildLocalHeuristicRedTeamAudit(lesson, node);
  }

  const now = nowIso();
  db.prepare('UPDATE node_lessons SET redteam_audit_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(audit),
    now,
    lessonId,
  );
  touchTree(db, lesson.treeId);

  const updated = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as Record<
    string,
    unknown
  >;
  return c.json({ cached: false, audit, lesson: healRawJsonLesson(mapLessonRow(updated)) });
});

lessonsRoutes.post('/lessons/:lessonId/redteam/:issueId/prune', (c) => {
  const { db } = getDb();
  const lessonId = c.req.param('lessonId');
  const issueId = c.req.param('issueId');
  const row = db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(lessonId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该微课课时' }, 404);

  const lesson = healRawJsonLesson(mapLessonRow(row));
  const audit = lesson.redTeamAudit;
  if (!audit) return c.json({ error: '该课时尚未执行红队体检' }, 400);

  const target = audit.issues.find((it) => it.id === issueId);
  if (!target) return c.json({ error: '找不到该红队体检条目' }, 404);

  // Idempotent return if already sent to 07 Pruning
  if (target.prunedRecordId) {
    const existing = db
      .prepare('SELECT * FROM pruning_records WHERE id = ?')
      .get(target.prunedRecordId) as Record<string, unknown> | undefined;
    if (existing) {
      return c.json({
        record: mapPruningRow(existing),
        lesson,
        detail: loadTreeDetail(db, lesson.treeId),
      });
    }
  }

  const recordId = newId('prune');
  const now = nowIso();
  const weaknessSummary = `微课《${lesson.title}》红队提示：${target.issue}`.slice(0, 140);
  const critiqueRaw = [
    target.issue,
    target.correction ? `纠偏建议：${target.correction}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  db.prepare(
    `INSERT INTO pruning_records (
      id, tree_id, node_id, source, before_text, critique_raw,
      weakness_summary, verify_method, after_text, resolved, created_at
    ) VALUES (?, ?, ?, 'ai_redteam', ?, ?, ?, ?, '', 0, ?)`,
  ).run(
    recordId,
    lesson.treeId,
    lesson.nodeId,
    (target.quote || `微课《${lesson.title}》相关论断`).slice(0, 260),
    critiqueRaw.slice(0, 600),
    weaknessSummary,
    (target.verifyMethod || '结合一手资料与反例自查该边界条件').slice(0, 220),
    now,
  );

  const nextAudit: LessonRedTeamAudit = {
    ...audit,
    issues: audit.issues.map((it) =>
      it.id === issueId ? { ...it, prunedRecordId: recordId } : it,
    ),
  };

  db.prepare('UPDATE node_lessons SET redteam_audit_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextAudit),
    now,
    lessonId,
  );
  touchTree(db, lesson.treeId);

  const recRow = db.prepare('SELECT * FROM pruning_records WHERE id = ?').get(recordId) as Record<
    string,
    unknown
  >;
  const updatedLessonRow = db
    .prepare('SELECT * FROM node_lessons WHERE id = ?')
    .get(lessonId) as Record<string, unknown>;

  return c.json(
    {
      record: mapPruningRow(recRow),
      lesson: healRawJsonLesson(mapLessonRow(updatedLessonRow)),
      detail: loadTreeDetail(db, lesson.treeId),
    },
    201,
  );
});

// Lightweight full-tree course outline (all nodes' lesson metadata without heavy markdown bodies)
lessonsRoutes.get('/trees/:id/course-outline', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const rows = db
    .prepare(
      `SELECT id, node_id, sort_order, title, goal, level, status,
              LENGTH(TRIM(content_md)) as content_len
       FROM node_lessons
       WHERE tree_id = ?
       ORDER BY sort_order ASC, created_at ASC`,
    )
    .all(treeId) as Array<Record<string, unknown>>;

  const lessonsByNode: Record<string, CourseOutlineLessonItem[]> = {};
  let generatedCount = 0;
  let completedCount = 0;

  for (const r of rows) {
    const nodeId = String(r.node_id);
    const rawStatus = String(r.status ?? 'outlined');
    const status: 'outlined' | 'generated' | 'completed' =
      rawStatus === 'completed'
        ? 'completed'
        : rawStatus === 'generated'
          ? 'generated'
          : 'outlined';
    const hasContent = Number(r.content_len ?? 0) > 0 && status !== 'outlined';
    if (hasContent) generatedCount++;
    if (status === 'completed') completedCount++;

    const item: CourseOutlineLessonItem = {
      id: String(r.id),
      nodeId,
      sortOrder: Number(r.sort_order ?? 0),
      title: String(r.title ?? ''),
      goal: String(r.goal ?? ''),
      level: normalizeLessonLevel(String(r.level ?? 'beginner')),
      status,
      hasContent,
    };
    if (!lessonsByNode[nodeId]) lessonsByNode[nodeId] = [];
    lessonsByNode[nodeId].push(item);
  }

  const payload: TreeCourseOutline = {
    treeId,
    generatedCount,
    completedCount,
    totalCount: rows.length,
    lessonsByNode,
  };
  return c.json(payload);
});
