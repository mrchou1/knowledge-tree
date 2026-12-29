export interface TextQuoteMatch {
  start: number;
  end: number;
}

export interface TextQuoteInput {
  id: string;
  quoteText: string;
  prefixCtx?: string;
  suffixCtx?: string;
}

export interface ResolvedTextQuoteMatch extends TextQuoteMatch {
  id: string;
}

function commonSuffixScore(a: string, b: string): number {
  let score = 0;
  let ia = a.length - 1;
  let ib = b.length - 1;
  while (ia >= 0 && ib >= 0) {
    if (a[ia] !== b[ib]) break;
    score++;
    ia--;
    ib--;
  }
  return score;
}

function commonPrefixScore(a: string, b: string): number {
  let score = 0;
  const max = Math.min(a.length, b.length);
  while (score < max && a[score] === b[score]) {
    score++;
  }
  return score;
}

function normalizeWhitespaceWithMap(input: string): {
  normalized: string;
  origStart: number[];
  origEnd: number[];
} {
  let normalized = '';
  const origStart: number[] = [];
  const origEnd: number[] = [];

  let i = 0;
  while (i < input.length) {
    if (/\s/.test(input[i])) {
      const start = i;
      while (i < input.length && /\s/.test(input[i])) i++;
      // Keep single space when separating non-empty content
      if (normalized.length > 0 && i < input.length) {
        normalized += ' ';
        origStart.push(start);
        origEnd.push(i);
      }
    } else {
      normalized += input[i];
      origStart.push(i);
      origEnd.push(i + 1);
      i++;
    }
  }

  return { normalized, origStart, origEnd };
}

function scoreMatch(
  text: string,
  start: number,
  end: number,
  prefixCtx: string,
  suffixCtx: string,
): number {
  let score = 0;
  if (prefixCtx) {
    const before = text.slice(Math.max(0, start - prefixCtx.length - 8), start);
    score += commonSuffixScore(before, prefixCtx) * 2;
    if (before.endsWith(prefixCtx)) score += 20;
  }
  if (suffixCtx) {
    const after = text.slice(end, Math.min(text.length, end + suffixCtx.length + 8));
    score += commonPrefixScore(after, suffixCtx) * 2;
    if (after.startsWith(suffixCtx)) score += 20;
  }
  return score;
}

/**
 * Pure Text Quote Anchor matcher (W3C Web Annotation TextQuoteSelector semantics):
 * 1) Finds exact substring candidates and disambiguates repeated quotes using prefixCtx/suffixCtx.
 * 2) Falls back to whitespace-collapsed matching mapped back to exact original offsets.
 */
export function findTextQuoteMatch(
  fullText: string,
  quoteText: string,
  prefixCtx = '',
  suffixCtx = '',
): TextQuoteMatch | null {
  const quote = quoteText.trim();
  if (!fullText || !quote) return null;

  const exactCandidates: TextQuoteMatch[] = [];
  let cursor = 0;
  while (cursor <= fullText.length - quote.length) {
    const idx = fullText.indexOf(quote, cursor);
    if (idx === -1) break;
    exactCandidates.push({ start: idx, end: idx + quote.length });
    cursor = idx + 1;
  }

  if (exactCandidates.length === 1) {
    return exactCandidates[0];
  }
  if (exactCandidates.length > 1) {
    let best = exactCandidates[0];
    let bestScore = -1;
    for (const cand of exactCandidates) {
      const s = scoreMatch(fullText, cand.start, cand.end, prefixCtx, suffixCtx);
      if (s > bestScore) {
        bestScore = s;
        best = cand;
      }
    }
    return best;
  }

  // Fallback: whitespace-normalized matching (handles line breaks / block boundary spacing)
  const normQuote = quote.replace(/\s+/g, ' ').trim();
  if (!normQuote) return null;
  const normPrefix = prefixCtx.replace(/\s+/g, ' ').trim();
  const normSuffix = suffixCtx.replace(/\s+/g, ' ').trim();
  const mapped = normalizeWhitespaceWithMap(fullText);

  const normCandidates: Array<{ nStart: number; nEnd: number; start: number; end: number }> = [];
  let nCursor = 0;
  while (nCursor <= mapped.normalized.length - normQuote.length) {
    const idx = mapped.normalized.indexOf(normQuote, nCursor);
    if (idx === -1) break;
    const nEnd = idx + normQuote.length;
    const origS = mapped.origStart[idx];
    const origE = mapped.origEnd[nEnd - 1];
    if (origS !== undefined && origE !== undefined && origE > origS) {
      normCandidates.push({ nStart: idx, nEnd, start: origS, end: origE });
    }
    nCursor = idx + 1;
  }

  if (normCandidates.length === 0) return null;
  if (normCandidates.length === 1) {
    return { start: normCandidates[0].start, end: normCandidates[0].end };
  }

  let best = normCandidates[0];
  let bestScore = -1;
  for (const cand of normCandidates) {
    const s = scoreMatch(mapped.normalized, cand.nStart, cand.nEnd, normPrefix, normSuffix);
    if (s > bestScore) {
      bestScore = s;
      best = cand;
    }
  }
  return { start: best.start, end: best.end };
}

/**
 * Resolves a batch of Text Quote Anchors against fullText into sorted, non-overlapping ranges
 * so DOM highlight marks never nest or corrupt sibling boundaries.
 */
export function resolveNonOverlappingQuoteMatches(
  fullText: string,
  quotes: TextQuoteInput[],
): ResolvedTextQuoteMatch[] {
  const matched: ResolvedTextQuoteMatch[] = [];
  for (const q of quotes) {
    const m = findTextQuoteMatch(fullText, q.quoteText, q.prefixCtx ?? '', q.suffixCtx ?? '');
    if (m && m.end > m.start) {
      matched.push({ id: q.id, start: m.start, end: m.end });
    }
  }

  // Sort by start ascending; for identical start prefer longer span first
  matched.sort((a, b) => (a.start !== b.start ? a.start - b.start : b.end - a.end));

  const nonOverlapping: ResolvedTextQuoteMatch[] = [];
  let lastEnd = -1;
  for (const item of matched) {
    if (item.start >= lastEnd) {
      nonOverlapping.push(item);
      lastEnd = item.end;
    }
  }
  return nonOverlapping;
}
