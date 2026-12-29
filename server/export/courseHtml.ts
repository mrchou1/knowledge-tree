import type { DatabaseSync } from 'node:sqlite';
import katex from 'katex';
import { mapLessonRow, mapSourceChunkRow } from '../db/client.js';
import { loadTreeDetail } from '../routes/trees.js';
import {
  extractMermaidBlocks,
  mermaidBlockKey,
  sanitizeLatexExpr,
  splitTextWithGlossary,
  tokenizeInlineMarkdown,
} from '../../shared/markdownHelpers.js';
import {
  lessonToCognitiveLevel,
  type CourseExportMermaidItem,
  type CourseExportMeta,
  type LessonGlossaryTerm,
  type NodeLesson,
  type SourceChunk,
  type TreeDetail,
  type TreeNode,
} from '../../shared/types.js';

export interface CourseNodeChapter {
  node: TreeNode;
  group: 'trunk' | 'branch';
  parentTrunkTitle: string | null;
  lessons: NodeLesson[];
}

export interface CourseExportBundle {
  detail: TreeDetail;
  chapters: CourseNodeChapter[];
  generatedLessonCount: number;
  totalLessonCount: number;
  outlinedLessonCount: number;
  missingSyllabusNodeCount: number;
  totalStudyNodeCount: number;
  referencedChunks: Record<string, SourceChunk>;
  mermaidBlocks: CourseExportMermaidItem[];
  estimatedChars: number;
}

function escHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escAttr(input: string): string {
  return escHtml(input).replace(/\n/g, '&#10;');
}

function sanitizeSvgMarkup(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('<svg') || !trimmed.includes('</svg>')) return null;
  // Strip any script tags, foreignObject scripts, inline event handlers, or javascript: URLs
  const cleaned = trimmed
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '');
  if (!cleaned.startsWith('<svg') || !cleaned.includes('</svg>')) return null;
  return cleaned;
}

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function levelBadgeLabel(level: NodeLesson['level']): string {
  if (level === 'advanced') return '专家深研';
  if (level === 'intermediate') return '略知一二';
  return '零基础';
}

/**
 * Collects all generated course content for a tree strictly excluding:
 * - ungenerated (outlined) lessons
 * - red-team audits
 * - check quizzes
 * - personal notes
 */
export function collectCourseExportBundle(
  db: DatabaseSync,
  treeId: string,
): CourseExportBundle | null {
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return null;

  const trunkNodes = detail.nodes
    .filter((n) => n.nodeType === 'trunk')
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const branchNodes = detail.nodes
    .filter((n) => n.nodeType === 'branch')
    .sort((a, b) => {
      if (a.thisWeekFocus !== b.thisWeekFocus) return a.thisWeekFocus ? -1 : 1;
      return a.sortOrder - b.sortOrder;
    });
  const trunkTitleById = new Map(trunkNodes.map((t) => [t.id, t.title]));

  const totalRow = db
    .prepare('SELECT COUNT(*) as cnt FROM node_lessons WHERE tree_id = ?')
    .get(treeId) as { cnt: number };
  const totalLessonCount = Number(totalRow?.cnt ?? 0);

  const generatedRows = db
    .prepare(
      `SELECT * FROM node_lessons
       WHERE tree_id = ?
         AND status != 'outlined'
         AND LENGTH(TRIM(content_md)) > 0
       ORDER BY sort_order ASC, created_at ASC`,
    )
    .all(treeId) as Array<Record<string, unknown>>;

  const lessonsByNode = new Map<string, NodeLesson[]>();
  for (const row of generatedRows) {
    const lesson = mapLessonRow(row);
    // Strip excluded fields defensively so they can never leak into exported artifacts
    lesson.redTeamAudit = null;
    lesson.checkQuiz = null;
    const list = lessonsByNode.get(lesson.nodeId) ?? [];
    list.push(lesson);
    lessonsByNode.set(lesson.nodeId, list);
  }

  const allOrdered: Array<{ node: TreeNode; group: 'trunk' | 'branch' }> = [
    ...trunkNodes.map((node) => ({ node, group: 'trunk' as const })),
    ...branchNodes.map((node) => ({ node, group: 'branch' as const })),
  ];

  const totalStudyNodeCount = allOrdered.length;
  const outlinedNodeRows = db
    .prepare('SELECT DISTINCT node_id FROM node_lessons WHERE tree_id = ?')
    .all(treeId) as Array<{ node_id: string }>;
  const outlinedNodeIdSet = new Set(outlinedNodeRows.map((r) => String(r.node_id)));
  const missingSyllabusNodeCount = allOrdered.filter(
    ({ node }) => !outlinedNodeIdSet.has(node.id),
  ).length;

  const generatedLessonCount = generatedRows.length;
  const outlinedLessonCount = Math.max(0, totalLessonCount - generatedLessonCount);

  // Include nodes that have generated lessons; if 0 lessons exist yet, fall back to nodes that have generated summaries
  const chapters: CourseNodeChapter[] = [];
  for (const { node, group } of allOrdered) {
    const lessons = lessonsByNode.get(node.id) ?? [];
    if (generatedLessonCount > 0) {
      if (lessons.length === 0) continue;
    } else if (!node.summary.trim() && !node.example.trim()) {
      continue;
    }
    chapters.push({
      node,
      group,
      parentTrunkTitle:
        group === 'branch' && node.parentId ? trunkTitleById.get(node.parentId) ?? null : null,
      lessons,
    });
  }

  // Collect Mermaid blocks across digest summary + all generated lessons (deduplicated by key)
  const mermaidSeen = new Map<string, string>();
  const collectMermaidFrom = (md?: string | null) => {
    if (!md) return;
    for (const item of extractMermaidBlocks(md)) {
      if (!mermaidSeen.has(item.key)) {
        mermaidSeen.set(item.key, item.code);
      }
    }
  };

  let estimatedChars = 0;
  if (detail.tree.sourceDigest) {
    const d = detail.tree.sourceDigest;
    estimatedChars += (d.oneSentenceThesis?.length ?? 0) + (d.executiveSummary?.length ?? 0);
    collectMermaidFrom(d.executiveSummary);
  }

  const chunkIdsToFetch = new Set<string>();
  if (detail.tree.sourceDigest) {
    for (const th of detail.tree.sourceDigest.coreTheses) {
      for (const cid of th.chunkIds ?? []) chunkIdsToFetch.add(cid);
    }
    for (const q of detail.tree.sourceDigest.keyQuotes) {
      if (q.chunkId) chunkIdsToFetch.add(q.chunkId);
    }
  }

  for (const ch of chapters) {
    estimatedChars += ch.node.title.length + ch.node.summary.length;
    for (const les of ch.lessons) {
      estimatedChars +=
        les.title.length +
        les.tldr.length +
        les.contentMd.length +
        les.projectExample.length +
        les.misconception.length +
        les.analogyBoundary.length;
      collectMermaidFrom(les.contentMd);
      collectMermaidFrom(les.projectExample);
      collectMermaidFrom(les.misconception);
      for (const cid of les.sourceChunkIds) chunkIdsToFetch.add(cid);
    }
  }

  const referencedChunks: Record<string, SourceChunk> = {};
  if (chunkIdsToFetch.size > 0) {
    const ids = Array.from(chunkIdsToFetch);
    const sourceTitleMap = new Map((detail.sources ?? []).map((s) => [s.id, s.title]));
    // Batch query in chunks of 200 to stay comfortably under SQLite parameter limits
    for (let offset = 0; offset < ids.length; offset += 200) {
      const slice = ids.slice(offset, offset + 200);
      const placeholders = slice.map(() => '?').join(',');
      const rows = db
        .prepare(`SELECT * FROM source_chunks WHERE tree_id = ? AND id IN (${placeholders})`)
        .all(treeId, ...slice) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const mapped = mapSourceChunkRow({
          ...r,
          source_title: sourceTitleMap.get(String(r.source_id ?? '')) ?? '',
        });
        referencedChunks[mapped.id] = mapped;
      }
    }
  }

  const mermaidBlocks: CourseExportMermaidItem[] = Array.from(mermaidSeen.entries()).map(
    ([key, code]) => ({ key, code }),
  );

  return {
    detail,
    chapters,
    generatedLessonCount,
    totalLessonCount,
    outlinedLessonCount,
    missingSyllabusNodeCount,
    totalStudyNodeCount,
    referencedChunks,
    mermaidBlocks,
    estimatedChars,
  };
}

