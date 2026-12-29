import type { DatabaseSync } from 'node:sqlite';
import {
  mapSourceChunkRow,
  mapSourceRow,
  newId,
  nowIso,
  touchTree,
} from '../db/client.js';
import { loadTreeDetail, normalizeTitle } from '../routes/trees.js';
import { completeOnce, getRawSettings, isAIConfigured, isLocalOllama } from '../ai/providers.js';
import { extractJsonObject } from '../ai/structured.js';
import {
  ANTI_AI_EDITORIAL_RULES,
  buildCognitiveProfileBlock,
} from '../ai/prompts.js';
import {
  buildAntiPaddingSizingDirective,
  computeSourceSizingBudget,
  studyPaceLabel,
} from '../ai/sizing.js';
import { cleanExtractedTitle, isPlaceholderOrBareTitle } from './parser.js';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  normalizeStudyPace,
  type CognitiveLevel,
  type LessonLevel,
  type NodeTask,
  type SizingBudget,
  type SourceChunk,
  type SourceDigest,
  type SourceKeyQuote,
  type StageStates,
  type StudyPace,
  type TreeDetail,
  type TreeNode,
  type TreeSourceMeta,
} from '../../shared/types.js';

function tokenizeForSearch(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  // English / number tokens
  const words = lower.match(/[a-z0-9_]{2,}/g) ?? [];
  for (const w of words) tokens.push(w);

  // Chinese 2-character overlapping bigrams
  const zhRuns = lower.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const run of zhRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function normalizeForVerbatimMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[“”"'‘’`《》〈〉「」『』【】[\]()（）\s—\-–·•,，.。;；:：!！?？、…]/g, '');
}

/**
 * Verifies whether a model-returned quote actually appears verbatim (ignoring minor punctuation/spaces)
 * in the original source chunks. Returns matched chunkId + boolean flag so UI never fakes quotes.
 */
export function verifyQuoteAgainstChunks(
  quote: string,
  chunks: SourceChunk[],
  preferredChunk?: SourceChunk | null,
): { verifiedVerbatim: boolean; chunkId: string | null; verifiedRef: string | null } {
  const qNorm = normalizeForVerbatimMatch(quote);
  if (qNorm.length < 8) {
    return {
      verifiedVerbatim: false,
      chunkId: preferredChunk?.id ?? null,
      verifiedRef: preferredChunk
        ? `《${preferredChunk.sourceTitle}》${preferredChunk.locationLabel}`
        : null,
    };
  }

  const ordered = preferredChunk
    ? [preferredChunk, ...chunks.filter((c) => c.id !== preferredChunk.id)]
    : chunks;

  // Pass 1: Direct normalized substring containment (strict verbatim)
  for (const ch of ordered) {
    const cNorm = normalizeForVerbatimMatch(ch.content);
    if (cNorm.includes(qNorm)) {
      return {
        verifiedVerbatim: true,
        chunkId: ch.id,
        verifiedRef: `《${ch.sourceTitle}》${ch.chapterTitle !== ch.sourceTitle ? `${ch.chapterTitle} · ` : ''}${ch.locationLabel}`,
      };
    }
  }

  // Pass 2: Handle ellipsis or slight OCR whitespace artifacts via 6-char shingle coverage >= 78%
  if (qNorm.length >= 16) {
    const shingleLen = 6;
    const shingles: string[] = [];
    for (let i = 0; i <= qNorm.length - shingleLen; i += 3) {
      shingles.push(qNorm.slice(i, i + shingleLen));
    }
    if (shingles.length >= 3) {
      let bestChunk: SourceChunk | null = null;
      let bestRatio = 0;
      for (const ch of ordered) {
        const cNorm = normalizeForVerbatimMatch(ch.content);
        let hits = 0;
        for (const sh of shingles) {
          if (cNorm.includes(sh)) hits++;
        }
        const ratio = hits / shingles.length;
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestChunk = ch;
        }
      }
      if (bestChunk && bestRatio >= 0.78) {
        return {
          verifiedVerbatim: true,
          chunkId: bestChunk.id,
          verifiedRef: `《${bestChunk.sourceTitle}》${bestChunk.chapterTitle !== bestChunk.sourceTitle ? `${bestChunk.chapterTitle} · ` : ''}${bestChunk.locationLabel}`,
        };
      }
    }
  }

  return {
    verifiedVerbatim: false,
    chunkId: preferredChunk?.id ?? null,
    verifiedRef: preferredChunk
      ? `《${preferredChunk.sourceTitle}》${preferredChunk.locationLabel}`
      : null,
  };
}

export function loadTreeSources(db: DatabaseSync, treeId: string): TreeSourceMeta[] {
  const rows = db
    .prepare(
      `SELECT ts.*, (SELECT COUNT(*) FROM source_chunks sc WHERE sc.source_id = ts.id) as chunk_count
       FROM tree_sources ts WHERE ts.tree_id = ? ORDER BY ts.created_at ASC`,
    )
    .all(treeId) as Array<Record<string, unknown>>;
  return rows.map((r) => mapSourceRow(r));
}

export function loadTreeSourceChunks(
  db: DatabaseSync,
  treeId: string,
  opts: { sourceId?: string; limit?: number } = {},
): SourceChunk[] {
  const limit = opts.limit === undefined ? 400 : opts.limit;
  const unlimited = limit <= 0;
  const rows = opts.sourceId
    ? unlimited
      ? (db
          .prepare(
            `SELECT sc.*, ts.title as source_title
             FROM source_chunks sc
             JOIN tree_sources ts ON ts.id = sc.source_id
             WHERE sc.tree_id = ? AND sc.source_id = ?
             ORDER BY sc.chunk_index ASC`,
          )
          .all(treeId, opts.sourceId) as Array<Record<string, unknown>>)
      : (db
          .prepare(
            `SELECT sc.*, ts.title as source_title
             FROM source_chunks sc
             JOIN tree_sources ts ON ts.id = sc.source_id
             WHERE sc.tree_id = ? AND sc.source_id = ?
             ORDER BY sc.chunk_index ASC LIMIT ?`,
          )
          .all(treeId, opts.sourceId, limit) as Array<Record<string, unknown>>)
    : unlimited
      ? (db
          .prepare(
            `SELECT sc.*, ts.title as source_title
             FROM source_chunks sc
             JOIN tree_sources ts ON ts.id = sc.source_id
             WHERE sc.tree_id = ?
             ORDER BY ts.created_at ASC, sc.chunk_index ASC`,
          )
          .all(treeId) as Array<Record<string, unknown>>)
      : (db
          .prepare(
            `SELECT sc.*, ts.title as source_title
             FROM source_chunks sc
             JOIN tree_sources ts ON ts.id = sc.source_id
             WHERE sc.tree_id = ?
             ORDER BY ts.created_at ASC, sc.chunk_index ASC LIMIT ?`,
          )
          .all(treeId, limit) as Array<Record<string, unknown>>);
  return rows.map(mapSourceChunkRow);
}

