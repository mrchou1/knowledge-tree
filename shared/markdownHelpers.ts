import type { LessonGlossaryTerm } from './types.js';

/**
 * Sanitizes LLM-generated Mermaid diagram source so common Chinese/punctuation quirks
 * (unquoted parentheses/colons inside node labels, full-width semicolons, etc.) render reliably.
 */
export function sanitizeMermaidCode(raw: string): string {
  let code = raw.replace(/\r\n/g, '\n').trim();
  // Strip accidental nested fences or leading "mermaid" line
  code = code.replace(/^```mermaid\s*/i, '').replace(/```\s*$/, '').trim();

  const rawLines = code.split('\n');
  const firstMeaningful =
    rawLines.find((l) => l.trim() && !l.trim().startsWith('%%'))?.trim() ?? '';
  const isFlowOrGraph = /^(?:flowchart|graph)\s+/i.test(firstMeaningful);

  // Join broken edge lines where an LLM wraps right after an arrow or edge label:
  // e.g. `C -->|"通过"|\n  D["签名执行制品"]` -> `C -->|"通过"| D["签名执行制品"]`
  const joinedLines: string[] = [];
  const trailingEdgeRe =
    /(?:-->|-.->|==>|---|-\.-|===|~~>|o--o|x--x|<-->)(?:\s*\|[^|\n]*\|)?\s*$/;
  for (let i = 0; i < rawLines.length; i++) {
    let cur = rawLines[i];
    if (isFlowOrGraph) {
      while (trailingEdgeRe.test(cur.trim()) && i + 1 < rawLines.length) {
        const nextTrim = rawLines[i + 1].trim();
        if (
          !nextTrim ||
          nextTrim.startsWith('%%') ||
          /^(?:subgraph|end|style|classDef|class|linkStyle|click)\b/i.test(nextTrim)
        ) {
          break;
        }
        cur = `${cur.trimEnd()} ${nextTrim}`;
        i++;
      }
    }
    joinedLines.push(cur);
  }

  const sanitizedLines = joinedLines.map((origLine) => {
    let line = origLine
      .replace(/；\s*$/, ';')
      .replace(/-->\s*\|([^|]+)\|/g, (_m, edgeLbl: string) => {
        const clean = edgeLbl.trim();
        if (!clean) return '-->';
        if (clean.startsWith('"') && clean.endsWith('"')) return `-->|${clean}|`;
        if (/[()（）[\]{}:：<>]/.test(clean)) {
          const escaped = clean.replace(/"/g, '”');
          return `-->|"${escaped}"|`;
        }
        return `-->|${clean}|`;
      });

    if (!isFlowOrGraph) return line;
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith('%%') ||
      /^(?:flowchart|graph|subgraph|end|style|classDef|class|linkStyle|click)\b/i.test(trimmed)
    ) {
      return line;
    }

    // Auto-quote single-bracket node labels containing special chars: id[Label (info)] -> id["Label (info)"]
    // Carefully skips double shapes like [[...]], [(...)], ([...]), or already quoted ["..."]
    line = line.replace(
      /\b([A-Za-z_][\w-]*)\[(?!\[|\(|"|\s*")([^[\]\n]+)\](?!\])/g,
      (_m, id: string, label: string) => {
        const clean = label.trim();
        if (/[()（）:：,，/<>&"“”]/.test(clean)) {
          return `${id}["${clean.replace(/"/g, '”')}"]`;
        }
        return `${id}[${clean}]`;
      },
    );

    // Auto-quote decision diamond labels containing special chars: id{Condition (x > 0)?} -> id{"Condition (x > 0)?"}
    line = line.replace(
      /\b([A-Za-z_][\w-]*)\{(?!\{|"|\s*")([^{}\n]+)\}(?!\})/g,
      (_m, id: string, label: string) => {
        const clean = label.trim();
        if (/[()（）:：,，/<>&"“”？?]/.test(clean)) {
          return `${id}{"${clean.replace(/"/g, '”')}"}`;
        }
        return `${id}{${clean}}`;
      },
    );

    return line;
  });

  return sanitizedLines.join('\n').trim();
}

/**
 * Deterministic short key for a Mermaid block so frontend pre-rendered SVGs match server HTML assembly.
 */
export function mermaidBlockKey(rawCode: string): string {
  const norm = sanitizeMermaidCode(rawCode);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `m_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${norm.length}`;
}

/**
 * Extracts all fenced ```mermaid blocks from Markdown text (including inside :::think blocks).
 */
export function extractMermaidBlocks(md: string): Array<{ key: string; code: string }> {
  if (!md) return [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const results: Array<{ key: string; code: string }> = [];
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      if (lang === 'mermaid') {
        const rawCode = buf.join('\n').trim();
        if (rawCode) {
          results.push({ key: mermaidBlockKey(rawCode), code: rawCode });
        }
      }
      continue;
    }
    i++;
  }
  return results;
}

/**
 * Repairs common LaTeX commands corrupted when an LLM outputs single-escaped or triple-escaped
 * backslashes inside JSON strings (e.g. `\times` -> `<TAB>imes`, `\\\times` -> `\<TAB>imes`,
 * `\frac` -> `<FF>rac`, `\beta` -> `<BS>eta`, `\rho` -> `<CR>ho`, `\neq` -> `<LF>eq`).
 */
export function sanitizeLatexExpr(raw: string): string {
  return raw
    .replace(
      /\\?\t(?=(?:imes|ext(?:rm|bf|it|sf|tt)?|heta|au|o\b|op\b|riangle|anh?|ilde|frac|iny|race|ag|hick|hin|op|dots))/g,
      '\\t',
    )
    .replace(/\\?\f(?=(?:rac|orall|lat|rown))/g, '\\f')
    .replace(
      /\\?\x08(?=(?:eta|inom|ig[glmr]?|igg[lr]?|egin|ar\b|oldsymbol|oxed|m\b|f\b|ullet|ot\b|ackslash|race|rack|igcap|igcup|igoplus|igotimes|igvee|igwedge))/g,
      '\\b',
    )
    .replace(/\\?\r(?=(?:ho|ight(?:arrow|harpoon)?|m\b|angle|ceil|floor|vert|brace|atio))/g, '\\r')
    .replace(
      /\\?\n(?=(?:eq\b|e\b|abla|otin|eg\b|u\b|atural|mid|parallel|subset|supset|less|gtr|cong|sim|approx))/g,
      '\\n',
    )
    .trim();
}

/**
 * Guard that distinguishes real inline LaTeX math ($x$, $O(n \log n)$, $E=mc^2$)
 * from currency prose like "$50 涨到 $100" or "$50 to $100".
 */
export function isLikelyInlineMath(expr: string): boolean {
  if (!expr) return false;
  if (/^\s|\s$/.test(expr)) return false;
  if (expr.includes('\n')) return false;

  const withoutLatexText = expr.replace(/\\(?:text|textrm|mathbf|mathrm)\{[^}]*\}/g, '');
  if (/[\u4e00-\u9fff]/.test(withoutLatexText)) {
    return false;
  }

  if (/^\d[\d,.]*\s*(?:USD|CNY|RMB|EUR|k|K|M|B)$/i.test(expr)) {
    return false;
  }

  if (/\s/.test(expr) && !/[\\^_=+\-*/<>(){}[\]|∑∫√∂∞≈≠≤≥α-ωΑ-Ω]/.test(expr)) {
    return false;
  }

  return true;
}

export type InlineSegment =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'math'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'link'; label: string; href: string }
  | { type: 'cite'; nums: number[] };

