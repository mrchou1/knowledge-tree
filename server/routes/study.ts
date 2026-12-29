import { Hono } from 'hono';
import { getDb, mapLessonRow, mapNodeRow, mapTreeRow, newId, nowIso, touchTree } from '../db/client.js';
import { loadTreeDetail } from './trees.js';
import { applyBlueprintPlan, generateBlueprintPlan } from './blueprint.js';
import { generateLessonById } from './lessons.js';
import { startTreeGenerationJob } from '../services/generationJobs.js';
import { completeOnce, getRawSettings, isAIConfigured } from '../ai/providers.js';
import { buildCalibrationQuestionsPrompt } from '../ai/prompts.js';
import {
  extractJsonObject,
  inferCognitiveLevelFromPrompt,
  verifyAndFixQuizAnswerIndex,
} from '../ai/structured.js';
import {
  cognitiveToLessonLevel,
  DEFAULT_STAGE_STATES,
  lessonToCognitiveLevel,
  normalizeCognitiveLevel,
  normalizeGenerationMode,
  normalizeStudyPace,
  type CalibrationQuestion,
  type CalibrationResult,
  type CognitiveLevel,
  type GenerationMode,
  type LessonLevel,
  type QuickstartResult,
  type ResumeTarget,
  type StudyActivityDay,
  type StudyPace,
  type StudyPulse,
} from '../../shared/types.js';

export const studyRoutes = new Hono();

function toDateKey(iso: string): string {
  return String(iso || '').slice(0, 10);
}

function extractTopicFromPrompt(prompt: string): string {
  const cleaned = prompt
    .trim()
    .replace(
      /^(最近工作要用到|最近项目需要|项目需要|工作需要|准备面试|为了工作|我想|我要|帮我|请帮我|计划|打算|希望)?(在|用)?(\d+[天周个月年]+内?|两周内?|一个月内?|本周内?|快速|从零|零基础|系统地?)?(想|需要|要)?(学会|学懂|掌握|搞懂|入门|学习|研究|了解|梳理|深入)/,
      '',
    )
    .replace(/[，。；,.!?！？\n].*$/, '')
    .trim();
  const base = cleaned.length >= 2 ? cleaned : prompt.trim();
  return base.slice(0, 24);
}

