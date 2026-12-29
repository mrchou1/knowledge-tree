import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  getDb,
  mapChatRow,
  mapLessonRow,
  mapNodeRow,
  newId,
  nowIso,
  touchTree,
} from '../db/client.js';
import { loadTreeDetail, normalizeTitle } from './trees.js';
import { createAutoPruningIfMissing } from './lessons.js';
import { retrieveRelevantChunks } from '../sources/analyzer.js';
import {
  completeOnce,
  getRawSettings,
  isAIConfigured,
  streamChatCompletion,
} from '../ai/providers.js';
import {
  buildBranchTasksPrompt,
  buildFeynmanEvalPrompt,
  buildQuickQuizPrompt,
  buildStageSystemPrompt,
} from '../ai/prompts.js';
import {
  extractJsonObject,
  extractTreeActions,
  verifyAndFixQuizAnswerIndex,
} from '../ai/structured.js';
import type { NodeTask, QuickQuizItem, StageKey } from '../../shared/types.js';

export const aiRoutes = new Hono();

aiRoutes.post('/trees/:id/chat', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    stage: StageKey;
    nodeId?: string | null;
    lessonId?: string | null;
    shortTurn?: boolean;
    message: string;
  };
  const stage: StageKey = body.stage || detail.tree.currentStage;
  const focusNodeId = body.nodeId || null;
  const focusNode = focusNodeId ? detail.nodes.find((n) => n.id === focusNodeId) ?? null : null;
  const activeLessonRow = body.lessonId
    ? (db.prepare('SELECT * FROM node_lessons WHERE id = ?').get(body.lessonId) as
        | Record<string, unknown>
        | undefined)
    : undefined;
  const activeLesson = activeLessonRow ? mapLessonRow(activeLessonRow) : null;
  const shortTurn = Boolean(body.shortTurn);

  const userText = (body.message ?? '').trim();
  if (!userText) return c.json({ error: '消息不能为空' }, 400);

  const userMsgId = newId('msg');
  const now = nowIso();
  db.prepare(
    `INSERT INTO chat_messages (id, tree_id, stage, node_id, role, content, actions_json, quick_replies_json, created_at)
     VALUES (?, ?, ?, ?, 'user', ?, '[]', '[]', ?)`,
  ).run(userMsgId, treeId, stage, focusNodeId, userText, now);
  touchTree(db, treeId);

  const settings = getRawSettings(db);
  const otherTreeRows = db
    .prepare('SELECT id, title FROM trees WHERE id != ? ORDER BY last_active_at DESC LIMIT 8')
    .all(treeId) as Array<{ id: string; title: string }>;

  const otherTreeTrunks = otherTreeRows
    .map((ot) => {
      const trs = db
        .prepare(`SELECT title FROM nodes WHERE tree_id = ? AND node_type = 'trunk' ORDER BY sort_order ASC LIMIT 5`)
        .all(ot.id) as Array<{ title: string }>;
      return { treeTitle: ot.title, trunks: trs.map((x) => x.title) };
    })
    .filter((ot) => ot.trunks.length > 0);

  const crossLinkRows = db
    .prepare(
      `SELECT l.metaphor_note,
              st.title as src_tree, sn.title as src_node,
              tt.title as dst_tree, tn.title as dst_node
       FROM cross_tree_links l
       JOIN trees st ON st.id = l.source_tree_id
       JOIN nodes sn ON sn.id = l.source_node_id
       JOIN trees tt ON tt.id = l.target_tree_id
       JOIN nodes tn ON tn.id = l.target_node_id
       WHERE l.source_tree_id = ? OR l.target_tree_id = ?
       LIMIT 6`,
    )
    .all(treeId, treeId) as Array<{
    metaphor_note: string;
    src_tree: string;
    src_node: string;
    dst_tree: string;
    dst_node: string;
  }>;

  const sourceExcerpts = retrieveRelevantChunks(
    db,
    treeId,
    `${focusNode?.title ?? ''} ${activeLesson?.title ?? ''} ${userText}`,
    3,
  ).map((ch) => ({
    label: `《${ch.sourceTitle}》${ch.chapterTitle} (${ch.locationLabel})`,
    content: ch.content.slice(0, 1200),
  }));

  const systemPrompt = buildStageSystemPrompt(stage, {
    tree: detail.tree,
    nodes: detail.nodes,
    pruningRecords: detail.pruningRecords,
    soilSparks: detail.soilSparks,
    otherTreeTitles: otherTreeRows.map((r) => r.title),
    otherTreeTrunks,
    relatedCrossLinks: crossLinkRows.map((r) => ({
      from: `《${r.src_tree}》${r.src_node}`,
      to: `《${r.dst_tree}》${r.dst_node}`,
      metaphor: r.metaphor_note,
    })),
    userProfile: settings.userProfile,
    focusNode,
    activeLesson,
    sourceExcerpts,
    shortTurn,
  });

  const historyRows = (
    focusNodeId
      ? db
          .prepare(
            `SELECT * FROM chat_messages WHERE tree_id = ? AND node_id = ? ORDER BY created_at ASC`,
          )
          .all(treeId, focusNodeId)
      : db
          .prepare(
            `SELECT * FROM chat_messages WHERE tree_id = ? AND stage = ? AND node_id IS NULL ORDER BY created_at ASC`,
          )
          .all(treeId, stage)
  ) as Array<Record<string, unknown>>;

  const history = historyRows.slice(-16).map((r) => {
    const m = mapChatRow(r);
    return { role: m.role, content: m.content };
  });

  const modelOverride =
    stage === 'pruning' && settings.pruningModel ? settings.pruningModel : undefined;

  return streamSSE(c, async (stream) => {
    await stream.writeSSE({
      event: 'user_saved',
      data: JSON.stringify({ id: userMsgId, createdAt: now }),
    });

    try {
      const fullRaw = await streamChatCompletion({
        settings,
        modelOverride,
        systemPrompt,
        messages: history,
        onDelta: async (delta) => {
          await stream.writeSSE({
            event: 'delta',
            data: JSON.stringify({ delta }),
          });
        },
      });

      const { cleanContent, actions, quickReplies } = extractTreeActions(fullRaw, stage);
      const assistantId = newId('msg');
      const doneTime = nowIso();

      db.prepare(
        `INSERT INTO chat_messages (id, tree_id, stage, node_id, role, content, actions_json, quick_replies_json, created_at)
         VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?, ?)`,
      ).run(
        assistantId,
        treeId,
        stage,
        focusNodeId,
        cleanContent,
        JSON.stringify(actions),
        JSON.stringify(quickReplies),
        doneTime,
      );

      await stream.writeSSE({
        event: 'done',
        data: JSON.stringify({
          message: {
            id: assistantId,
            treeId,
            stage,
            nodeId: focusNodeId,
            role: 'assistant',
            content: cleanContent,
            actions,
            quickReplies,
            createdAt: doneTime,
          },
        }),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await stream.writeSSE({
        event: 'error',
        data: JSON.stringify({ error: message }),
      });
    }
  });
});