export function buildCourseExportMeta(
  db: DatabaseSync,
  treeId: string,
): CourseExportMeta | null {
  const bundle = collectCourseExportBundle(db, treeId);
  if (!bundle) return null;
  return {
    treeId: bundle.detail.tree.id,
    treeTitle: bundle.detail.tree.title,
    generatedLessonCount: bundle.generatedLessonCount,
    totalLessonCount: bundle.totalLessonCount,
    outlinedLessonCount: bundle.outlinedLessonCount,
    missingSyllabusNodeCount: bundle.missingSyllabusNodeCount,
    totalStudyNodeCount: bundle.totalStudyNodeCount,
    nodeCountWithLessons: bundle.chapters.filter((c) => c.lessons.length > 0).length,
    hasDigest: Boolean(bundle.detail.tree.sourceDigest),
    estimatedChars: bundle.estimatedChars,
    mermaidBlocks: bundle.mermaidBlocks,
  };
}

interface OfflineMdRenderOptions {
  mermaidSvgs?: Record<string, string>;
  glossary?: LessonGlossaryTerm[];
  enableGlossary?: boolean;
  sourceChunkIds?: string[];
  referencedChunks?: Record<string, SourceChunk>;
}

function renderKatexMathMl(rawExpr: string, displayMode: boolean): string {
  const clean = sanitizeLatexExpr(rawExpr);
  if (!clean) return '';
  try {
    return katex.renderToString(clean, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: 'mathml',
    });
  } catch {
    return `<code class="math-fallback">${escHtml(clean)}</code>`;
  }
}

interface InlineHtmlCtx {
  glossary: LessonGlossaryTerm[];
  allowGlossary: boolean;
  usedTerms: Set<string>;
  sourceChunkIds: string[];
  referencedChunks: Record<string, SourceChunk>;
}

function renderGlossaryPlainHtml(text: string, ctx: InlineHtmlCtx): string {
  if (!ctx.allowGlossary || ctx.glossary.length === 0) return escHtml(text);
  const parts = splitTextWithGlossary(text, ctx.glossary, ctx.usedTerms);
  if (parts.length === 1 && parts[0].type === 'text') return escHtml(text);
  return parts
    .map((p) => {
      if (p.type === 'text') return escHtml(p.value);
      return `<button type="button" class="gloss-term" data-term="${escAttr(p.entry.term)}" data-plain="${escAttr(p.entry.plain)}" data-analogy="${escAttr(p.entry.analogy ?? '')}">${escHtml(p.matchedText)}</button>`;
    })
    .join('');
}

function renderInlineToHtml(line: string, ctx: InlineHtmlCtx): string {
  const segments = tokenizeInlineMarkdown(line);
  return segments
    .map((seg) => {
      switch (seg.type) {
        case 'text':
          return renderGlossaryPlainHtml(seg.value, ctx);
        case 'code':
          return `<code>${escHtml(seg.value)}</code>`;
        case 'math':
          return `<span class="math-inline">${renderKatexMathMl(seg.value, false)}</span>`;
        case 'bold':
          return `<strong>${renderGlossaryPlainHtml(seg.value, ctx)}</strong>`;
        case 'italic':
          return `<em>${renderGlossaryPlainHtml(seg.value, ctx)}</em>`;
        case 'link':
          return `<a href="${escAttr(seg.href)}" target="_blank" rel="noreferrer">${escHtml(seg.label)}</a>`;
        case 'cite': {
          if (ctx.sourceChunkIds.length === 0) return '';
          return seg.nums
            .map((n) => {
              const cid = ctx.sourceChunkIds[n - 1] ?? ctx.sourceChunkIds[0] ?? '';
              if (!cid || !ctx.referencedChunks[cid]) {
                return `<span class="cite-tag">原文${n}</span>`;
              }
              return `<button type="button" class="cite-pill" data-chunk-id="${escAttr(cid)}" title="点击查看第 ${n} 段原文依据">原文${n}</button>`;
            })
            .join('');
        }
      }
    })
    .join('');
}

function renderMathBlockHtml(expr: string, trailingHtml = ''): string {
  const rendered = renderKatexMathMl(expr, true);
  return `<div class="math-block"><div class="math-block-inner">${rendered}</div>${
    trailingHtml ? `<div class="math-trailing">${trailingHtml}</div>` : ''
  }</div>`;
}