studyRoutes.get('/study/pulse', (c) => {
  const { db } = getDb();

  // 1. Node lesson progress across all nodes
  const progRows = db
    .prepare(
      `SELECT node_id, COUNT(*) as total,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed
       FROM node_lessons GROUP BY node_id`,
    )
    .all() as Array<{ node_id: string; total: number; completed: number }>;

  const nodeLessonProgress: Record<string, { completed: number; total: number }> = {};
  for (const r of progRows) {
    nodeLessonProgress[r.node_id] = {
      completed: Number(r.completed ?? 0),
      total: Number(r.total ?? 0),
    };
  }

  // 2. Last 28 days activity heatmap (derived across lessons, nodes, prunings, chat)
  const dayCounts = new Map<string, number>();
  const today = new Date();
  const dateList: string[] = [];
  for (let i = 27; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400_000);
    const key = d.toISOString().slice(0, 10);
    dateList.push(key);
    dayCounts.set(key, 0);
  }
  const sinceIso = new Date(today.getTime() - 28 * 86400_000).toISOString();
  const since7dIso = new Date(today.getTime() - 7 * 86400_000).toISOString();

  const bump = (iso: unknown) => {
    const k = toDateKey(String(iso ?? ''));
    if (dayCounts.has(k)) dayCounts.set(k, (dayCounts.get(k) ?? 0) + 1);
  };

  for (const r of db
    .prepare('SELECT updated_at FROM node_lessons WHERE updated_at >= ?')
    .all(sinceIso) as Array<{ updated_at: string }>) {
    bump(r.updated_at);
  }
  for (const r of db
    .prepare('SELECT updated_at FROM nodes WHERE updated_at >= ?')
    .all(sinceIso) as Array<{ updated_at: string }>) {
    bump(r.updated_at);
  }
  for (const r of db
    .prepare('SELECT created_at, resolved_at FROM pruning_records WHERE created_at >= ? OR resolved_at >= ?')
    .all(sinceIso, sinceIso) as Array<{ created_at: string; resolved_at: string | null }>) {
    bump(r.created_at);
    if (r.resolved_at) bump(r.resolved_at);
  }
  for (const r of db
    .prepare("SELECT created_at FROM chat_messages WHERE role = 'user' AND created_at >= ?")
    .all(sinceIso) as Array<{ created_at: string }>) {
    bump(r.created_at);
  }

  const days28: StudyActivityDay[] = dateList.map((date) => ({
    date,
    count: dayCounts.get(date) ?? 0,
  }));
  const activeDaysThisWeek = days28.slice(-7).filter((d) => d.count > 0).length;

  const lessonsCompleted = Number(
    (
      db
        .prepare("SELECT COUNT(*) as c FROM node_lessons WHERE status = 'completed' AND updated_at >= ?")
        .get(since7dIso) as { c: number }
    )?.c ?? 0,
  );
  const leavesHarvested = Number(
    (
      db
        .prepare("SELECT COUNT(*) as c FROM nodes WHERE node_type = 'leaf' AND created_at >= ?")
        .get(since7dIso) as { c: number }
    )?.c ?? 0,
  );
  const pruningsResolved = Number(
    (
      db
        .prepare('SELECT COUNT(*) as c FROM pruning_records WHERE resolved = 1 AND resolved_at >= ?')
        .get(since7dIso) as { c: number }
    )?.c ?? 0,
  );

  // 3. Find the single best 1-click ResumeTarget on the most recently active tree
  let resume: ResumeTarget | null = null;
  const treeRows = db
    .prepare('SELECT * FROM trees ORDER BY last_active_at DESC')
    .all() as Array<Record<string, unknown>>;

  for (const tr of treeRows) {
    const tree = mapTreeRow(tr);
    const nodeRows = db
      .prepare(
        "SELECT * FROM nodes WHERE tree_id = ? AND node_type IN ('trunk', 'branch') ORDER BY CASE node_type WHEN 'trunk' THEN 0 ELSE 1 END, this_week_focus DESC, sort_order ASC",
      )
      .all(tree.id) as Array<Record<string, unknown>>;
    if (nodeRows.length === 0) continue;

    const nodes = nodeRows.map(mapNodeRow);
    const lessonRows = db
      .prepare('SELECT * FROM node_lessons WHERE tree_id = ? ORDER BY sort_order ASC, updated_at DESC')
      .all(tree.id) as Array<Record<string, unknown>>;
    const lessons = lessonRows.map(mapLessonRow);

    // Priority A: A generated-but-uncompleted lesson (ready to read immediately!)
    const readyLesson = lessons.find((l) => l.status === 'generated');
    // Priority B: An outlined lesson waiting to start
    const nextOutlined = lessons.find((l) => l.status === 'outlined');
    const chosenLesson = readyLesson ?? nextOutlined ?? null;

    if (chosenLesson) {
      const parentNode = nodes.find((n) => n.id === chosenLesson.nodeId) ?? nodes[0];
      const siblings = lessons.filter((l) => l.nodeId === parentNode.id);
      const idx = Math.max(1, siblings.findIndex((l) => l.id === chosenLesson.id) + 1);
      resume = {
        treeId: tree.id,
        treeTitle: tree.title,
        nodeId: parentNode.id,
        nodeTitle: parentNode.title,
        nodeType: parentNode.nodeType,
        lessonId: chosenLesson.id,
        lessonTitle: chosenLesson.title,
        lessonIndex: idx,
        lessonTotal: siblings.length,
        actionHint:
          chosenLesson.status === 'generated'
            ? `继续阅读第 ${idx}/${siblings.length} 节《${chosenLesson.title}》`
            : `开始第 ${idx}/${siblings.length} 节《${chosenLesson.title}》`,
        estimatedMinutes: 3,
      };
      break;
    }

    // Priority C: First unverified trunk or focus branch
    const targetNode =
      nodes.find((n) => n.nodeType === 'trunk' && !n.feynmanPassed) ??
      nodes.find((n) => n.nodeType === 'branch' && n.thisWeekFocus) ??
      nodes[0];

    const prog = nodeLessonProgress[targetNode.id];
    resume = {
      treeId: tree.id,
      treeTitle: tree.title,
      nodeId: targetNode.id,
      nodeTitle: targetNode.title,
      nodeType: targetNode.nodeType,
      lessonId: null,
      lessonTitle: null,
      lessonIndex: prog ? prog.completed : 0,
      lessonTotal: prog ? prog.total : 0,
      actionHint:
        prog && prog.total > 0 && prog.completed >= prog.total && !targetNode.feynmanPassed
          ? `完成「${targetNode.title}」的 1 分钟闭卷过关`
          : `进入「${targetNode.title}」开始第 1 节微课`,
      estimatedMinutes: prog && prog.completed >= prog.total ? 2 : 4,
    };
    break;
  }

  const pulse: StudyPulse = {
    resume,
    days28,
    activeDaysThisWeek,
    weeklyGoal: 4,
    weekStats: {
      lessonsCompleted,
      leavesHarvested,
      pruningsResolved,
    },
    nodeLessonProgress,
  };
  return c.json(pulse);
});