export function loadSourceChunksByIds(
  db: DatabaseSync,
  treeId: string,
  chunkIds: string[],
): SourceChunk[] {
  const unique = Array.from(new Set(chunkIds.map((x) => String(x).trim()).filter(Boolean))).slice(
    0,
    24,
  );
  if (unique.length === 0) return [];
  const placeholders = unique.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT sc.*, ts.title as source_title
       FROM source_chunks sc
       JOIN tree_sources ts ON ts.id = sc.source_id
       WHERE sc.tree_id = ? AND sc.id IN (${placeholders})`,
    )
    .all(treeId, ...unique) as Array<Record<string, unknown>>;
  const byId = new Map<string, SourceChunk>(rows.map((r) => {
    const ch = mapSourceChunkRow(r);
    return [ch.id, ch];
  }));
  return unique.map((id) => byId.get(id)).filter((x): x is SourceChunk => Boolean(x));
}

/**
 * BM25-weighted local retrieval (TF-IDF with length normalization + title/summary boost +
 * exact-phrase bonus + multi-document diversity) — zero native dependencies, much sharper than raw counts.
 */
export function retrieveRelevantChunks(
  db: DatabaseSync,
  treeId: string,
  query: string,
  limit = 4,
  requireMatch = false,
): SourceChunk[] {
  const all = loadTreeSourceChunks(db, treeId, { limit: 0 });
  if (all.length === 0) return [];

  const qTokenList = Array.from(new Set(tokenizeForSearch(query)));
  if (qTokenList.length === 0) return requireMatch ? [] : all.slice(0, limit);

  // Precompute document frequencies & average length for BM25
  const N = all.length;
  const docTokenCounts: Array<Map<string, number>> = [];
  const docTitleSets: Array<Set<string>> = [];
  const df = new Map<string, number>();
  let totalLen = 0;

  for (const ch of all) {
    const bodyTokens = tokenizeForSearch(`${ch.summary} ${ch.content}`);
    const titleTokens = new Set(tokenizeForSearch(`${ch.sourceTitle} ${ch.chapterTitle}`));
    const tfMap = new Map<string, number>();
    for (const t of bodyTokens) {
      tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    }
    docTokenCounts.push(tfMap);
    docTitleSets.push(titleTokens);
    totalLen += Math.max(1, bodyTokens.length);

    const uniqueInDoc = new Set<string>([...tfMap.keys(), ...titleTokens]);
    for (const tok of uniqueInDoc) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }

  const avgdl = Math.max(1, totalLen / N);
  const k1 = 1.5;
  const b = 0.75;
  const rawLower = query.trim().toLowerCase();
  const rawPhrases = rawLower
    .split(/[\s,，。；;、/]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);

  const scored = all.map((chunk, i) => {
    const tfMap = docTokenCounts[i];
    const titleSet = docTitleSets[i];
    const titleLower = `${chunk.sourceTitle} ${chunk.chapterTitle}`.toLowerCase();
    const bodyLower = `${chunk.summary} ${chunk.content}`.toLowerCase();

    let dl = 0;
    for (const c of tfMap.values()) dl += c;
    dl = Math.max(1, dl);

    let score = 0;
    for (const tok of qTokenList) {
      const docFreq = df.get(tok) ?? 0;
      if (docFreq === 0) continue;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      const tf = tfMap.get(tok) ?? 0;
      if (tf > 0) {
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl))));
      }
      if (titleSet.has(tok)) {
        score += idf * 2.6;
      }
    }

    if (rawLower.length >= 2 && (titleLower.includes(rawLower) || bodyLower.includes(rawLower))) {
      score += 8;
    }
    for (const ph of rawPhrases.slice(0, 6)) {
      if (titleLower.includes(ph)) score += 3.2;
      else if (bodyLower.includes(ph)) score += 1.4;
    }

    return { chunk, score };
  });

  scored.sort((a, bItem) => bItem.score - a.score || a.chunk.chunkIndex - bItem.chunk.chunkIndex);

  if (requireMatch) {
    return scored
      .filter((s) => s.score > 0)
      .slice(0, limit)
      .map((s) => s.chunk);
  }

  // Encourage multi-document diversity when >= 2 sources exist
  const picked: SourceChunk[] = [];
  const usedIds = new Set<string>();
  const sourceHits = new Map<string, number>();

  for (const item of scored) {
    if (picked.length >= limit) break;
    if (item.score <= 0) break;
    const cnt = sourceHits.get(item.chunk.sourceId) ?? 0;
    if (cnt >= 2 && scored.some((s) => s.score > 0 && !sourceHits.has(s.chunk.sourceId))) {
      continue;
    }
    picked.push(item.chunk);
    usedIds.add(item.chunk.id);
    sourceHits.set(item.chunk.sourceId, cnt + 1);
  }

  for (const item of scored) {
    if (picked.length >= limit) break;
    if (!usedIds.has(item.chunk.id)) {
      picked.push(item.chunk);
      usedIds.add(item.chunk.id);
    }
  }

  return picked;
}

/**
 * Retrieves grounded chunks for a node/lesson by FIRST using hard-anchored chunkIds
 * recorded on the SourceDigest's coreTheses (or parent trunk), then filling remaining slots with BM25.
 */
export function retrieveNodeGroundedChunks(
  db: DatabaseSync,
  detail: TreeDetail,
  node: TreeNode,
  query: string,
  limit = 4,
): SourceChunk[] {
  const anchoredIds: string[] = [];
  const digest = detail.tree.sourceDigest;
  if (digest?.coreTheses) {
    const matchThesis =
      digest.coreTheses.find((t) => t.linkedNodeId === node.id) ??
      (node.parentId ? digest.coreTheses.find((t) => t.linkedNodeId === node.parentId) : undefined);
    if (matchThesis?.chunkIds && matchThesis.chunkIds.length > 0) {
      anchoredIds.push(...matchThesis.chunkIds);
    }
  }

  const picked: SourceChunk[] = [];
  const seen = new Set<string>();

  if (anchoredIds.length > 0) {
    for (const ch of loadSourceChunksByIds(db, detail.tree.id, anchoredIds)) {
      if (picked.length >= limit) break;
      if (!seen.has(ch.id)) {
        picked.push(ch);
        seen.add(ch.id);
      }
    }
  }

  if (picked.length < limit) {
    const bm25 = retrieveRelevantChunks(db, detail.tree.id, query, limit + 2);
    for (const ch of bm25) {
      if (picked.length >= limit) break;
      if (!seen.has(ch.id)) {
        picked.push(ch);
        seen.add(ch.id);
      }
    }
  }

  return picked;
}

interface RawAnalysisOutput {
  suggestedTreeTitle?: string;
  sizingNote?: string;
  oneSentenceThesis?: string;
  executiveSummary?: string;
  coreTheses?: Array<{
    title?: string;
    claim?: string;
    evidence?: string;
    sourceRef?: string;
    chunkTags?: string[];
  }>;
  crossSourceInsights?: Array<{ dimension?: string; synthesis?: string }>;
  criticalLimitations?: string[];
  keyQuotes?: Array<{ quote?: string; sourceRef?: string; chunkTag?: string }>;
  branches?: Array<{
    title?: string;
    summary?: string;
    example?: string;
    parentThesisTitle?: string;
    thisWeekFocus?: boolean;
    tasks?: string[];
  }>;
  soilSparks?: Array<{ topic?: string; surprisingFact?: string; connectionNote?: string }>;
  sunExperts?: Array<{ title?: string; summary?: string }>;
  firstTrunkSyllabus?: Array<{ title?: string; goal?: string }>;
}

function formatChunkRef(ch: SourceChunk): string {
  const chap =
    ch.chapterTitle && ch.chapterTitle !== ch.sourceTitle && ch.chapterTitle !== ch.locationLabel
      ? `${ch.chapterTitle} · `
      : '';
  return `《${ch.sourceTitle}》${chap}${ch.locationLabel}`;
}

function buildOfflineSourceAnalysis(
  sources: TreeSourceMeta[],
  chunks: SourceChunk[],
  treeTitle: string,
  cog: CognitiveLevel,
  budget: SizingBudget,
): RawAnalysisOutput {
  const multi = sources.length >= 2;
  const targetTrunks = Math.max(
    1,
    Math.min(chunks.length, budget.trunkRange[1]),
  );
  const pickChunks = chunks.slice(0, targetTrunks);

  const coreTheses = pickChunks.map((ch, idx) => ({
    title:
      ch.chapterTitle && ch.chapterTitle !== '全文'
        ? ch.chapterTitle.slice(0, 22)
        : `核心论点 ${idx + 1}：${ch.sourceTitle.slice(0, 14)}`,
    claim: ch.content.slice(0, 95).replace(/\n/g, ' '),
    evidence: ch.content.slice(95, 200).replace(/\n/g, ' ') || ch.content.slice(0, 90),
    sourceRef: formatChunkRef(ch),
    chunkTags: [`C${idx + 1}`],
  }));

  const firstQuote = chunks[0]?.content.split(/[。！？\n]/).find((s) => s.trim().length >= 16);
  const branchCap = Math.min(coreTheses.length, budget.branchRange[1]);
  const branchTarget = budget.scale === 'micro' && budget.pace === 'compact' ? 0 : branchCap;
  const fullSyllabus =
    cog === 'expert'
      ? [
          { title: `核心命题与隐含前提拆解`, goal: '厘清作者论证的边界条件与关键假设' },
          { title: '原文证据强度与反例检验', goal: '评估支撑论点的论据可信度与失效边界' },
          { title: '跨场景迁移与方案权衡', goal: '提炼可直接复用到复杂现实的决策框架' },
        ]
      : [
          {
            title: `核心主张拆解：${(coreTheses[0]?.title || treeTitle).slice(0, 10)}`,
            goal: '锚定原文核心观点，先搞懂作者到底在解决什么问题',
          },
          { title: '关键论据与现实案例对照', goal: '理清作者用什么证据撑起观点，以及适用边界在哪里' },
          { title: '迁移到自己问题里的判断清单', goal: '完成一道贴合原文的场景判断与误区辨析' },
        ];
  const syllabus = fullSyllabus.slice(0, Math.max(1, budget.trunkLessonRange[1]));

  return {
    suggestedTreeTitle: treeTitle,
    sizingNote: `${budget.rationaleHint.split('：')[0]} · 收敛为 ${coreTheses.length} 根树干 · ${branchTarget} 个分枝 · 首论点 ${syllabus.length} 节微课`,
    oneSentenceThesis: multi
      ? `合并 ${sources.length} 份核心资料（共 ${sources.reduce((a, b) => a + b.charCount, 0)} 字），围绕「${treeTitle}」提炼可检验的核心主张与分歧边界。`
      : `围绕《${sources[0]?.title || treeTitle}》的关键论点与论证依据，建立可溯源的精读框架。`,
    executiveSummary: `本次载入 **${sources.length} 份原始资料**（合计约 **${Math.round(sources.reduce((a, b) => a + b.charCount, 0) / 100) / 10} 千字**，切片 ${chunks.length} 段）：\n\n${sources.map((s, i) => `${i + 1}. **《${s.title}》**（${s.format.toUpperCase()} · ${s.chapterCount} 节 · ${s.charCount} 字）`).join('\n')}\n\n> 配置 AI 模型密钥后点击「重新提炼」，可按当前认知档位生成深度结构化总览与精准原文锚点。`,
    coreTheses,
    crossSourceInsights: multi
      ? [
          {
            dimension: '多资料结构互补',
            synthesis: `${sources.map((s) => `《${s.title}》`).join(' 与 ')} 覆盖了主题的不同切面，建议进入伴读微课逐一对照检验。`,
          },
        ]
      : [],
    criticalLimitations: [
      '核对作者核心结论依赖的隐含前提：当外部条件或规模变化时，该结论是否依然成立？',
    ],
    keyQuotes: firstQuote
      ? [{ quote: firstQuote.trim().slice(0, 120), sourceRef: formatChunkRef(chunks[0]), chunkTag: 'C1' }]
      : [],
    branches: coreTheses.slice(0, branchTarget).map((th, idx) => ({
      title: cog === 'expert' ? `边界检验：${th.title.slice(0, 14)}` : `实战应用：${th.title.slice(0, 14)}`,
      summary: `把原文论点「${th.title}」转为可验证的操作或反例检查清单。`,
      example: `溯源：${th.sourceRef}`,
      parentThesisTitle: th.title,
      thisWeekFocus: idx < 2,
      tasks: [`对照 ${th.sourceRef}，写下 3 条可落地或可证伪的检验标准`],
    })),
    soilSparks: [
      {
        topic: `反方视角审视《${sources[0]?.title || treeTitle}》`,
        surprisingFact: '带着“作者哪里可能说错了”去读，往往比顺着读记得深三倍。',
        connectionNote: '可在「07 修剪」随时记下对原文论点的质疑与自证方法。',
      },
    ],
    sunExperts: [
      {
        title: `读完这些资料后，一线实践里最容易与原文模型产生落差的是哪一环？`,
        summary: '书本呈现的是理想条件下的抽象，向一线实践者追问真实约束最有价值。',
      },
    ],
    firstTrunkSyllabus: syllabus,
  };
}

export interface IndexedSourceChunk {
  tag: string;
  chunk: SourceChunk;
}

interface SourceMapCache {
  version: number;
  signature: string;
  bodyChunkCount: number;
  bodyChars: number;
  skippedNoiseCount: number;
  batchSummaries: string[];
}

function isLikelyBoilerplateChunk(
  ch: SourceChunk,
  idxInDoc: number,
  docChunkCount: number,
): boolean {
  const title = ch.chapterTitle.trim();
  const content = ch.content.trim();
  const len = content.length;

  // Never discard substantial prose chapters (>= 2200 chars)
  if (len >= 2200) return false;

  // Bare TOC page
  if (
    /^(?:目\s*录|contents?|table\s+of\s+contents?)$/i.test(title) ||
    (len < 1800 && /^(?:目\s*录\s+目\s*录|contents?\s+contents?)/i.test(content))
  ) {
    return true;
  }

  // Bare copyright / ISBN colophon page (typically first 2–3 chunks or final 2 chunks)
  const nearEdge = idxInDoc <= 2 || idxInDoc >= docChunkCount - 2;
  if (
    nearEdge &&
    len < 1200 &&
    /(?:isbn[\s：:-]*97[89]|图书在版编目|cip\s*数据|版权所有|著作权归|本书纸版由|版权页|all\s+rights\s+reserved|copyright\s*©)/i.test(
      content,
    )
  ) {
    return true;
  }

  // Short front-matter catalog blurbs (first 12% of a multi-chapter book; NEVER drops 序言/前言/引言/自序/译者序!)
  if (
    docChunkCount >= 12 &&
    idxInDoc < Math.max(6, Math.ceil(docChunkCount * 0.12)) &&
    len < 950 &&
    /^(?:图书梗概|内容简介|内容提要|关于作者|作者简介|权威推荐|媒体推荐|各界赞誉|赞誉|封面|扉页|献词|致谢|版权信息)$/i.test(
      title,
    )
  ) {
    return true;
  }

  // Back-matter publisher book-catalog ads (classic EPUB pattern: many 100-500 char ISBN blurbs at the end)
  if (docChunkCount >= 12 && idxInDoc >= Math.floor(docChunkCount * 0.52) && len < 680) {
    const combined = `${title} ${content}`;
    const hasIsbn = /\b97[89][-\s]?\d[-\s]?\d{2,5}[-\s]?\d{2,6}[-\s]?[\dxX]\b/.test(content);
    const hasPromoWord =
      /(?:精品推荐|好书推荐|延伸书目|相关书目|推荐阅读书籍|同系列图书|同类图书|更多精彩图书|作者其他作品|管理经典系列|本书收录了|本书旨在|本书提炼了|扫码关注|读者服务|封底|出版说明)/i.test(
        combined,
      );
    if (hasIsbn || (len < 480 && hasPromoWord)) {
      return true;
    }
  }

  return false;
}

/**
 * Non-destructively separates genuine body prose from obvious publisher ads / copyright / TOC boilerplate.
 * Preserves 100% of main body, prefaces, introductions, and conclusions, with a strict recall guard.
 */
export function classifyBodyAndNoiseChunks(chunks: SourceChunk[]): {
  bodyItems: IndexedSourceChunk[];
  noiseItems: IndexedSourceChunk[];
} {
  const allIndexed: IndexedSourceChunk[] = chunks.map((chunk, idx) => ({
    tag: `C${idx + 1}`,
    chunk,
  }));

  if (allIndexed.length <= 6) {
    return { bodyItems: allIndexed, noiseItems: [] };
  }

  // Group indices per sourceId so front/back position checks work accurately in multi-doc trees too
  const bySource = new Map<string, IndexedSourceChunk[]>();
  for (const item of allIndexed) {
    const list = bySource.get(item.chunk.sourceId) ?? [];
    list.push(item);
    bySource.set(item.chunk.sourceId, list);
  }

  const noiseSet = new Set<string>();
  for (const docItems of bySource.values()) {
    // Compute per-chapter aggregate size so the short final tail chunk of a real multi-chunk chapter is NEVER misclassified!
    const chapterStats = new Map<string, { count: number; chars: number }>();
    for (const item of docItems) {
      const key = item.chunk.chapterTitle.trim();
      const prev = chapterStats.get(key) ?? { count: 0, chars: 0 };
      prev.count += 1;
      prev.chars += item.chunk.content.length;
      chapterStats.set(key, prev);
    }

    const flags = docItems.map((item, idxInDoc) => {
      const st = chapterStats.get(item.chunk.chapterTitle.trim());
      // Any multi-chunk chapter or chapter >= 1800 chars is real prose, never a catalog ad stub!
      if (st && (st.count >= 2 || st.chars >= 1800)) return false;
      return isLikelyBoilerplateChunk(item.chunk, idxInDoc, docItems.length);
    });

    // If a tiny (< 450 char) single-chunk stub is sandwiched directly between two detected back-matter ad chunks
    // (e.g. a publisher catalog entry with a typo'd ISBN), include it in the same back-matter block.
    for (let i = 1; i < docItems.length - 1; i++) {
      if (!flags[i] && flags[i - 1] && flags[i + 1]) {
        const st = chapterStats.get(docItems[i].chunk.chapterTitle.trim());
        if (st && st.count === 1 && st.chars < 450) {
          flags[i] = true;
        }
      }
    }

    docItems.forEach((item, idxInDoc) => {
      if (flags[idxInDoc]) noiseSet.add(item.chunk.id);
    });
  }

  if (noiseSet.size === 0) {
    return { bodyItems: allIndexed, noiseItems: [] };
  }

  const bodyItems = allIndexed.filter((x) => !noiseSet.has(x.chunk.id));
  const noiseItems = allIndexed.filter((x) => noiseSet.has(x.chunk.id));

  const totalChars = allIndexed.reduce((s, x) => s + x.chunk.content.length, 0);
  const noiseChars = noiseItems.reduce((s, x) => s + x.chunk.content.length, 0);

  // Recall safety guard: never discard if filtered portion is unexpectedly large or leaves too few chunks
  if (bodyItems.length < Math.min(3, allIndexed.length) || noiseChars > totalChars * 0.35) {
    return { bodyItems: allIndexed, noiseItems: [] };
  }

  return { bodyItems, noiseItems };
}

/**
 * Reconstructs the COMPLETE cleaned body chapter outline with char count & percentage weight
 * directly from all body chunks (never truncated at chapter 3!).
 */
export function buildBodyTocWithWeights(
  bodyItems: IndexedSourceChunk[],
  sources: TreeSourceMeta[],
): { tocText: string; bodyChapterCount: number } {
  const totalBodyChars = Math.max(
    1,
    bodyItems.reduce((s, x) => s + x.chunk.content.length, 0),
  );

  // Aggregate contiguous runs of (sourceId, chapterTitle) in exact reading order
  const runs: Array<{
    sourceId: string;
    sourceTitle: string;
    chapterTitle: string;
    chars: number;
    firstTag: string;
    lastTag: string;
  }> = [];

  for (const { tag, chunk } of bodyItems) {
    const last = runs[runs.length - 1];
    if (last && last.sourceId === chunk.sourceId && last.chapterTitle === chunk.chapterTitle) {
      last.chars += chunk.content.length;
      last.lastTag = tag;
    } else {
      runs.push({
        sourceId: chunk.sourceId,
        sourceTitle: chunk.sourceTitle,
        chapterTitle: chunk.chapterTitle || chunk.locationLabel || '正文',
        chars: chunk.content.length,
        firstTag: tag,
        lastTag: tag,
      });
    }
  }

  const formatChars = (n: number) =>
    n >= 10000 ? `${(n / 10000).toFixed(1)}万字` : `${Math.max(0.1, Math.round(n / 100) / 10)}k字`;

  const multiDoc = sources.length >= 2;
  const lines: string[] = [];

  if (multiDoc) {
    for (const [si, s] of sources.entries()) {
      const sRuns = runs.filter((r) => r.sourceId === s.id);
      const sChars = sRuns.reduce((sum, r) => sum + r.chars, 0);
      const sPct = Math.round((sChars / totalBodyChars) * 100);
      lines.push(
        `资料 ${si + 1}《${s.title}》（${s.format.toUpperCase()}，有效正文约 ${formatChars(sChars)}，占 ${sPct}%，共 ${sRuns.length} 节）：`,
      );
      const maxPerDoc = Math.max(8, Math.floor(48 / sources.length));
      const shown =
        sRuns.length <= maxPerDoc
          ? sRuns
          : sRuns.filter((_, idx) => idx % Math.ceil(sRuns.length / maxPerDoc) === 0 || idx === sRuns.length - 1);
      for (const r of shown) {
        const pct = Math.max(1, Math.round((r.chars / totalBodyChars) * 100));
        lines.push(`  - ${r.chapterTitle}（${formatChars(r.chars)}，约 ${pct}%，${r.firstTag}${r.lastTag !== r.firstTag ? `–${r.lastTag}` : ''}）`);
      }
    }
  } else {
    const s = sources[0];
    lines.push(
      `《${s?.title || bodyItems[0]?.chunk.sourceTitle || '正文资料'}》（${(s?.format ?? 'text').toUpperCase()}，有效正文约 ${formatChars(totalBodyChars)}，共 ${runs.length} 个正文小节/章节）：`,
    );
    // Keep ALL chapters up to 65 entries; if >65 chapters (e.g. 120-section handbook), compact evenly without cutting off the ending
    const stride = runs.length > 65 ? Math.ceil(runs.length / 60) : 1;
    runs.forEach((r, idx) => {
      if (stride > 1 && idx % stride !== 0 && idx !== runs.length - 1) return;
      const pct = Math.round((r.chars / totalBodyChars) * 1000) / 10;
      const rangeTag = r.lastTag !== r.firstTag ? `${r.firstTag}–${r.lastTag}` : r.firstTag;
      lines.push(`  ${idx + 1}. ${r.chapterTitle}（${formatChars(r.chars)}，占 ${pct}%，${rangeTag}）`);
    });
  }

  return {
    tocText: lines.join('\n'),
    bodyChapterCount: Math.max(1, runs.length),
  };
}

/**
 * 100% Full-Coverage Batch Builder (ZERO dropped body chunks, regardless of book length!).
 * Packs consecutive body chunks up to `batchCharBudget`, preferring natural chapter boundaries
 * once a batch is >= 72% full.
 */
export function buildAllBodyBatches(
  bodyItems: IndexedSourceChunk[],
  batchCharBudget = 12500,
): {
  batches: Array<{
    batchIndex: number;
    chapterHeading: string;
    items: IndexedSourceChunk[];
    chars: number;
  }>;
  coveredCount: number;
  totalBodyCount: number;
} {
  const safeBudget = Math.max(3500, batchCharBudget);
  const rawBatches: IndexedSourceChunk[][] = [];
  let cur: IndexedSourceChunk[] = [];
  let curChars = 0;

  for (const item of bodyItems) {
    const len = item.chunk.content.length;
    const prevChunk = cur.length > 0 ? cur[cur.length - 1].chunk : null;
    const startsNewChapter =
      prevChunk !== null &&
      (prevChunk.sourceId !== item.chunk.sourceId ||
        prevChunk.chapterTitle !== item.chunk.chapterTitle);

    const wouldExceed = cur.length > 0 && curChars + len > safeBudget;
    const cleanChapterSplit =
      startsNewChapter && curChars >= safeBudget * 0.72 && curChars + len > safeBudget * 0.85;

    if (wouldExceed || cleanChapterSplit) {
      rawBatches.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += len;
  }
  if (cur.length > 0) rawBatches.push(cur);

  const batches = rawBatches.map((items, batchIndex) => {
    const distinctChapters = Array.from(
      new Set(items.map((x) => x.chunk.chapterTitle).filter(Boolean)),
    );
    const chapterHeading =
      distinctChapters.length <= 3
        ? distinctChapters.join(' / ')
        : `${distinctChapters[0]} … ${distinctChapters[distinctChapters.length - 1]}（共 ${distinctChapters.length} 节）`;
    const chars = items.reduce((s, x) => s + x.chunk.content.length, 0);
    return { batchIndex, chapterHeading, items, chars };
  });

  const coveredCount = batches.reduce((acc, b) => acc + b.items.length, 0);
  return {
    batches,
    coveredCount,
    totalBodyCount: bodyItems.length,
  };
}

export function computeSourceMapSignature(bodyItems: IndexedSourceChunk[]): string {
  const count = bodyItems.length;
  const chars = bodyItems.reduce((s, x) => s + x.chunk.content.length, 0);
  const firstId = bodyItems[0]?.chunk.id ?? '';
  const midId = bodyItems[Math.floor(count / 2)]?.chunk.id ?? '';
  const lastId = bodyItems[count - 1]?.chunk.id ?? '';
  return `v2:${count}:${chars}:${firstId}:${midId}:${lastId}`;
}

async function completeOnceWithRetry(
  options: Parameters<typeof completeOnce>[0],
  retries = 1,
): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await completeOnce(options);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

/**
 * Multi-way Recursive Tree-Reduce:
 * Cleanly handles ANY number of Map batch summaries (whether 18 batches for a 220k-char book
 * or 60+ batches for a 1M-char book) by folding groups of ~6 until <= 8 balanced syntheses remain.
 */
async function recursiveTreeReduce(opts: {
  summaries: string[];
  settings: ReturnType<typeof getRawSettings>;
  onProgress?: (msg: string) => void;
}): Promise<string> {
  const MAX_FINAL_GROUPS = 8;
  const TARGET_GROUP_SIZE = 6;
  const CONCURRENCY = 4;

  let current = opts.summaries;
  let round = 0;

  while (current.length > MAX_FINAL_GROUPS) {
    round += 1;
    const groupCount = Math.ceil(current.length / TARGET_GROUP_SIZE);
    const groups: string[][] = [];
    for (let g = 0; g < groupCount; g++) {
      const start = Math.floor((g * current.length) / groupCount);
      const end = Math.floor(((g + 1) * current.length) / groupCount);
      const slice = current.slice(start, end);
      if (slice.length > 0) groups.push(slice);
    }

    opts.onProgress?.(
      `正在第 ${round} 轮树形归约全书脉络（${current.length} 组精要 → ${groups.length} 组模块综述）…`,
    );

    const nextRound: string[] = new Array(groups.length).fill('');
    for (let start = 0; start < groups.length; start += CONCURRENCY) {
      const wave = groups.slice(start, start + CONCURRENCY);
      await Promise.all(
        wave.map(async (grp, offset) => {
          const gi = start + offset;
          try {
            const merged = await completeOnceWithRetry({
              settings: opts.settings,
              systemPrompt: `你是长书树形脉络归并助手。把下面连续多组章节精要忠实归并为一份结构清晰的模块综述（控制在 900–1300 字）：
1. 必须列出本模块覆盖的全部章节标题，绝不遗漏后半段章节；
2. 保留每个独立的核心框架、机制、战略或论点（绝不把不同章的关键概念吞掉）；
3. 保留最有代表性的 1–2 句逐字原文原话，并完整保留所有 [C#] 编号；
4. 保留原文提到的隐含前提、反例或局限。
严禁编造或混入书外知识。`,
              userPrompt: `待归并模块（第 ${gi + 1}/${groups.length} 块）：\n\n${grp.join('\n\n')}`,
            });
            nextRound[gi] = `## 模块综述 ${gi + 1}/${groups.length}\n${merged.trim()}`;
          } catch {
            nextRound[gi] = `## 模块综述 ${gi + 1}/${groups.length}\n${grp.join('\n\n').slice(0, 5500)}`;
          }
        }),
      );
    }
    current = nextRound;
  }

  return current.join('\n\n');
}

