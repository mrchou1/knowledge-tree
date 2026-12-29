import type {
  CognitiveLevel,
  StageKey,
  TreeActionKind,
  TreeActionSuggestion,
} from '../../shared/types.js';
import { newId } from '../db/client.js';

function normCompare(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/^[a-d][.、:：\s)\]]+/i, '')
    .replace(/[\s\-_—:：,，.。()（）【】[\]《》"'`“”‘’]+/g, '');
}

/**
 * Programmatically verifies quiz answerIndex against correctOptionText and explanation
 * so the model never ships a drifted "answerIndex says A while explanation argues B" bug.
 */
export function verifyAndFixQuizAnswerIndex(
  options: string[],
  rawAnswerIndex: unknown,
  correctOptionText?: string,
  explanation?: string,
): number {
  const maxIdx = Math.max(0, options.length - 1);
  let idx = Number.isFinite(Number(rawAnswerIndex))
    ? Math.max(0, Math.min(maxIdx, Math.round(Number(rawAnswerIndex))))
    : 0;

  // 1. Strongest signal: match correctOptionText against options
  const targetNorm = correctOptionText ? normCompare(correctOptionText) : '';
  if (targetNorm.length >= 4) {
    const exact = options.findIndex((opt) => normCompare(opt) === targetNorm);
    if (exact >= 0) return exact;

    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < options.length; i++) {
      const optNorm = normCompare(options[i]);
      if (!optNorm) continue;
      if (optNorm.includes(targetNorm) || targetNorm.includes(optNorm)) {
        const overlap = Math.min(optNorm.length, targetNorm.length) / Math.max(optNorm.length, targetNorm.length);
        if (overlap > bestScore && overlap >= 0.45) {
          bestScore = overlap;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) return bestIdx;
  }

  // 2. Secondary signal: explicit unambiguous letter statement in explanation (e.g. "正确答案是 B" / "应选 C")
  if (explanation) {
    const m = explanation.match(/(?:正确答案|正确选项|应选|应该选|选)[为是：:\s]*([A-D])(?![A-Za-z])/i);
    if (m) {
      const letterIdx = m[1].toUpperCase().charCodeAt(0) - 65;
      if (letterIdx >= 0 && letterIdx <= maxIdx) {
        idx = letterIdx;
      }
    }
  }

  return idx;
}

export function inferCognitiveLevelFromPrompt(prompt: string): CognitiveLevel {
  const p = prompt.trim();
  if (!p) return 'novice';
  if (
    /源码|底层架构|论文|前沿|极端边界|trade-?off|系统权衡|资深|专家|生产级|高并发调优|架构评审|形式化/i.test(
      p,
    )
  ) {
    return 'expert';
  }
  if (/用过|了解一点|略知|有基础|已有.{0,8}经验|进阶|深入|踩坑|排查|不成体系|系统梳理/i.test(p)) {
    return 'intermediate';
  }
  return 'novice';
}

const ALLOWED_KINDS = new Set<TreeActionKind>([
  'update_root',
  'add_soil',
  'add_trunk',
  'add_branch',
  'add_sun_book',
  'add_sun_expert',
  'add_leaf',
  'add_pruning',
  'add_task',
]);

function normalizeSingleAction(raw: unknown): TreeActionSuggestion | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kind = String(obj.kind ?? '') as TreeActionKind;
  if (!ALLOWED_KINDS.has(kind)) return null;
  const payload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : {};
  const fallbackLabel = defaultLabelForKind(kind, payload);
  const label =
    typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : fallbackLabel;
  return {
    id: newId('act'),
    kind,
    label,
    payload,
    applied: false,
  };
}

function defaultLabelForKind(kind: TreeActionKind, payload: Record<string, unknown>): string {
  const title =
    typeof payload.title === 'string'
      ? payload.title
      : typeof payload.topic === 'string'
        ? payload.topic
        : typeof payload.nodeTitle === 'string'
          ? payload.nodeTitle
          : '';
  switch (kind) {
    case 'update_root':
      return '更新根目标与小项目';
    case 'add_soil':
      return title ? `沉淀土壤发现：${title}` : '沉淀土壤发现';
    case 'add_trunk':
      return title ? `沉淀树干：${title}` : '沉淀树干概念';
    case 'add_branch':
      return title ? `沉淀分枝：${title}` : '沉淀分枝模块';
    case 'add_sun_book':
      return title ? `加入书单：${title}` : '加入经典书单';
    case 'add_sun_expert':
      return title ? `保存行家请教：${title}` : '保存行家请教计划';
    case 'add_leaf':
      return title ? `挂载叶子：${title}` : '挂载细节叶子';
    case 'add_pruning':
      return '记入待修剪误区';
    case 'add_task':
      return title ? `添加微任务到「${title}」` : '添加到微任务清单';
  }
}

function inferQuickReplies(text: string, stage?: StageKey): string[] {
  const out: string[] = [];
  if (/深入.{0,4}还是.{0,4}下一个/.test(text)) {
    return ['深入讲讲这个', '换一个完全不同领域的主题'];
  }
  if (/项目\s*A|方案\s*A/i.test(text) && /项目\s*B|方案\s*B/i.test(text)) {
    out.push('我选项目 A，帮我列卡点顺序', '我选项目 B，帮我列卡点顺序');
    if (/项目\s*C|方案\s*C/i.test(text)) {
      out.push('我选项目 C，帮我列卡点顺序');
    }
    return out;
  }
  if (stage === 'trunk') {
    return ['再举一个更生活化的类比', '出 1 道真实场景题考我'];
  }
  if (stage === 'pruning') {
    return ['给我一个可自证的小实验', '我换种说法重讲一遍，你再挑刺'];
  }
  return out;
}

export function extractTreeActions(
  rawMarkdown: string,
  stage?: StageKey,
): {
  cleanContent: string;
  actions: TreeActionSuggestion[];
  quickReplies: string[];
} {
  const actions: TreeActionSuggestion[] = [];
  let quickReplies: string[] = [];
  const actionFenceRegex = /```tree-action\s*\n([\s\S]*?)```/gi;
  const replyFenceRegex = /```quick-replies\s*\n([\s\S]*?)```/gi;

  let cleanContent = rawMarkdown.replace(actionFenceRegex, (_match, jsonBody: string) => {
    const trimmed = jsonBody.trim();
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const act = normalizeSingleAction(item);
          if (act) actions.push(act);
        }
      } else {
        const act = normalizeSingleAction(parsed);
        if (act) actions.push(act);
      }
    } catch {
      // ignore unparseable fence
    }
    return '';
  });

  cleanContent = cleanContent.replace(replyFenceRegex, (_match, jsonBody: string) => {
    try {
      const parsed = JSON.parse(jsonBody.trim()) as unknown;
      if (Array.isArray(parsed)) {
        quickReplies = parsed
          .map((x) => String(x).trim())
          .filter((x) => x.length > 0 && x.length <= 42)
          .slice(0, 4);
      }
    } catch {
      // ignore
    }
    return '';
  });

  cleanContent = cleanContent.replace(/\n{3,}/g, '\n\n').trim();

  if (quickReplies.length === 0) {
    quickReplies = inferQuickReplies(cleanContent, stage);
  }

  return { cleanContent, actions, quickReplies };
}

