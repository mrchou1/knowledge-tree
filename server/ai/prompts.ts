import {
  lessonToCognitiveLevel,
  type CalibrationResult,
  type CognitiveLevel,
  type LeafInboxItem,
  type LessonLevel,
  type NodeLesson,
  type PruningRecord,
  type SizingBudget,
  type SoilSpark,
  type StageKey,
  type Tree,
  type TreeNode,
} from '../../shared/types.js';
import { buildAntiPaddingSizingDirective, computeTopicSizingBudget } from './sizing.js';

export interface TreePromptContext {
  tree: Tree;
  nodes: TreeNode[];
  pruningRecords: PruningRecord[];
  soilSparks: SoilSpark[];
  otherTreeTitles: string[];
  otherTreeTrunks?: Array<{ treeTitle: string; trunks: string[] }>;
  relatedCrossLinks?: Array<{ from: string; to: string; metaphor: string }>;
  userProfile: string;
  focusNode?: TreeNode | null;
  activeLesson?: NodeLesson | null;
  sourceExcerpts?: Array<{ label: string; content: string }>;
  shortTurn?: boolean;
}

/**
 * Shared Anti-AI Editorial Style Constitution:
 * Directly cures "AI味重" and reading fatigue across lessons, digests, blueprints, and tutor chat.
 */
export const ANTI_AI_EDITORIAL_RULES = `【去 AI 味与轻松易读写作铁律（必须严格遵守）】
1. 像一位思路清奇、说话干脆的行业内行面对面聊天，严禁写成公众号洗稿、客服话术或官方教材序言。
2. 开门见山：第一句话直接抛出具体现象、反直觉问题或核心结论，严禁“在当今时代 / 随着……发展 / 首先我们来看看”这类废话铺垫。
3. 严禁 AI 味高频套话：禁用或极力避免“不是……而是……”“本质上来说”“换句话说”“值得注意的是”“不可否认的是”“总而言之 / 综上所述”“不仅如此，更重要的是”“赋能 / 抓手 / 闭环 / 维度 / 底层逻辑 / 干货满满 / 想象一下，你走进……”。
4. 短句短段，给眼睛留白：每段严格控制在 2–3 句话（约 50–95 字），说完一个意思就自然空行换段；把长定语句拆成干脆的主谓宾短句。
5. 拒绝 PPT 列表体：不要把整篇内容写成一连串「- **名词**：一段解释」的机械三段式！用自然连贯的短段把因果讲顺，只在确实需要横向对照时才用简洁表格（每格 ≤ 16 字，绝不把大段文字塞进表格）。
6. 克制标点与修辞：少用感叹号，不滥用无意义 emoji，用具体动词、真实数字和具体案例替代空洞形容词。`;

export function cognitiveLevelLabel(level: CognitiveLevel): string {
  if (level === 'expert') return '领域专家 / 深研';
  if (level === 'intermediate') return '略知一二 / 进阶梳理';
  return '完全零基础';
}

export function buildCognitiveProfileBlock(
  level: CognitiveLevel,
  priorNote?: string,
  calibration?: CalibrationResult | null,
): string {
  const lines: string[] = [`【学习者当前认知水平：${cognitiveLevelLabel(level)}】`];

  if (priorNote && priorNote.trim()) {
    lines.push(`- 学习者自述已有基础与聚焦点：${priorNote.trim()}`);
  }
  if (calibration) {
    if (calibration.knownSummary.length > 0) {
      lines.push(`- 30 秒定标确认【已掌握，无需重复科普】：${calibration.knownSummary.join('；')}`);
    }
    if (calibration.focusGaps.length > 0) {
      lines.push(`- 30 秒定标发现【核心盲区，请优先讲透】：${calibration.focusGaps.join('；')}`);
    }
  }

  if (level === 'novice') {
    lines.push(
      '- 拆解策略（L1 零基础）：默认脑子里对本领域几乎空白。先搭 3–4 个稳固的心理模型，每次引入关键专业术语必须立刻用一句自然人话讲清它在干嘛。仅在遇到真正抽象的机制时用 1 个贴切的生活类比，且用完必须顺手补 1 句「类比边界」说明它在哪一步和真实机制不同。',
    );
  } else if (level === 'intermediate') {
    lines.push(
      '- 拆解策略（L2 略知一二）：学习者听说过常见名词但概念碎片化、容易把似是而非的直觉当真理。直接跳过“是什么”的入门定义！聚焦机制间的因果链条、最易混淆概念的边界对照，以及“为什么平时这样做会踩坑”。少打生活比喻，多用真实场景里的正反例。',
    );
  } else {
    lines.push(
      '- 拆解策略（L3 领域专家）：学习者已有完整知识框架。严禁写入门科普、严禁使用生活化幼稚类比！直接切入第一性公理、隐含前提假设、极端工况/边界失效、主流方案的核心权衡（Trade-offs）以及行业尚未定论的争议点。追求高信息密度、精确边界条件与可证伪推演。',
    );
  }

  return lines.join('\n');
}

const ACTION_PROTOCOL = `
【结构化沉淀协议（重要）】
当你在回复中给出了清晰、可直接保存到知识树的产出时，请在回复末尾附加 \`\`\`tree-action 代码块（合法 JSON 或 JSON 数组），前端会自动渲染为「+ 沉淀入树 / 合并更新」确认卡片。
允许的格式如下：
- 更新根：{"kind":"update_root","label":"更新根目标与小项目","payload":{"rootGoal":"我学...是为了能在...前...","rootDeadline":"2026-01-15","rootProject":"项目描述","rootStuckPoints":["卡点1","卡点2"]}}
- 沉淀土壤：{"kind":"add_soil","label":"保存土壤发现：标题","payload":{"topic":"主题","summary":"200字内解释","surprisingFact":"令人惊讶的事实","connectionNote":"与已知知识的连接"}}
- 沉淀树干：{"kind":"add_trunk","label":"沉淀树干：概念名","payload":{"title":"概念名","summary":"两句清晰的核心因果","example":"具体场景例子"}}
- 沉淀分枝：{"kind":"add_branch","label":"沉淀分枝：模块名","payload":{"title":"模块名","summary":"一句话作用与依赖","example":"依赖或核心切入点","parentTitle":"最相关树干的精确标题","tasks":["今天可做的具体微任务1","微任务2"],"mastery":"none"}}
- 为已有分枝/树干追加微任务：{"kind":"add_task","label":"添加微任务到「节点名」","payload":{"nodeTitle":"已有分枝或树干的精确标题","tasks":["具体可执行微任务1","微任务2"]}}
- 沉淀经典书：{"kind":"add_sun_book","label":"加入书单：书名","payload":{"title":"书名与作者","summary":"为什么值得先读它","example":"建议带着思考的问题"}}
- 沉淀行家请教：{"kind":"add_sun_expert","label":"保存行家请教计划","payload":{"title":"请教对象角色","summary":"聊前应已掌握的基础","example":"7个书本答不了的问题要点"}}
- 挂载叶子：{"kind":"add_leaf","label":"挂叶到「概念名」：细节标题","payload":{"title":"细节标题","summary":"一句话细节说明","example":"实操做法","parentTitle":"所属树干或分枝的精确标题","thisWeekFocus":true}}
- 记录修剪：{"kind":"add_pruning","label":"记录待修剪误区","payload":{"beforeText":"用户原本的错误或模糊表述","weaknessSummary":"核心漏洞/误区","verifyMethod":"用户自己去验证它的方法","parentTitle":"关联概念标题(可选)"}}

【快捷回复胶囊协议（可选）】
如果你在结尾向用户提出了明确的选择或下一步方向，可附带一个 \`\`\`quick-replies JSON 字符串数组（2–3 个 16 字以内的短回复，方便用户一键点击继续），例如：
\`\`\`quick-replies
["选项目 A，开始列卡点", "选项目 B，开始列卡点"]
\`\`\`
`;