export function renderMarkdownToOfflineHtml(
  text: string,
  opts: OfflineMdRenderOptions = {},
): string {
  if (!text?.trim()) return '';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const usedTerms = new Set<string>();
  const baseCtx: InlineHtmlCtx = {
    glossary: opts.enableGlossary ? (opts.glossary ?? []) : [],
    allowGlossary: Boolean(opts.enableGlossary && opts.glossary && opts.glossary.length > 0),
    usedTerms,
    sourceChunkIds: opts.sourceChunkIds ?? [],
    referencedChunks: opts.referencedChunks ?? {},
  };
  const noGlossCtx: InlineHtmlCtx = { ...baseCtx, allowGlossary: false };

  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Fenced code block (mermaid / math / code)
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const langLower = lang.toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const rawCode = codeLines.join('\n');

      if (langLower === 'mermaid') {
        const key = mermaidBlockKey(rawCode);
        const maybeSvg = opts.mermaidSvgs?.[key];
        const safeSvg = maybeSvg ? sanitizeSvgMarkup(maybeSvg) : null;
        if (safeSvg) {
          out.push(
            `<figure class="mermaid-card"><div class="mermaid-head"><span>逻辑图解</span><button type="button" class="mini-btn js-zoom-svg">放大查看</button></div><div class="mermaid-canvas">${safeSvg}</div><details class="mermaid-src-fold"><summary>查看结构图源码</summary><pre class="code-pre"><code>${escHtml(rawCode)}</code></pre></details></figure>`,
          );
        } else {
          out.push(
            `<figure class="mermaid-card"><div class="mermaid-head"><span>结构图源码</span><button type="button" class="mini-btn js-copy-code">复制</button></div><pre class="code-pre"><code>${escHtml(rawCode)}</code></pre></figure>`,
          );
        }
      } else if (langLower === 'math' || langLower === 'latex' || langLower === 'tex') {
        out.push(renderMathBlockHtml(rawCode.trim()));
      } else {
        out.push(
          `<div class="code-wrap"><div class="code-head"><span>${escHtml(lang || 'code')}</span><button type="button" class="mini-btn js-copy-code">复制</button></div><pre class="code-pre"><code>${escHtml(rawCode)}</code></pre></div>`,
        );
      }
      continue;
    }

    // 2. Display math $$...$$
    if (trimmed.startsWith('$$')) {
      const sameLineClose = trimmed.indexOf('$$', 2);
      if (sameLineClose > 2) {
        const expr = trimmed.slice(2, sameLineClose).trim();
        const trailingRaw = trimmed.slice(sameLineClose + 2).trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          out.push(
            renderMathBlockHtml(expr, isOnlyCites ? renderInlineToHtml(trailingRaw, noGlossCtx) : ''),
          );
          if (trailingRaw && !isOnlyCites) {
            out.push(`<p>${renderInlineToHtml(trailingRaw, baseCtx)}</p>`);
          }
          i++;
          continue;
        }
      }

      let closeLineIdx = -1;
      for (let k = i + 1; k < Math.min(lines.length, i + 22); k++) {
        const kt = lines[k].trim();
        if (kt.startsWith('```') || kt.startsWith(':::') || /^(#{1,4})\s+/.test(kt)) break;
        if (kt.includes('$$')) {
          closeLineIdx = k;
          break;
        }
      }

      if (closeLineIdx !== -1) {
        const mathLines: string[] = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) mathLines.push(firstRest);
        for (let k = i + 1; k < closeLineIdx; k++) mathLines.push(lines[k]);
        const closeLine = lines[closeLineIdx].trim();
        const closePos = closeLine.indexOf('$$');
        const beforeClose = closeLine.slice(0, closePos).trim();
        const trailingRaw = closeLine.slice(closePos + 2).trim();
        if (beforeClose) mathLines.push(beforeClose);
        const expr = mathLines.join('\n').trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          out.push(
            renderMathBlockHtml(expr, isOnlyCites ? renderInlineToHtml(trailingRaw, noGlossCtx) : ''),
          );
          if (trailingRaw && !isOnlyCites) {
            out.push(`<p>${renderInlineToHtml(trailingRaw, baseCtx)}</p>`);
          }
        }
        i = closeLineIdx + 1;
        continue;
      }
    }

    // 2b. Display math \[...\]
    if (trimmed.startsWith('\\[')) {
      const sameLineClose = trimmed.indexOf('\\]', 2);
      if (sameLineClose > 2) {
        const expr = trimmed.slice(2, sameLineClose).trim();
        const trailingRaw = trimmed.slice(sameLineClose + 2).trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          out.push(
            renderMathBlockHtml(expr, isOnlyCites ? renderInlineToHtml(trailingRaw, noGlossCtx) : ''),
          );
          if (trailingRaw && !isOnlyCites) {
            out.push(`<p>${renderInlineToHtml(trailingRaw, baseCtx)}</p>`);
          }
          i++;
          continue;
        }
      }

      let closeLineIdx = -1;
      for (let k = i + 1; k < Math.min(lines.length, i + 22); k++) {
        const kt = lines[k].trim();
        if (kt.startsWith('```') || kt.startsWith(':::') || /^(#{1,4})\s+/.test(kt)) break;
        if (kt.includes('\\]')) {
          closeLineIdx = k;
          break;
        }
      }

      if (closeLineIdx !== -1) {
        const mathLines: string[] = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) mathLines.push(firstRest);
        for (let k = i + 1; k < closeLineIdx; k++) mathLines.push(lines[k]);
        const closeLine = lines[closeLineIdx].trim();
        const closePos = closeLine.indexOf('\\]');
        const beforeClose = closeLine.slice(0, closePos).trim();
        const trailingRaw = closeLine.slice(closePos + 2).trim();
        if (beforeClose) mathLines.push(beforeClose);
        const expr = mathLines.join('\n').trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          out.push(
            renderMathBlockHtml(expr, isOnlyCites ? renderInlineToHtml(trailingRaw, noGlossCtx) : ''),
          );
          if (trailingRaw && !isOnlyCites) {
            out.push(`<p>${renderInlineToHtml(trailingRaw, baseCtx)}</p>`);
          }
        }
        i = closeLineIdx + 1;
        continue;
      }
    }

    // 3. :::think / :::recall active-recall foldable card
    const thinkMatch = trimmed.match(/^:::\s*(?:think|recall)\s*(.*)$/i);
    if (thinkMatch) {
      const prompt = thinkMatch[1].trim() || '先合上思路停顿 3 秒：如果是你，会怎么判断这一步？';
      const bodyLines: string[] = [];
      i++;
      while (i < lines.length && !/^:::\s*$/.test(lines[i].trim())) {
        bodyLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const bodyHtml = renderMarkdownToOfflineHtml(bodyLines.join('\n'), {
        ...opts,
        enableGlossary: false,
      });
      out.push(
        `<details class="think-card"><summary><span class="think-tag">先想 3 秒</span><span class="think-q">${escHtml(prompt)}</span><span class="think-toggle">揭晓思路 ▾</span></summary><div class="think-body">${bodyHtml}</div></details>`,
      );
      continue;
    }

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      out.push('<hr class="md-hr">');
      i++;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const depth = Math.min(4, Math.max(2, headingMatch[1].length + 1));
      out.push(`<h${depth} class="md-h${depth}">${renderInlineToHtml(headingMatch[2], noGlossCtx)}</h${depth}>`);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(
        `<blockquote class="md-quote">${qLines.map((ql) => renderInlineToHtml(ql, baseCtx)).join('<br>')}</blockquote>`,
      );
      continue;
    }

    // Markdown table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseRow = (rowStr: string) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineToHtml(h, noGlossCtx)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map(
          (row) =>
            `<tr>${headers.map((_, ci) => `<td>${renderInlineToHtml(row[ci] ?? '', baseCtx)}</td>`).join('')}</tr>`,
        )
        .join('')}</tbody>`;
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      out.push(
        `<ul class="md-list">${items.map((it) => `<li>${renderInlineToHtml(it, baseCtx)}</li>`).join('')}</ul>`,
      );
      continue;
    }

    // Ordered list
    if (/^\d+[.)、]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)、]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)、]\s+/, ''));
        i++;
      }
      out.push(
        `<ol class="md-list">${items.map((it) => `<li>${renderInlineToHtml(it, baseCtx)}</li>`).join('')}</ol>`,
      );
      continue;
    }

    // Paragraph (join contiguous plain lines until blank or structural marker)
    const pLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const nxt = lines[i].trim();
      if (
        !nxt ||
        nxt.startsWith('```') ||
        nxt.startsWith('$$') ||
        nxt.startsWith('\\[') ||
        nxt.startsWith(':::') ||
        nxt.startsWith('>') ||
        /^(#{1,4})\s+/.test(nxt) ||
        /^[-*•]\s+/.test(nxt) ||
        /^\d+[.)、]\s+/.test(nxt) ||
        /^[-*_]{3,}$/.test(nxt) ||
        (nxt.includes('|') &&
          i + 1 < lines.length &&
          /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(nxt);
      i++;
    }
    out.push(`<p>${pLines.map((pl) => renderInlineToHtml(pl, baseCtx)).join('<br>')}</p>`);
  }

  return out.join('\n');
}