/**
 * Tokenizes a single Markdown line into structured inline tokens.
 */
export function tokenizeInlineMarkdown(line: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  let i = 0;
  let buf = '';

  const flushBuf = () => {
    if (buf) {
      out.push({ type: 'text', value: buf });
      buf = '';
    }
  };

  while (i < line.length) {
    if (line[i] === '\\' && line[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }

    if (line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i + 1) {
        flushBuf();
        out.push({ type: 'code', value: line.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (line[i] === '\\' && line[i + 1] === '(') {
      const end = line.indexOf('\\)', i + 2);
      if (end > i + 2) {
        const expr = line.slice(i + 2, end).trim();
        if (expr) {
          flushBuf();
          out.push({ type: 'math', value: expr });
          i = end + 2;
          continue;
        }
      }
    }

    if (line[i] === '$' && line[i + 1] === '$') {
      const end = line.indexOf('$$', i + 2);
      if (end > i + 2) {
        const expr = line.slice(i + 2, end).trim();
        if (expr) {
          flushBuf();
          out.push({ type: 'math', value: expr });
          i = end + 2;
          continue;
        }
      }
    }

    if (line[i] === '$' && line[i + 1] !== '$' && (i === 0 || line[i - 1] !== '$')) {
      let end = -1;
      for (let j = i + 1; j < line.length; j++) {
        if (line[j] === '\\') {
          j++;
          continue;
        }
        if (line[j] === '$') {
          if (line[j + 1] === '$' || /[0-9]/.test(line[j + 1] ?? '')) {
            break;
          }
          end = j;
          break;
        }
      }
      if (end > i + 1) {
        const expr = line.slice(i + 1, end);
        if (isLikelyInlineMath(expr)) {
          flushBuf();
          out.push({ type: 'math', value: expr });
          i = end + 1;
          continue;
        }
      }
    }

    if (line[i] === '*' && line[i + 1] === '*') {
      const end = line.indexOf('**', i + 2);
      if (end > i + 2) {
        flushBuf();
        out.push({ type: 'bold', value: line.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
    }

    if (line[i] === '*' && line[i + 1] !== '*' && line[i + 1] !== ' ') {
      const end = line.indexOf('*', i + 1);
      if (end > i + 1 && line[end - 1] !== ' ') {
        flushBuf();
        out.push({ type: 'italic', value: line.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (line[i] === '[') {
      const rest = line.slice(i);
      const citeMatch = rest.match(/^\[C\d+(?:\s*[,，、]\s*C?\d+)*\]/i);
      if (citeMatch) {
        const nums = Array.from(citeMatch[0].matchAll(/\d+/g))
          .map((m) => Number(m[0]))
          .filter((n) => Number.isFinite(n) && n >= 1);
        if (nums.length > 0) {
          flushBuf();
          out.push({ type: 'cite', nums });
          i += citeMatch[0].length;
          continue;
        }
      }

      const linkMatch = rest.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
      if (linkMatch) {
        flushBuf();
        out.push({ type: 'link', label: linkMatch[1], href: linkMatch[2] });
        i += linkMatch[0].length;
        continue;
      }
    }

    buf += line[i];
    i++;
  }

  flushBuf();
  return out;
}

export type GlossaryTextChunk =
  | { type: 'text'; value: string }
  | { type: 'term'; matchedText: string; entry: LessonGlossaryTerm };

function isAsciiWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

/**
 * Splits a plain text segment so each glossary term is highlighted AT MOST ONCE across
 * an entire rendered article (tracked via `usedTerms`), prioritizing longer terms first
 * and respecting word boundaries for pure ASCII acronyms.
 */
export function splitTextWithGlossary(
  text: string,
  glossary: LessonGlossaryTerm[],
  usedTerms: Set<string>,
): GlossaryTextChunk[] {
  if (!text || glossary.length === 0) {
    return [{ type: 'text', value: text }];
  }

  const allValidTerms = glossary
    .map((g) => ({ entry: g, key: g.term.trim().toLowerCase(), len: g.term.trim().length }))
    .filter((t) => t.len >= 2)
    .sort((a, b) => b.len - a.len);

  const candidates = allValidTerms.filter((t) => !usedTerms.has(t.key));
  if (candidates.length === 0) {
    return [{ type: 'text', value: text }];
  }

  const lowerFull = text.toLowerCase();

  const isInsideLongerTerm = (absIdx: number, len: number): boolean => {
    for (const longer of allValidTerms) {
      if (longer.len <= len) break;
      const startMin = Math.max(0, absIdx - (longer.len - len));
      const startMax = Math.min(absIdx, lowerFull.length - longer.len);
      for (let s = startMin; s <= startMax; s++) {
        if (lowerFull.startsWith(longer.key, s)) {
          return true;
        }
      }
    }
    return false;
  };

  const out: GlossaryTextChunk[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    let bestPos = -1;
    let bestEntry: LessonGlossaryTerm | null = null;
    let bestLen = 0;
    const lowerSlice = lowerFull.slice(cursor);

    for (const { entry, key, len } of candidates) {
      if (usedTerms.has(key)) continue;
      const isPureAscii = /^[a-z0-9_.\-+]+$/i.test(entry.term.trim());

      let searchFrom = 0;
      while (searchFrom < lowerSlice.length) {
        const relIdx = lowerSlice.indexOf(key, searchFrom);
        if (relIdx === -1) break;
        const absIdx = cursor + relIdx;

        if (isPureAscii) {
          const prevCh = text[absIdx - 1];
          const nextCh = text[absIdx + len];
          if (isAsciiWordChar(prevCh) || isAsciiWordChar(nextCh)) {
            searchFrom = relIdx + 1;
            continue;
          }
        }

        if (isInsideLongerTerm(absIdx, len)) {
          searchFrom = relIdx + 1;
          continue;
        }

        if (
          bestPos === -1 ||
          absIdx < bestPos ||
          (absIdx === bestPos && len > bestLen)
        ) {
          bestPos = absIdx;
          bestEntry = entry;
          bestLen = len;
        }
        break;
      }
    }

    if (bestPos === -1 || !bestEntry) {
      out.push({ type: 'text', value: text.slice(cursor) });
      break;
    }

    if (bestPos > cursor) {
      out.push({ type: 'text', value: text.slice(cursor, bestPos) });
    }

    usedTerms.add(bestEntry.term.trim().toLowerCase());
    out.push({
      type: 'term',
      matchedText: text.slice(bestPos, bestPos + bestLen),
      entry: bestEntry,
    });
    cursor = bestPos + bestLen;
  }

  return out;
}
