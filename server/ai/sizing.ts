import {
  lessonToCognitiveLevel,
  normalizeCognitiveLevel,
  normalizeStudyPace,
  type CognitiveLevel,
  type ContentScale,
  type LessonLevel,
  type SizingBudget,
  type StudyPace,
  type Tree,
  type TreeNode,
} from '../../shared/types.js';

export function studyPaceLabel(pace: StudyPace): string {
  if (pace === 'compact') return '精炼速通';
  if (pace === 'deep') return '全面深拆';
  return '智能适中';
}

export function inferSourceScale(opts: {
  totalChars: number;
  sourceCount: number;
  chapterCount: number;
}): ContentScale {
  const { totalChars, sourceCount, chapterCount } = opts;
  if (totalChars < 4500 && sourceCount <= 1 && chapterCount <= 4) {
    return 'micro';
  }
  if (
    totalChars >= 100000 ||
    (totalChars >= 75000 && chapterCount >= 18) ||
    (sourceCount >= 4 && totalChars >= 60000)
  ) {
    return 'xlarge';
  }
  if (totalChars >= 28000 || sourceCount >= 3 || (totalChars >= 15000 && chapterCount >= 12)) {
    return 'large';
  }
  return 'standard';
}

export function inferTopicScale(topic: string, goalHint = ''): ContentScale {
  const combined = `${topic} ${goalHint}`.trim();
  const lower = combined.toLowerCase();

  // Broad multi-domain discipline / system mastery
  if (
    /体系|完整架构|全面掌握|从零到精通|系统掌握|全栈|工程体系|分布式系统|操作系统|编译原理|机器学习|深度学习|数据库内核|安全工程|计算机网络|源码深研|财务体系/.test(
      combined,
    )
  ) {
    return 'large';
  }

  // Narrow single-skill / single-mechanism / quick tactical focus
  if (
    /cors|jwt|oauth|csrf|xss|sql注入|正则|regex|控温|研磨|手冲|索引优化|排查|区别|对比|原理是什么|怎么用|半小时|30分钟|1小时|1天|一天内|速通|快速搞懂|一句话/.test(
      lower,
    ) ||
    (topic.trim().length <= 8 && /怎么|如何|技巧|误区|避坑/.test(combined))
  ) {
    return 'micro';
  }

  return 'standard';
}

function tightenForExpert(
  range: [number, number],
  cog: CognitiveLevel,
  pace: StudyPace,
): [number, number] {
  if (cog !== 'expert' || pace === 'deep') return range;
  const maxVal = Math.max(range[0], range[1] - 1);
  return [range[0], maxVal];
}