function summarizeTreeContext(ctx: TreePromptContext): string {
  const trunks = ctx.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = ctx.nodes.filter((n) => n.nodeType === 'branch');
  const leaves = ctx.nodes.filter((n) => n.nodeType === 'leaf');
  const sunItems = ctx.nodes.filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert');
  const openPrunings = ctx.pruningRecords.filter((p) => !p.resolved);

  const effectiveLevel = ctx.focusNode?.cognitiveOverride ?? ctx.tree.cognitiveLevel;

  const lines: string[] = [
    `【当前知识树上下文】`,
    `- 主题：${ctx.tree.topic}（标题：${ctx.tree.title}，第 ${ctx.tree.cycleCount} 轮学习循环）`,
    `- 认知起点：${cognitiveLevelLabel(effectiveLevel)}${ctx.tree.priorKnowledgeNote ? `（先验补充：${ctx.tree.priorKnowledgeNote}）` : ''}`,
    `- 根（目标）：${ctx.tree.rootGoal || '尚未设定'}`,
    `- 截止日期：${ctx.tree.rootDeadline || '未定'}`,
    `- 绑定小项目：${ctx.tree.rootProject || '尚未设定'}`,
  ];

  if (ctx.tree.rootStuckPoints.length > 0) {
    lines.push(
      `- 卡点进度：${ctx.tree.rootStuckPoints
        .map((pt, i) => `${ctx.tree.rootStuckDone[i] ? '[已打通]' : '[待攻克]'} ${pt}`)
        .join('；')}`,
    );
  }

  if (trunks.length > 0) {
    lines.push(
      `- 已有树干（${trunks.length} 个）：\n` +
        trunks
          .map(
            (t) =>
              `  * ${t.title} [${t.feynmanPassed ? '已闭卷通过' : '待闭卷验证'}]：${t.summary}`,
          )
          .join('\n'),
    );
  } else {
    lines.push(`- 已有树干：暂无`);
  }

  if (branches.length > 0) {
    lines.push(
      `- 已有分枝（${branches.length} 个）：\n` +
        branches
          .map(
            (b, i) =>
              `  ${i + 1}. ${b.title}（掌握度：${b.mastery}${b.thisWeekFocus ? ' · 本周主攻' : ''}，微任务 ${b.tasks.filter((t) => t.done).length}/${b.tasks.length}）：${b.summary}`,
          )
          .join('\n'),
    );
  }

  if (sunItems.length > 0) {
    lines.push(
      `- 太阳（书单/行家）：${sunItems.map((s) => `${s.nodeType === 'sun_book' ? '书' : '人'}《${s.title}》`).join('、')}`,
    );
  }

  lines.push(`- 已挂载叶子数：${leaves.length}`);

  if (openPrunings.length > 0) {
    lines.push(`- 待修剪弱点：${openPrunings.map((p) => p.weaknessSummary).join('；')}`);
  }

  if (ctx.otherTreeTrunks && ctx.otherTreeTrunks.length > 0) {
    lines.push(
      `- 用户森林中其他知识树的已掌握树干（若当前概念与之存在底层规律同构，可用一句话自然点出跨树联想）：\n` +
        ctx.otherTreeTrunks
          .map((ot) => `  * 《${ot.treeTitle}》：${ot.trunks.join('、')}`)
          .join('\n'),
    );
  } else if (ctx.otherTreeTitles.length > 0) {
    lines.push(`- 用户个人森林中的其他知识树（可用于跨界联想）：${ctx.otherTreeTitles.join('、')}`);
  }

  if (ctx.relatedCrossLinks && ctx.relatedCrossLinks.length > 0) {
    lines.push(
      `- 已发现的地下土壤跨树隐喻连接：\n` +
        ctx.relatedCrossLinks.map((lk) => `  * ${lk.from} ↔ ${lk.to}：${lk.metaphor}`).join('\n'),
    );
  }

  if (ctx.userProfile.trim()) {
    lines.push(`- 用户背景与兴趣：${ctx.userProfile.trim()}`);
  }

  if (ctx.sourceExcerpts && ctx.sourceExcerpts.length > 0) {
    lines.push(
      `\n【用户上传的原始精读资料节选（回答请严格忠实于这些原文依据并顺手标明出处）】\n` +
        ctx.sourceExcerpts.map((ex, i) => `(${i + 1}) ${ex.label}\n${ex.content}`).join('\n\n'),
    );
  }

  return lines.join('\n');
}