aiRoutes.delete('/trees/:id/chat/:stage', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const stage = c.req.param('stage');
  const nodeId = c.req.query('nodeId');
  if (nodeId) {
    db.prepare('DELETE FROM chat_messages WHERE tree_id = ? AND node_id = ?').run(treeId, nodeId);
  } else {
    db.prepare('DELETE FROM chat_messages WHERE tree_id = ? AND stage = ? AND node_id IS NULL').run(
      treeId,
      stage,
    );
  }
  return c.json({ ok: true });
});

aiRoutes.post('/trees/:id/chat/:msgId/extract', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const msgId = c.req.param('msgId');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  const msgRow = db
    .prepare('SELECT * FROM chat_messages WHERE id = ? AND tree_id = ?')
    .get(msgId, treeId) as Record<string, unknown> | undefined;
  if (!msgRow) return c.json({ error: '找不到该对话消息' }, 404);

  const msg = mapChatRow(msgRow);
  const focusNode = msg.nodeId ? detail.nodes.find((n) => n.id === msg.nodeId) ?? null : null;
  const settings = getRawSettings(db);

  let extractedActions = msg.actions;
  if (isAIConfigured(settings)) {
    try {
      const parentList = detail.nodes
        .filter((n) => n.nodeType === 'trunk' || n.nodeType === 'branch')
        .map((n) => `${n.nodeType === 'trunk' ? '树干' : '分枝'}：${n.title}`)
        .join('、');

      const raw = await completeOnce({
        settings,
        systemPrompt: `你是《知树》资产提炼助手。请从下面这段教练回复中，提炼 1–3 条最值得沉淀到知识树的高价值资产（细节叶子 add_leaf 或可执行微任务 add_task），避免空话。
必须严格输出合法 JSON：
{
  "actions": [
    {
      "kind": "add_leaf" | "add_task",
      "label": "简短中文按钮标题",
      "payload": {
        "title": "叶子标题(add_leaf用)",
        "summary": "一句话精炼总结",
        "example": "实操做法",
        "parentTitle": "归属的树干或分枝标题",
        "nodeTitle": "归属节点标题(add_task用)",
        "tasks": ["微任务1"],
        "thisWeekFocus": true
      }
    }
  ]
}`,
        userPrompt: `当前树：${detail.tree.title}
当前聚焦节点：${focusNode ? focusNode.title : '无'}
可选树干与分枝：${parentList || '暂无'}

待提炼的教练回复：
"""
${msg.content.slice(0, 4500)}
"""`,
      });
      const parsed = extractJsonObject<{ actions?: Array<Record<string, unknown>> }>(raw);
      if (parsed && Array.isArray(parsed.actions) && parsed.actions.length > 0) {
        const fakeFence = `\`\`\`tree-action\n${JSON.stringify(parsed.actions)}\n\`\`\``;
        const normalized = extractTreeActions(fakeFence, msg.stage).actions;
        if (normalized.length > 0) {
          extractedActions = [...msg.actions, ...normalized];
        }
      }
    } catch {
      // fall through
    }
  }

  // Deterministic offline fallback if AI wasn't configured or returned nothing
  if (extractedActions.length === msg.actions.length) {
    const firstBullet =
      msg.content
        .split('\n')
        .map((l) => l.replace(/^[-*•#\d.\s]+/, '').trim())
        .find((l) => l.length >= 12) ?? msg.content.slice(0, 60);
    extractedActions = [
      ...msg.actions,
      {
        id: newId('act'),
        kind: 'add_leaf',
        label: `摘录为叶子：${firstBullet.slice(0, 22)}`,
        payload: {
          title: firstBullet.slice(0, 42),
          summary: msg.content.slice(0, 180),
          parentTitle: focusNode?.title ?? detail.nodes.find((n) => n.nodeType === 'branch' || n.nodeType === 'trunk')?.title ?? '',
          thisWeekFocus: true,
        },
        applied: false,
      },
    ];
  }

  db.prepare('UPDATE chat_messages SET actions_json = ? WHERE id = ?').run(
    JSON.stringify(extractedActions),
    msgId,
  );
  return c.json({ detail: loadTreeDetail(db, treeId) });
});

aiRoutes.post('/nodes/:nodeId/quiz', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return c.json({ error: '找不到该节点' }, 404);

  const node = mapNodeRow(nodeRow);
  const detail = loadTreeDetail(db, node.treeId);
  if (!detail) return c.json({ error: '找不到所属知识树' }, 404);

  const settings = getRawSettings(db);
  let quiz: QuickQuizItem | null = null;
  let generatedBy: 'ai' | 'local' = 'local';

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildQuickQuizPrompt(detail.tree, node);
      const raw = await completeOnce({
        settings,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{
        scenario?: string;
        options?: string[];
        correctOptionText?: string;
        answerIndex?: number;
        explanation?: string;
      }>(raw);

      if (
        parsed &&
        typeof parsed.scenario === 'string' &&
        Array.isArray(parsed.options) &&
        parsed.options.length >= 2
      ) {
        const opts = parsed.options.slice(0, 4).map((o) => String(o).trim());
        const explanation = String(parsed.explanation ?? '').trim();
        const ans = verifyAndFixQuizAnswerIndex(
          opts,
          parsed.answerIndex,
          parsed.correctOptionText,
          explanation,
        );
        quiz = {
          id: newId('quiz'),
          scenario: parsed.scenario.trim(),
          options: opts,
          answerIndex: ans,
          explanation,
          createdAt: nowIso(),
        };
        generatedBy = 'ai';
      }
    } catch {
      // fall through to offline quiz
    }
  }

  if (!quiz) {
    quiz = {
      id: newId('quiz'),
      scenario: `在你的「${detail.tree.topic}」实战项目里，当你向同伴解释为什么「${node.title}」如此关键时，以下哪一种判断最符合它的底层原理？`,
      options: [
        `先抓住核心因果：${(node.summary || node.title).slice(0, 48)}`,
        '直接背诵一套现成操作步骤和参数，不需要理解背后的约束条件',
        '先收集尽可能多的冷门技巧和高级工具，等全部看完再开始实践',
      ],
      answerIndex: 0,
      explanation: `「${node.title}」是撑起后续细节的树干原理。${node.example ? `记住这个例子：${node.example}` : '配置 AI 密钥后可生成更逼真的行业实战情景题！'}`,
      createdAt: nowIso(),
    };
  }

  const nextHistory = [quiz, ...node.quizHistory].slice(0, 8);
  db.prepare('UPDATE nodes SET quiz_history_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextHistory),
    nowIso(),
    node.id,
  );
  touchTree(db, node.treeId);

  return c.json({
    quiz,
    generatedBy,
    node: mapNodeRow(
      db.prepare('SELECT * FROM nodes WHERE id = ?').get(node.id) as Record<string, unknown>,
    ),
  });
});

aiRoutes.post('/nodes/:nodeId/quiz/:quizId/answer', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const quizId = c.req.param('quizId');
  const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return c.json({ error: '找不到该节点' }, 404);

  const node = mapNodeRow(nodeRow);
  const body = (await c.req.json()) as { userIndex: number };
  const userIndex = Number(body.userIndex);
  let passed = false;
  let answeredQuiz: QuickQuizItem | null = null;

  const nextHistory = node.quizHistory.map((q) => {
    if (q.id !== quizId) return q;
    passed = userIndex === q.answerIndex;
    answeredQuiz = { ...q, userIndex, passed };
    return answeredQuiz;
  });

  const nextMastery =
    passed && node.mastery === 'none' ? 'partial' : node.mastery;

  db.prepare('UPDATE nodes SET quiz_history_json = ?, mastery = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextHistory),
    nextMastery,
    nowIso(),
    node.id,
  );

  let autoPruned = false;
  if (!passed && answeredQuiz) {
    const q = answeredQuiz as QuickQuizItem;
    const picked = q.options[userIndex] ?? `选项 ${userIndex + 1}`;
    const correct = q.options[q.answerIndex] ?? '';
    autoPruned = createAutoPruningIfMissing(db, {
      treeId: node.treeId,
      nodeId: node.id,
      weaknessSummary: `「${node.title}」情景快测误区：${q.scenario.slice(0, 68)}`,
      beforeText: `情景题误选：${picked}`,
      critiqueRaw: `正确答案应为「${correct}」。解析：${q.explanation}`,
      verifyMethod: `回到「${node.title}」微课或用自己的话重新推演该场景`,
    });
  }

  touchTree(db, node.treeId);

  return c.json({
    passed,
    autoPruned,
    node: mapNodeRow(
      db.prepare('SELECT * FROM nodes WHERE id = ?').get(node.id) as Record<string, unknown>,
    ),
  });
});

