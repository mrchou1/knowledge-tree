import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, newId, nowIso, touchTree } from '../db/client.js';
import { loadTreeDetail } from './trees.js';
import { completeWithSearch, getRawSettings, isAIConfigured } from '../ai/providers.js';
import { buildBlueprintPrompt } from '../ai/prompts.js';
import { computeTopicSizingBudget, studyPaceLabel } from '../ai/sizing.js';
import { extractJsonObject } from '../ai/structured.js';
import { cleanExtractedTitle, isPlaceholderOrBareTitle } from '../sources/parser.js';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  normalizeCognitiveLevel,
  normalizeLessonLevel,
  normalizeStudyPace,
  type CognitiveLevel,
  type LessonLevel,
  type NodeTask,
  type SizingBudget,
  type StageStates,
  type StudyPace,
  type Tree,
  type TreeBlueprintPlan,
  type TreeDetail,
} from '../../shared/types.js';

export const blueprintRoutes = new Hono();

function normKey(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s\-_—:：,，.。()（）【】[\]《》"'`]+/g, '');
}

function buildLocalFallbackBlueprint(
  tree: Tree,
  cog: CognitiveLevel,
  budget: SizingBudget,
): TreeBlueprintPlan {
  const topic = tree.topic || tree.title;
  const project =
    tree.rootProject.trim() ||
    (cog === 'expert'
      ? `针对「${topic}」构造边界压测基准与方案权衡评审稿`
      : `围绕「${topic}」做一份两周内可展示的最小真实作品与检核清单`);

  const allTrunks =
    cog === 'expert'
      ? [
          {
            id: newId('bp_trk'),
            title: `${topic}的核心不变量与前提`,
            summary: `厘清「${topic}」在哪些隐含前提下成立，以及哪条前提一破整个模型就失效。`,
            example: `明确系统边界条件，区分理论理想假设与生产约束。`,
            selected: true,
          },
          {
            id: newId('bp_trk'),
            title: `主流方案的核心权衡矩阵`,
            summary: `拆解不同架构或学派在吞吐、成本、精度与复杂度之间的硬性取舍。`,
            example: `没有银弹：明确换取高收益时付出的隐性代价。`,
            selected: true,
          },
          {
            id: newId('bp_trk'),
            title: `极端工况与失效归因`,
            summary: `围绕最难复现的边界失灵场景建立可证伪的诊断和回滚路径。`,
            example: `用最小反例提前打穿方案，而非等线上暴露。`,
            selected: true,
          },
        ]
      : cog === 'intermediate'
        ? [
            {
              id: newId('bp_trk'),
              title: `${topic}的因果机制链`,
              summary: `跳过表面概念定义，理清「${topic}」中哪 2–3 个变量直接决定最终效果。`,
              example: `从“知道能用”走向“知道改哪一环会立刻起效”。`,
              selected: true,
            },
            {
              id: newId('bp_trk'),
              title: `高频易混概念与边界对照`,
              summary: `专门拆开实战中最容易混为一谈的相近方案，明确各自适用条件。`,
              example: `把似是而非的经验直觉变成可复核的判断标准。`,
              selected: true,
            },
            {
              id: newId('bp_trk'),
              title: `典型踩坑与排障路径`,
              summary: `围绕常见失效现象反向定位根因，形成一套稳定的排错手册。`,
              example: `遇到效果不对时，按优先级 3 步缩小定位范围。`,
              selected: true,
            },
          ]
        : [
            {
              id: newId('bp_trk'),
              title: `${topic}到底在管什么`,
              summary: `先分清「${topic}」处理什么输入、输出什么结果，把问题边界画清楚。`,
              example: `先看懂整套流程的起终点，再去学具体工具参数。`,
              selected: true,
            },
            {
              id: newId('bp_trk'),
              title: `决定好坏的关键杠杆`,
              summary: `抓住影响最终结果的 2–3 个关键动作，搞明白改哪一步变化最明显。`,
              example: `知道为什么这样做有效，不再机械照抄模板。`,
              selected: true,
            },
            {
              id: newId('bp_trk'),
              title: `如何验证自己真的做对了`,
              summary: `用 1 个最小样本和 1 个反例自检，把藏在暗处的理解偏差提前揪出来。`,
              example: `先拿小例子跑通验证，再放大到完整项目。`,
              selected: true,
            },
          ];

  const trunkTarget = Math.min(allTrunks.length, Math.max(budget.trunkRange[0], Math.min(3, budget.trunkRange[1])));
  const trunks = allTrunks.slice(0, Math.max(1, trunkTarget));

  const allFirstSyllabus =
    cog === 'expert'
      ? [
          {
            id: newId('bp_les'),
            title: `公理边界与隐含前提拆解`,
            goal: `明确「${trunks[0].title}」在何种条件下成立与失效`,
            selected: true,
          },
          {
            id: newId('bp_les'),
            title: `主流方案 Trade-off 权衡对照`,
            goal: `对比不同路径的硬代价与极端工况表现`,
            selected: true,
          },
          {
            id: newId('bp_les'),
            title: `反例构造与边界压测实操`,
            goal: `针对「${project.slice(0, 16)}」设计可证伪的检验实验`,
            selected: true,
          },
        ]
      : cog === 'intermediate'
        ? [
            {
              id: newId('bp_les'),
              title: `打通「${trunks[0].title}」的因果链`,
              goal: `跳过基础名词，理清核心机制间的触发关系`,
              selected: true,
            },
            {
              id: newId('bp_les'),
              title: `最易混淆概念的边界辨析`,
              goal: `把平时容易混用的几个做法彻底拆清`,
              selected: true,
            },
            {
              id: newId('bp_les'),
              title: `真实踩坑排查与项目套用`,
              goal: `落到「${project.slice(0, 16)}」走一遍定位与修正`,
              selected: true,
            },
          ]
        : [
            {
              id: newId('bp_les'),
              title: `先看懂「${trunks[0].title}」解决什么问题`,
              goal: `建立清晰第一直觉，不被术语名词绕晕`,
              selected: true,
            },
            {
              id: newId('bp_les'),
              title: `核心构成与常见误区对照`,
              goal: `分清最容易混淆的子概念，画清心智地图`,
              selected: true,
            },
            {
              id: newId('bp_les'),
              title: `落到你的实战项目怎么用`,
              goal: `结合「${project.slice(0, 18)}」走一遍真实应用案例`,
              selected: true,
            },
          ];

  const syllabusTarget = Math.min(
    allFirstSyllabus.length,
    Math.max(budget.trunkLessonRange[0], Math.min(allFirstSyllabus.length, budget.trunkLessonRange[1])),
  );
  const firstSyllabus = allFirstSyllabus.slice(0, Math.max(1, syllabusTarget));

  const allBranches = [
    {
      id: newId('bp_br'),
      title: cog === 'expert' ? `前提边界与基准对照` : `全景地图与最小跑通路径`,
      summary: `先把端到端最小闭环或基线跑通，建立手感再逐个深挖。`,
      example: `依附树干「${trunks[0].title}」`,
      parentTrunkTitle: trunks[0].title,
      thisWeekFocus: true,
      tasks: [
        `用 20 分钟画出「${project}」的输入、关键步骤与检验标准草图`,
        `标出草图里最拿不准的 2 个环节，作为下一节微课重点`,
      ],
      selected: true,
    },
    {
      id: newId('bp_br'),
      title: `核心场景实战拆解`,
      summary: `把关键机制落到真实高频场景里，产出可复用判断清单。`,
      example: `依附树干「${(trunks[1] ?? trunks[0]).title}」`,
      parentTrunkTitle: (trunks[1] ?? trunks[0]).title,
      thisWeekFocus: true,
      tasks: [`挑 1 个真实案例，套用核心原理解析并写下 3 条可执行判断`],
      selected: true,
    },
    {
      id: newId('bp_br'),
      title: `边界测试与反例排查`,
      summary: `专门找反例和极端条件测试你的方案，提前堵住关键漏洞。`,
      example: `依附树干「${(trunks[2] ?? trunks[0]).title}」`,
      parentTrunkTitle: (trunks[2] ?? trunks[0]).title,
      thisWeekFocus: false,
      tasks: [`列出 3 个可能让当前方案失效的边界场景，并逐一验证对策`],
      selected: true,
    },
  ];
  const branches = allBranches.slice(0, Math.min(allBranches.length, budget.branchRange[1]));

  return {
    rationale: `结合你的认知起点（${cog === 'expert' ? '专家深研' : cog === 'intermediate' ? '略知一二' : '零基础'}）与目标「${tree.rootGoal || `掌握 ${topic}`}」，先立住 ${trunks.length} 根核心树干，再沿 ${branches.length} 个分枝推进「${project}」，细节留到学微课和实操时再挂叶。`,
    sizingNote: `按「${studyPaceLabel(budget.pace)}」收敛为 ${trunks.length} 根树干 · ${branches.length} 个分枝 · 首节树干 ${firstSyllabus.length} 节微课`,
    studyPace: budget.pace,
    suggestedProject: project,
    stuckPoints: [
      {
        id: newId('bp_stk'),
        text:
          cog === 'expert'
            ? `卡点 1：现有方案在「${topic}」极端边界下出现隐性退化，缺少清晰归因框架`
            : `卡点 1：面对「${topic}」信息零散，抓不住真正决定结果的那几个关键概念`,
        selected: true,
      },
      {
        id: newId('bp_stk'),
        text: `卡点 2：落到「${project}」时，需要把概念转成可验证的步骤与取舍标准`,
        selected: true,
      },
      {
        id: newId('bp_stk'),
        text: `卡点 3：做完初版后难以自检盲区，需要反例测试暴露薄弱环节`,
        selected: true,
      },
    ],
    soilSparks: [
      {
        id: newId('bp_soil'),
        topic: `「${topic}」与反馈控制回路`,
        surprisingFact: `很多看似无关的复杂领域，一旦抽离出“输入—约束—反馈”，结构高度同构。`,
        connectionNote: `把你熟悉领域的直觉迁移过来，理解速度会快很多。`,
        selected: true,
      },
      {
        id: newId('bp_soil'),
        topic: `从典型翻车案例反推原理`,
        surprisingFact: `拆透 3 个经典失效案例，往往比背 30 条正确口诀记得更牢。`,
        connectionNote: `可直接为「07 修剪」建立敏锐的边界嗅觉。`,
        selected: true,
      },
    ],
    trunks,
    branches,
    sunBooks: [
      {
        id: newId('bp_book'),
        title: `《${topic}》一手官方文档 / 领域经典原著`,
        summary: `先通读目录与核心概念章节，核对树干框架是否漏掉关键地基。`,
        selected: true,
      },
    ],
    sunExperts: [
      {
        id: newId('bp_exp'),
        title: `在「${topic}」真实实战里，书上很少明说却最致命的 1 号约束是什么？`,
        summary: `好回答会给出具体反例、触发条件与可验证的排查动作，而非空泛原则。`,
        selected: true,
      },
    ],
    firstTrunkSyllabus: firstSyllabus,
    generatedBy: 'local',
    usedWebSearch: false,
    searchNote: '（离线默认蓝图）配置 AI 模型密钥后可由大模型结合你的认知起点量身定制',
  };
}