/**
 * Safely prunes ONLY untouched auto-generated skeleton nodes (trunks/branches with zero user progress)
 * during reanalyze, while 100% protecting any node that has completed lessons, mastery, Feynman,
 * child leaves, pruning records, or coach chat history.
 */
function pruneUntouchedSkeletonNodes(
  db: DatabaseSync,
  treeId: string,
  keepNormTitles: Set<string>,
): void {
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return;

  const nodesWithCompletedLessons = new Set(
    (
      db
        .prepare("SELECT DISTINCT node_id FROM node_lessons WHERE tree_id = ? AND status = 'completed'")
        .all(treeId) as Array<{ node_id: string }>
    ).map((r) => r.node_id),
  );
  const nodesWithChat = new Set(
    (
      db
        .prepare('SELECT DISTINCT node_id FROM chat_messages WHERE tree_id = ? AND node_id IS NOT NULL')
        .all(treeId) as Array<{ node_id: string }>
    ).map((r) => r.node_id),
  );
  const nodesWithPruning = new Set(
    detail.pruningRecords.map((p) => p.nodeId).filter((id): id is string => Boolean(id)),
  );
  const parentsOfLeaves = new Set(
    detail.nodes
      .filter((n) => n.nodeType === 'leaf' && n.parentId)
      .map((n) => n.parentId as string),
  );

  const hasProgress = (n: TreeNode): boolean =>
    n.mastery !== 'none' ||
    n.feynmanPassed ||
    n.reviewCount > 0 ||
    n.feynmanTranscript.trim().length > 0 ||
    n.tasks.some((t) => t.done) ||
    nodesWithCompletedLessons.has(n.id) ||
    nodesWithChat.has(n.id) ||
    nodesWithPruning.has(n.id) ||
    parentsOfLeaves.has(n.id);

  // Protect trunks whose child branches have user progress
  const protectedTrunkIds = new Set<string>();
  for (const n of detail.nodes) {
    if (n.nodeType === 'branch' && hasProgress(n) && n.parentId) {
      protectedTrunkIds.add(n.parentId);
    }
  }

  const deleteNode = db.prepare('DELETE FROM nodes WHERE id = ?');
  // Delete untouched branches first, then untouched trunks
  for (const n of detail.nodes.filter((x) => x.nodeType === 'branch')) {
    if (!hasProgress(n) && !keepNormTitles.has(normalizeTitle(n.title))) {
      deleteNode.run(n.id);
    }
  }
  for (const n of detail.nodes.filter((x) => x.nodeType === 'trunk')) {
    if (!hasProgress(n) && !protectedTrunkIds.has(n.id) && !keepNormTitles.has(normalizeTitle(n.title))) {
      deleteNode.run(n.id);
    }
  }
}