studyRoutes.post('/study/calibrate/questions', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json().catch(() => ({}))) as {
    topic?: string;
    prompt?: string;
    priorKnowledgeNote?: string;
    treeId?: string;
  };

  let topic = (body.topic ?? '').trim();
  let goalHint = (body.prompt ?? '').trim();
  let priorNote = (body.priorKnowledgeNote ?? '').trim();

  if (body.treeId) {
    const detail = loadTreeDetail(db, body.treeId);
    if (detail) {
      topic = topic || detail.tree.topic;
      goalHint = goalHint || detail.tree.rootGoal;
      priorNote = priorNote || detail.tree.priorKnowledgeNote;
    }
  }
  if (!topic && goalHint) topic = extractTopicFromPrompt(goalHint);
  if (!topic) return c.json({ error: '请先输入想学的主题再做 30 秒定标' }, 400);

  const settings = getRawSettings(db);
  let questions: CalibrationQuestion[] = [];
  let generatedBy: 'ai' | 'local' = 'local';

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildCalibrationQuestionsPrompt(topic, goalHint, priorNote);
      const raw = await completeOnce({
        settings,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{
        questions?: Array<{
          tier?: string;
          conceptTag?: string;
          question?: string;
          options?: string[];
          correctOptionText?: string;
          answerIndex?: number;
        }>;
      }>(raw);
      if (parsed && Array.isArray(parsed.questions) && parsed.questions.length >= 2) {
        const tiers: CognitiveLevel[] = ['novice', 'intermediate', 'expert'];
        questions = parsed.questions
          .filter((q) => q.question?.trim() && Array.isArray(q.options) && q.options.length >= 2)
          .slice(0, 3)
          .map((q, idx) => {
            const opts = q.options!.slice(0, 3).map((o) => String(o).trim());
            const ans = verifyAndFixQuizAnswerIndex(opts, q.answerIndex, q.correctOptionText);
            return {
              id: newId('calq'),
              tier:
                q.tier === 'novice' || q.tier === 'intermediate' || q.tier === 'expert'
                  ? q.tier
                  : tiers[Math.min(idx, 2)],
              conceptTag: String(q.conceptTag ?? `核心概念 ${idx + 1}`).trim().slice(0, 18),
              question: q.question!.trim(),
              options: opts,
              answerIndex: ans,
            };
          });
        if (questions.length >= 2) generatedBy = 'ai';
      }
    } catch {
      // fall back cleanly to offline diagnostic probes
    }
  }

  if (questions.length < 2) {
    questions = [
      {
        id: newId('calq'),
        tier: 'novice',
        conceptTag: `${topic.slice(0, 10)}基本边界`,
        question: `面对「${topic}」时，你目前对它最核心的概念和适用场景的把握程度接近哪一种？`,
        options: [
          '能用自己的话讲清它解决什么问题，并举出 1 个真实应用场景',
          '听说过核心名词，但说不清它和相邻方案的具体区别',
          '基本还没接触过，需要从零建立全局心智地图',
        ],
        answerIndex: 0,
      },
      {
        id: newId('calq'),
        tier: 'intermediate',
        conceptTag: `${topic.slice(0, 10)}核心机制`,
        question: `当「${topic}」在实际落地中结果不如预期时，你目前的排查手感最接近哪种？`,
        options: [
          '能拆开因果链条，快速判断是输入约束、机制选型还是执行偏差导致',
          '知道常见几种做法，但出错时往往只能靠搜经验逐个试错',
          '还没亲手跑通过完整例子，不清楚常见卡点在哪',
        ],
        answerIndex: 0,
      },
      {
        id: newId('calq'),
        tier: 'expert',
        conceptTag: `${topic.slice(0, 10)}边界与权衡`,
        question: `对于「${topic}」在极端条件或规模放大下的隐性失效与方案取舍，你更符合哪一种？`,
        options: [
          '清楚主流方案的硬代价和隐含前提，想聚焦前沿边界、反例与未解争议',
          '做过常规场景，但还没系统对比过不同路径的极限边界',
          '现阶段先把主干机制跑通最重要，暂不需要深入极端边界',
        ],
        answerIndex: 0,
      },
    ];
  }

  return c.json({ topic, generatedBy, questions });
});