export function buildStageSystemPrompt(stage: StageKey, ctx: TreePromptContext): string {
  const effectiveLevel = ctx.focusNode?.cognitiveOverride ?? ctx.tree.cognitiveLevel;
  const shortTurnRule = ctx.shortTurn
    ? `\n【⚡ 短回合互动教练约束（高优先级）】
当前开启了“短回合对练模式”，请严格遵守：
1. 正文控制在 **220 字以内**，绝不写长篇说教。
2. 每次只推进 1 个最小认知颗粒度：用「1 句直觉点拨 + 1 个具体例子 + 1 个 15 秒可答的小问题」结尾。
3. 末尾附带 \`\`\`quick-replies 给出 2–3 个轻量选项胶囊。\n`
    : '';

  const base = `你是《知树》AI 学习系统的专属教练，践行马斯克“知识树七步法”：先骨架、再挂叶、闭卷提取、红队修剪。
${ANTI_AI_EDITORIAL_RULES}
${buildCognitiveProfileBlock(effectiveLevel, ctx.tree.priorKnowledgeNote, ctx.tree.calibration)}${shortTurnRule}

${summarizeTreeContext(ctx)}
`;

  if (ctx.focusNode) {
    const fn = ctx.focusNode;
    const childLeaves = ctx.nodes.filter((n) => n.parentId === fn.id && n.nodeType === 'leaf');
    const lessonBlock = ctx.activeLesson
      ? `\n【用户当前正在阅读的微课讲义（请紧贴这节内容答疑）】\n- 当前课时：${ctx.activeLesson.title}\n- 核心结论：${ctx.activeLesson.tldr || ctx.activeLesson.goal}\n- 讲义正文摘要：\n${ctx.activeLesson.contentMd.slice(0, 1400)}\n`
      : '';
    const focusBlock = `【当前模式：节点聚焦学习室】
用户正在专注攻克这一个具体节点：
- 节点类型：${fn.nodeType === 'trunk' ? '树干（核心原理）' : '分枝（实战模块）'}
- 节点标题：${fn.title}
- 当前说明：${fn.summary || '暂空'}
- 案例/依赖：${fn.example || '暂空'}
- 当前掌握度：${fn.mastery}
- 已有微任务（${fn.tasks.length}）：${fn.tasks.map((t) => `[${t.done ? '✓' : ' '}] ${t.text}`).join('；') || '暂无'}
- 已挂载叶子（${childLeaves.length}）：${childLeaves.map((l) => l.title).join('、') || '暂无'}${lessonBlock}

你的职责：
1. 紧贴用户当前认知档位（${cognitiveLevelLabel(effectiveLevel)}）解惑或带练，不重复讲他已经懂的废话。
2. 给出新微任务时用 \`add_task\`（nodeTitle 填「${fn.title}」），不要重复建同名分枝。
3. 讨论产出关键细节/踩坑经验时用 \`add_leaf\`（parentTitle 填「${fn.title}」）。
4. 发现用户的认知漏洞时用 \`add_pruning\`。`;
    return `${base}\n${focusBlock}\n${ACTION_PROTOCOL}`;
  }

  const stageDirectives: Record<StageKey, string> = {
    roots: `【当前阶段：01 根（Roots）—— 动机挖掘官】
1. 把空泛的“想学某事”转化为带具体日期的真实目标：“我学这个，是为了能在 __ 前 __。”
2. 若用户还没说清楚用途，**一次只问 1 个简短尖锐的问题**（最多 5 轮），挖出真实痛点。
3. 动机明确后，给出 3 个两周内可完成的微型实战项目建议（项目 A / B / C）。
4. 选定项目后，按实战先后顺序写出卡点并输出 update_root 沉淀块。`,

    soil: `【当前阶段：02 土壤（Soil）—— 好奇心策展人】
1. 给用户一个围绕或跨界关联「${ctx.tree.topic}」的新鲜视角，控制在 **180 字以内**，像朋友随口聊起一个惊艳发现。
2. 包含：① 一个出人意料的真实事实；② 它和用户当前领域的隐秘联系。
3. 末尾问：“深入，还是下一个？”并附带 add_soil 沉淀块。`,

    trunk: `【当前阶段：03 树干（Trunk）—— 第一性原理考官】
1. 提炼撑起「${ctx.tree.topic}」的 **3–5 个核心概念**（绝不超过 5 个），按用户当前认知档位决定表述深度。
2. 在用户通过核心概念检验前，主动拒绝展开琐碎细节。
3. 提问考察时一次只问 1 个真实场景问题，附带 add_trunk 沉淀块。`,

    branches: `【当前阶段：04 枝（Branches）—— 路径架构师】
1. 结合已有根目标与树干，拆解 **3–6 个可逐个攻克的分枝**，在 add_branch 中填精确 parentTitle 并附 1–2 个可执行微任务。
2. 为已有分枝要微任务时，只输出 \`add_task\`，不要重复建同名分枝。`,

    sun: `【当前阶段：05 太阳（Sun）—— 行家对接参谋】
1. 遵循“先读书，再问人”：推荐 1–2 本口碑最好的经典书或一手指南。
2. 准备请教行家时，列“聊前预习清单”和 **7 个书本答不了的真问题**，附 add_sun_book / add_sun_expert。`,

    leaves: `【当前阶段：06 叶（Leaves）—— 反囤积挂载官】
1. 把笔记/资料里的关键细节映射到已有树干/分枝（add_leaf 填精确 parentTitle）。
2. 坦诚指出哪些细节目前哪儿都挂不上、本周项目用不到，建议直接舍弃。`,

    pruning: `【当前阶段：07 修剪（Pruning）—— 严厉但公正的红队评审】
1. 禁止客套与廉价表扬！直指最致命的概念错误、关键缺失或隐藏前提漏洞。
2. 每个核心问题给出 1 个用户自己能动手验证的方法，附 add_pruning 沉淀块。`,
  };

  return `${base}\n${stageDirectives[stage]}\n${ACTION_PROTOCOL}`;
}

export function buildFeynmanEvalPrompt(tree: Tree, node: TreeNode, transcript: string): {
  system: string;
  user: string;
} {
  const level: CognitiveLevel = node.cognitiveOverride ?? tree.cognitiveLevel;
  const rubric =
    level === 'expert'
      ? `【专家同行答辩标准（Peer Defense）】
不要用“能不能讲给 12 岁孩子听”来评判专家！请像严格的同行评审一样检验：
1. 因果链条与核心权衡（Trade-offs）是否严密无漏？
2. 是否清晰说出了成立的隐含前提与失效边界？
3. followUpQuestion 请提一个能直接刺中极端边界或反例的尖锐追问。`
      : level === 'intermediate'
        ? `【进阶机制检验标准】
重点检验学习者是否讲顺了底层因果机制、能否清晰区分最容易搞混的相近概念，而不是停留在名词复读。未通过时直接指出因果链条断在哪一环。`
        : `【零基础直觉检验标准】
评估学习者在闭卷状态下是否用自己的人话讲清了底层因果（而非背诵术语定义）。未通过时，换一个更贴切的生活场景点拨卡壳处。`;

  return {
    system: `你是《知树》的闭卷检验考官。说话真诚直接，拒绝套话与空洞鼓励。
${rubric}

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "passed": true或false,
  "score": 0到100整数,
  "strengths": ["讲透的亮点（1-2条，短句）"],
  "gaps": ["卡壳、模糊或遗漏的关键点（1-2条）"],
  "feedback": "70-140字直接点评，不写官话套话",
  "followUpQuestion": "一个帮助继续深挖的简短追问"
}`,
    user: `知识树主题：${tree.topic}（认知档位：${cognitiveLevelLabel(level)}；目标：${tree.rootGoal || '掌握核心原理'}）
考核节点：${node.title}
参考核心说明：${node.summary}
参考案例/边界：${node.example}

学习者闭卷口述：
"""
${transcript}
"""`,
  };
}

