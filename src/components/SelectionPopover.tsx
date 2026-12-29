import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Leaf,
  LocateFixed,
  MessageCircleQuestion,
  NotebookPen,
  Trash2,
} from 'lucide-react';
import type { NoteHighlight, NoteHighlightTargetType } from '../../shared/types';
import {
  extractSelectionAnchorFromRange,
  type TextSelectionAnchor,
} from '../utils/textHighlight';

interface SelectionPopoverProps {
  containerRef: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
  defaultTargetType?: NoteHighlightTargetType;
  defaultTargetId?: string;
  defaultTargetLabel?: string;
  highlights?: NoteHighlight[];
  noteTitleById?: Map<string, string>;
  onSaveToNote?: (anchor: TextSelectionAnchor) => void | Promise<void>;
  onAskCoach?: (anchor: TextSelectionAnchor) => void;
  onHarvestLeaf?: (anchor: TextSelectionAnchor) => void | Promise<void>;
  onLocateHighlight?: (highlight: NoteHighlight) => void;
  onRemoveHighlight?: (highlight: NoteHighlight) => void | Promise<void>;
}

interface ActiveHighlightPopup {
  highlight: NoteHighlight;
  top: number;
  left: number;
  above: boolean;
}

interface BubbleCoords {
  top: number;
  left: number;
  above: boolean;
}

function computeAnchorCoords(rect: DOMRect, estimatedHeight = 44): BubbleCoords {
  const above = rect.top > estimatedHeight + 18;
  const centerX = rect.left + rect.width / 2;
  const clampedLeft = Math.max(120, Math.min(window.innerWidth - 120, centerX));
  const top = above ? rect.top - 10 : rect.bottom + 10;
  return { top, left: clampedLeft, above };
}

