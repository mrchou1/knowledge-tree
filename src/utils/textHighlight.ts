import { useLayoutEffect } from 'react';
import type { NoteHighlight } from '../../shared/types';
import { resolveNonOverlappingQuoteMatches } from '../../shared/textQuote';

// Never walk or wrap text inside Mermaid SVG, KaTeX math, code blocks, citation pills, popovers, or form controls.
// Note: `.glossary-term` is a <button>, so we explicitly allow reading its text while NEVER mutating its child TextNode!
const SKIP_ANCESTOR_SELECTOR = [
  'svg',
  '.md-mermaid-wrap',
  '.md-mermaid-canvas',
  '.md-mermaid-source',
  '.katex',
  '.katex-display',
  '.md-math-block',
  '.md-math-inline',
  'pre',
  'code',
  '.md-pre',
  '.inline-cite-pill',
  '.glossary-popover',
  '.kt-selection-bubble',
  '.kt-highlight-popover',
  '[data-no-highlight="true"]',
  'input',
  'textarea',
  'select',
  'script',
  'style',
].join(', ');

export interface HighlightableSegment {
  node: Text;
  start: number;
  end: number;
  glossaryButton: HTMLElement | null;
}

export interface TextSelectionAnchor {
  quoteText: string;
  prefixCtx: string;
  suffixCtx: string;
  targetType?: 'lesson' | 'digest' | 'source_chunk';
  targetId?: string;
  targetLabel?: string;
  rect: DOMRect;
}

function isSkippedNode(node: Node): boolean {
  const el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : node.parentElement;
  if (!el) return true;
  if (el.closest(SKIP_ANCESTOR_SELECTOR)) return true;
  const btn = el.closest('button');
  if (btn && !btn.classList.contains('glossary-term')) return true;
  return false;
}

export function collectHighlightableSegments(root: HTMLElement): {
  fullText: string;
  segments: HighlightableSegment[];
} {
  const segments: HighlightableSegment[] = [];
  let fullText = '';

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const val = node.nodeValue ?? '';
      if (!val) return NodeFilter.FILTER_REJECT;
      if (isSkippedNode(node)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? '';
    const start = fullText.length;
    fullText += value;
    const glossaryButton = textNode.parentElement?.closest('button.glossary-term') as HTMLElement | null;
    segments.push({
      node: textNode,
      start,
      end: fullText.length,
      glossaryButton,
    });
    current = walker.nextNode();
  }

  return { fullText, segments };
}

/**
 * Restores the container DOM back to pristine TextNodes by unwrapping all
 * <mark class="kt-note-highlight"> elements and removing glossary highlight markers.
 */
export function clearContainerHighlights(root: HTMLElement | null): void {
  if (!root) return;

  const marks = root.querySelectorAll('mark.kt-note-highlight');
  const touchedParents = new Set<Node>();
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    touchedParents.add(parent);
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
  });

  touchedParents.forEach((parent) => {
    try {
      parent.normalize();
    } catch {
      // ignore
    }
  });

  const glossTerms = root.querySelectorAll<HTMLElement>('button.glossary-term[data-kt-highlight-id]');
  glossTerms.forEach((el) => {
    delete el.dataset.ktHighlightId;
  });
}

/**
 * Safely applies non-overlapping warm-yellow <mark class="kt-note-highlight"> wrappers
 * for the given Text Quote Anchors without mutating Mermaid SVG, KaTeX, code blocks,
 * citation pills, or glossary button text nodes.
 */
export function applyContainerHighlights(
  root: HTMLElement | null,
  highlights: NoteHighlight[],
): void {
  if (!root) return;
  clearContainerHighlights(root);
  if (!highlights || highlights.length === 0) return;

  const { fullText, segments } = collectHighlightableSegments(root);
  if (!fullText || segments.length === 0) return;

  const matches = resolveNonOverlappingQuoteMatches(
    fullText,
    highlights.map((h) => ({
      id: h.id,
      quoteText: h.quoteText,
      prefixCtx: h.prefixCtx,
      suffixCtx: h.suffixCtx,
    })),
  );
  if (matches.length === 0) return;

  // Plan per-segment slices so we mutate each TextNode once in reverse offset order
  type TextSlice = { startOffset: number; endOffset: number; highlightId: string };
  const slicesByNode = new Map<Text, TextSlice[]>();
  const glossaryMatches = new Map<HTMLElement, string>();

  for (const m of matches) {
    for (const seg of segments) {
      if (seg.end <= m.start) continue;
      if (seg.start >= m.end) break;

      const localStart = Math.max(0, m.start - seg.start);
      const localEnd = Math.min(seg.end - seg.start, m.end - seg.start);
      if (localEnd <= localStart) continue;

      if (seg.glossaryButton) {
        // Never mutate child TextNode inside React-managed <button class="glossary-term">
        glossaryMatches.set(seg.glossaryButton, m.id);
        continue;
      }

      const list = slicesByNode.get(seg.node) ?? [];
      list.push({ startOffset: localStart, endOffset: localEnd, highlightId: m.id });
      slicesByNode.set(seg.node, list);
    }
  }

  glossaryMatches.forEach((hlId, el) => {
    el.dataset.ktHighlightId = hlId;
  });

  slicesByNode.forEach((slices, textNode) => {
    const parent = textNode.parentNode;
    if (!parent) return;
    const text = textNode.nodeValue ?? '';
    if (!text) return;

    slices.sort((a, b) => a.startOffset - b.startOffset);
    const frag = document.createDocumentFragment();
    let cursor = 0;

    for (const sl of slices) {
      const s = Math.max(cursor, sl.startOffset);
      const e = Math.min(text.length, sl.endOffset);
      if (e <= s) continue;

      if (s > cursor) {
        frag.appendChild(document.createTextNode(text.slice(cursor, s)));
      }
      const mark = document.createElement('mark');
      mark.className = 'kt-note-highlight';
      mark.dataset.ktHighlightId = sl.highlightId;
      mark.textContent = text.slice(s, e);
      frag.appendChild(mark);
      cursor = e;
    }

    if (cursor < text.length) {
      frag.appendChild(document.createTextNode(text.slice(cursor)));
    }

    parent.replaceChild(frag, textNode);
  });
}