studyRoutes.post('/study/calibrate/evaluate', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json().catch(() => ({}))) as {
    topic?: string;
    questions?: CalibrationQuestion[];
    answers?: Array<number | null>;
    treeId?: string;
  };

  const questions = Array.isArray(body.questions) ? body.questions : [];
  const answers = Array.isArray(body.answers) ? body.answers : [];
  if (questions.length === 0) {
    return c.json({ error: '缺少定标题目数据' }, 400);
  }

  const knownSummary: string[] = [];
  const focusGaps: string[] = [];
  const tierPassed: Record<CognitiveLevel, boolean> = {
    novice: false,
    intermediate: false,
    expert: false,
  };

  questions.forEach((q, idx) => {
    const picked = answers[idx];
    const ok = picked !== null && picked !== undefined && picked === q.answerIndex;
    if (ok) {
      tierPassed[q.tier] = true;
      knownSummary.push(q.conceptTag);
    } else {
      focusGaps.push(q.conceptTag);
    }
  });

  let recommendedLevel: CognitiveLevel = 'novice';
  if (tierPassed.expert && tierPassed.intermediate) {
    recommendedLevel = 'expert';
  } else if (tierPassed.intermediate || tierPassed.novice) {
    recommendedLevel = 'intermediate';
  } else {
    recommendedLevel = 'novice';
  }

  const levelLabel =
    recommendedLevel === 'expert'
      ? '领域专家 / 深研'
      : recommendedLevel === 'intermediate'
        ? '略知一二 / 进阶梳理'
        : '完全零基础';

  const priorParts: string[] = [];
  if (knownSummary.length > 0) priorParts.push(`已掌握：${knownSummary.join('、')}（可跳过基础科普）`);
  if (focusGaps.length > 0) priorParts.push(`重点攻克：${focusGaps.join('、')}`);
  const priorNoteDraft = priorParts.join('；');

  const summary =
    recommendedLevel === 'expert'
      ? `定标为「${levelLabel}」：基础与机制都很扎实，将直接跳过入门科普，直奔边界条件、反例与方案权衡。`
      : recommendedLevel === 'intermediate'
        ? `定标为「${levelLabel}」：${knownSummary.length > 0 ? `已具备「${knownSummary.join('、')}」直觉，` : ''}将跳过纯定义科普，重点打通「${focusGaps.join('、') || '核心机制与易混边界'}」。`
        : `定标为「${levelLabel}」：将从清晰的心理模型与最小案例起步，零黑话压迫，逐步建立手感。`;

  const result: CalibrationResult = {
    questions,
    userAnswers: questions.map((_, i) => (answers[i] !== undefined ? answers[i] : null)),
    recommendedLevel,
    knownSummary,
    focusGaps,
    priorNoteDraft,
    summary,
    calibratedAt: nowIso(),
  };

  let updatedDetail = null;
  if (body.treeId) {
    const existing = loadTreeDetail(db, body.treeId);
    if (existing) {
      const mergedPrior = existing.tree.priorKnowledgeNote
        ? existing.tree.priorKnowledgeNote
        : priorNoteDraft;
      db.prepare(
        `UPDATE trees SET cognitive_level = ?, prior_knowledge_note = ?, calibration_json = ?, updated_at = ? WHERE id = ?`,
      ).run(recommendedLevel, mergedPrior, JSON.stringify(result), nowIso(), body.treeId);
      touchTree(db, body.treeId);
      updatedDetail = loadTreeDetail(db, body.treeId);
    }
  }

  return c.json({ result, detail: updatedDetail });
});