aiRoutes.post('/nodes/:nodeId/generate-tasks', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return c.json({ error: '找不到该节点' }, 404);

  const node = mapNodeRow(nodeRow);
  const detail = loadTreeDetail(db, node.treeId);
  if (!detail) return c.json({ error: '找不到所属知识树' }, 404);

  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const settings = getRawSettings(db);
  let rawTasks: string[] = [];
  let generatedBy: 'ai' | 'local' = 'local';

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildBranchTasksPrompt(detail.tree, node, trunks);
      const raw = await completeOnce({
        settings,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{ tasks?: string[] }>(raw);
      if (parsed && Array.isArray(parsed.tasks) && parsed.tasks.length > 0) {
        rawTasks = parsed.tasks.map((s) => String(s).trim()).filter(Boolean).slice(0, 4);
        generatedBy = 'ai';
      }
    } catch {
      // fall through
    }
  }

  if (rawTasks.length === 0) {
    rawTasks = [
      `围绕「${node.title}」在 20 分钟内做一个最小实操样本，并记录遇到的第 1 个卡点`,
      `把「${node.title}」最核心的 3 条判断标准写在一张卡片上，对照项目检查一遍`,
      `用自己的话复述「${node.title}」解决了什么问题，把关键细节挂成 1 片新叶子`,
    ];
  }

  const existingSet = new Set(node.tasks.map((t) => normalizeTitle(t.text)));
  const additions: NodeTask[] = rawTasks
    .filter((txt) => !existingSet.has(normalizeTitle(txt)))
    .map((text) => ({ id: newId('tsk'), text, done: false }));

  const nextTasks = [...node.tasks, ...additions];
  db.prepare('UPDATE nodes SET tasks_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextTasks),
    nowIso(),
    node.id,
  );
  touchTree(db, node.treeId);

  return c.json({
    addedCount: additions.length,
    generatedBy,
    node: mapNodeRow(
      db.prepare('SELECT * FROM nodes WHERE id = ?').get(node.id) as Record<string, unknown>,
    ),
  });
});