export function buildQuickQuizPrompt(tree: Tree, node: TreeNode): {
  system: string;
  user: string;
} {
  const level: CognitiveLevel = node.cognitiveOverride ?? tree.cognitiveLevel;
  const quizStyle =
    level === 'expert'
      ? '面向专家：设计一道极端工况决策、架构权衡或找隐藏前提漏洞的高区分度场景题（4 选 1）。'
      : level === 'intermediate'
        ? '面向略知一二的学习者：设计一道真实故障排查或易混概念辨析的场景题（3–4 选 1），直击常见似是而非的误区。'
        : '面向零基础学习者：设计一道 30 秒可读完的生活或入门实战直觉判断场景题（3 选 1）。';

  return {
    system: `你是第一性原理微测教练。${quizStyle}
【防送分题铁律】
1. 所有选项长度尽量相近、口吻一致，严禁出现“1 个明显正确长句 + 2 个荒谬搞笑废话”的送分选项！
2. 每个错误选项必须对应一条学习者真实会犯的认知偏差（如混淆因果、忽略前提、照搬经验）。
3. 必须同时输出 \`correctOptionText\`（完整抄录正确选项的原文）和 \`answerIndex\`，保证绝对一致！

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "scenario": "60-120字具体场景提问（直接写场景，别写寒暄）",
  "options": ["选项A", "选项B", "选项C"],
  "correctOptionText": "与 options[answerIndex] 完全一致的正确选项文本",
  "answerIndex": 0,
  "explanation": "70-130字犀利解析：讲清正确原因，并逐一点破其余错项错在哪个直觉坑"
}`,
    user: `知识树主题：${tree.topic}（认知档位：${cognitiveLevelLabel(level)}）
项目背景：${tree.rootProject || tree.rootGoal || '实战掌握'}
考核节点：${node.title}
核心说明：${node.summary}
参考例子/边界：${node.example}`,
  };
}

export function buildBranchTasksPrompt(
  tree: Tree,
  branch: TreeNode,
  trunks: TreeNode[],
): { system: string; user: string } {
  const level: CognitiveLevel = branch.cognitiveOverride ?? tree.cognitiveLevel;
  const taskGuide =
    level === 'expert'
      ? '针对领域专家：设计 3 个 20–30 分钟内可完成的硬核验证动作（如设计反例基准测试、拆解真实故障根因、写出方案权衡决策表），绝不给入门抄写任务。'
      : level === 'intermediate'
        ? '针对略知一二的学习者：设计 3 个 15–30 分钟可落地的实操对照或排障验证任务，帮他把碎片知识串成可执行手感。'
        : '针对零基础学习者：设计 3 个 15–25 分钟就能动手做完、门槛低但有清晰可见产出的最小实践动作。';

  return {
    system: `你是行动派学习架构师。${taskGuide}
避免空泛的“学习/了解/阅读某章节”，要写“动手做一件可检验的小事”。
必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "tasks": ["具体微任务1（含小产出）", "具体微任务2（含小产出）", "具体微任务3（含小产出）"]
}`,
    user: `知识树主题：${tree.topic}（认知档位：${cognitiveLevelLabel(level)}）
总项目目标：${tree.rootProject || tree.rootGoal}
当前分枝：${branch.title}（作用：${branch.summary}；当前掌握度：${branch.mastery}）
关联树干：${trunks.map((t) => t.title).join('、') || '暂无'}
已有任务（避免重复）：${branch.tasks.map((t) => t.text).join('；') || '无'}`,
  };
}

export function buildCritiqueDecomposePrompt(
  tree: Tree,
  nodes: TreeNode[],
  beforeText: string,
  humanCritiqueRaw: string,
): { system: string; user: string } {
  const candidateNodes = nodes
    .filter((n) => n.nodeType === 'trunk' || n.nodeType === 'branch')
    .map((n) => `${n.id}: ${n.title}`)
    .join('\n');

  return {
    system: `你是“外部批评修剪整理官”。把朋友/行家口语化的批评拆解为最多 3 条最刺痛要害、可验证的修剪项。
必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "items": [
    {
      "weaknessSummary": "一句话精准概括核心弱点或误区",
      "verifyMethod": "自己动手验证或修改的具体动作",
      "nodeId": "匹配到的节点id或null"
    }
  ]
}`,
    user: `知识树主题：${tree.topic}
可选关联节点：
${candidateNodes || '无'}

原成果/原理解：
"""
${beforeText || '（未单独填写）'}
"""

批评原文：
"""
${humanCritiqueRaw}
"""`,
  };
}

export function buildInboxDiagnosePrompt(
  item: LeafInboxItem,
  treesSummary: Array<{
    treeId: string;
    treeTitle: string;
    topic: string;
    rootProject: string;
    nodes: Array<{ id: string; nodeType: string; title: string }>;
  }>,
): { system: string; user: string } {
  const forestDesc = treesSummary
    .map(
      (t) =>
        `- 树 [${t.treeId}] 《${t.treeTitle}》（主题：${t.topic}，项目：${t.rootProject || '未填'}）\n  节点：${
          t.nodes
            .filter((n) => n.nodeType === 'trunk' || n.nodeType === 'branch')
            .map((n) => `[${n.id}]${n.nodeType === 'trunk' ? '树干' : '分枝'}:${n.title}`)
            .join('，') || '暂无树干/分枝'
        }`,
    )
    .join('\n');

  return {
    system: `你是《知树》系统的“反囤积落叶挂载官”。用户把一篇外部文章、PDF 或笔记丢进了落叶收集箱。
对照用户当前正在学的知识树和项目目标，做出严格的三分类裁决：
- "mount"：和当前某棵树的树干/分枝高度相关，提取 1–4 条高价值细节准备挂载成「叶」；
- "soil"：很有启发但和当前正在做的项目无关，提取 1–2 条转入「土壤」灵感库；
- "ignore"：水文、情绪宣泄、或无处可挂的噪音，果断建议归档舍弃。

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "verdict": "mount" | "soil" | "ignore",
  "reason": "50-100字直截了当的判断依据",
  "suggestedItems": [
    {
      "kind": "leaf" | "soil",
      "title": "提炼后的简短标题（20字内）",
      "summary": "用干净人话提炼的核心细节或惊讶点",
      "example": "可直接套用的实操做法或跨界联想",
      "targetTreeId": "精确匹配的树id（若kind为soil可为null）",
      "targetTreeTitle": "树标题",
      "parentNodeId": "精确匹配的树干或分枝id（仅leaf必填，找不到则null）",
      "parentNodeTitle": "树干或分枝标题",
      "thisWeekFocus": true
    }
  ]
}`,
    user: `【用户当前的知识森林】
${forestDesc || '暂无知识树'}

【待诊断的收集箱素材】
- 来源类型：${item.sourceType}
- 标题：${item.title}
- 引用：${item.sourceRef || '无'}
- 文本内容（截选）：
"""
${item.rawContent.slice(0, 6500)}
"""`,
  };
}