export function buildCourseBookHtmlExport(
  db: DatabaseSync,
  treeId: string,
  mermaidSvgs: Record<string, string> = {},
): string | null {
  const bundle = collectCourseExportBundle(db, treeId);
  if (!bundle) return null;

  const { detail, chapters, generatedLessonCount, totalLessonCount, referencedChunks } = bundle;
  const { tree, sources = [] } = detail;
  const digest = tree.sourceDigest;
  const exportedDate = new Date().toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  // Build Sidebar TOC + Main Content HTML simultaneously so IDs match 100%
  const tocGroups: string[] = [];
  const mainSections: string[] = [];

  if (digest) {
    tocGroups.push(`
      <div class="toc-group" data-group="digest">
        <div class="toc-group-title">精读核心观点总览</div>
        <a class="toc-link toc-node-link" href="#sec-digest" data-target="sec-digest">核心主张与全文总结</a>
        ${digest.coreTheses.length > 0 ? `<a class="toc-link toc-lesson-link" href="#sec-digest-theses" data-target="sec-digest-theses">核心论点提炼（${digest.coreTheses.length}）</a>` : ''}
        ${digest.criticalLimitations.length > 0 || digest.keyQuotes.length > 0 ? `<a class="toc-link toc-lesson-link" href="#sec-digest-critical" data-target="sec-digest-critical">作者局限与原文金句</a>` : ''}
      </div>
    `);

    const summaryHtml = digest.executiveSummary
      ? renderMarkdownToOfflineHtml(digest.executiveSummary, {
          mermaidSvgs,
          referencedChunks,
        })
      : '';

    const crossHtml =
      digest.crossSourceInsights.length > 0
        ? `<div class="sub-box"><h3>多资料交叉对比与洞察</h3><div class="mini-grid">${digest.crossSourceInsights
            .map(
              (ins) =>
                `<div class="mini-card"><h4>${escHtml(ins.dimension)}</h4><p>${escHtml(ins.synthesis)}</p></div>`,
            )
            .join('')}</div></div>`
        : '';

    const thesesHtml =
      digest.coreTheses.length > 0
        ? `<div id="sec-digest-theses" class="sub-box anchor-target"><h3>核心论点提炼（${digest.coreTheses.length} 根树干）</h3><div class="thesis-list">${digest.coreTheses
            .map(
              (th, idx) => `<div class="thesis-card">
                <div class="thesis-head"><span class="pill green">核心论点 ${String(idx + 1).padStart(2, '0')}</span><h4>${escHtml(th.title)}</h4></div>
                <p>${escHtml(th.claim)}</p>
                ${th.evidence ? `<p class="muted small"><b>原文论据：</b>${escHtml(th.evidence)}</p>` : ''}
                ${th.sourceRef ? `<div class="muted xs">📍 出处：${escHtml(th.sourceRef)}</div>` : ''}
              </div>`,
            )
            .join('')}</div></div>`
        : '';

    const criticalHtml =
      digest.criticalLimitations.length > 0 || digest.keyQuotes.length > 0
        ? `<div id="sec-digest-critical" class="sub-box anchor-target two-col">
            ${
              digest.criticalLimitations.length > 0
                ? `<div class="callout brick"><h4>批判性阅读 · 作者前提与局限</h4><ul>${digest.criticalLimitations
                    .map((l) => `<li>${escHtml(l)}</li>`)
                    .join('')}</ul></div>`
                : ''
            }
            ${
              digest.keyQuotes.length > 0
                ? `<div class="callout soft"><h4>原文金句与关键原话</h4>${digest.keyQuotes
                    .map(
                      (q) =>
                        `<blockquote class="quote-item"><p>${q.verifiedVerbatim ? `“${escHtml(q.quote)}”` : escHtml(q.quote)}</p><footer>—— ${escHtml(q.sourceRef)}</footer></blockquote>`,
                    )
                    .join('')}</div>`
                : ''
            }
          </div>`
        : '';

    mainSections.push(`
      <section id="sec-digest" class="book-section digest-section anchor-target">
        <div class="section-eyebrow">OVERVIEW · 精读鸟瞰</div>
        <h2 class="section-title">核心观点总览</h2>
        <div class="hero-thesis">
          <div class="pill green">一句话看透核心主张</div>
          <p class="hero-thesis-text">${escHtml(digest.oneSentenceThesis)}</p>
        </div>
        ${summaryHtml ? `<div class="prose">${summaryHtml}</div>` : ''}
        ${crossHtml}
        ${thesesHtml}
        ${criticalHtml}
      </section>
    `);
  }

  const trunkChapters = chapters.filter((c) => c.group === 'trunk');
  const branchChapters = chapters.filter((c) => c.group === 'branch');

  const renderChapterGroup = (
    groupTitle: string,
    groupPrefix: string,
    list: CourseNodeChapter[],
  ) => {
    if (list.length === 0) return;

    const groupTocItems: string[] = [];
    list.forEach((ch, cIdx) => {
      const chId = `chap-${groupPrefix}-${cIdx + 1}`;
      const numLabel = `${cIdx + 1}`;

      const lessonTocLinks = ch.lessons
        .map((les, lIdx) => {
          const lesId = `${chId}-les-${lIdx + 1}`;
          return `<a class="toc-link toc-lesson-link" href="#${lesId}" data-target="${lesId}" data-search="${escAttr(`${ch.node.title} ${les.title} ${les.tldr}`)}"><span class="toc-no">${String(lIdx + 1).padStart(2, '0')}</span><span>${escHtml(les.title)}</span></a>`;
        })
        .join('');

      groupTocItems.push(`
        <div class="toc-chapter">
          <a class="toc-link toc-node-link" href="#${chId}" data-target="${chId}" data-search="${escAttr(`${ch.node.title} ${ch.node.summary}`)}">${numLabel}. ${escHtml(ch.node.title)}</a>
          ${lessonTocLinks ? `<div class="toc-lessons">${lessonTocLinks}</div>` : ''}
        </div>
      `);

      const lessonsHtml = ch.lessons
        .map((les, lIdx) => {
          const lesId = `${chId}-les-${lIdx + 1}`;
          const allowGloss = lessonToCognitiveLevel(les.level) !== 'expert' && les.glossary.length > 0;
          const bodyHtml = renderMarkdownToOfflineHtml(les.contentMd, {
            mermaidSvgs,
            glossary: les.glossary,
            enableGlossary: allowGloss,
            sourceChunkIds: les.sourceChunkIds,
            referencedChunks,
          });
          const projectHtml = les.projectExample
            ? renderMarkdownToOfflineHtml(les.projectExample, {
                mermaidSvgs,
                sourceChunkIds: les.sourceChunkIds,
                referencedChunks,
              })
            : '';
          const misconHtml = les.misconception
            ? renderMarkdownToOfflineHtml(les.misconception, {
                mermaidSvgs,
                sourceChunkIds: les.sourceChunkIds,
                referencedChunks,
              })
            : '';

          const verifyHtml =
            les.verifyHints.length > 0
              ? `<div class="verify-strip"><span class="muted xs">建议核对一手官方条目：</span>${les.verifyHints
                  .map((h) => `<span class="pill">${escHtml(h)}</span>`)
                  .join('')}</div>`
              : '';

          const citationsHtml =
            les.citations.length > 0
              ? `<div class="citations-strip"><span class="muted xs">联网参考来源：</span>${les.citations
                  .map(
                    (cit, ci) =>
                      `<a class="cite-link" href="${escAttr(cit.url)}" target="_blank" rel="noreferrer">[${ci + 1}] ${escHtml(cit.title)}</a>`,
                  )
                  .join('')}</div>`
              : '';

          return `
            <article id="${lesId}" class="lesson-card anchor-target">
              <header class="lesson-head">
                <div class="lesson-meta">
                  <span class="pill green">第 ${lIdx + 1}/${ch.lessons.length} 节</span>
                  <span class="pill">${levelBadgeLabel(les.level)}</span>
                  ${les.usedWebSearch ? '<span class="pill green">已联网查证</span>' : ''}
                  ${les.sourceChunkIds.length > 0 ? `<span class="pill gold">锚定原文 ${les.sourceChunkIds.length} 段</span>` : ''}
                </div>
                <h3 class="lesson-title">${escHtml(les.title)}</h3>
                ${les.goal ? `<p class="lesson-goal">本节目标：${escHtml(les.goal)}</p>` : ''}
              </header>

              ${
                les.tldr
                  ? `<div class="tldr-strip"><span class="tldr-tag">核心结论</span><span>${escHtml(les.tldr)}</span></div>`
                  : ''
              }

              <div class="prose">${bodyHtml}</div>

              ${
                les.analogyBoundary
                  ? `<div class="callout gold"><strong>⚠ 类比边界提醒：</strong>${escHtml(les.analogyBoundary)}</div>`
                  : ''
              }

              ${
                projectHtml
                  ? `<div class="callout green"><h4>贴合项目的落地画面</h4><div class="prose compact">${projectHtml}</div></div>`
                  : ''
              }

              ${
                misconHtml
                  ? `<div class="callout brick"><h4>${
                      les.level === 'advanced'
                        ? '隐含前提与边界失效警告'
                        : les.level === 'intermediate'
                          ? '高频伪直觉与易混排雷'
                          : '最容易踩的 1 号认知误区'
                    }</h4><div class="prose compact">${misconHtml}</div></div>`
                  : ''
              }

              ${verifyHtml}
              ${citationsHtml}
            </article>
          `;
        })
        .join('\n');

      mainSections.push(`
        <section id="${chId}" class="book-section chapter-section anchor-target">
          <div class="chapter-banner">
            <div class="section-eyebrow">${
              ch.group === 'trunk' ? `核心树干 ${numLabel}` : `实战分枝 ${numLabel}`
            }${ch.parentTrunkTitle ? ` · 依附：${escHtml(ch.parentTrunkTitle)}` : ''}</div>
            <h2 class="section-title">${escHtml(ch.node.title)}</h2>
            ${ch.node.summary ? `<p class="chapter-summary">${escHtml(ch.node.summary)}</p>` : ''}
            ${
              ch.node.example && ch.lessons.length === 0
                ? `<p class="muted small" style="margin-top:6px"><b>例证/说明：</b>${escHtml(ch.node.example)}</p>`
                : ''
            }
          </div>
          ${lessonsHtml}
        </section>
      `);
    });

    tocGroups.push(`
      <div class="toc-group" data-group="${groupPrefix}">
        <div class="toc-group-title">${groupTitle}</div>
        ${groupTocItems.join('')}
      </div>
    `);
  };

  renderChapterGroup(`🪵 核心树干（${trunkChapters.length}）`, 'trunk', trunkChapters);
  renderChapterGroup(`🌿 实战分枝（${branchChapters.length}）`, 'branch', branchChapters);

  if (mainSections.length === 0) {
    mainSections.push(
      `<section class="book-section"><div class="callout soft"><p>当前知识树尚未生成微课内容，请在应用中打开任意树干生成微课后再导出离线课程书。</p></div></section>`,
    );
  }

  const sourceListHtml =
    sources.length > 0
      ? `<div class="source-pills">${sources
          .map(
            (s) =>
              `<span class="pill">${escHtml(s.format.toUpperCase())} · ${escHtml(s.title)}（${Math.max(1, Math.round(s.charCount / 100) / 10)}k字）</span>`,
          )
          .join('')}</div>`
      : '';

  const chunksPayload = Object.fromEntries(
    Object.entries(referencedChunks).map(([id, ch]) => [
      id,
      {
        sourceTitle: ch.sourceTitle,
        chapterTitle: ch.chapterTitle,
        locationLabel: ch.locationLabel,
        content: ch.content,
      },
    ]),
  );

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(tree.title)} · 离线课程书</title>
<style>
:root{
  --bg:#F6F5EF;--bg2:#FAF9F3;--paper:#FFFFFF;--ink:#1E2621;--prose:#252E28;--muted:#5F6D63;
  --line:#DCD9CB;--line-soft:#EAE7DC;--green:#2E6B3C;--green-d:#1F4A2A;--green-l:#E4EEE5;--green-xl:#F0F5EF;
  --gold:#C5912C;--gold-d:#7A5A16;--gold-l:#FBF3DF;--brick:#B5483A;--brick-l:#F8E8E4;
  --code-bg:#1E2621;--code-ink:#EAF0EB;--shadow:0 2px 10px rgba(30,38,33,.06);
  --serif:"Noto Serif SC","Songti SC","STSong","Source Han Serif SC",Georgia,serif;
  --sans:-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;
  --fs:16px;
}
html[data-theme="dark"]{
  --bg:#151A17;--bg2:#1B221E;--paper:#202823;--ink:#E6EDE7;--prose:#D7E2D9;--muted:#98AA9D;
  --line:#2E3B33;--line-soft:#28332C;--green:#65B577;--green-d:#8AD59B;--green-l:#223829;--green-xl:#1D2E22;
  --gold:#E2B355;--gold-d:#F2CF82;--gold-l:#332A18;--brick:#E27A6C;--brick-l:#36201D;
  --code-bg:#101512;--code-ink:#E3ECE5;--shadow:0 4px 16px rgba(0,0,0,.32);
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:var(--fs);line-height:1.8;-webkit-font-smoothing:antialiased}
h1,h2,h3,h4{font-family:var(--serif);margin:0;line-height:1.34;color:var(--ink)}
p{margin:0}
a{color:var(--green)}
button{font-family:var(--sans);cursor:pointer;color:inherit}