/**
 * Extracts a W3C Text Quote Anchor (quoteText + 36-char prefixCtx + 36-char suffixCtx)
 * from the active DOM Range within `scopeRoot`, using the exact same TreeWalker stream
 * used to re-apply highlights.
 */
export function extractSelectionAnchorFromRange(
  scopeRoot: HTMLElement,
  range: Range,
): { quoteText: string; prefixCtx: string; suffixCtx: string } | null {
  const { fullText, segments } = collectHighlightableSegments(scopeRoot);
  if (segments.length > 0 && fullText) {
    let selStart = -1;
    let selEnd = -1;

    for (const seg of segments) {
      let intersects = false;
      try {
        intersects = range.intersectsNode(seg.node);
      } catch {
        intersects = false;
      }
      if (!intersects) continue;

      const nodeLen = seg.end - seg.start;
      const localStart = range.startContainer === seg.node ? range.startOffset : 0;
      const localEnd = range.endContainer === seg.node ? range.endOffset : nodeLen;
      const clampedStart = Math.max(0, Math.min(nodeLen, localStart));
      const clampedEnd = Math.max(clampedStart, Math.min(nodeLen, localEnd));
      if (clampedEnd <= clampedStart) continue;

      if (selStart === -1) selStart = seg.start + clampedStart;
      selEnd = seg.start + clampedEnd;
    }

    if (selStart !== -1 && selEnd > selStart) {
      const raw = fullText.slice(selStart, selEnd);
      const leadTrim = raw.length - raw.trimStart().length;
      const trailTrim = raw.length - raw.trimEnd().length;
      const adjStart = selStart + leadTrim;
      const adjEnd = selEnd - trailTrim;
      if (adjEnd > adjStart) {
        const quoteText = fullText.slice(adjStart, adjEnd).slice(0, 1000);
        const prefixCtx = fullText.slice(Math.max(0, adjStart - 36), adjStart);
        const suffixCtx = fullText.slice(adjEnd, Math.min(fullText.length, adjEnd + 36));
        if (quoteText.length >= 2) {
          return { quoteText, prefixCtx, suffixCtx };
        }
      }
    }
  }

  // Fallback for selections inside skipped elements (e.g., code blocks) so user can still Ask Coach / Note it
  const fallback = range.toString().trim();
  if (fallback.length >= 2) {
    return {
      quoteText: fallback.slice(0, 1000),
      prefixCtx: '',
      suffixCtx: '',
    };
  }
  return null;
}

/**
 * React hook that safely applies and cleans up warm-yellow text highlights inside a container.
 */
export function useTextHighlights(
  containerRef: React.RefObject<HTMLElement | null>,
  highlights: NoteHighlight[],
  contentKey: string,
): void {
  const sig = highlights
    .map((h) => `${h.id}:${h.targetId}:${h.quoteText.length}`)
    .join('|');

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    applyContainerHighlights(el, highlights);
    return () => {
      clearContainerHighlights(el);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, sig, contentKey]);
}

/**
 * React hook for containers holding multiple independently-scoped highlight targets
 * (e.g., SourceReaderDrawer with multiple SourceChunk cards marked with [data-kt-hl-id]).
 */
export function useScopedTextHighlights(
  containerRef: React.RefObject<HTMLElement | null>,
  highlights: NoteHighlight[],
  contentKey: string,
): void {
  const sig = highlights
    .map((h) => `${h.id}:${h.targetId}:${h.quoteText.length}`)
    .join('|');

  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const scopes = Array.from(root.querySelectorAll<HTMLElement>('[data-kt-hl-id]'));
    const byTarget = new Map<string, NoteHighlight[]>();
    for (const hl of highlights) {
      const list = byTarget.get(hl.targetId) ?? [];
      list.push(hl);
      byTarget.set(hl.targetId, list);
    }

    for (const scopeEl of scopes) {
      const targetId = scopeEl.dataset.ktHlId ?? '';
      applyContainerHighlights(scopeEl, byTarget.get(targetId) ?? []);
    }

    return () => {
      for (const scopeEl of scopes) {
        clearContainerHighlights(scopeEl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, sig, contentKey]);
}