studyRoutes.post('/study/quickstart', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json().catch(() => ({}))) as {
    prompt?: string;
    topic?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    generationMode?: GenerationMode;
    priorKnowledgeNote?: string;
    calibration?: CalibrationResult | null;
    useWebSearch?: boolean;
  };

  const rawPrompt = (body.prompt ?? body.topic ?? '').trim();
  if (!rawPrompt) return c.json({ error: '请先输入一句话说明你想学什么' }, 400);

  const topic = (body.topic?.trim() || extractTopicFromPrompt(rawPrompt)).slice(0, 32);
  const rootGoal = rawPrompt;
  const rootDeadline = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10);
  const resolvedCog: CognitiveLevel = body.cognitiveLevel
    ? normalizeCognitiveLevel(body.cognitiveLevel)
    : body.level
      ? lessonToCognitiveLevel(body.level)
      : inferCognitiveLevelFromPrompt(rawPrompt);
  const resolvedPace: StudyPace = normalizeStudyPace(body.studyPace ?? 'auto');
  const resolvedGenMode: GenerationMode = normalizeGenerationMode(body.generationMode);
  const resolvedLevel: LessonLevel = cognitiveToLessonLevel(resolvedCog);
  const priorNote = (body.priorKnowledgeNote ?? body.calibration?.priorNoteDraft ?? '').trim();
  const wantsSSE = (c.req.header('accept') ?? '').includes('text/event-stream');

  const runPipeline = async (
    emit?: (step: number, message: string) => void,
  ): Promise<QuickstartResult> => {
    const cogTag =
      resolvedCog === 'expert' ? '专家深研' : resolvedCog === 'intermediate' ? '略知一二' : '零基础';
    emit?.(1, `正在为你种下《${topic}》（${cogTag}模式）并规划核心骨架…`);
    const treeId = newId('tree');
    const now = nowIso();
    const initStates = { ...DEFAULT_STAGE_STATES, roots: 'verified' as const };
    db.prepare(
      `INSERT INTO trees (
        id, title, topic, cognitive_level, study_pace, prior_knowledge_note, calibration_json,
        root_goal, root_deadline, root_project,
        current_stage, stage_states_json, cycle_count, created_at, updated_at, last_active_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'trunk', ?, 1, ?, ?, ?)`,
    ).run(
      treeId,
      topic,
      topic,
      resolvedCog,
      resolvedPace,
      priorNote,
      JSON.stringify(body.calibration ?? null),
      rootGoal,
      rootDeadline,
      JSON.stringify(initStates),
      now,
      now,
      now,
    );

    const plan = await generateBlueprintPlan(db, treeId, {
      rootGoal,
      rootDeadline,
      cognitiveLevel: resolvedCog,
      studyPace: resolvedPace,
      priorKnowledgeNote: priorNote,
      level: resolvedLevel,
      useWebSearch: body.useWebSearch,
    });

    const applied = applyBlueprintPlan(db, treeId, {
      plan,
      rootGoal,
      rootDeadline,
      cognitiveLevel: resolvedCog,
      studyPace: resolvedPace,
      priorKnowledgeNote: priorNote,
      level: resolvedLevel,
      autoRefineTitle: !body.topic?.trim(),
    });

    if (applied.firstLessonId) {
      const firstTitle = plan.firstTrunkSyllabus[0]?.title || '第 1 节微课';
      emit?.(2, `骨架已立好！正在按${cogTag}深度精讲第 1 节《${firstTitle}》…`);
      try {
        await generateLessonById(db, applied.firstLessonId, {
          level: resolvedLevel,
          useWebSearch: body.useWebSearch,
        });
      } catch {
        // If lesson 1 fails due to transient error, user can still click retry inside Immersive Reader
      }
    }

    let generationJob = null;
    if (resolvedGenMode !== 'on_demand') {
      generationJob = startTreeGenerationJob(db, treeId, {
        mode: resolvedGenMode,
        concurrency: 2,
        level: resolvedLevel,
        useWebSearch: body.useWebSearch,
      });
      emit?.(
        3,
        resolvedGenMode === 'outline_all'
          ? '第 1 节已就绪，后台正在为你补齐完整课程目录…'
          : '第 1 节已就绪，后台已启动 2 路并发预备剩余全套微课…',
      );
    } else {
      emit?.(3, '准备就绪，正在进入沉浸学习室…');
    }

    return {
      detail: loadTreeDetail(db, treeId)!,
      firstTrunkId: applied.firstTrunkId,
      firstLessonId: applied.firstLessonId,
      generationJob,
    };
  };

  if (!wantsSSE) {
    try {
      const result = await runPipeline();
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: `极速开课失败：${err instanceof Error ? err.message : String(err)}` },
        502,
      );
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };
      try {
        const result = await runPipeline((step, message) => send('progress', { step, message }));
        send('done', result);
      } catch (err) {
        send('error', {
          error: `极速开课失败：${err instanceof Error ? err.message : String(err)}`,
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