/* Top Toolbar */
.topbar{position:sticky;top:0;z-index:40;height:52px;padding:0 16px;background:color-mix(in srgb,var(--bg) 92%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:10px}
.topbar-left{display:flex;align-items:center;gap:8px;min-width:0}
.brand-title{font-family:var(--serif);font-weight:700;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.topbar-actions{display:flex;align-items:center;gap:6px;flex:none}
.tbtn{display:inline-flex;align-items:center;gap:5px;padding:5px 11px;border-radius:999px;border:1px solid var(--line);background:var(--paper);color:var(--ink);font-size:12.5px;font-weight:600;transition:all .14s ease}
.tbtn:hover{border-color:var(--green);color:var(--green-d);background:var(--green-xl)}

/* Two-Column Book Shell */
.shell{display:flex;align-items:flex-start;min-height:calc(100vh - 52px)}
.sidebar{position:sticky;top:52px;height:calc(100vh - 52px);width:282px;flex:none;background:var(--bg2);border-right:1px solid var(--line);display:flex;flex-direction:column;overflow:hidden;transition:width .2s ease}
body.toc-hidden .sidebar{display:none}
.sidebar-head{padding:12px 12px 10px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:8px}
.sidebar-head-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:700;color:var(--green-d)}
.toc-search{width:100%;padding:6px 10px;border-radius:9px;border:1px solid var(--line);background:var(--paper);color:var(--ink);font-size:12.5px;outline:none}
.toc-search:focus{border-color:var(--green)}
.sidebar-scroll{flex:1;overflow-y:auto;padding:10px 10px 24px;display:flex;flex-direction:column;gap:14px}
.toc-group-title{font-size:11px;font-weight:700;letter-spacing:.06em;color:var(--muted);padding:2px 6px 5px;text-transform:uppercase}
.toc-chapter{margin-bottom:4px}
.toc-link{display:flex;align-items:center;gap:7px;text-decoration:none;color:var(--ink);padding:5px 8px;border-radius:8px;font-size:12.8px;line-height:1.45;transition:background .12s ease,color .12s ease}
.toc-link:hover{background:var(--green-xl);color:var(--green-d)}
.toc-link.active{background:var(--green-l);color:var(--green-d);font-weight:700}
.toc-node-link{font-weight:700}
.toc-lessons{margin:2px 0 4px 10px;padding-left:10px;border-left:1.5px solid var(--line);display:flex;flex-direction:column;gap:2px}
.toc-lesson-link{font-size:12.2px;color:var(--muted)}
.toc-no{width:19px;height:19px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;background:var(--paper);border:1px solid var(--line);color:var(--green-d)}
.toc-link.active .toc-no{background:var(--green);border-color:var(--green);color:#fff}
.toc-hidden-item{display:none!important}

/* Main Reading Column */
.main-wrap{flex:1;min-width:0;padding:28px 24px 96px}
.book-col{max-width:780px;margin:0 auto;display:flex;flex-direction:column;gap:28px}
.anchor-target{scroll-margin-top:68px}

/* Book Cover */
.cover{background:linear-gradient(155deg,var(--green-xl) 0%,var(--paper) 65%);border:1px solid var(--line);border-radius:16px;padding:30px 32px;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:14px}
.eyebrow{font-size:11.5px;letter-spacing:.14em;font-weight:700;color:var(--green);text-transform:uppercase}
.cover h1{font-size:clamp(24px,3.6vw,34px);line-height:1.28}
.cover-goal{padding:12px 16px;background:var(--paper);border:1px solid var(--line);border-left:4px solid var(--green);border-radius:10px;font-size:14.2px;line-height:1.7}
.cover-stats,.source-pills{display:flex;flex-wrap:wrap;gap:6px}
.pill{display:inline-flex;align-items:center;gap:4px;font-size:11.8px;font-weight:600;padding:2px 9px;border-radius:999px;background:var(--bg2);color:var(--muted);border:1px solid var(--line)}
.pill.green{background:var(--green-l);color:var(--green-d);border-color:color-mix(in srgb,var(--green) 35%,var(--line))}
.pill.gold{background:var(--gold-l);color:var(--gold-d);border-color:color-mix(in srgb,var(--gold) 35%,var(--line))}

/* Sections & Lesson Cards */
.book-section{display:flex;flex-direction:column;gap:18px}
.section-eyebrow{font-size:11.5px;letter-spacing:.1em;font-weight:700;color:var(--green)}
.section-title{font-size:clamp(21px,2.8vw,27px)}
.chapter-banner{padding:20px 24px;background:var(--bg2);border:1px solid var(--line);border-left:4px solid var(--green);border-radius:14px;display:flex;flex-direction:column;gap:6px}
.chapter-summary{font-size:14.5px;color:var(--muted);line-height:1.72}
.lesson-card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:28px 32px 30px;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:18px}
.lesson-head{display:flex;flex-direction:column;gap:8px;padding-bottom:14px;border-bottom:1px solid var(--line-soft)}
.lesson-meta{display:flex;flex-wrap:wrap;gap:6px}
.lesson-title{font-size:clamp(19px,2.4vw,24px)}
.lesson-goal{font-size:14px;color:var(--muted)}
.tldr-strip{display:flex;align-items:baseline;gap:10px;padding:12px 15px;border-radius:11px;background:var(--green-xl);border-left:3.5px solid var(--green);font-size:14.5px;line-height:1.7;color:var(--green-d);font-weight:500}
.tldr-tag{flex:none;font-size:11px;font-weight:700;padding:1px 8px;border-radius:999px;background:var(--green);color:#fff}

/* Digest cards */
.digest-section{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:28px 32px;box-shadow:var(--shadow)}
.hero-thesis{padding:16px 18px;border-radius:12px;background:var(--green-xl);border:1px solid color-mix(in srgb,var(--green) 28%,var(--line));display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.hero-thesis-text{font-family:var(--serif);font-size:19px;font-weight:600;color:var(--green-d);line-height:1.48}
.sub-box{display:flex;flex-direction:column;gap:12px;margin-top:8px}
.sub-box h3{font-size:18px;color:var(--green-d)}
.mini-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px}
.mini-card{padding:13px 15px;border-radius:11px;background:var(--bg2);border:1px solid var(--line)}
.mini-card h4{font-size:14.5px;color:var(--green-d);margin-bottom:4px}
.mini-card p{font-size:13.5px;line-height:1.68}
.thesis-list{display:flex;flex-direction:column;gap:10px}
.thesis-card{padding:14px 16px;border-radius:12px;background:var(--bg2);border:1px solid var(--line);display:flex;flex-direction:column;gap:6px}
.thesis-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.thesis-head h4{font-size:16px}
.two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.quote-item{margin:8px 0 0;padding:10px 12px;border-radius:9px;background:var(--paper);border:1px solid var(--line-soft);font-size:13.6px;line-height:1.7}
.quote-item footer{margin-top:5px;font-size:11.8px;color:var(--muted)}

/* Prose */
.prose{color:var(--prose);font-size:var(--fs);line-height:1.9;display:flex;flex-direction:column;gap:12px;overflow-wrap:break-word}
.prose.compact{font-size:calc(var(--fs) - 1px);line-height:1.78}
.prose .md-h2,.prose .md-h3{font-size:1.18em;color:var(--green-d);margin-top:10px}
.prose .md-h4{font-size:1.05em;margin-top:6px}
.prose .md-list{margin:0;padding-left:22px;display:flex;flex-direction:column;gap:6px}
.prose code{font-family:var(--mono);font-size:.86em;background:color-mix(in srgb,var(--green) 11%,transparent);color:var(--green-d);padding:1px 5px;border-radius:5px}
.prose .md-quote{margin:0;padding:9px 14px;border-left:3.5px solid var(--green);background:var(--green-xl);border-radius:0 9px 9px 0;color:var(--muted);font-size:.94em}
.prose .md-hr{border:none;border-top:1px solid var(--line);margin:6px 0}
.table-wrap{max-width:100%;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:.88em;background:var(--paper);border:1px solid var(--line)}
th,td{padding:8px 11px;border:1px solid var(--line-soft);text-align:left;vertical-align:top}
th{background:var(--bg2);color:var(--green-d);font-weight:700}

/* Code, Mermaid & Math */
.code-wrap,.mermaid-card{border:1px solid var(--line);border-radius:11px;overflow:hidden;background:var(--bg2)}
.code-head,.mermaid-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;background:var(--bg2);border-bottom:1px solid var(--line-soft);font-size:12px;font-weight:700;color:var(--green-d)}
.code-pre{margin:0;padding:12px 14px;background:var(--code-bg);color:var(--code-ink);font-family:var(--mono);font-size:12.6px;line-height:1.58;overflow-x:auto}
.code-pre code{background:none;color:inherit;padding:0;font-size:inherit}
.mermaid-canvas{padding:16px 12px;background:#FFFFFF;display:flex;justify-content:center;overflow-x:auto}
.mermaid-canvas svg{max-width:100%;height:auto}
.mermaid-src-fold{border-top:1px solid var(--line-soft);font-size:12px}
.mermaid-src-fold summary{padding:6px 12px;cursor:pointer;color:var(--muted)}
.mini-btn{border:1px solid var(--line);background:var(--paper);color:var(--muted);border-radius:6px;padding:2px 8px;font-size:11.2px;font-weight:600}
.mini-btn:hover{border-color:var(--green);color:var(--green-d)}
.math-inline math,.math-block math{font-family:"STIX Two Math","Cambria Math","Times New Roman",serif}
.math-block{padding:14px 16px;border-radius:11px;background:var(--bg2);border:1px solid var(--line-soft);overflow-x:auto;text-align:center}
.math-block-inner{display:inline-block;min-width:100%;font-size:1.12em}
.math-trailing{display:flex;justify-content:flex-end;gap:4px;margin-top:6px}

/* Active Recall Fold Card */
.think-card{border-radius:12px;padding:12px 15px;background:linear-gradient(135deg,var(--gold-l),var(--green-xl));border:1px dashed color-mix(in srgb,var(--gold) 65%,var(--line))}
.think-card[open]{border-style:solid;border-color:color-mix(in srgb,var(--green) 40%,var(--line));background:var(--green-xl)}
.think-card summary{list-style:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;cursor:pointer;font-weight:700;font-size:14.2px}
.think-card summary::-webkit-details-marker{display:none}
.think-tag{padding:2px 8px;border-radius:999px;background:var(--gold);color:#fff;font-size:11px;font-weight:700;flex:none}
.think-card[open] .think-tag{background:var(--green)}
.think-q{flex:1;min-width:180px}
.think-toggle{font-size:12px;color:var(--green-d);flex:none}
.think-body{margin-top:10px;padding-top:10px;border-top:1px solid color-mix(in srgb,var(--green) 18%,transparent);font-size:.95em}

/* Callouts & Citations & Glossary */
.callout{padding:14px 17px;border-radius:12px;border:1px solid var(--line);display:flex;flex-direction:column;gap:6px;font-size:14.2px;line-height:1.74}
.callout h4{font-size:14.5px}
.callout ul{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:5px}
.callout.green{background:var(--green-xl);border-color:color-mix(in srgb,var(--green) 32%,var(--line))}
.callout.green h4{color:var(--green-d)}
.callout.gold{background:var(--gold-l);border-color:color-mix(in srgb,var(--gold) 45%,var(--line));color:var(--gold-d)}
.callout.brick{background:var(--brick-l);border:1.5px dashed color-mix(in srgb,var(--brick) 55%,var(--line))}
.callout.brick h4{color:var(--brick)}
.callout.soft{background:var(--bg2)}
.verify-strip,.citations-strip{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:9px 12px;border-radius:10px;background:var(--bg2);border:1px solid var(--line-soft)}
.cite-link{font-size:12px;padding:2px 9px;border-radius:999px;border:1px solid var(--line);background:var(--paper);text-decoration:none;color:var(--green-d)}
.cite-pill,.cite-tag{display:inline-flex;align-items:center;margin:0 2px;padding:0 6px;height:19px;border-radius:999px;border:1px solid color-mix(in srgb,var(--gold) 55%,var(--line));background:var(--gold-l);color:var(--gold-d);font-size:11px;font-weight:700;vertical-align:1px}
.cite-pill:hover{background:var(--gold);color:#fff}
.gloss-term{display:inline;padding:0 1px 1px;margin:0;border:none;background:transparent;font:inherit;color:inherit;border-bottom:1.5px dotted var(--green);cursor:help}
.gloss-term:hover,.gloss-term.active{background:color-mix(in srgb,var(--green) 14%,transparent);color:var(--green-d)}
.muted{color:var(--muted)}
.small{font-size:13.5px}
.xs{font-size:12px}
footer.book-foot{text-align:center;font-size:12.5px;color:var(--muted);padding:24px 0 12px;border-top:1px solid var(--line)}

/* Popover & Modal */
.gloss-pop{position:fixed;z-index:120;width:min(300px,calc(100vw - 24px));padding:12px 14px;background:var(--paper);border:1px solid color-mix(in srgb,var(--green) 42%,var(--line));border-radius:12px;box-shadow:0 12px 30px rgba(0,0,0,.18);display:none;flex-direction:column;gap:6px}
.gloss-pop.open{display:flex}
.gloss-pop-title{font-weight:700;font-size:14px;color:var(--green-d)}
.gloss-pop-plain{font-size:13px;line-height:1.6}
.gloss-pop-analogy{font-size:12.2px;padding:6px 9px;border-radius:8px;background:var(--gold-l);color:var(--gold-d)}
.modal-mask{position:fixed;inset:0;z-index:130;background:rgba(15,22,18,.48);backdrop-filter:blur(2px);display:none;place-items:center;padding:18px}
.modal-mask.open{display:grid}
.modal-box{width:min(820px,95vw);max-height:86vh;background:var(--paper);border:1px solid var(--line);border-radius:16px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 16px 40px rgba(0,0,0,.25)}
.modal-head{padding:12px 16px;border-bottom:1px solid var(--line);background:var(--bg2);display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:700;font-size:14px;color:var(--green-d)}
.modal-body{padding:18px 20px;overflow:auto;line-height:1.82;font-size:14.5px;white-space:pre-wrap}
.modal-body.svg-zoom{background:#FFFFFF;display:flex;justify-content:center;align-items:center;white-space:normal}
.modal-body.svg-zoom svg{min-width:min(520px,84vw);max-width:100%;height:auto}

/* Responsive Drawer for Mobile/Tablet */
@media(max-width:980px){
  .sidebar{position:fixed;left:0;top:52px;bottom:0;height:auto;z-index:50;box-shadow:0 10px 30px rgba(0,0,0,.22)}
  body:not(.toc-mobile-open) .sidebar{display:none}
  body.toc-hidden .sidebar{display:none}
  .main-wrap{padding:18px 14px 72px}
  .cover,.lesson-card,.digest-section{padding:20px 18px}
}
@media print{
  .topbar,.sidebar,.mini-btn,.mermaid-src-fold,.gloss-pop,.modal-mask{display:none!important}
  body{background:#fff;color:#111}
  .main-wrap{padding:0}
  .book-col{max-width:100%}
  .lesson-card,.cover,.digest-section{box-shadow:none;break-inside:avoid-page}
  .mermaid-card,.math-block,.callout{break-inside:avoid}
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-left">
    <button type="button" class="tbtn" id="btnToc">☰ 目录</button>
    <span class="brand-title">${escHtml(tree.title)}</span>
  </div>
  <div class="topbar-actions">
    <button type="button" class="tbtn" id="btnFontMinus" title="缩小字号">A-</button>
    <button type="button" class="tbtn" id="btnFontPlus" title="放大字号">A+</button>
    <button type="button" class="tbtn" id="btnTheme" title="切换明暗护眼模式">🌙 护眼</button>
    <button type="button" class="tbtn" id="btnPrint" title="打印或另存为 PDF">🖨 打印</button>
  </div>
</header>

<div class="shell">
  <aside class="sidebar" id="sidebar" aria-label="离线课程目录">
    <div class="sidebar-head">
      <div class="sidebar-head-row">
        <span>📖 课程目录</span>
        <span class="pill green">${generatedLessonCount} 节已生成</span>
      </div>
      <input class="toc-search" id="tocSearch" type="search" placeholder="筛选目录关键词…">
    </div>
    <nav class="sidebar-scroll" id="tocNav">
      ${tocGroups.join('\n')}
    </nav>
  </aside>

  <main class="main-wrap">
    <div class="book-col">
      <header class="cover">
        <div class="eyebrow">知树 · KNOWLEDGE TREE · 单文件离线课程书</div>
        <h1>${escHtml(tree.title)}</h1>
        ${
          tree.rootGoal || tree.rootProject
            ? `<div class="cover-goal">
                ${tree.rootGoal ? `<div><b>学习目标：</b>${escHtml(tree.rootGoal)}</div>` : ''}
                ${tree.rootProject ? `<div class="muted small" style="margin-top:4px"><b>绑定项目：</b>${escHtml(tree.rootProject)}</div>` : ''}
              </div>`
            : ''
        }
        <div class="cover-stats">
          <span class="pill green">已收录 ${generatedLessonCount} 节已生成微课${totalLessonCount > generatedLessonCount ? `（共规划 ${totalLessonCount} 节）` : ''}</span>
          <span class="pill">树干 ${trunkChapters.length} · 分枝 ${branchChapters.length}</span>
          <span class="pill">导出日期：${escHtml(exportedDate)}</span>
        </div>
        ${sourceListHtml}
      </header>

      ${mainSections.join('\n')}

      <footer class="book-foot">
        由 <b>知树 · Knowledge Tree</b> 本地离线打包 · 零外部依赖，可永久保存与离线阅读
      </footer>
    </div>
  </main>
</div>

<div class="gloss-pop" id="glossPop" role="tooltip">
  <div class="gloss-pop-title" id="glossTitle"></div>
  <div class="gloss-pop-plain" id="glossPlain"></div>
  <div class="gloss-pop-analogy" id="glossAnalogy"></div>
</div>

<div class="modal-mask" id="modalMask">
  <div class="modal-box">
    <div class="modal-head">
      <span id="modalTitle">原文对照</span>
      <button type="button" class="tbtn" id="modalClose">关闭</button>
    </div>
    <div class="modal-body" id="modalBody"></div>
  </div>
</div>

<script type="application/json" id="kt-chunks">${safeJsonForScript(chunksPayload)}</script>
<script>
(function(){
  var chunks = {};
  try { chunks = JSON.parse(document.getElementById('kt-chunks').textContent || '{}'); } catch(e){}

  // Sidebar toggle (desktop sticky hide vs mobile drawer)
  var btnToc = document.getElementById('btnToc');
  btnToc.addEventListener('click', function(){
    if (window.innerWidth <= 980) {
      document.body.classList.toggle('toc-mobile-open');
    } else {
      document.body.classList.toggle('toc-hidden');
    }
  });
  document.querySelectorAll('#tocNav .toc-link').forEach(function(a){
    a.addEventListener('click', function(){
      document.body.classList.remove('toc-mobile-open');
    });
  });

  // TOC filter search
  var tocSearch = document.getElementById('tocSearch');
  tocSearch.addEventListener('input', function(){
    var q = tocSearch.value.trim().toLowerCase();
    document.querySelectorAll('#tocNav .toc-chapter').forEach(function(chap){
      var links = chap.querySelectorAll('.toc-link');
      var anyMatch = false;
      links.forEach(function(lk){
        var hay = ((lk.textContent || '') + ' ' + (lk.dataset.search || '')).toLowerCase();
        var ok = !q || hay.indexOf(q) !== -1;
        lk.classList.toggle('toc-hidden-item', !ok);
        if (ok) anyMatch = true;
      });
      if (anyMatch && q) {
        var head = chap.querySelector('.toc-node-link');
        if (head) head.classList.remove('toc-hidden-item');
      }
      chap.classList.toggle('toc-hidden-item', !anyMatch);
    });
  });

  // Font size & dark mode
  var fs = 16;
  function setFs(v){ fs = Math.max(13, Math.min(21, v)); document.documentElement.style.setProperty('--fs', fs + 'px'); }
  document.getElementById('btnFontMinus').addEventListener('click', function(){ setFs(fs - 1); });
  document.getElementById('btnFontPlus').addEventListener('click', function(){ setFs(fs + 1); });

  var btnTheme = document.getElementById('btnTheme');
  function applyTheme(t){
    document.documentElement.dataset.theme = t;
    btnTheme.textContent = t === 'dark' ? '☀️ 暖纸' : '🌙 护眼';
  }
  btnTheme.addEventListener('click', function(){
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });
  document.getElementById('btnPrint').addEventListener('click', function(){
    document.querySelectorAll('details.think-card').forEach(function(d){ d.open = true; });
    window.print();
  });

  // Scrollspy active TOC highlight
  var targets = Array.from(document.querySelectorAll('.anchor-target[id]'));
  var linkMap = {};
  document.querySelectorAll('#tocNav .toc-link[data-target]').forEach(function(a){ linkMap[a.dataset.target] = a; });
  if ('IntersectionObserver' in window && targets.length) {
    var io = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if (!en.isIntersecting) return;
        var a = linkMap[en.target.id];
        if (!a) return;
        document.querySelectorAll('#tocNav .toc-link.active').forEach(function(el){ el.classList.remove('active'); });
        a.classList.add('active');
      });
    }, { rootMargin: '-12% 0px -74% 0px', threshold: 0 });
    targets.forEach(function(t){ io.observe(t); });
  }

  // Copy code buttons
  document.querySelectorAll('.js-copy-code').forEach(function(btn){
    btn.addEventListener('click', function(){
      var card = btn.closest('.code-wrap, .mermaid-card');
      var code = card && card.querySelector('pre code');
      if (!code) return;
      var txt = code.textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function(){
          var old = btn.textContent; btn.textContent = '已复制';
          setTimeout(function(){ btn.textContent = old; }, 1400);
        });
      }
    });
  });

  // Modal (source chunks & mermaid zoom)
  var modalMask = document.getElementById('modalMask');
  var modalTitle = document.getElementById('modalTitle');
  var modalBody = document.getElementById('modalBody');
  function closeModal(){ modalMask.classList.remove('open'); modalBody.classList.remove('svg-zoom'); modalBody.innerHTML = ''; }
  document.getElementById('modalClose').addEventListener('click', closeModal);
  modalMask.addEventListener('click', function(e){ if (e.target === modalMask) closeModal(); });
  window.addEventListener('keydown', function(e){ if (e.key === 'Escape') { closeModal(); hideGloss(); } });

  document.querySelectorAll('.js-zoom-svg').forEach(function(btn){
    btn.addEventListener('click', function(){
      var svg = btn.closest('.mermaid-card') && btn.closest('.mermaid-card').querySelector('.mermaid-canvas svg');
      if (!svg) return;
      modalTitle.textContent = '逻辑图解 · 放大视图';
      modalBody.classList.add('svg-zoom');
      modalBody.innerHTML = svg.outerHTML;
      modalMask.classList.add('open');
    });
  });

  document.querySelectorAll('.cite-pill[data-chunk-id]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var ch = chunks[btn.dataset.chunkId];
      if (!ch) return;
      modalTitle.textContent = (ch.sourceTitle ? '《' + ch.sourceTitle + '》 ' : '') + (ch.locationLabel || ch.chapterTitle || '原文依据');
      modalBody.classList.remove('svg-zoom');
      modalBody.textContent = ch.content || '';
      modalMask.classList.add('open');
    });
  });

  // Glossary popover
  var glossPop = document.getElementById('glossPop');
  var glossTitle = document.getElementById('glossTitle');
  var glossPlain = document.getElementById('glossPlain');
  var glossAnalogy = document.getElementById('glossAnalogy');
  var activeGlossBtn = null;
  function hideGloss(){
    glossPop.classList.remove('open');
    if (activeGlossBtn) { activeGlossBtn.classList.remove('active'); activeGlossBtn = null; }
  }
  function showGloss(btn){
    if (activeGlossBtn) activeGlossBtn.classList.remove('active');
    activeGlossBtn = btn;
    btn.classList.add('active');
    glossTitle.textContent = btn.dataset.term || '';
    glossPlain.textContent = btn.dataset.plain || '';
    if (btn.dataset.analogy) {
      glossAnalogy.textContent = '类比：' + btn.dataset.analogy;
      glossAnalogy.style.display = 'block';
    } else {
      glossAnalogy.style.display = 'none';
    }
    glossPop.classList.add('open');
    var rect = btn.getBoundingClientRect();
    var w = glossPop.offsetWidth || 280;
    var h = glossPop.offsetHeight || 110;
    var left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left + rect.width / 2 - w / 2));
    var top = rect.top > h + 16 ? rect.top - h - 8 : rect.bottom + 8;
    glossPop.style.left = left + 'px';
    glossPop.style.top = top + 'px';
  }
  document.querySelectorAll('.gloss-term').forEach(function(btn){
    btn.addEventListener('click', function(e){
      e.stopPropagation();
      if (activeGlossBtn === btn && glossPop.classList.contains('open')) hideGloss();
      else showGloss(btn);
    });
  });
  document.addEventListener('click', function(e){
    if (!glossPop.contains(e.target)) hideGloss();
  });
})();
</script>
</body>
</html>`;
}