export async function generateBlueprintPlan(
  db: DatabaseSync,
  treeId: string,
  opts: {
    rootGoal?: string;
    rootProject?: string;
    rootDeadline?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
    useWebSearch?: boolean;
  } = {},
): Promise<TreeBlueprintPlan> {
  const detail = loadTreeDetail(db, treeId);
  if (!detail) throw new Error('找不到该知识树');

  const settings = getRawSettings(db);
  const cog: CognitiveLevel = opts.cognitiveLevel
    ? normalizeCognitiveLevel(opts.cognitiveLevel)
    : opts.level
      ? lessonToCognitiveLevel(opts.level)
      : detail.tree.cognitiveLevel;
  const pace: StudyPace =
    opts.studyPace !== undefined
      ? normalizeStudyPace(opts.studyPace)
      : normalizeStudyPace(detail.tree.studyPace);
  const level: LessonLevel = cognitiveToLessonLevel(cog);
  const useWebSearch =
    opts.useWebSearch !== undefined ? opts.useWebSearch : settings.webSearchEnabled;

  const effectiveTree: Tree = {
    ...detail.tree,
    cognitiveLevel: cog,
    studyPace: pace,
    priorKnowledgeNote:
      opts.priorKnowledgeNote !== undefined
        ? opts.priorKnowledgeNote.trim()
        : detail.tree.priorKnowledgeNote,
    rootGoal: opts.rootGoal !== undefined ? opts.rootGoal.trim() : detail.tree.rootGoal,
    rootProject: opts.rootProject !== undefined ? opts.rootProject.trim() : detail.tree.rootProject,
    rootDeadline:
      opts.rootDeadline !== undefined ? opts.rootDeadline.trim() : detail.tree.rootDeadline,
  };

  const budget = computeTopicSizingBudget({
    topic: effectiveTree.topic || effectiveTree.title,
    goalHint: effectiveTree.rootGoal,
    cognitiveLevel: cog,
    pace,
  });

  if (!isAIConfigured(settings)) {
    return buildLocalFallbackBlueprint(effectiveTree, cog, budget);
  }

  const prompt = buildBlueprintPrompt(effectiveTree, settings.userProfile, level, budget);
  const res = await completeWithSearch({
    settings,
    useWebSearch,
    searchQuery: `${effectiveTree.topic} 第一性原理 核心概念 ${cog === 'expert' ? '架构权衡 边界条件 论文' : '学习路径 经典入门书'}`,
    systemPrompt: prompt.system,
    userPrompt: prompt.user,
  });

  const parsed = extractJsonObject<{
    suggestedTreeTitle?: string;
    sizingNote?: string;
    rationale?: string;
    suggestedProject?: string;
    stuckPoints?: string[];
    soilSparks?: Array<{ topic?: string; surprisingFact?: string; connectionNote?: string }>;
    trunks?: Array<{ title?: string; summary?: string; example?: string }>;
    branches?: Array<{
      title?: string;
      summary?: string;
      example?: string;
      parentTrunkTitle?: string;
      thisWeekFocus?: boolean;
      tasks?: string[];
    }>;
    sunBooks?: Array<{ title?: string; summary?: string }>;
    sunExperts?: Array<{ title?: string; summary?: string }>;
    firstTrunkSyllabus?: Array<{ title?: string; goal?: string }>;
  }>(res.text);

  if (!parsed || !Array.isArray(parsed.trunks) || parsed.trunks.length === 0) {
    const fb = buildLocalFallbackBlueprint(effectiveTree, cog, budget);
    return {
      ...fb,
      searchNote: 'AI 返回结构异常，已自动回退为标准第一性原理蓝图，可点击「重新推演」重试',
    };
  }

  const trunks = parsed.trunks
    .filter((t) => t.title?.trim())
    .slice(0, budget.trunkRange[1])
    .map((t) => ({
      id: newId('bp_trk'),
      title: String(t.title).trim(),
      summary: String(t.summary ?? '').trim(),
      example: String(t.example ?? '').trim(),
      selected: true,
    }));

  const trunkTitleSet = new Map<string, string>(trunks.map((t) => [normKey(t.title), t.title]));
  const fallbackTrunkTitle = trunks[0]?.title ?? '';

  const branches = (parsed.branches ?? [])
    .filter((b) => b.title?.trim())
    .slice(0, budget.branchRange[1])
    .map((b, idx) => {
      const rawParent = String(b.parentTrunkTitle ?? '').trim();
      const matched =
        trunkTitleSet.get(normKey(rawParent)) ??
        trunks.find(
          (t) =>
            rawParent &&
            (normKey(t.title).includes(normKey(rawParent)) ||
              normKey(rawParent).includes(normKey(t.title))),
        )?.title ??
        fallbackTrunkTitle;
      return {
        id: newId('bp_br'),
        title: String(b.title).trim(),
        summary: String(b.summary ?? '').trim(),
        example: String(b.example ?? '').trim(),
        parentTrunkTitle: matched,
        thisWeekFocus: b.thisWeekFocus !== undefined ? Boolean(b.thisWeekFocus) : idx < 2,
        tasks: Array.isArray(b.tasks)
          ? b.tasks.map((x) => String(x).trim()).filter(Boolean).slice(0, 3)
          : [],
        selected: true,
      };
    });

  const suggestedTitleClean = parsed.suggestedTreeTitle
    ? cleanExtractedTitle(String(parsed.suggestedTreeTitle)).slice(0, 28)
    : '';

  const firstTrunkSyllabus = (parsed.firstTrunkSyllabus ?? [])
    .filter((l) => l.title?.trim())
    .slice(0, budget.trunkLessonRange[1])
    .map((l) => ({
      id: newId('bp_les'),
      title: String(l.title).replace(/^\d+[.、\s]+/, '').trim(),
      goal: String(l.goal ?? '').trim(),
      selected: true,
    }));

  return {
    suggestedTreeTitle:
      suggestedTitleClean && !isPlaceholderOrBareTitle(suggestedTitleClean)
        ? suggestedTitleClean
        : undefined,
    sizingNote:
      String(parsed.sizingNote ?? '').trim() ||
      `按「${studyPaceLabel(pace)}」收敛为 ${trunks.length} 根树干 · ${branches.length} 个分枝 · 首节树干 ${firstTrunkSyllabus.length} 节微课`,
    studyPace: pace,
    rationale:
      String(parsed.rationale ?? '').trim() ||
      `围绕你的学习目标，按第一性原理提炼 ${trunks.length} 根核心树干与 ${branches.length} 个分枝路径。`,
    suggestedProject:
      String(parsed.suggestedProject ?? '').trim() || effectiveTree.rootProject || '',
    stuckPoints: (parsed.stuckPoints ?? [])
      .map((s) => String(s).trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((text) => ({ id: newId('bp_stk'), text, selected: true })),
    soilSparks: (parsed.soilSparks ?? [])
      .filter((s) => s.topic?.trim())
      .slice(0, 3)
      .map((s) => ({
        id: newId('bp_soil'),
        topic: String(s.topic).trim(),
        surprisingFact: String(s.surprisingFact ?? '').trim(),
        connectionNote: String(s.connectionNote ?? '').trim(),
        selected: true,
      })),
    trunks,
    branches,
    sunBooks: (parsed.sunBooks ?? [])
      .filter((b) => b.title?.trim())
      .slice(0, 3)
      .map((b) => ({
        id: newId('bp_book'),
        title: String(b.title).trim(),
        summary: String(b.summary ?? '').trim(),
        selected: true,
      })),
    sunExperts: (parsed.sunExperts ?? [])
      .filter((e) => e.title?.trim())
      .slice(0, 3)
      .map((e) => ({
        id: newId('bp_exp'),
        title: String(e.title).trim(),
        summary: String(e.summary ?? '').trim(),
        selected: true,
      })),
    firstTrunkSyllabus,
    generatedBy: 'ai',
    usedWebSearch: res.usedWebSearch,
    searchNote: res.searchNote,
  };
}

export function applyBlueprintPlan(
  db: DatabaseSync,
  treeId: string,
  opts: {
    plan: TreeBlueprintPlan;
    rootGoal?: string;
    rootProject?: string;
    rootDeadline?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
    autoRefineTitle?: boolean;
  },
): {
  detail: TreeDetail;
  firstTrunkId: string | null;
  firstLessonId: string | null;
  stats: {
    stuckPoints: number;
    soil: number;
    trunks: number;
    branches: number;
    sunItems: number;
    lessons: number;
  };
} {
  const detail = loadTreeDetail(db, treeId);
  if (!detail) throw new Error('找不到该知识树');

  const { plan } = opts;
  const cog: CognitiveLevel = opts.cognitiveLevel
    ? normalizeCognitiveLevel(opts.cognitiveLevel)
    : opts.level
      ? lessonToCognitiveLevel(opts.level)
      : detail.tree.cognitiveLevel;
  const level: LessonLevel = normalizeLessonLevel(opts.level ?? cognitiveToLessonLevel(cog));
  const now = nowIso();

  const nextPriorNote =
    opts.priorKnowledgeNote !== undefined
      ? opts.priorKnowledgeNote.trim()
      : detail.tree.priorKnowledgeNote;

  const nextGoal =
    opts.rootGoal !== undefined && opts.rootGoal.trim()
      ? opts.rootGoal.trim()
      : detail.tree.rootGoal;
  const nextProject =
    opts.rootProject !== undefined && opts.rootProject.trim()
      ? opts.rootProject.trim()
      : detail.tree.rootProject.trim() || plan.suggestedProject?.trim() || '';
  const nextDeadline =
    opts.rootDeadline !== undefined && opts.rootDeadline.trim()
      ? opts.rootDeadline.trim()
      : detail.tree.rootDeadline;

  const existingStuck = [...detail.tree.rootStuckPoints];
  const existingDone = [...detail.tree.rootStuckDone];
  const stuckNormSet = new Set(existingStuck.map(normKey));
  let addedStuck = 0;

  for (const s of plan.stuckPoints ?? []) {
    if (!s.selected || !s.text?.trim()) continue;
    const k = normKey(s.text);
    if (stuckNormSet.has(k)) continue;
    stuckNormSet.add(k);
    existingStuck.push(s.text.trim());
    existingDone.push(false);
    addedStuck++;
  }

  const existingSoilKeys = new Set(detail.soilSparks.map((s) => normKey(s.topic)));
  const insertSoil = db.prepare(
    `INSERT INTO soil_sparks (
      id, tree_id, topic, summary, surprising_fact, connection_note, status, created_at
    ) VALUES (?, ?, ?, '', ?, ?, 'saved', ?)`,
  );
  let addedSoil = 0;
  for (const sp of plan.soilSparks ?? []) {
    if (!sp.selected || !sp.topic?.trim()) continue;
    const k = normKey(sp.topic);
    if (existingSoilKeys.has(k)) continue;
    existingSoilKeys.add(k);
    insertSoil.run(
      newId('soil'),
      treeId,
      sp.topic.trim(),
      (sp.surprisingFact ?? '').trim(),
      (sp.connectionNote ?? '').trim(),
      now,
    );
    addedSoil++;
  }

  const existingTrunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const trunkByNorm = new Map<string, string>(existingTrunks.map((t) => [normKey(t.title), t.id]));
  let trunkOrder = existingTrunks.reduce((m, n) => Math.max(m, n.sortOrder), 0);

  const insertNode = db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, tasks_json, feynman_passed, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  );

  let firstTrunkId: string | null = null;
  let addedTrunks = 0;

  for (const tr of plan.trunks ?? []) {
    if (!tr.selected || !tr.title?.trim()) continue;
    const k = normKey(tr.title);
    const existingId = trunkByNorm.get(k);
    if (existingId) {
      if (!firstTrunkId) firstTrunkId = existingId;
      continue;
    }
    const id = newId('node_trunk');
    trunkOrder += 1;
    insertNode.run(
      id,
      treeId,
      null,
      'trunk',
      tr.title.trim(),
      (tr.summary ?? '').trim(),
      (tr.example ?? '').trim(),
      'none',
      trunkOrder,
      0,
      '[]',
      now,
      now,
    );
    trunkByNorm.set(k, id);
    if (!firstTrunkId) firstTrunkId = id;
    addedTrunks++;
  }
  if (!firstTrunkId) firstTrunkId = existingTrunks[0]?.id ?? null;

  const existingBranches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const branchNormSet = new Set(existingBranches.map((b) => normKey(b.title)));
  let branchOrder = existingBranches.reduce((m, n) => Math.max(m, n.sortOrder), 0);
  let addedBranches = 0;

  for (const br of plan.branches ?? []) {
    if (!br.selected || !br.title?.trim()) continue;
    const k = normKey(br.title);
    if (branchNormSet.has(k)) continue;
    branchNormSet.add(k);

    const parentKey = normKey(br.parentTrunkTitle ?? '');
    let parentId: string | null = trunkByNorm.get(parentKey) ?? null;
    if (!parentId && parentKey) {
      for (const [tk, tid] of trunkByNorm.entries()) {
        if (tk.includes(parentKey) || parentKey.includes(tk)) {
          parentId = tid;
          break;
        }
      }
    }
    if (!parentId) parentId = firstTrunkId;

    const tasks: NodeTask[] = (br.tasks ?? [])
      .map((txt) => String(txt).trim())
      .filter(Boolean)
      .slice(0, 4)
      .map((text) => ({ id: newId('tsk'), text, done: false }));

    branchOrder += 1;
    insertNode.run(
      newId('node_branch'),
      treeId,
      parentId,
      'branch',
      br.title.trim(),
      (br.summary ?? '').trim(),
      (br.example ?? '').trim(),
      'none',
      branchOrder,
      br.thisWeekFocus ? 1 : 0,
      JSON.stringify(tasks),
      now,
      now,
    );
    addedBranches++;
  }

  const existingSunKeys = new Set(
    detail.nodes
      .filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert')
      .map((n) => `${n.nodeType}:${normKey(n.title)}`),
  );
  let sunOrder = detail.nodes
    .filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert')
    .reduce((m, n) => Math.max(m, n.sortOrder), 0);
  let addedSun = 0;

  for (const bk of plan.sunBooks ?? []) {
    if (!bk.selected || !bk.title?.trim()) continue;
    const k = `sun_book:${normKey(bk.title)}`;
    if (existingSunKeys.has(k)) continue;
    existingSunKeys.add(k);
    sunOrder += 1;
    insertNode.run(
      newId('node_sun'),
      treeId,
      null,
      'sun_book',
      bk.title.trim(),
      (bk.summary ?? '').trim(),
      '',
      'none',
      sunOrder,
      0,
      '[]',
      now,
      now,
    );
    addedSun++;
  }

  for (const ex of plan.sunExperts ?? []) {
    if (!ex.selected || !ex.title?.trim()) continue;
    const k = `sun_expert:${normKey(ex.title)}`;
    if (existingSunKeys.has(k)) continue;
    existingSunKeys.add(k);
    sunOrder += 1;
    insertNode.run(
      newId('node_sun'),
      treeId,
      null,
      'sun_expert',
      ex.title.trim(),
      (ex.summary ?? '').trim(),
      '',
      'none',
      sunOrder,
      0,
      '[]',
      now,
      now,
    );
    addedSun++;
  }

  let addedLessons = 0;
  let firstLessonId: string | null = null;
  if (firstTrunkId && Array.isArray(plan.firstTrunkSyllabus) && plan.firstTrunkSyllabus.length > 0) {
    const existingLessons = db
      .prepare('SELECT id, title, sort_order FROM node_lessons WHERE node_id = ? ORDER BY sort_order ASC')
      .all(firstTrunkId) as Array<{ id: string; title: string; sort_order: number }>;
    const lessonKeys = new Set(existingLessons.map((l) => normKey(l.title)));
    if (existingLessons.length > 0) firstLessonId = existingLessons[0].id;
    let lesOrder = existingLessons.reduce((m, l) => Math.max(m, Number(l.sort_order)), 0);

    const insertLesson = db.prepare(
      `INSERT INTO node_lessons (
        id, tree_id, node_id, sort_order, title, goal, level,
        used_web_search, search_note, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'outlined', ?, ?)`,
    );

    for (const les of plan.firstTrunkSyllabus) {
      if (!les.selected || !les.title?.trim()) continue;
      const k = normKey(les.title);
      if (lessonKeys.has(k)) continue;
      lessonKeys.add(k);
      lesOrder += 1;
      const lid = newId('les');
      insertLesson.run(
        lid,
        treeId,
        firstTrunkId,
        lesOrder,
        les.title.trim(),
        (les.goal ?? '').trim(),
        level,
        plan.usedWebSearch ? 1 : 0,
        plan.searchNote ?? '',
        now,
        now,
      );
      if (!firstLessonId) firstLessonId = lid;
      addedLessons++;
    }
  }

  const nextStates: StageStates = {
    ...detail.tree.stageStates,
    roots: 'verified',
    ...(addedSoil > 0 && detail.tree.stageStates.soil === 'todo' ? { soil: 'in_progress' } : {}),
    ...(addedTrunks > 0 && detail.tree.stageStates.trunk === 'todo'
      ? { trunk: 'in_progress' }
      : {}),
    ...(addedBranches > 0 && detail.tree.stageStates.branches === 'todo'
      ? { branches: 'in_progress' }
      : {}),
    ...(addedSun > 0 && detail.tree.stageStates.sun === 'todo' ? { sun: 'in_progress' } : {}),
  };

  const refinedTitle =
    opts.autoRefineTitle &&
    plan.suggestedTreeTitle?.trim() &&
    !isPlaceholderOrBareTitle(plan.suggestedTreeTitle)
      ? plan.suggestedTreeTitle.trim().slice(0, 28)
      : detail.tree.title;
  const refinedTopic =
    opts.autoRefineTitle &&
    plan.suggestedTreeTitle?.trim() &&
    !isPlaceholderOrBareTitle(plan.suggestedTreeTitle)
      ? plan.suggestedTreeTitle.trim().slice(0, 28)
      : detail.tree.topic;

  const nextPace: StudyPace = normalizeStudyPace(
    opts.studyPace ?? plan.studyPace ?? detail.tree.studyPace,
  );

  db.prepare(
    `UPDATE trees SET
      title = ?, topic = ?, cognitive_level = ?, study_pace = ?, prior_knowledge_note = ?,
      root_goal = ?, root_deadline = ?, root_project = ?,
      root_stuck_points_json = ?, root_stuck_done_json = ?,
      current_stage = 'trunk', stage_states_json = ?,
      updated_at = ?, last_active_at = ?
     WHERE id = ?`,
  ).run(
    refinedTitle,
    refinedTopic,
    cog,
    nextPace,
    nextPriorNote,
    nextGoal,
    nextDeadline,
    nextProject,
    JSON.stringify(existingStuck),
    JSON.stringify(existingDone),
    JSON.stringify(nextStates),
    now,
    now,
    treeId,
  );
  touchTree(db, treeId);

  return {
    detail: loadTreeDetail(db, treeId)!,
    firstTrunkId,
    firstLessonId,
    stats: {
      stuckPoints: addedStuck,
      soil: addedSoil,
      trunks: addedTrunks,
      branches: addedBranches,
      sunItems: addedSun,
      lessons: addedLessons,
    },
  };
}

blueprintRoutes.post('/trees/:id/blueprint/preview', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  if (!loadTreeDetail(db, treeId)) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    rootGoal?: string;
    rootProject?: string;
    rootDeadline?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
    useWebSearch?: boolean;
  };

  try {
    const plan = await generateBlueprintPlan(db, treeId, body);
    return c.json(plan);
  } catch (err) {
    return c.json(
      { error: `AI 规划蓝图调用失败：${err instanceof Error ? err.message : String(err)}` },
      502,
    );
  }
});

blueprintRoutes.post('/trees/:id/blueprint/apply', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  if (!loadTreeDetail(db, treeId)) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    plan: TreeBlueprintPlan;
    rootGoal?: string;
    rootProject?: string;
    rootDeadline?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
  };
  if (!body || !body.plan) {
    return c.json({ error: '缺少蓝图数据' }, 400);
  }

  return c.json(applyBlueprintPlan(db, treeId, body));
});