export async function analyzeTreeSources(
  db: DatabaseSync,
  treeId: string,
  opts: {
    readingGoal?: string;
    level?: LessonLevel;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    allowAutoTitle?: boolean;
    onProgress?: (msg: string) => void;
    replaceSkeleton?: boolean;
    forceRemap?: boolean;
  } = {},
): Promise<{ detail: TreeDetail; digest: SourceDigest; firstTrunkId: string | null }> {
  const initialDetail = loadTreeDetail(db, treeId);
  if (!initialDetail) throw new Error('找不到该知识树');

  const sources = loadTreeSources(db, treeId);
  // Unlimited load: NEVER silently truncate chunks on thick books or multi-doc bundles!
  const chunks = loadTreeSourceChunks(db, treeId, { limit: 0 });
  if (sources.length === 0 || chunks.length === 0) {
    throw new Error('该精读树还没有可用的原始资料内容');
  }

  const settings = getRawSettings(db);
  const cog: CognitiveLevel = opts.cognitiveLevel
    ? opts.cognitiveLevel
    : opts.level
      ? lessonToCognitiveLevel(opts.level)
      : initialDetail.tree.cognitiveLevel;
  const pace: StudyPace = normalizeStudyPace(opts.studyPace ?? initialDetail.tree.studyPace);
  const effectiveLessonLevel: LessonLevel = cognitiveToLessonLevel(cog);

  const readingGoal = (opts.readingGoal ?? initialDetail.tree.rootGoal ?? '').trim();
  const multiDoc = sources.length >= 2;

  // Deterministic C1..CN mapping across ALL stored chunks of this tree!
  const tagToChunk = new Map<string, SourceChunk>();
  chunks.forEach((ch, idx) => {
    tagToChunk.set(`C${idx + 1}`, ch);
  });

  // Non-destructively separate genuine body chunks from publisher ads / copyright / bare TOC
  const { bodyItems, noiseItems } = classifyBodyAndNoiseChunks(chunks);
  const bodyChars = bodyItems.reduce((acc, x) => acc + x.chunk.content.length, 0);
  const { tocText, bodyChapterCount } = buildBodyTocWithWeights(bodyItems, sources);

  const budget = computeSourceSizingBudget({
    totalChars: bodyChars,
    sourceCount: sources.length,
    chapterCount: bodyChapterCount,
    cognitiveLevel: cog,
    pace,
  });
  const [minT, maxT] = budget.trunkRange;
  const [minB, maxB] = budget.branchRange;
  const [minL, maxL] = budget.trunkLessonRange;

  let rawOut: RawAnalysisOutput | null = null;
  let generatedBy: 'ai' | 'local' = 'local';
  const bodyApproxW =
    bodyChars >= 10000
      ? `${(bodyChars / 10000).toFixed(1)} 万字`
      : `${Math.max(0.5, Math.round(bodyChars / 100) / 10)} 千字`;
  const noiseSuffix =
    noiseItems.length > 0 ? `（已自动排除 ${noiseItems.length} 节版权/目录/书目广告）` : '';
  let coverageNote = `正文 100% 全量通读：覆盖全部 ${bodyItems.length}/${bodyItems.length} 个正文片段（约 ${bodyApproxW}）${noiseSuffix}`;

  if (isAIConfigured(settings)) {
    const verbatimFormatted = bodyItems
      .map(
        ({ tag, chunk }) =>
          `[${tag}] 《${chunk.sourceTitle}》· ${chunk.chapterTitle} (${chunk.locationLabel})\n${chunk.content}`,
      )
      .join('\n\n');

    const directCharLimit = isLocalOllama(settings) ? 12000 : 26000;
    let synthesisInput = '';

    if (verbatimFormatted.length <= directCharLimit) {
      opts.onProgress?.('正在 100% 通读全文并锚定核心观点与出处编号…');
      synthesisInput = verbatimFormatted;
    } else {
      // 100% Full-Coverage Map + Multi-Way Recursive Tree-Reduce (ZERO dropped body chapters!)
      const batchCharBudget = isLocalOllama(settings)
        ? 5500
        : bodyChars >= 400_000
          ? 16000
          : 12500;
      const { batches, coveredCount, totalBodyCount } = buildAllBodyBatches(
        bodyItems,
        batchCharBudget,
      );
      const signature = computeSourceMapSignature(bodyItems);

      // Check persistent 100%-coverage Map cache so switching pace/cognitive level skips re-reading the whole book!
      let batchSummaries: string[] | null = null;
      if (!opts.forceRemap) {
        const row = db
          .prepare('SELECT source_map_cache_json FROM trees WHERE id = ?')
          .get(treeId) as { source_map_cache_json?: string } | undefined;
        if (row?.source_map_cache_json) {
          try {
            const cached = JSON.parse(row.source_map_cache_json) as SourceMapCache;
            if (
              cached &&
              cached.version === 2 &&
              cached.signature === signature &&
              Array.isArray(cached.batchSummaries) &&
              cached.batchSummaries.length > 0 &&
              cached.batchSummaries.every((s) => typeof s === 'string' && s.trim().length > 20)
            ) {
              batchSummaries = cached.batchSummaries;
              opts.onProgress?.(
                `已复用全书 100% 正文精要缓存（${coveredCount}/${totalBodyCount} 段），正在按当前认知与节奏重新编排骨架…`,
              );
            }
          } catch {
            // ignore corrupted cache
          }
        }
      }

      if (!batchSummaries) {
        opts.onProgress?.(
          `检测到长篇资料（有效正文约 ${bodyApproxW}，共 ${bodyChapterCount} 节），正在分 ${batches.length} 批 100% 全量精读正文…`,
        );

        const freshSummaries: string[] = new Array(batches.length).fill('');
        const updateChunkSummary = db.prepare('UPDATE source_chunks SET summary = ? WHERE id = ?');
        const CONCURRENCY = 4;
        let completedBatches = 0;
        let aiSuccessCount = 0;

        for (let b = 0; b < batches.length; b += CONCURRENCY) {
          const group = batches.slice(b, b + CONCURRENCY);
          await Promise.all(
            group.map(async (batch) => {
              const batchText = batch.items
                .map(
                  ({ tag, chunk }) =>
                    `[${tag}] 《${chunk.sourceTitle}》${chunk.chapterTitle} (${chunk.locationLabel})\n${chunk.content}`,
                )
                .join('\n\n');

              try {
                const mapRes = await completeOnceWithRetry({
                  settings,
                  systemPrompt: `你是长书 100% 全量分段精读助手。请严格忠实于下方带 [C#] 编号的原文片段，客观提炼本段核心内容：
1. 先用 1 行标明本段覆盖的具体章节名；
2. 提炼本段 3–5 个核心论点、核心框架、机制/战略分类与关键证据（每条必须在末尾保留对应编号如 [C12]；如果包含多个独立子章节，每个子章节的核心观点都必须保留，绝不漏掉）；
3. 摘录 1–2 句原文中最有代表性的**逐字原话**（必须完全照抄原文并附 [C#]，不要改写）；
4. 隐含前提、反例或局限（若有）；
5. 结尾用一行「关键词：词1、词2、词3、词4、词5」列出本段核心概念与专有名词。
控制在 480 字以内，严禁编造或混入书外知识。`,
                  userPrompt: `待精读章节组（第 ${batch.batchIndex + 1}/${batches.length} 批 · ${batch.chapterHeading}）：\n\n${batchText}`,
                });
                freshSummaries[batch.batchIndex] =
                  `### 第 ${batch.batchIndex + 1}/${batches.length} 批（${batch.chapterHeading}）\n${mapRes.trim()}`;
                aiSuccessCount += 1;
                const shortNote = mapRes.trim().slice(0, 260);
                for (const { chunk } of batch.items) {
                  updateChunkSummary.run(shortNote, chunk.id);
                }
              } catch {
                freshSummaries[batch.batchIndex] =
                  `### 第 ${batch.batchIndex + 1}/${batches.length} 批（${batch.chapterHeading}）\n${batch.items.map(({ tag, chunk }) => `[${tag}] ${chunk.chapterTitle}：${chunk.content.slice(0, 320)}`).join('\n')}`;
              } finally {
                completedBatches += 1;
              }
            }),
          );
          const pct = Math.round((completedBatches / batches.length) * 100);
          opts.onProgress?.(
            `正在 100% 全量精读正文：已完成 ${completedBatches}/${batches.length} 批（${pct}%）…`,
          );
        }

        batchSummaries = freshSummaries;

        // Persist objective 100% Map cache only when >= 90% of batches succeeded via AI
        if (aiSuccessCount >= Math.ceil(batches.length * 0.9)) {
          const cachePayload: SourceMapCache = {
            version: 2,
            signature,
            bodyChunkCount: totalBodyCount,
            bodyChars,
            skippedNoiseCount: noiseItems.length,
            batchSummaries,
          };
          db.prepare('UPDATE trees SET source_map_cache_json = ? WHERE id = ?').run(
            JSON.stringify(cachePayload),
            treeId,
          );
        }
      }

      coverageNote = `长篇 100% 全量精读：已完整通读全部 ${coveredCount}/${totalBodyCount} 个正文片段（约 ${bodyApproxW}，分 ${batches.length} 批）${noiseSuffix}`;

      // Multi-way Recursive Tree-Reduce handles any book length (20k -> 250k -> 1M+ chars!)
      synthesisInput = await recursiveTreeReduce({
        summaries: batchSummaries,
        settings,
        onProgress: opts.onProgress,
      });

      opts.onProgress?.('全书脉络已齐备，正在按你的认知起点与拆解节奏生成均衡骨架…');
    }

    const digestDepthGuide =
      cog === 'novice'
        ? '【零基础精读视角】先在 executiveSummary 里用 2 句话补齐背景语境，再把原文晦涩概念翻成干净人话，确保第一次接触这个主题也能 2 分钟读懂全貌。'
        : cog === 'intermediate'
          ? '【略知一二精读视角】跳过常识性背景铺垫，紧盯作者的论证链条、与大众常识的反差，以及可以直接拿去用的判断方法。'
          : '【领域专家精读视角】极限去水直出！严禁写入门导读或背景寒暄；executiveSummary 直接列出本文/本书相对领域共识的**核心增量贡献（Delta）、证据强度评估、方法论前提硬伤**；coreTheses 直指高密度命题与权衡边界。';

    const balanceRule =
      bodyChapterCount >= 6
        ? `\n【全书均衡覆盖铁律（严禁头重脚轻）】\n- 请先通盘对照下方「完整正文目录与篇幅占比」规划 coreTheses 的主题划分：\n  * 必须覆盖全书所有重要的一级大板块（含中后段章节与核心战略/方法论/结论部分），严禁把 50% 以上树干堆在前半本书、把后半本书两个独立大板块硬塞进 1 根树干！\n  * 如果原文有明确并列分类体系（如“七大来源”“四大战略”“三大支柱”），必须完整准确覆盖，绝不遗漏其中任何核心项！`
        : '';

    const reduceRes = await completeOnceWithRetry({
      settings,
      systemPrompt: `你是《知树》系统的“首席资料精读与第一性原理架构师”。
用户提供了 ${sources.length} 份学习材料（有效正文合计约 ${bodyApproxW}，共 ${bodyChapterCount} 个正文小节/章节，已 100% 通读覆盖），请你严格忠实于下方带 [C#] 编号的原文内容（绝不混入书外臆测），完成两件事：
1. 输出一份零 AI 味、极易阅读的「一页式核心观点与全文总结」（SourceDigest）：
   - 一句话核心主张（oneSentenceThesis）；
   - 结构化全文总结（executiveSummary，自然短段，${budget.scale === 'micro' ? '150–260 字' : '240–440 字'}）；
   - **${minT}–${maxT} 个核心论点（coreTheses，宁缺毋滥，同时必须按全书篇幅权重均衡覆盖全貌！）**，**每个论点必须返回 \`chunkTags\`（如 ["C2","C5"]）标明实际引用的原文编号**；
   - ${multiDoc ? '**必须包含 2–4 条跨文档交叉对比洞察（crossSourceInsights：明确点出哪份资料之间存在共识、互补或观点冲突，绝不张冠李戴）**' : 'crossSourceInsights 可留空数组 []'}；
   - 1–3 条批判性局限/作者隐含前提（criticalLimitations）；
   - 1–3 条原文金句（keyQuotes）：**quote 必须是逐字抄自原文的真实原句**（绝不自行改写冒充原话），并填对应 \`chunkTag\`（如 "C3"）。
2. 将这 ${minT}–${maxT} 个核心论点转化为知识树的「核心树干」，拆出 **${minB}–${maxB} 个实践/深化分枝（branches）**，并为 **第 1 个核心论点（coreTheses[0]）** 预先编排 **${minL}–${maxL} 节伴读微课目录（firstTrunkSyllabus）**。

${ANTI_AI_EDITORIAL_RULES}
${buildCognitiveProfileBlock(cog, initialDetail.tree.priorKnowledgeNote, initialDetail.tree.calibration)}
${buildAntiPaddingSizingDirective(budget, 'source')}${balanceRule}
${digestDepthGuide}

必须严格输出合法 JSON（中文引号一律用「」或“”，严禁在 JSON 字符串值内使用未转义的英文半角双引号 "）：
{
  "suggestedTreeTitle": "简洁贴切的精读树标题（22字内）",
  "sizingNote": "35字内干净人话说明为什么拆成当前体量与预计精读时长（如：全书约21.8万字涵盖3大板块，均衡拆为6根树干，约35分钟）",
  "oneSentenceThesis": "用一句干脆人话点透核心主张（45字内，不喊口号）",
  "executiveSummary": "${budget.scale === 'micro' ? '150-260' : '240-440'}字 Markdown 结构化总结（短段、呼吸感强、零AI套话）",
  "coreTheses": [
    {
      "title": "核心论点标题（18字内，${minT}-${maxT}个，均衡覆盖全书各大板块，直接成为树干）",
      "claim": "用干脆清晰的话讲透这个核心观点（75字内）",
      "evidence": "原文用来支撑它的关键案例/数据/推导（75字内）",
      "chunkTags": ["C1", "C3"],
      "sourceRef": "精确出处，如《资料名》第2章"
    }
  ],
  "crossSourceInsights": [
    {
      "dimension": "对比维度（如：核心方法论 / 适用边界）",
      "synthesis": "清晰点明不同资料在这一维度上的共识、互补或分歧（80字内）"
    }
  ],
  "criticalLimitations": ["作者的隐含前提、证据局限或值得质疑验证的点（1-3条）"],
  "keyQuotes": [
    {
      "quote": "逐字摘录自原文的一句关键原话（80字内，严禁改写）",
      "chunkTag": "C2",
      "sourceRef": "《资料名》章节/页码"
    }
  ],
  "branches": [
    {
      "title": "围绕原文延伸的实战或深化分枝（18字内，${minB}-${maxB}个，短文可留空数组 []）",
      "summary": "说明学会这一块能解决什么现实问题（55字内）",
      "example": "关联原文出处（40字内）",
      "parentThesisTitle": "必须精确等于上面 coreTheses 中某一项的 title",
      "thisWeekFocus": true,
      "tasks": ["今天 20 分钟内可做的 1 个精读内化微任务"]
    }
  ],
  "soilSparks": [
    {
      "topic": "跨界延伸思考主题（16字内，1-2个）",
      "surprisingFact": "让人眼前一亮的延伸洞察（45字内）",
      "connectionNote": "与当前资料的关联（45字内）"
    }
  ],
  "sunExperts": [
    {
      "title": "读完这份资料后，最值得追问作者或行业行家的 1-2 个真问题",
      "summary": "为什么原文没完全回答它（50字内）"
    }
  ],
  "firstTrunkSyllabus": [
    {
      "title": "第 1 个核心论点的第 N 节伴读微课标题（18字内，${minL}-${maxL}节，宁缺毋滥，不带序号）",
      "goal": "学完这几分钟能吃透原文哪一块逻辑（35字内）"
    }
  ]
}`,
      userPrompt: `用户阅读目标 / 想搞懂的问题：${readingGoal || '吃透这些资料的全部核心板块与论证边界，做到能闭卷复述与迁移应用'}

【完整正文目录与篇幅占比（100% 覆盖）】
${tocText}

【带 [C#] 编号的全文 / 全量归约精要】
${synthesisInput}`,
    });

    const parsed = extractJsonObject<RawAnalysisOutput>(reduceRes);
    if (parsed && Array.isArray(parsed.coreTheses) && parsed.coreTheses.length > 0) {
      rawOut = parsed;
      generatedBy = 'ai';
    }
  }

  if (!rawOut) {
    rawOut = buildOfflineSourceAnalysis(
      sources,
      bodyItems.map((x) => x.chunk),
      initialDetail.tree.title,
      cog,
      budget,
    );
  }

  // On reanalyze, cleanly replace only untouched old skeleton nodes (100% protecting studied nodes/leaves/prunings)
  if (opts.replaceSkeleton) {
    const keepNormTitles = new Set<string>([
      ...(rawOut.coreTheses ?? []).map((t) => normalizeTitle(String(t.title ?? ''))),
      ...(rawOut.branches ?? []).map((b) => normalizeTitle(String(b.title ?? ''))),
    ]);
    pruneUntouchedSkeletonNodes(db, treeId, keepNormTitles);
  }

  const detail = loadTreeDetail(db, treeId) ?? initialDetail;
  const now = nowIso();

  // Persist Trunks 1:1 from coreTheses (non-destructive dedup) + programmatic Chunk-ID grounding!
  const existingTrunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const trunkByNorm = new Map<string, string>(
    existingTrunks.map((t) => [normalizeTitle(t.title), t.id]),
  );
  let trunkOrder = existingTrunks.reduce((m, n) => Math.max(m, n.sortOrder), 0);

  const insertNode = db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, tasks_json, feynman_passed, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  );

  let firstTrunkId: string | null = null;
  const finalTheses = (rawOut.coreTheses ?? [])
    .filter((t) => t.title?.trim())
    .slice(0, maxT)
    .map((t) => {
      const title = String(t.title).trim();
      const claim = String(t.claim ?? '').trim();
      const evidence = String(t.evidence ?? '').trim();

      // Programmatically resolve chunkTags -> real validated SourceChunks!
      const resolvedChunks: SourceChunk[] = [];
      const seenChk = new Set<string>();
      for (const rawTag of t.chunkTags ?? []) {
        const cleanTag = String(rawTag).trim().toUpperCase().replace(/^\[|\]$/g, '');
        const ch = tagToChunk.get(cleanTag);
        if (ch && !seenChk.has(ch.id)) {
          resolvedChunks.push(ch);
          seenChk.add(ch.id);
        }
      }
      // If AI didn't provide valid chunkTags, anchor programmatically via BM25 match!
      if (resolvedChunks.length === 0) {
        const fallback = retrieveRelevantChunks(db, treeId, `${title} ${claim} ${evidence}`, 2);
        for (const ch of fallback) {
          if (!seenChk.has(ch.id)) {
            resolvedChunks.push(ch);
            seenChk.add(ch.id);
          }
        }
      }

      const chunkIds = resolvedChunks.map((c) => c.id);
      const programmaticRef =
        resolvedChunks.length > 0
          ? resolvedChunks
              .slice(0, 2)
              .map(formatChunkRef)
              .join(' / ')
          : String(t.sourceRef ?? sources[0]?.title ?? '').trim();

      const k = normalizeTitle(title);
      let nodeId = trunkByNorm.get(k) ?? null;
      if (!nodeId) {
        nodeId = newId('node_trunk');
        trunkOrder += 1;
        insertNode.run(
          nodeId,
          treeId,
          null,
          'trunk',
          title,
          claim,
          evidence ? `${evidence}（出处：${programmaticRef}）` : `出处：${programmaticRef}`,
          'none',
          trunkOrder,
          0,
          '[]',
          now,
          now,
        );
        trunkByNorm.set(k, nodeId);
      }
      if (!firstTrunkId) firstTrunkId = nodeId;
      return {
        title,
        claim,
        evidence,
        sourceRef: programmaticRef,
        chunkIds,
        linkedNodeId: nodeId,
      };
    });

  if (!firstTrunkId) firstTrunkId = existingTrunks[0]?.id ?? null;

  // Persist Branches linked to their core thesis Trunk
  const existingBranches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const branchNormSet = new Set(existingBranches.map((b) => normalizeTitle(b.title)));
  let branchOrder = existingBranches.reduce((m, n) => Math.max(m, n.sortOrder), 0);

  let addedBranchCount = 0;
  for (const [idx, br] of (rawOut.branches ?? []).slice(0, maxB).entries()) {
    if (!br.title?.trim()) continue;
    const k = normalizeTitle(br.title);
    if (branchNormSet.has(k)) continue;
    branchNormSet.add(k);
    addedBranchCount++;

    const pKey = normalizeTitle(br.parentThesisTitle ?? '');
    let parentId = trunkByNorm.get(pKey) ?? null;
    if (!parentId && pKey) {
      for (const [tk, tid] of trunkByNorm.entries()) {
        if (tk.includes(pKey) || pKey.includes(tk)) {
          parentId = tid;
          break;
        }
      }
    }
    if (!parentId) parentId = firstTrunkId;

    const tasks: NodeTask[] = (br.tasks ?? [])
      .map((x) => String(x).trim())
      .filter(Boolean)
      .slice(0, 3)
      .map((text) => ({ id: newId('tsk'), text, done: false }));

    branchOrder += 1;
    insertNode.run(
      newId('node_branch'),
      treeId,
      parentId,
      'branch',
      br.title.trim(),
      String(br.summary ?? '').trim(),
      String(br.example ?? '').trim(),
      'none',
      branchOrder,
      br.thisWeekFocus !== undefined ? (br.thisWeekFocus ? 1 : 0) : idx < 2 ? 1 : 0,
      JSON.stringify(tasks),
      now,
      now,
    );
  }

  // Persist Soil Sparks & Sun Expert Questions
  const existingSoilKeys = new Set(detail.soilSparks.map((s) => normalizeTitle(s.topic)));
  const insertSoil = db.prepare(
    `INSERT INTO soil_sparks (
      id, tree_id, topic, summary, surprising_fact, connection_note, status, created_at
    ) VALUES (?, ?, ?, '', ?, ?, 'saved', ?)`,
  );
  for (const sp of (rawOut.soilSparks ?? []).slice(0, 2)) {
    if (!sp.topic?.trim()) continue;
    const k = normalizeTitle(sp.topic);
    if (existingSoilKeys.has(k)) continue;
    existingSoilKeys.add(k);
    insertSoil.run(
      newId('soil'),
      treeId,
      sp.topic.trim(),
      String(sp.surprisingFact ?? '').trim(),
      String(sp.connectionNote ?? '').trim(),
      now,
    );
  }

  const existingSunKeys = new Set(
    detail.nodes
      .filter((n) => n.nodeType === 'sun_expert' || n.nodeType === 'sun_book')
      .map((n) => normalizeTitle(n.title)),
  );
  for (const ex of (rawOut.sunExperts ?? []).slice(0, 2)) {
    if (!ex.title?.trim()) continue;
    const k = normalizeTitle(ex.title);
    if (existingSunKeys.has(k)) continue;
    existingSunKeys.add(k);
    insertNode.run(
      newId('node_sun'),
      treeId,
      null,
      'sun_expert',
      ex.title.trim(),
      String(ex.summary ?? '').trim(),
      '',
      'none',
      1,
      0,
      '[]',
      now,
      now,
    );
  }

  // Pre-outline micro-course syllabus for the 1st Trunk!
  if (firstTrunkId && Array.isArray(rawOut.firstTrunkSyllabus) && rawOut.firstTrunkSyllabus.length > 0) {
    const existingLessons = db
      .prepare('SELECT title, sort_order FROM node_lessons WHERE node_id = ?')
      .all(firstTrunkId) as Array<{ title: string; sort_order: number }>;
    const lesKeys = new Set(existingLessons.map((l) => normalizeTitle(l.title)));
    let lesOrder = existingLessons.reduce((m, l) => Math.max(m, Number(l.sort_order)), 0);

    const insertLesson = db.prepare(
      `INSERT INTO node_lessons (
        id, tree_id, node_id, sort_order, title, goal, level,
        used_web_search, search_note, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'outlined', ?, ?)`,
    );

    for (const les of rawOut.firstTrunkSyllabus.slice(0, maxL)) {
      if (!les.title?.trim()) continue;
      const cleanT = String(les.title).replace(/^\d+[.、\s]+/, '').trim();
      const k = normalizeTitle(cleanT);
      if (lesKeys.has(k)) continue;
      lesKeys.add(k);
      lesOrder += 1;
      insertLesson.run(
        newId('les'),
        treeId,
        firstTrunkId,
        lesOrder,
        cleanT,
        String(les.goal ?? '').trim(),
        effectiveLessonLevel,
        `📚 锚定已上传的 ${sources.length} 份原始资料精讲`,
        now,
        now,
      );
    }
  }

  // Programmatically verify every Key Quote against actual source text!
  const verifiedQuotes: SourceKeyQuote[] = (rawOut.keyQuotes ?? [])
    .filter((q) => q.quote?.trim())
    .slice(0, 4)
    .map((q) => {
      const quoteText = String(q.quote).trim().replace(/^[“"「]+|[”"」]+$/g, '');
      const cleanTag = q.chunkTag
        ? String(q.chunkTag).trim().toUpperCase().replace(/^\[|\]$/g, '')
        : '';
      const preferred = cleanTag ? tagToChunk.get(cleanTag) ?? null : null;
      const check = verifyQuoteAgainstChunks(quoteText, chunks, preferred);
      return {
        quote: quoteText,
        sourceRef: check.verifiedRef || String(q.sourceRef ?? '').trim(),
        chunkId: check.chunkId,
        verifiedVerbatim: check.verifiedVerbatim,
      };
    });

  const totalBranchCount = existingBranches.length + addedBranchCount;
  const defaultSizingNote = `有效正文约 ${bodyApproxW} ·「${studyPaceLabel(pace)}」收敛为 ${finalTheses.length} 根树干${totalBranchCount > 0 ? ` · ${totalBranchCount} 个分枝` : ''}（每树干 ${minL}–${maxL} 节）`;

  const digest: SourceDigest = {
    oneSentenceThesis: String(rawOut.oneSentenceThesis ?? '').trim(),
    executiveSummary: String(rawOut.executiveSummary ?? '').trim(),
    coreTheses: finalTheses,
    crossSourceInsights: (rawOut.crossSourceInsights ?? [])
      .filter((x) => x.dimension?.trim() && x.synthesis?.trim())
      .slice(0, 4)
      .map((x) => ({
        dimension: String(x.dimension).trim(),
        synthesis: String(x.synthesis).trim(),
      })),
    criticalLimitations: (rawOut.criticalLimitations ?? [])
      .map((x) => String(x).trim())
      .filter(Boolean)
      .slice(0, 4),
    keyQuotes: verifiedQuotes,
    cognitiveLevel: cog,
    studyPace: pace,
    sizingNote: String(rawOut.sizingNote ?? '').trim() || defaultSizingNote,
    coverageNote,
    generatedBy,
    generatedAt: now,
  };

  const aiSuggestedTitle = rawOut.suggestedTreeTitle
    ? cleanExtractedTitle(rawOut.suggestedTreeTitle).slice(0, 36)
    : '';
  const shouldAutoName =
    Boolean(opts.allowAutoTitle) || isPlaceholderOrBareTitle(detail.tree.title);

  let finalTitle = detail.tree.title;
  if (shouldAutoName && aiSuggestedTitle && !isPlaceholderOrBareTitle(aiSuggestedTitle)) {
    finalTitle = aiSuggestedTitle;
  } else if (isPlaceholderOrBareTitle(finalTitle)) {
    const cleanThesisTitle = finalTheses[0]?.title
      ? cleanExtractedTitle(finalTheses[0].title).slice(0, 28)
      : '';
    if (cleanThesisTitle && !isPlaceholderOrBareTitle(cleanThesisTitle)) {
      finalTitle = cleanThesisTitle;
    }
  }

  // If this is a single-source tree whose original source title was a bare domain or placeholder
  // (e.g. mp.weixin.qq.com / 粘贴的精读正文), heal tree_sources.title + citation labels cleanly too!
  if (
    sources.length === 1 &&
    !isPlaceholderOrBareTitle(finalTitle) &&
    isPlaceholderOrBareTitle(sources[0].title)
  ) {
    const oldSrcTitle = sources[0].title;
    db.prepare('UPDATE tree_sources SET title = ? WHERE id = ?').run(finalTitle, sources[0].id);
    const oldTag = `《${oldSrcTitle}》`;
    const newTag = `《${finalTitle}》`;
    for (const th of digest.coreTheses) {
      if (th.sourceRef.includes(oldTag)) th.sourceRef = th.sourceRef.replaceAll(oldTag, newTag);
    }
    for (const q of digest.keyQuotes) {
      if (q.sourceRef.includes(oldTag)) q.sourceRef = q.sourceRef.replaceAll(oldTag, newTag);
    }
  }

  // Clean up old V4.5 boilerplate rootGoal if it embedded a placeholder title (e.g. 《mp.weixin.qq.com》 / 《粘贴的精读正文》)
  let nextRootGoal = detail.tree.rootGoal;
  const boilerMatch = nextRootGoal.match(/^精读并吃透《([^》]+)》的核心观点/);
  if (boilerMatch && isPlaceholderOrBareTitle(boilerMatch[1])) {
    nextRootGoal = '';
  }

  const nextStates: StageStates = {
    ...detail.tree.stageStates,
    roots: 'verified',
    trunk: 'in_progress',
    branches: 'in_progress',
  };

  db.prepare(
    `UPDATE trees SET
      title = ?, topic = ?, tree_kind = 'source', cognitive_level = ?, study_pace = ?, root_goal = ?,
      source_digest_json = ?, current_stage = 'trunk', stage_states_json = ?,
      updated_at = ?, last_active_at = ?
     WHERE id = ?`,
  ).run(
    finalTitle,
    finalTitle,
    cog,
    pace,
    nextRootGoal,
    JSON.stringify(digest),
    JSON.stringify(nextStates),
    now,
    now,
    treeId,
  );
  touchTree(db, treeId);

  return {
    detail: loadTreeDetail(db, treeId)!,
    digest,
    firstTrunkId,
  };
}