export function computeSourceSizingBudget(opts: {
  totalChars: number;
  sourceCount: number;
  chapterCount: number;
  cognitiveLevel?: CognitiveLevel;
  pace?: StudyPace;
}): SizingBudget {
  const pace = normalizeStudyPace(opts.pace);
  const cog = normalizeCognitiveLevel(opts.cognitiveLevel);
  const scale = inferSourceScale(opts);

  let trunkRange: [number, number];
  let branchRange: [number, number];
  let trunkLessonRange: [number, number];
  let branchLessonRange: [number, number];

  if (scale === 'micro') {
    if (pace === 'compact') {
      trunkRange = [1, 2];
      branchRange = [0, 1];
      trunkLessonRange = [1, 1];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [2, 3];
      branchRange = [1, 2];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    } else {
      trunkRange = [1, 3];
      branchRange = [0, 2];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    }
  } else if (scale === 'xlarge') {
    if (pace === 'compact') {
      trunkRange = [3, 5];
      branchRange = [2, 3];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [6, 9];
      branchRange = [3, 6];
      trunkLessonRange = [2, 4];
      branchLessonRange = [2, 3];
    } else {
      trunkRange = [4, 7];
      branchRange = [2, 4];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    }
  } else if (scale === 'large') {
    if (pace === 'compact') {
      trunkRange = [2, 4];
      branchRange = [1, 2];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [4, 7];
      branchRange = [3, 5];
      trunkLessonRange = [2, 4];
      branchLessonRange = [2, 3];
    } else {
      trunkRange = [3, 6];
      branchRange = [2, 4];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    }
  } else {
    // standard: 4.5k - 28k chars (deep report, paper, long guide, 2 docs)
    if (pace === 'compact') {
      trunkRange = [2, 3];
      branchRange = [1, 2];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [3, 5];
      branchRange = [2, 4];
      trunkLessonRange = [2, 4];
      branchLessonRange = [2, 3];
    } else {
      trunkRange = [2, 4];
      branchRange = [1, 3];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    }
  }

  trunkLessonRange = tightenForExpert(trunkLessonRange, cog, pace);

  const approxK = Math.max(0.5, Math.round(opts.totalChars / 100) / 10);
  const scaleLabel =
    scale === 'micro'
      ? '短文微读'
      : scale === 'xlarge'
        ? '超长专著/多卷本'
        : scale === 'large'
          ? '长书/大部头'
          : '深度长文/报告';

  return {
    pace,
    scale,
    trunkRange,
    branchRange,
    trunkLessonRange,
    branchLessonRange,
    rationaleHint: `资料约 ${approxK} 千字（${scaleLabel}）·「${studyPaceLabel(pace)}」节奏：建议 ${trunkRange[0]}–${trunkRange[1]} 根核心树干、${branchRange[0]}–${branchRange[1]} 个实践分枝、每树干 ${trunkLessonRange[0]}–${trunkLessonRange[1]} 节伴读微课`,
  };
}

export function computeTopicSizingBudget(opts: {
  topic: string;
  goalHint?: string;
  cognitiveLevel?: CognitiveLevel;
  pace?: StudyPace;
}): SizingBudget {
  const pace = normalizeStudyPace(opts.pace);
  const cog = normalizeCognitiveLevel(opts.cognitiveLevel);
  const scale = inferTopicScale(opts.topic, opts.goalHint ?? '');

  let trunkRange: [number, number];
  let branchRange: [number, number];
  let trunkLessonRange: [number, number];
  let branchLessonRange: [number, number];

  if (scale === 'micro') {
    if (pace === 'compact') {
      trunkRange = [1, 2];
      branchRange = [0, 1];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [2, 4];
      branchRange = [2, 3];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    } else {
      trunkRange = [2, 3];
      branchRange = [1, 2];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    }
  } else if (scale === 'xlarge') {
    if (pace === 'compact') {
      trunkRange = [3, 5];
      branchRange = [2, 3];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [6, 9];
      branchRange = [3, 6];
      trunkLessonRange = [2, 4];
      branchLessonRange = [2, 3];
    } else {
      trunkRange = [4, 7];
      branchRange = [2, 4];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    }
  } else if (scale === 'large') {
    if (pace === 'compact') {
      trunkRange = [3, 4];
      branchRange = [2, 3];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [4, 7];
      branchRange = [3, 5];
      trunkLessonRange = [3, 4];
      branchLessonRange = [2, 3];
    } else {
      trunkRange = [3, 6];
      branchRange = [2, 4];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    }
  } else {
    // standard topic
    if (pace === 'compact') {
      trunkRange = [2, 3];
      branchRange = [1, 2];
      trunkLessonRange = [1, 2];
      branchLessonRange = [1, 1];
    } else if (pace === 'deep') {
      trunkRange = [4, 5];
      branchRange = [3, 5];
      trunkLessonRange = [2, 4];
      branchLessonRange = [2, 3];
    } else {
      trunkRange = [3, 4];
      branchRange = [2, 4];
      trunkLessonRange = [2, 3];
      branchLessonRange = [1, 2];
    }
  }

  trunkLessonRange = tightenForExpert(trunkLessonRange, cog, pace);

  const scaleLabel =
    scale === 'micro' ? '单点聚焦主题' : scale === 'large' ? '大型体系领域' : '标准实战专题';

  return {
    pace,
    scale,
    trunkRange,
    branchRange,
    trunkLessonRange,
    branchLessonRange,
    rationaleHint: `主题粒度识别为「${scaleLabel}」·「${studyPaceLabel(pace)}」节奏：建议 ${trunkRange[0]}–${trunkRange[1]} 根核心树干、${branchRange[0]}–${branchRange[1]} 个实践分枝、每树干 ${trunkLessonRange[0]}–${trunkLessonRange[1]} 节微课`,
  };
}