type JsonFrame =
  | { kind: 'object'; phase: 'key_or_end' | 'colon' | 'value' | 'comma_or_end' }
  | { kind: 'array'; phase: 'value_or_end' | 'comma_or_end' };

function nextNonWsIndex(src: string, start: number): number {
  let j = start;
  while (j < src.length && (src[j] === ' ' || src[j] === '\t' || src[j] === '\n' || src[j] === '\r')) {
    j++;
  }
  return j;
}

function looksLikeObjectKeyAt(src: string, quotePos: number): boolean {
  if (src[quotePos] !== '"') return false;
  let k = quotePos + 1;
  const maxEnd = Math.min(src.length, quotePos + 80);
  while (k < maxEnd) {
    const ch = src[k];
    if (ch === '\\') {
      k += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') return false;
    if (ch === '"') {
      const afterQuote = nextNonWsIndex(src, k + 1);
      return src[afterQuote] === ':';
    }
    k++;
  }
  return false;
}

function isRealClosingQuote(
  src: string,
  quoteIdx: number,
  stringIsKey: boolean,
  stack: JsonFrame[],
): boolean {
  const j = nextNonWsIndex(src, quoteIdx + 1);
  if (j >= src.length) return true;
  const nextCh = src[j];

  if (stringIsKey) {
    return nextCh === ':';
  }

  const parent = stack[stack.length - 1];
  if (!parent) {
    return j >= src.length;
  }

  if (parent.kind === 'object') {
    if (nextCh === '}') {
      const afterBrace = nextNonWsIndex(src, j + 1);
      if (afterBrace >= src.length) return true;
      const ab = src[afterBrace];
      return ab === ',' || ab === '}' || ab === ']';
    }
    if (nextCh === ',') {
      const afterComma = nextNonWsIndex(src, j + 1);
      if (afterComma >= src.length) return true;
      if (src[afterComma] === '}') return true; // trailing comma before }
      return looksLikeObjectKeyAt(src, afterComma);
    }
    return false;
  }

  // parent.kind === 'array'
  if (nextCh === ']') {
    const afterBracket = nextNonWsIndex(src, j + 1);
    if (afterBracket >= src.length) return true;
    const ab = src[afterBracket];
    return ab === ',' || ab === '}' || ab === ']';
  }
  if (nextCh === ',') {
    const afterComma = nextNonWsIndex(src, j + 1);
    if (afterComma >= src.length) return true;
    const ac = src[afterComma];
    if (ac === ']' || ac === '{' || ac === '[' || ac === '-' || (ac >= '0' && ac <= '9')) {
      return true;
    }
    if (ac === '"') return true;
    if (
      src.startsWith('true', afterComma) ||
      src.startsWith('false', afterComma) ||
      src.startsWith('null', afterComma)
    ) {
      return true;
    }
    return false;
  }
  return false;
}

/**
 * State-machine JSON repair for LLM outputs (especially Chinese models like DeepSeek):
 * 1. Escapes interior unescaped ASCII double quotes (e.g. 价值不在"钥匙锁在盒子里"，而在...)
 * 2. Escapes raw literal newlines / tabs inside string literals
 * 3. Repairs invalid backslash escapes and trailing commas
 */
export function repairMalformedJson(src: string): string {
  const stack: JsonFrame[] = [];
  let inString = false;
  let stringIsKey = false;
  let out = '';

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (inString) {
      if (ch === '\\') {
        const next = src[i + 1];
        if (
          next === '"' ||
          next === '\\' ||
          next === '/' ||
          next === 'b' ||
          next === 'f' ||
          next === 'n' ||
          next === 'r' ||
          next === 't'
        ) {
          out += ch + next;
          i++;
        } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
          out += src.slice(i, i + 6);
          i += 5;
        } else {
          out += '\\\\';
        }
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        if (src[i + 1] === '\n') i++;
        out += '\\n';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      if (ch === '"') {
        if (isRealClosingQuote(src, i, stringIsKey, stack)) {
          out += '"';
          inString = false;
          const top = stack[stack.length - 1];
          if (top) {
            if (top.kind === 'object') {
              top.phase = stringIsKey ? 'colon' : 'comma_or_end';
            } else {
              top.phase = 'comma_or_end';
            }
          }
          stringIsKey = false;
        } else {
          out += '\\"';
        }
        continue;
      }
      out += ch;
      continue;
    }

    // Outside string
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      out += ch;
      continue;
    }

    if (ch === '"') {
      const top = stack[stack.length - 1];
      stringIsKey = Boolean(top && top.kind === 'object' && top.phase === 'key_or_end');
      inString = true;
      out += '"';
      continue;
    }

    if (ch === '{') {
      const top = stack[stack.length - 1];
      if (top) top.phase = 'comma_or_end';
      stack.push({ kind: 'object', phase: 'key_or_end' });
      out += '{';
      continue;
    }

    if (ch === '[') {
      const top = stack[stack.length - 1];
      if (top) top.phase = 'comma_or_end';
      stack.push({ kind: 'array', phase: 'value_or_end' });
      out += '[';
      continue;
    }

    if (ch === '}' || ch === ']') {
      // Remove dangling trailing comma before } or ]
      out = out.replace(/,(\s*)$/, '$1');
      stack.pop();
      out += ch;
      continue;
    }

    if (ch === ':') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') top.phase = 'value';
      out += ':';
      continue;
    }

    if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top) {
        top.phase = top.kind === 'object' ? 'key_or_end' : 'value_or_end';
      }
      out += ',';
      continue;
    }

    const top = stack[stack.length - 1];
    if (top && (top.phase === 'value' || top.phase === 'value_or_end')) {
      top.phase = 'comma_or_end';
    }
    out += ch;
  }

  // Gracefully close truncated string/containers if model hit max_tokens
  if (inString) {
    out += '"';
  }
  out = out.replace(/,(\s*)$/, '$1');
  while (stack.length > 0) {
    const frame = stack.pop()!;
    out += frame.kind === 'object' ? '}' : ']';
  }

  return out;
}

function tryParseJsonCandidate<T>(candidate: string): T | null {
  try {
    return JSON.parse(candidate) as T;
  } catch {
    // Fall back to state-machine repair for unescaped interior quotes / raw newlines / trailing commas
    try {
      const repaired = repairMalformedJson(candidate);
      return JSON.parse(repaired) as T;
    } catch {
      return null;
    }
  }
}

export function extractJsonObject<T>(rawText: string): T | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  const direct = tryParseJsonCandidate<T>(candidate);
  if (direct && typeof direct === 'object') return direct;

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const slice = candidate.slice(start, end + 1);
    const sliced = tryParseJsonCandidate<T>(slice);
    if (sliced && typeof sliced === 'object') return sliced;
  } else if (start >= 0) {
    // Possibly truncated JSON object with no closing }
    const sliced = tryParseJsonCandidate<T>(candidate.slice(start));
    if (sliced && typeof sliced === 'object') return sliced;
  }

  return null;
}