aiRoutes.post('/nodes/:nodeId/feynman', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const nodeRow = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return c.json({ error: '找不到该树干概念' }, 404);

  const node = mapNodeRow(nodeRow);
  const detail = loadTreeDetail(db, node.treeId);
  if (!detail) return c.json({ error: '找不到所属知识树' }, 404);

  const body = (await c.req.json()) as { transcript?: string };
  const transcript = (body.transcript ?? '').trim();
  if (!transcript) return c.json({ error: '请先合上笔记，口述或写出你的理解' }, 400);

  const settings = getRawSettings(db);
  let passed = false;
  let score = 0;
  let strengths: string[] = [];
  let gaps: string[] = [];
  let feedback = '';
  let followUpQuestion = '';
  let evaluatedBy: 'ai' | 'local' = 'local';

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildFeynmanEvalPrompt(detail.tree, node, transcript);
      const raw = await completeOnce({
        settings,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{
        passed?: boolean;
        score?: number;
        strengths?: string[];
        gaps?: string[];
        feedback?: string;
        followUpQuestion?: string;
      }>(raw);

      if (parsed && typeof parsed.feedback === 'string') {
        passed = Boolean(parsed.passed);
        score = Number(parsed.score ?? (passed ? 85 : 55));
        strengths = Array.isArray(parsed.strengths) ? parsed.strengths.map(String) : [];
        gaps = Array.isArray(parsed.gaps) ? parsed.gaps.map(String) : [];
        feedback = parsed.feedback.trim();
        followUpQuestion = String(parsed.followUpQuestion ?? '').trim();
        evaluatedBy = 'ai';
      }
    } catch (err) {
      feedback = `AI 考官暂时无法连接（${err instanceof Error ? err.message : '网络错误'}），已先保存你的闭卷复述，你可以对照原卡片自查或稍后重试。`;
    }
  }

  if (evaluatedBy === 'local') {
    const cleanTranscript = transcript.replace(/[，。！？、；：“”‘’（）().,!?;:\s]/g, '');
    const cleanLen = cleanTranscript.length;
    const refClean = (node.summary + node.title).replace(/[，。！？、；：“”‘’（）().,!?;:\s]/g, '');
    const bigrams = new Set<string>();
    for (let i = 0; i < refClean.length - 1; i++) {
      bigrams.add(refClean.slice(i, i + 2));
    }
    let hitCount = 0;
    for (const bg of bigrams) {
      if (cleanTranscript.includes(bg)) hitCount++;
    }
    const minHits = Math.min(3, Math.max(1, Math.floor(bigrams.size * 0.12)));
    passed = cleanLen >= 20 && (bigrams.size === 0 || hitCount >= minHits);
    score = passed ? Math.min(92, 72 + hitCount * 3) : Math.min(62, cleanLen * 2);
    if (!feedback) {
      feedback = passed
        ? '（离线初评）你已经用自己的话完整展开了这个核心概念。配置 AI API Key 后可获得更尖锐的第一性原理追问与盲区诊断！'
        : '（离线初评）表述还比较简短或漏掉了核心因果词。试着举一个生活里的例子，不看笔记再讲一遍，卡壳的地方就是明天重点要学的！';
    }
    if (!passed) {
      gaps = ['尝试补充“为什么会这样”的因果链条，并举一个具体日常例子'];
    } else {
      strengths = ['能脱离笔记用完整语句复述核心概念'];
    }
    followUpQuestion = `如果把这个概念讲给一个 12 岁的孩子，你会用什么日常现象打比方？`;
  }

  const now = nowIso();
  const nextReviewCount = passed ? node.reviewCount + 1 : node.reviewCount;
  // Spaced repetition ladder: 3 -> 10 -> 30 -> 60 days
  const SR_DAYS = [1, 3, 10, 30, 60];
  const intervalDays = passed ? SR_DAYS[Math.min(nextReviewCount, SR_DAYS.length - 1)] : 1;
  const nextReviewAt = new Date(Date.now() + intervalDays * 86400_000).toISOString();

  db.prepare(
    `UPDATE nodes SET
      feynman_transcript = ?, feynman_feedback = ?, feynman_passed = ?,
      mastery = ?, review_count = ?, next_review_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    transcript,
    feedback,
    passed ? 1 : 0,
    passed ? 'solid' : 'partial',
    nextReviewCount,
    nextReviewAt,
    now,
    nodeId,
  );

  if (node.nodeType === 'trunk') {
    const trunks = db
      .prepare(`SELECT feynman_passed FROM nodes WHERE tree_id = ? AND node_type = 'trunk'`)
      .all(node.treeId) as Array<{ feynman_passed: number }>;
    if (trunks.length > 0 && trunks.every((t) => t.feynman_passed === 1)) {
      const nextStates = { ...detail.tree.stageStates, trunk: 'verified' };
      db.prepare('UPDATE trees SET stage_states_json = ? WHERE id = ?').run(
        JSON.stringify(nextStates),
        node.treeId,
      );
    }
  }

  touchTree(db, node.treeId);
  const updatedNode = mapNodeRow(
    db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as Record<string, unknown>,
  );

  return c.json({
    node: updatedNode,
    evaluation: {
      passed,
      score,
      strengths,
      gaps,
      feedback,
      followUpQuestion,
      evaluatedBy,
    },
  });
});

aiRoutes.post('/transcribe', async (c) => {
  const { db } = getDb();
  const settings = getRawSettings(db);
  const base = (settings.whisperBaseUrl || settings.baseUrl || '').replace(/\/+$/, '');
  const apiKey = (settings.whisperApiKey || settings.apiKey || '').trim();
  const model = settings.whisperModel || 'whisper-1';

  if (!base || (!apiKey && !base.includes('localhost') && !base.includes('127.0.0.1'))) {
    return c.json({ error: '尚未配置 Whisper 语音转写服务，可直接使用浏览器原生语音听写' }, 400);
  }

  const formData = await c.req.formData();
  const audio = formData.get('file');
  if (!audio || !(audio instanceof File)) {
    return c.json({ error: '缺少音频文件' }, 400);
  }

  const outForm = new FormData();
  outForm.append('file', audio, audio.name || 'speech.webm');
  outForm.append('model', model);
  outForm.append('language', 'zh');

  const endpoint = base.endsWith('/audio/transcriptions') ? base : `${base}/audio/transcriptions`;
  const headers: Record<string, string> = {};
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  try {
    const res = await fetch(endpoint, { method: 'POST', headers, body: outForm });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return c.json({ error: `语音转写失败 (${res.status})：${txt.slice(0, 160)}` }, 400);
    }
    const json = (await res.json()) as { text?: string };
    return c.json({ text: (json.text ?? '').trim() });
  } catch (err) {
    return c.json(
      { error: `语音转写异常：${err instanceof Error ? err.message : String(err)}` },
      400,
    );
  }
});