export function computeNodeSyllabusBudget(opts: {
  tree: Tree;
  node: TreeNode;
  level: LessonLevel;
  sourceMetrics?: { totalChars: number; sourceCount: number; chapterCount: number } | null;
}): {
  lessonRange: [number, number];
  isBranch: boolean;
  budget: SizingBudget;
} {
  const cog = lessonToCognitiveLevel(opts.level);
  const pace = normalizeStudyPace(opts.tree.studyPace);
  const budget =
    opts.tree.treeKind === 'source' && opts.sourceMetrics && opts.sourceMetrics.totalChars > 0
      ? computeSourceSizingBudget({
          ...opts.sourceMetrics,
          cognitiveLevel: cog,
          pace,
        })
      : computeTopicSizingBudget({
          topic: opts.tree.topic || opts.tree.title,
          goalHint: opts.tree.rootGoal,
          cognitiveLevel: cog,
          pace,
        });

  const isBranch = opts.node.nodeType === 'branch';
  return {
    lessonRange: isBranch ? budget.branchLessonRange : budget.trunkLessonRange,
    isBranch,
    budget,
  };
}

export function buildAntiPaddingSizingDirective(
  budget: SizingBudget,
  kind: 'topic' | 'source',
): string {
  const [minT, maxT] = budget.trunkRange;
  const [minB, maxB] = budget.branchRange;
  const [minL, maxL] = budget.trunkLessonRange;

  const extraScaleRule =
    kind === 'source' && budget.scale === 'micro'
      ? '- 当前属于短文/轻量资料：若原文只围绕 1–2 个命题展开，只建 1–2 根树干、0–1 个分枝与 1–2 节微课即可，绝不为了显得厚重去硬凑分枝或脑补原文没有的废话！'
      : kind === 'source' && (budget.scale === 'large' || budget.scale === 'xlarge')
        ? '- 当前属于长书/大部头：如果全书属于“单一核心观念反复举例”的畅销书，请主动收敛为 ' +
          minT +
          '–' +
          Math.min(maxT, 5) +
          ' 根树干；如果属于横跨多个独立板块的体系型专著/技术手册，请按全书所有一级大板块均衡展开至 ' +
          Math.max(minT, Math.min(maxT, 6)) +
          '–' +
          maxT +
          ' 根树干，确保覆盖首尾全部重要板块，绝不头重脚轻、绝不把两个独立大板块硬塞进同一根树干！'
        : '- 只有当两个核心机制/论点彼此独立、合在一起会丢失关键边界时，才增加数量；绝不把同一意思换说法拆成两根树干。';

  return `【自适应体量与反注水铁律（必须严格遵守）】
- 当前拆解参考区间（${budget.rationaleHint}）：
  * 核心树干（trunks / coreTheses）：**${minT}–${maxT} 根**（这是上限保护而非 KPI，严禁顶格凑数！）
  * 实践/深化分枝（branches）：**${minB}–${maxB} 根**${minB === 0 ? '（如原文简短聚焦，可返回空数组 []，不必强造分枝）' : '（定位为实战落地与微任务，不与树干原理重复）'}
  * 第 1 根树干微课目录（firstTrunkSyllabus）：**${minL}–${maxL} 节**（1 节能讲透的内容绝不拆成 2 节车轱辘话！）
${extraScaleRule}
- 必须在 JSON 中输出 \`sizingNote\`（35 字内，用一句干净人话告知用户本次为什么收敛为这个体量与预计阅读时长）。`;
}