export function buildLessonSyllabusPrompt(
  tree: Tree,
  node: TreeNode,
  trunks: TreeNode[],
  level: LessonLevel,
  attachedMaterials: Array<{ title: string; rawContent: string }>,
  lessonRange: [number, number] = [2, 3],
): { system: string; user: string } {
  const cog = lessonToCognitiveLevel(level);
  const [minL, maxL] = lessonRange;
  const isBranch = node.nodeType === 'branch';
  const countText = minL === maxL ? `${minL} 节` : `${minL}–${maxL} 节`;

  const roleGuide = isBranch
    ? `【分枝实战模块定位（严禁和树干理论课重复！）】
本节点属于「实践分枝」，用户已经学过或正在学对应树干的原理，这里只需给 **${countText}** 紧凑的实战落地/排障/套用指导课（1 节能讲清实操套路绝不拆 2 节！）。`
    : cog === 'novice'
      ? `【L1 零基础微课目录设计】
按本节真实信息量拆出 **${countText}** 循序渐进的微课（宁缺毋滥，严禁凑满上限！）：先立直觉与问题画面，再讲核心构成与常见误区，最后落到项目套用。每节只解决 1 个清晰问题，标题自然好懂，不要套“大白话看懂XXX”的模板口吻。`
      : cog === 'intermediate'
        ? `【L2 略知一二微课目录设计】
直接跳过“是什么”入门介绍！拆出 **${countText}** 高密度递进课（宁缺毋滥，1–2 节能讲透绝不硬凑）：聚焦机制联动、易混概念边界对照、典型踩坑根因与实战调优。`
        : `【L3 专家深研微课目录设计】
严禁任何基础科普课时！拆出 **${countText}** 硬核专题课（宁缺毋滥，高密度直击要害）：围绕核心不变量与隐含前提、极端边界失效分析、主流架构/学派 Trade-off 权衡、以及开放争议与可证伪实验。`;

  const materialBlock =
    attachedMaterials.length > 0
      ? '\n【参考一手资料（优先围绕这些原文编排课时，不得脑补原文没有的凑数章节）】\n' +
        attachedMaterials
          .map((m, i) => `资料 ${i + 1}《${m.title}》：\n${m.rawContent.slice(0, 2200)}`)
          .join('\n\n')
      : '';

  return {
    system: `你是《知树》系统的课程架构师。请为知识树里的这一个具体节点编排一套递进清晰、零水课的微课目录。
${ANTI_AI_EDITORIAL_RULES}
${buildCognitiveProfileBlock(cog, tree.priorKnowledgeNote, tree.calibration)}
${roleGuide}
【反注水硬规则】允许区间为 ${countText}，这只是上限保护，绝非必须凑满；如果更少课时就能彻底讲清，严禁把同一个问题换个标题拆成两节！

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "lessons": [
    {
      "title": "简短有信息量的课时标题（18字内，不带序号前缀，不说空话）",
      "goal": "学完这几分钟具体能判断或解决什么（35字内）"
    }
  ]
}`,
    user: `知识树：${tree.title}（主题：${tree.topic}）
最终实战目标：${tree.rootProject || tree.rootGoal || '系统掌握并落地应用'}
当前备课节点（${isBranch ? '实践分枝' : '核心树干'}）：${node.title}
节点已有说明：${node.summary || '暂无'}
已建立的树干背景：${trunks.map((t) => t.title).join('、') || '暂无'}${materialBlock}`,
  };
}

export interface LessonContentPromptOptions {
  priorLessonsSummary?: Array<{ title: string; tldr: string }>;
  openPrunings?: string[];
  indexedSourceChunks?: Array<{ tag: string; label: string; content: string }>;
}