export const SelectionPopover: React.FC<SelectionPopoverProps> = ({
  containerRef,
  disabled = false,
  defaultTargetType,
  defaultTargetId,
  defaultTargetLabel,
  highlights = [],
  noteTitleById,
  onSaveToNote,
  onAskCoach,
  onHarvestLeaf,
  onLocateHighlight,
  onRemoveHighlight,
}) => {
  const [selectionAnchor, setSelectionAnchor] = useState<TextSelectionAnchor | null>(null);
  const [bubbleCoords, setBubbleCoords] = useState<BubbleCoords | null>(null);
  const [highlightPopup, setHighlightPopup] = useState<ActiveHighlightPopup | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const selectionBubbleRef = useRef<HTMLDivElement | null>(null);
  const highlightPopoverRef = useRef<HTMLDivElement | null>(null);
  const highlightsRef = useRef<NoteHighlight[]>(highlights);
  highlightsRef.current = highlights;

  const clearSelectionState = useCallback(() => {
    setSelectionAnchor(null);
    setBubbleCoords(null);
  }, []);

  const readCurrentSelection = useCallback(() => {
    if (disabled) {
      clearSelectionState();
      return;
    }
    const container = containerRef.current;
    if (!container) {
      clearSelectionState();
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      clearSelectionState();
      return;
    }

    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    if (!container.contains(common)) {
      clearSelectionState();
      return;
    }

    // Ignore selections inside input / textarea controls
    const anchorEl =
      common.nodeType === Node.ELEMENT_NODE ? (common as HTMLElement) : common.parentElement;
    if (anchorEl?.closest('input, textarea, select, [data-no-highlight="true"]')) {
      clearSelectionState();
      return;
    }

    // Resolve nested [data-kt-hl-id] scope if present (e.g., individual chunk in SourceReaderDrawer)
    const scopeEl =
      (anchorEl?.closest('[data-kt-hl-id]') as HTMLElement | null) ?? container;
    const effectiveScope = container.contains(scopeEl) ? scopeEl : container;

    const extracted = extractSelectionAnchorFromRange(effectiveScope, range);
    if (!extracted || extracted.quoteText.length < 2) {
      clearSelectionState();
      return;
    }

    let rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      const rects = range.getClientRects();
      if (rects.length > 0) rect = rects[0];
    }
    if (rect.width === 0 && rect.height === 0) {
      clearSelectionState();
      return;
    }

    const scopedType = effectiveScope.dataset.ktHlType as NoteHighlightTargetType | undefined;
    const scopedId = effectiveScope.dataset.ktHlId;
    const scopedLabel = effectiveScope.dataset.ktHlLabel;

    setHighlightPopup(null);
    setSelectionAnchor({
      ...extracted,
      targetType: scopedType ?? defaultTargetType,
      targetId: scopedId ?? defaultTargetId,
      targetLabel: scopedLabel ?? defaultTargetLabel,
      rect,
    });
    setBubbleCoords(computeAnchorCoords(rect, 44));
  }, [
    clearSelectionState,
    containerRef,
    defaultTargetId,
    defaultTargetLabel,
    defaultTargetType,
    disabled,
  ]);

  // Listen for text selections & clicks on existing <mark class="kt-note-highlight">
  useEffect(() => {
    const container = containerRef.current;
    if (!container || disabled) return;

    const scheduleRead = () => {
      window.setTimeout(() => readCurrentSelection(), 12);
    };

    const handleContainerClick = (e: MouseEvent) => {
      // Do not pop highlight menu if user just dragged a text selection
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) return;

      const target = e.target as HTMLElement | null;
      const mark = target?.closest('mark.kt-note-highlight[data-kt-highlight-id]') as HTMLElement | null;
      if (!mark || !container.contains(mark)) return;

      const hlId = mark.dataset.ktHighlightId;
      if (!hlId) return;
      const found = highlightsRef.current.find((h) => h.id === hlId);
      if (!found) return;

      e.stopPropagation();
      clearSelectionState();
      const rect = mark.getBoundingClientRect();
      const coords = computeAnchorCoords(rect, 88);
      setHighlightPopup({
        highlight: found,
        ...coords,
      });
    };

    container.addEventListener('mouseup', scheduleRead);
    container.addEventListener('keyup', scheduleRead);
    container.addEventListener('touchend', scheduleRead);
    container.addEventListener('click', handleContainerClick);

    return () => {
      container.removeEventListener('mouseup', scheduleRead);
      container.removeEventListener('keyup', scheduleRead);
      container.removeEventListener('touchend', scheduleRead);
      container.removeEventListener('click', handleContainerClick);
    };
  }, [clearSelectionState, containerRef, disabled, readCurrentSelection]);

  // Dismiss popovers on outside click, Escape, scroll, or collapsed selection
  useEffect(() => {
    if (!selectionAnchor && !highlightPopup) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        selectionBubbleRef.current?.contains(target) ||
        highlightPopoverRef.current?.contains(target)
      ) {
        return;
      }
      setHighlightPopup(null);
      // Let mouseup re-evaluate if user starts dragging a new selection
      clearSelectionState();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearSelectionState();
        setHighlightPopup(null);
      }
    };

    const handleScroll = () => {
      clearSelectionState();
      setHighlightPopup(null);
    };

    const handleSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        clearSelectionState();
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    document.addEventListener('selectionchange', handleSelectionChange);

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [clearSelectionState, highlightPopup, selectionAnchor]);

  const finishSelectionAction = () => {
    clearSelectionState();
    window.getSelection()?.removeAllRanges();
  };

  const runAction = async (
    key: string,
    fn?: (anchor: TextSelectionAnchor) => void | Promise<void>,
  ) => {
    if (!selectionAnchor || !fn || busyAction) return;
    const snap = selectionAnchor;
    setBusyAction(key);
    try {
      await fn(snap);
      finishSelectionAction();
    } finally {
      setBusyAction(null);
    }
  };

  const linkedNoteTitle =
    highlightPopup?.highlight.noteId && noteTitleById
      ? noteTitleById.get(highlightPopup.highlight.noteId) ?? null
      : null;

  return (
    <>
      {selectionAnchor &&
        bubbleCoords &&
        createPortal(
          <div
            ref={selectionBubbleRef}
            className={`kt-selection-bubble ${bubbleCoords.above ? 'above' : 'below'}`}
            style={{ top: bubbleCoords.top, left: bubbleCoords.left }}
            role="toolbar"
            aria-label="划词快捷操作"
            onMouseDown={(e) => e.preventDefault()}
          >
            {onSaveToNote && (
              <button
                type="button"
                className="kt-sel-btn primary"
                disabled={busyAction !== null}
                onClick={() => runAction('note', onSaveToNote)}
              >
                <NotebookPen size={13} />
                <span>{busyAction === 'note' ? '记录中…' : '记入笔记'}</span>
              </button>
            )}
            {onAskCoach && (
              <button
                type="button"
                className="kt-sel-btn"
                disabled={busyAction !== null}
                onClick={() => runAction('coach', onAskCoach)}
              >
                <MessageCircleQuestion size={13} />
                <span>问私教</span>
              </button>
            )}
            {onHarvestLeaf && (
              <button
                type="button"
                className="kt-sel-btn"
                disabled={busyAction !== null}
                onClick={() => runAction('leaf', onHarvestLeaf)}
              >
                <Leaf size={13} />
                <span>{busyAction === 'leaf' ? '摘录中…' : '摘为叶子'}</span>
              </button>
            )}
          </div>,
          document.body,
        )}

      {highlightPopup &&
        createPortal(
          <div
            ref={highlightPopoverRef}
            className={`kt-highlight-popover ${highlightPopup.above ? 'above' : 'below'}`}
            style={{ top: highlightPopup.top, left: highlightPopup.left }}
            role="dialog"
            aria-label="高亮摘录操作"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="kt-hl-pop-quote">
              “{highlightPopup.highlight.quoteText.slice(0, 46)}
              {highlightPopup.highlight.quoteText.length > 46 ? '…' : ''}”
            </div>
            {linkedNoteTitle && (
              <div className="kt-hl-pop-meta">已记入《{linkedNoteTitle}》</div>
            )}
            <div className="kt-hl-pop-actions">
              {onLocateHighlight && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => {
                    const hl = highlightPopup.highlight;
                    setHighlightPopup(null);
                    onLocateHighlight(hl);
                  }}
                >
                  <LocateFixed size={12} /> 在笔记中定位
                </button>
              )}
              {onRemoveHighlight && (
                <button
                  type="button"
                  className="btn sm ghost"
                  style={{ color: 'var(--brick)' }}
                  onClick={async () => {
                    const hl = highlightPopup.highlight;
                    setHighlightPopup(null);
                    await onRemoveHighlight(hl);
                  }}
                >
                  <Trash2 size={12} /> 取消高亮
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