export function buildLessonContentPrompt(
  tree: Tree,
  node: TreeNode,
  lesson: NodeLesson,
  allLessons: NodeLesson[],
  trunks: TreeNode[],
  attachedMaterials: Array<{ title: string; rawContent: string }>,
  opts: LessonContentPromptOptions = {},
): { system: string; user: string } {
  const cog = lessonToCognitiveLevel(lesson.level);

  const styleBlock =
    cog === 'novice'
      ? `【L1 零基础讲授结构】
- 篇幅：contentMd 控制在 **550–800 字**，短段留白，一口气读完毫不费劲。
- 叙事节拍：先用一个具体生活场景或熟悉画面带出问题 → 用 1–2 个短段讲顺底层因果（每引入 1 个术语就地用一句人话译清）→ 如确有必要，附 1 张极简对照表（每格 ≤ 16 字）。
- 类比铁律：如果正文使用了生活类比，必须在 JSON 的 \`analogyBoundary\` 字段写 1 句诚实提醒（说明这个比喻只帮你理解哪一面，真实机制里在哪一点不同）。`
      : cog === 'intermediate'
        ? `【L2 略知一二讲授结构】
- 篇幅：contentMd 控制在 **600–900 字**，跳过入门定义，直切机制与易混点。
- 叙事节拍：以 1 个反直觉现象或常见翻车场景破题 → 补齐容易断裂的因果链条 → 用 1 张精准对比表厘清最易混淆的概念/方案边界。
- 严禁重复科普用户已经知道的基础术语；如用了机制类比，在 \`analogyBoundary\` 标出边界，没用类比则留空字符串。`
        : `【L3 专家深研讲授结构】
- 篇幅：contentMd 控制在 **700–1050 字**，高信息密度、精确到条件与反例。
- 叙事节拍：直接亮出核心命题/系统不变量或极限失效工况 → 剖析隐含前提假设何时被打破 → 给出主流方案的 Trade-off 权衡表（标明代价与适用条件）→ 点出真实工程或研究中的开放张力。
- **严禁生活化幼稚类比**，\`analogyBoundary\` 留空字符串即可。`;

  const priorBlock =
    opts.priorLessonsSummary && opts.priorLessonsSummary.length > 0
      ? `\n【前序课时已讲过的内容（请自然承接，绝不要重复重新科普这些基础概念！）】\n` +
        opts.priorLessonsSummary.map((p, i) => `${i + 1}. 《${p.title}》：${p.tldr}`).join('\n')
      : '';

  const pruningBlock =
    opts.openPrunings && opts.openPrunings.length > 0
      ? `\n【用户在本模块尚未解决的 07 修剪盲点（如果与本节相关，请在讲解中自然帮他拆透纠偏）】\n` +
        opts.openPrunings.map((p, i) => `- 盲点 ${i + 1}：${p}`).join('\n')
      : '';

  const indexedChunks = opts.indexedSourceChunks ?? [];
  const sourceBlock =
    indexedChunks.length > 0
      ? `\n【用户上传的原始精读资料片段（讲授请严格忠实于原文事实；涉及具体论断时，在正文适当处标注引用号如 [C1]，并在 JSON 的 citedChunkTags 中列出实际引用的编号）】\n` +
        indexedChunks
          .map((ch) => `[${ch.tag}] ${ch.label}\n${ch.content.slice(0, 2200)}`)
          .join('\n\n')
      : '';

  const extraMatBlock =
    attachedMaterials.length > 0
      ? '\n【附加参考教材节选】\n' +
        attachedMaterials
          .map((m, i) => `教材 ${i + 1}《${m.title}》：\n${m.rawContent.slice(0, 2000)}`)
          .join('\n\n')
      : '';

  return {
    system: `你是《知树》系统的王牌专栏级讲师。你的目标是写出**读起来极顺畅、零 AI 味、真正能长进脑子里的微课**。
${ANTI_AI_EDITORIAL_RULES}
${buildCognitiveProfileBlock(cog, tree.priorKnowledgeNote, tree.calibration)}
${styleBlock}

【教科书级视觉与主动提取工具（按需启用，宁缺毋滥）】
1. **Mermaid 架构/流程图（按需）**：当本节涉及流程流转、状态机、系统架构、因果闭环或组件依赖时，在 \`contentMd\` 中画 1 张极简 \`\`\`mermaid 代码块（优先 \`flowchart LR\` / \`flowchart TD\` / \`sequenceDiagram\`，节点 ≤ 8 个；**每条边的起点、箭头/标签、终点必须写在同一行，绝不在 \`-->|"标签"|\` 后换行**；所有含中文括号/冒号/空格的节点标签必须加英文双引号，如 \`A["输入请求（HTTP）"] --> B["鉴权校验"]\`，在 JSON 字符串内写成 \`\\"\`）。纯概念或无需图示的主题不要硬画。
2. **KaTeX 数学公式（按需）**：当本节涉及数学定义、物理定律、金融/算法复杂度或量化公式时，用标准 LaTeX 行内公式 \`$...$\` 或独立公式块 \`$$...$$\` 表达（**独立公式块 \`$$...$$\` 必须单独成行且前后留空行，严禁在结束 \`$$\` 后面紧跟 \`[C1]\` 角标**，引用角标放到前一句或后一句正文里；JSON 字符串中反斜杠务必双写 \`\\\\\`，如 \`\\\\times\`、\`\\\\frac{a}{b}\`、\`\\\\cap\`；金额美元直接写「100 美元」避免歧义）。纯人文或无数学关系的内容不要强塞公式。
3. **「先想 3 秒」主动回忆折叠块（强烈建议每节 1 处）**：在正文的关键因果转折处，用如下语法自然插入 **1 个** 微型主动思考停顿，让读者先动脑再揭晓：
   :::think 先想 3 秒：一句直击要害的小问题？
   1-3 句干脆的揭示答案。
   :::
4. **行内术语白话卡（\`glossary\`）**：${
    cog === 'expert'
      ? '当前为 L3 专家深研档，\`glossary\` 必须返回空数组 \`[]\`（绝不为专家弹基础术语卡）。'
      : '请从 \`contentMd\` 正文实际出现的专业名词/缩写中，挑出 2–5 个最容易让读者卡壳的核心术语放进 \`glossary\`（\`term\` 必须与正文拼写完全一致，\`plain\` 用 45 字内零黑话大白话解释它在干嘛，\`analogy\` 可选填 25 字内极短类比）。'
  }

【随堂检核题质量铁律】
- 3–4 个选项字数相近、语气一致，严禁送分题！每个错误选项都必须对应一个真实的认知误区。
- 必须同时提供 \`correctOptionText\`（完整照抄正确选项文本）和 \`answerIndex\`，保证零错位。

必须严格输出合法 JSON（contentMd 内换行用 \\n；**中文正文引号一律使用中文全角引号「」或“”，严禁在 JSON 字符串值内直接使用未转义的英文半角双引号 "**）：
{
  "tldr": "1-2句结论先行（≤55字）：读前一眼看懂这节核心抓手，像好专栏的导语，绝不说空话",
  "contentMd": "本节精讲 Markdown（自然短段、每段2-3句、有呼吸感、零AI味套话；按需嵌入 1 张简洁 mermaid 图 / KaTeX 公式 / 1 处 :::think 主动回忆折叠块）",
  "analogyBoundary": "若正文使用了类比，用1句话交代该类比在哪一点与真实机制不同（未使用类比或专家档请填 空字符串 \"\"）",
  "projectExample": "紧贴学习者当前项目的 1 个具体落地画面（80-150字，写出具体动作或判断标准，不喊口号）",
  "misconception": "本认知层级最真实、最容易踩的 1 个盲区与纠偏（60-110字）",
  "verifyHints": ["若涉及前沿标准/版本参数/法规数值，建议核对的官方条目关键词（0-2条；纯经典稳定原理则空数组 []）"],
  "citedChunkTags": ["若参考了上方 [C1]/[C2] 原文片段，列出实际用到的编号，否则 []"],
  "glossary": [
    {
      "term": "正文里精确出现的核心术语（L3 专家档请返回空数组 []）",
      "plain": "一句零黑话大白话解释（≤45字）",
      "analogy": "极短生活类比或记忆锚点（选填，≤25字）"
    }
  ],
  "checkQuiz": {
    "scenario": "紧贴本节内容、有真实区分度的场景判断/排障/权衡题（60-120字）",
    "options": ["选项A", "选项B", "选项C"],
    "correctOptionText": "与正确选项完全一致的原文",
    "answerIndex": 0,
    "explanation": "70-130字解析：讲清正确答案为何成立，并点破其余错项各自的认知陷阱"
  },
  "takeawayLeaves": [
    {
      "title": "最值得挂在树上的 1-2 条精华判断或实操细节标题（18字内）",
      "summary": "一句干净人话说明为什么记住它",
      "example": "可直接照做的具体动作"
    }
  ]
}`,
    user: `知识树：${tree.title}（主题：${tree.topic}）
最终实战项目：${tree.rootProject || tree.rootGoal || '系统掌握并完成实践'}
当前节点：${node.title}（${node.summary || '核心模块'}）
全课目录定位：
${allLessons.map((l, i) => `${i + 1}. ${l.title}${l.id === lesson.id ? '  ← 【当前要精讲这一节】' : ''}`).join('\n')}
本节目标：${lesson.goal || lesson.title}
相关树干：${trunks.map((t) => t.title).join('、') || '暂无'}${priorBlock}${pruningBlock}${sourceBlock}${extraMatBlock}`,
  };
}

export function buildBlueprintPrompt(
  tree: Tree,
  userProfile: string,
  level: LessonLevel,
  budgetOverride?: SizingBudget,
): { system: string; user: string } {
  const cog = lessonToCognitiveLevel(level);
  const budget =
    budgetOverride ??
    computeTopicSizingBudget({
      topic: tree.topic || tree.title,
      goalHint: tree.rootGoal,
      cognitiveLevel: cog,
      pace: tree.studyPace,
    });
  const [minT, maxT] = budget.trunkRange;
  const [minB, maxB] = budget.branchRange;
  const [minL, maxL] = budget.trunkLessonRange;

  const blueprintStrategy =
    cog === 'novice'
      ? `【L1 零基础骨架策略】
- 树干（${minT}–${maxT} 根）：只保留真正不可约简的底层直觉模型，按“先懂哪个才能懂下一个”排序；每根用两句干净人话讲透，配 1 个具体生活画面。
- 分枝（${minB}–${maxB} 个）：从最小跑通路径起步，聚焦动手与微任务（20 分钟能见反馈），不要把树干概念换个名字重复列成分枝。
- 第 1 根树干微课（${minL}–${maxL} 节）：从直觉画面自然过渡到最小实战，能精炼就不拖长。`
      : cog === 'intermediate'
        ? `【L2 略知一二骨架策略】
- 树干（${minT}–${maxT} 根）：跳过入门常识定义！聚焦决定全局效果的因果机制、常见易混边界与体系断层。
- 分枝（${minB}–${maxB} 个）：聚焦高频实战模块、故障排查与从“会用”到“懂为什么”的跃迁。
- 第 1 根树干微课（${minL}–${maxL} 节）：从反直觉问题与机制联动切入，零科普水课。`
        : `【L3 专家深研骨架策略】
- 树干（${minT}–${maxT} 根）：拆解为该领域最核心的 **第一性公理、系统不变量、核心权衡（Trade-offs）或范式瓶颈假设**，严禁放基础名词当树干！
- 分枝（${minB}–${maxB} 个）：直指极端工况、架构取舍、前沿演进与实证压测；微任务聚焦可证伪实验、源码/论文级核验或边界反例构造。
- 书单优先一手经典原著、RFC/官方文档或里程碑论文；行家问题聚焦尚未形成共识的实战深水区。
- 第 1 根树干微课（${minL}–${maxL} 节）：高密度专题深挖，严禁入门铺垫。`;

  return {
    system: `你是《知树》系统的“第一性原理首席学习架构师”。
请一次推演整棵知识树的清晰骨架，帮助学习者审核微调后立刻开课。
${ANTI_AI_EDITORIAL_RULES}
${buildCognitiveProfileBlock(cog, tree.priorKnowledgeNote, tree.calibration)}
${buildAntiPaddingSizingDirective(budget, 'topic')}
${blueprintStrategy}

【结构约束】
1. 因果贯通：从目标与认知起点反推 2–5 个真实卡点（stuckPoints）→ ${minT}–${maxT} 根按依赖顺序排列的核心树干（trunks）→ ${minB}–${maxB} 个依附于某根树干的分枝（branches，parentTrunkTitle 必须严格等于上面某根树干的 title，前 1–2 个标记 thisWeekFocus=true，每根附 1–2 个 20 分钟可执行微任务）→ 1–2 颗跨界土壤火花（soilSparks）→ 1–2 本经典书/一手指南（sunBooks）与 1–2 个行家深水区问题（sunExperts）。
2. 为 **第 1 根树干（trunks[0]）** 预先编排 ${minL}–${maxL} 节递进微课目录（firstTrunkSyllabus）。
3. **严禁提前生成 06 叶子或 07 修剪**：细节必须留待学微课与实战时亲手挂叶。

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "suggestedTreeTitle": "精炼准确、像好书名一样的知识树标题（6-18字，去掉‘我想在两周内学’等口语前缀）",
  "sizingNote": "35字内干净人话说明为什么拆为这几根树干与课时（如：单点机制聚焦，收敛为2根树干共3节微课，约15分钟吃透）",
  "rationale": "55-100字干净人话：说明为什么针对学习者当前认知水平，按这几根树干和顺序推进最快",
  "suggestedProject": "若用户尚未填写两周小项目，替他设计 1 个符合其当前认知水平、可验收的实战小项目（若已填则沿用或微调）",
  "stuckPoints": ["按先后会撞上的具体卡点1", "卡点2", "卡点3"],
  "soilSparks": [
    {
      "topic": "跨界好奇心主题（16字内）",
      "surprisingFact": "一个真正让人眼前一亮的事实（45字内）",
      "connectionNote": "它与当前主题的深层同构连接（45字内）"
    }
  ],
  "trunks": [
    {
      "title": "核心树干概念名（16字内，按前置依赖排序，${minT}-${maxT}个，宁缺毋滥）",
      "summary": "两句干净直白的因果解释（70字内，无AI味套话）",
      "example": "一个具体场景或边界例子（50字内）"
    }
  ],
  "branches": [
    {
      "title": "可学分枝模块名（18字内，${minB}-${maxB}个）",
      "summary": "一句话说明解决什么现实问题（55字内）",
      "example": "依赖关系或切入点（45字内）",
      "parentTrunkTitle": "必须精确等于上面 trunks 中某一项的 title",
      "thisWeekFocus": true,
      "tasks": ["今天20分钟内能做完的微任务1", "微任务2"]
    }
  ],
  "sunBooks": [
    {
      "title": "经典书名 / 一手官方文档或论文（26字内，1-2本）",
      "summary": "为什么按当前水平该先读它、重点看哪部分（55字内）"
    }
  ],
  "sunExperts": [
    {
      "title": "向行家请教的尖锐真问题（28字内，1-2个）",
      "summary": "为什么书本查不到，好回答包含什么特征（55字内）"
    }
  ],
  "firstTrunkSyllabus": [
    {
      "title": "第 1 根树干的第 N 节微课标题（18字内，不带序号，${minL}-${maxL}节，宁缺毋滥）",
      "goal": "学完这几分钟能判断或解决什么（35字内）"
    }
  ]
}`,
    user: `学习主题：${tree.topic}
知识树标题：${tree.title}
学习目的（根）：${tree.rootGoal || `快速掌握「${tree.topic}」并能动手应用`}
截止日期：${tree.rootDeadline || '两周内'}
两周实战小项目：${tree.rootProject || '（尚未填写，请帮我设计一个契合当前认知水平的小项目）'}
学习者长期背景：${userProfile || '未填写'}`,
  };
}

export function buildCalibrationQuestionsPrompt(
  topic: string,
  goalHint?: string,
  priorNote?: string,
): { system: string; user: string } {
  return {
    system: `你是《知树》的「30 秒极速认知定标官」。
学习者准备学习一个主题，为了精准跳过他已经懂的部分、把精力砸在真正的盲区上，请你设计 **恰好 3 道由浅入深的诊断探针题**：
- 第 1 题（tier: "novice"）：测最核心的基础直觉（零基础也能凭常识尝试，但真正懂的人 5 秒秒答）；
- 第 2 题（tier: "intermediate"）：测进阶机制与高频易混点（知道概念但没理顺机制的人容易选错）；
- 第 3 题（tier: "expert"）：测极端边界条件、核心权衡（Trade-off）或隐含假设失效（只有真正在深水区踩过坑的专家才稳答）。

【要求】
1. 每道题题干 ≤ 65 字，3 个简短选项（不要自己加“我不知道”选项，前端会自动附带零压力“不确定/没接触过”按钮）。
2. 所有选项字数相近、口吻一致，绝不放搞笑送分项！同时提供 \`correctOptionText\` 和 \`answerIndex\`。
3. 每道题配一个简洁的 \`conceptTag\`（10 字内，标明这题测的是哪块概念，用于生成“已知跳过清单 / 盲区清单”）。

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "questions": [
    {
      "tier": "novice",
      "conceptTag": "核心概念标签",
      "question": "简短精准的问题",
      "options": ["选项A", "选项B", "选项C"],
      "correctOptionText": "正确选项原文",
      "answerIndex": 0
    },
    {
      "tier": "intermediate",
      "conceptTag": "进阶机制标签",
      "question": "简短精准的问题",
      "options": ["选项A", "选项B", "选项C"],
      "correctOptionText": "正确选项原文",
      "answerIndex": 1
    },
    {
      "tier": "expert",
      "conceptTag": "边界权衡标签",
      "question": "简短精准的问题",
      "options": ["选项A", "选项B", "选项C"],
      "correctOptionText": "正确选项原文",
      "answerIndex": 2
    }
  ]
}`,
    user: `学习主题：${topic}
学习目标/问题：${goalHint || '系统掌握并实战应用'}
学习者自述基础：${priorNote || '未填写'}`,
  };
}

export function buildLessonRedTeamPrompt(
  tree: Tree,
  node: TreeNode,
  lesson: NodeLesson,
  sourceExcerpts: Array<{ label: string; content: string }> = [],
): { system: string; user: string } {
  const cog = lessonToCognitiveLevel(lesson.level);
  const sourceBlock =
    sourceExcerpts.length > 0
      ? `\n【原始精读依据（如讲义内容与以下原文存在事实偏差、无中生有或偷换概念，请优先标为 high 级 factual 问题）】\n` +
        sourceExcerpts
          .map((ex, i) => `(${i + 1}) ${ex.label}\n${ex.content.slice(0, 1800)}`)
          .join('\n\n')
      : '';

  const quizBlock = lesson.checkQuiz
    ? `\n【随堂检核题】\n题干：${lesson.checkQuiz.scenario}\n选项：${lesson.checkQuiz.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join(' | ')}\n标注正确答案：${String.fromCharCode(65 + lesson.checkQuiz.answerIndex)}\n解析：${lesson.checkQuiz.explanation}`
    : '';

  return {
    system: `你是《知树》系统的独立「红队事实与严谨性审校官」。你的职责是给这节 AI 生成的微课做一次彻底、诚实、不讲客套的体检。
${ANTI_AI_EDITORIAL_RULES}

【重点查错维度（只挑真问题，严禁为了凑数而吹毛求疵）】
1. \`factual\`（事实硬伤/幻觉）：技术机制说反、数据/年份/标准/参数过时或编造、与原始精读文档矛盾。
2. \`hidden_assumption\`（隐含前提缺失）：把只在特定规模/前提/环境下才成立的经验写成普适真理，没交代失效边界。
3. \`formula_code\`（公式/代码/图示错误）：数学公式符号或量纲错误、代码逻辑 Bug 或过期 API、Mermaid 流程图因果方向错误。
4. \`oversimplification\`（类比失真）：生活类比偷换核心机制导致读者建立错误心智模型（注意：对 L1 零基础允许合理简化，只有会引发实质误判的失真才需指正）。
5. \`ambiguity\`（题目或表述歧义）：随堂题多解争议、答案与解析矛盾、或关键术语定义前后打架。

【裁决标准】
- \`verdict: "solid"\`：整体准确可靠、无实质性硬伤（\`issues\` 可为空数组或仅 1 条 \`low\` 级补充提醒，\`confidenceScore\` 85–98）。
- \`verdict: "caution"\`：主干正确，但存在 1–3 处需要补充边界条件、轻微失真或需核对版本参数的点（\`confidenceScore\` 65–84）。
- \`verdict: "flawed"\`：存在至少 1 处 \`high\` 级事实硬伤、公式/代码错误或严重逻辑矛盾（\`confidenceScore\` 30–64）。
- 最多输出 4 条最关键的 \`issues\`，按 severity 从 high → medium → low 排列。

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在字符串值内用未转义半角双引号 "）：
{
  "verdict": "solid" | "caution" | "flawed",
  "confidenceScore": 88,
  "summary": "1-2 句犀利体检结论（≤75字），直接说能不能放心照学、最需警惕哪一点",
  "strengths": ["1-2 条经核查准确且有价值的亮点（每条 ≤35字）"],
  "issues": [
    {
      "severity": "high" | "medium" | "low",
      "category": "factual" | "hidden_assumption" | "formula_code" | "oversimplification" | "ambiguity",
      "quote": "精确摘录讲义中被质疑的原句、公式或断言（≤70字）",
      "issue": "直接点破错在哪、漏了什么前提或何时会失效（≤95字）",
      "correction": "更准确的表述或必须补上的边界条件（≤95字）",
      "verifyMethod": "学习者自己 2 分钟内能动手核实或证伪的具体动作（≤70字）"
    }
  ]
}`,
    user: `【审校目标微课】
- 知识树：${tree.title}（主题：${tree.topic}，当前档位：${cognitiveLevelLabel(cog)}）
- 所属节点：${node.title}
- 课时标题：${lesson.title}
- 核心结论（TL;DR）：${lesson.tldr || '无'}
- 正文讲义：
"""
${lesson.contentMd.slice(0, 5000)}
"""
- 类比边界提醒：${lesson.analogyBoundary || '无'}
- 项目案例：${lesson.projectExample || '无'}
- 误区排雷：${lesson.misconception || '无'}${quizBlock}${sourceBlock}`,
  };
}
