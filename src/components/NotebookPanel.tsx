import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bold,
  Check,
  CheckSquare,
  Code,
  Columns2,
  Copy,
  Download,
  Edit3,
  Eye,
  GripHorizontal,
  Heading2,
  List,
  MapPin,
  NotebookPen,
  PanelRight,
  Pencil,
  PictureInPicture2,
  Plus,
  Quote,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { TreeNotebookController } from '../hooks/useTreeNotebook';
import { MarkdownView } from './MarkdownView';
import { useToast } from './Toast';

interface NotebookPanelProps {
  notebook: TreeNotebookController;
  /** 'reader' enables wide-screen right docked split pane (default) + toggle to floating; 'panorama' defaults to floating window on desktop */
  surface: 'reader' | 'panorama';
  hasHairline?: boolean;
  currentContextLabel?: string;
}

const WIDE_DOCK_QUERY = '(min-width: 1100px)';
const DESKTOP_FLOAT_QUERY = '(min-width: 780px)';

export const NotebookPanel: React.FC<NotebookPanelProps> = ({
  notebook,
  surface,
  hasHairline = false,
  currentContextLabel = '',
}) => {
  const { notify } = useToast();
  const [canDockViewport, setCanDockViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia(WIDE_DOCK_QUERY).matches
      : true,
  );
  const [canFloatViewport, setCanFloatViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia(DESKTOP_FLOAT_QUERY).matches
      : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mqDock = window.matchMedia(WIDE_DOCK_QUERY);
    const mqFloat = window.matchMedia(DESKTOP_FLOAT_QUERY);
    const sync = () => {
      setCanDockViewport(mqDock.matches);
      setCanFloatViewport(mqFloat.matches);
    };
    sync();
    mqDock.addEventListener('change', sync);
    mqFloat.addEventListener('change', sync);
    return () => {
      mqDock.removeEventListener('change', sync);
      mqFloat.removeEventListener('change', sync);
    };
  }, []);

  // Resolve effective presentation: docked | floating | drawer
  const canDock = surface === 'reader' && canDockViewport;
  const effectiveLayout: 'docked' | 'floating' | 'drawer' = useMemo(() => {
    if (surface === 'reader') {
      if (!canDockViewport) return 'drawer';
      return notebook.desktopMode === 'floating' ? 'floating' : 'docked';
    }
    return canFloatViewport ? 'floating' : 'drawer';
  }, [surface, canDockViewport, canFloatViewport, notebook.desktopMode]);

  const effectiveEditorMode =
    notebook.editorMode === 'split' && effectiveLayout === 'drawer'
      ? 'edit'
      : notebook.editorMode;

  // Floating window drag position
  const [floatPos, setFloatPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x: 40, y: 74 };
    const w = 440;
    return {
      x: Math.max(16, window.innerWidth - w - 24),
      y: 72,
    };
  });
  const floatRef = useRef<HTMLDivElement | null>(null);
  const dragOffsetRef = useRef<{ dx: number; dy: number } | null>(null);

  // Keep floating window inside viewport when resized or switched to split
  useEffect(() => {
    if (effectiveLayout !== 'floating' || !notebook.isOpen) return;
    const clamp = () => {
      const el = floatRef.current;
      const w = el?.offsetWidth || (effectiveEditorMode === 'split' ? 740 : 440);
      const h = el?.offsetHeight || 560;
      setFloatPos((prev) => ({
        x: Math.max(12, Math.min(Math.max(12, window.innerWidth - w - 12), prev.x)),
        y: Math.max(12, Math.min(Math.max(12, window.innerHeight - Math.min(h, 240)), prev.y)),
      }));
    };
    clamp();
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, [effectiveLayout, effectiveEditorMode, notebook.isOpen]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (effectiveLayout !== 'floating') return;
    if ((e.target as HTMLElement).closest('button, input, select')) return;
    e.preventDefault();
    dragOffsetRef.current = {
      dx: e.clientX - floatPos.x,
      dy: e.clientY - floatPos.y,
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragOffsetRef.current) return;
      const el = floatRef.current;
      const w = el?.offsetWidth || 440;
      const nextX = Math.max(
        12,
        Math.min(window.innerWidth - Math.min(w, window.innerWidth - 24) - 12, ev.clientX - dragOffsetRef.current.dx),
      );
      const nextY = Math.max(12, Math.min(window.innerHeight - 64, ev.clientY - dragOffsetRef.current.dy));
      setFloatPos({ x: nextX, y: nextY });
    };

    const onUp = () => {
      dragOffsetRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [locateBanner, setLocateBanner] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);

  // Handle Cmd+S / Ctrl+S immediate save whenever notebook is open
  useEffect(() => {
    if (!notebook.isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        notebook.flushSave().then((ok) => {
          if (ok) notify('💾 笔记已保存');
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [notebook, notify]);

  // Handle locateHighlightInNote scrolling & selection
  useEffect(() => {
    const req = notebook.locateRequest;
    if (!req || !notebook.isOpen || req.noteId !== notebook.activeNoteId) return;

    const timer = window.setTimeout(() => {
      const content = notebook.draftContent;
      const needle = req.query.trim();
      if (!needle) return;

      let idx = content.indexOf(needle);
      let matchLen = needle.length;
      if (idx === -1) {
        const firstLine = needle.split(/\r?\n/)[0].trim();
        if (firstLine.length >= 4) {
          idx = content.indexOf(firstLine);
          matchLen = firstLine.length;
        }
      }
      if (idx === -1 && needle.length > 18) {
        const head = needle.slice(0, 18);
        idx = content.indexOf(head);
        matchLen = head.length;
      }

      if (effectiveEditorMode !== 'preview' && textareaRef.current) {
        const ta = textareaRef.current;
        if (idx >= 0) {
          ta.focus();
          ta.setSelectionRange(idx, idx + matchLen);
          const beforeText = content.slice(0, idx);
          const lineNum = beforeText.split('\n').length - 1;
          const approxLineHeight = 23;
          ta.scrollTop = Math.max(0, lineNum * approxLineHeight - ta.clientHeight * 0.35);
          setLocateBanner('📍 已定位到笔记中的对应摘录');
        } else {
          setLocateBanner('未在当前笔记中找到该段原文（可能已被手动改写）');
        }
      } else if (previewRef.current) {
        const snippet = needle.slice(0, 24);
        const candidates = Array.from(
          previewRef.current.querySelectorAll<HTMLElement>('blockquote, p, li'),
        );
        const foundEl = candidates.find((el) => (el.textContent ?? '').includes(snippet));
        if (foundEl) {
          foundEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          foundEl.classList.add('kt-locate-flash');
          window.setTimeout(() => foundEl.classList.remove('kt-locate-flash'), 1800);
          setLocateBanner('📍 已定位到笔记中的对应摘录');
        } else {
          setLocateBanner('未在当前笔记中找到该段原文（可能已被手动改写）');
        }
      }

      notebook.clearLocateRequest();
    }, 60);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notebook.locateRequest?.nonce, notebook.isOpen, notebook.activeNoteId, effectiveEditorMode]);

  useEffect(() => {
    if (!locateBanner) return;
    const t = window.setTimeout(() => setLocateBanner(null), 3200);
    return () => window.clearTimeout(t);
  }, [locateBanner]);

  const applyFormat = useCallback(
    (kind: 'heading' | 'bold' | 'quote' | 'bullet' | 'todo' | 'code' | 'source') => {
      const ta = textareaRef.current;
      const text = notebook.draftContent;
      const start = ta ? ta.selectionStart : text.length;
      const end = ta ? ta.selectionEnd : text.length;
      const selected = text.slice(start, end);

      let replacement = '';
      let cursorStart = start;
      let cursorEnd = end;

      const ensureLineBreakBefore =
        start > 0 && text[start - 1] !== '\n' ? '\n' : '';

      switch (kind) {
        case 'heading': {
          const body = selected || '小节标题';
          replacement = `${ensureLineBreakBefore}## ${body}`;
          cursorStart = start + ensureLineBreakBefore.length + 3;
          cursorEnd = cursorStart + body.length;
          break;
        }
        case 'bold': {
          const body = selected || '重点内容';
          replacement = `**${body}**`;
          cursorStart = start + 2;
          cursorEnd = cursorStart + body.length;
          break;
        }
        case 'quote': {
          const body = selected || '引用观点或摘录';
          const formatted = body
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n');
          replacement = `${ensureLineBreakBefore}${formatted}`;
          cursorStart = start + ensureLineBreakBefore.length + 2;
          cursorEnd = start + replacement.length;
          break;
        }
        case 'bullet': {
          const body = selected || '要点条目';
          const formatted = body
            .split('\n')
            .map((l) => `- ${l}`)
            .join('\n');
          replacement = `${ensureLineBreakBefore}${formatted}`;
          cursorStart = start + ensureLineBreakBefore.length + 2;
          cursorEnd = start + replacement.length;
          break;
        }
        case 'todo': {
          const body = selected || '待验证或待实操事项';
          const formatted = body
            .split('\n')
            .map((l) => `- [ ] ${l}`)
            .join('\n');
          replacement = `${ensureLineBreakBefore}${formatted}`;
          cursorStart = start + ensureLineBreakBefore.length + 6;
          cursorEnd = start + replacement.length;
          break;
        }
        case 'code': {
          if (selected.includes('\n')) {
            replacement = `${ensureLineBreakBefore}\`\`\`\n${selected}\n\`\`\`\n`;
            cursorStart = start + ensureLineBreakBefore.length + 4;
            cursorEnd = cursorStart + selected.length;
          } else {
            const body = selected || 'code';
            replacement = `\`${body}\``;
            cursorStart = start + 1;
            cursorEnd = cursorStart + body.length;
          }
          break;
        }
        case 'source': {
          const label = currentContextLabel || '当前阅读页面';
          replacement = `${ensureLineBreakBefore}> 📍 出处：${label}\n\n`;
          cursorStart = start + replacement.length;
          cursorEnd = cursorStart;
          break;
        }
      }

      const nextMd = text.slice(0, start) + replacement + text.slice(end);
      notebook.updateDraft(nextMd);

      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(cursorStart, cursorEnd);
        }
      });
    },
    [currentContextLabel, notebook],
  );

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = notebook.draftContent.slice(0, start) + '  ' + notebook.draftContent.slice(end);
      notebook.updateDraft(next);
      requestAnimationFrame(() => {
        ta.setSelectionRange(start + 2, start + 2);
      });
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      applyFormat('bold');
    }
  };

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(notebook.draftContent);
      setCopied(true);
      notify('📋 已复制当前笔记 Markdown');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      notify('复制失败，请手动选中复制', 'brick');
    }
  };

  const handleExportMarkdown = async () => {
    if (!notebook.activeNote) return;
    await notebook.flushSave();
    const url = `/api/notes/${encodeURIComponent(notebook.activeNote.id)}/export/markdown`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `${notebook.activeNote.title}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    notify(`⬇️ 正在导出《${notebook.activeNote.title}.md》`);
  };

  const handleStartRename = (id: string, currentTitle: string) => {
    setRenamingId(id);
    setRenameDraft(currentTitle);
  };

  const handleConfirmRename = async () => {
    if (!renamingId) return;
    const clean = renameDraft.trim();
    const targetId = renamingId;
    setRenamingId(null);
    if (!clean) return;
    await notebook.renameNote(targetId, clean);
    notify(`✓ 笔记已重命名为《${clean}》`);
  };

  const handleDeleteActiveNote = async () => {
    if (!notebook.activeNote) return;
    if (notebook.notes.length <= 1) {
      notify('每棵树至少保留 1 篇笔记', 'gold');
      return;
    }
    if (!confirm(`确定删除笔记《${notebook.activeNote.title}》？正文高亮内容本身仍可手动取消。`)) {
      return;
    }
    const title = notebook.activeNote.title;
    await notebook.deleteNote(notebook.activeNote.id);
    notify(`已删除笔记《${title}》`);
  };

  if (!notebook.isOpen) return null;

  const activeNoteHighlightsCount = notebook.highlights.filter(
    (h) => h.noteId === notebook.activeNoteId,
  ).length;

  const saveLabel =
    notebook.saveState === 'saving'
      ? '保存中…'
      : notebook.saveState === 'dirty'
        ? '待保存…'
        : notebook.saveState === 'error'
          ? '保存失败'
          : '已保存';

  const panelBody = (
    <>
      {/* Notebook Header (drag handle in floating mode) */}
      <div
        className={`kt-nb-head ${effectiveLayout === 'floating' ? 'draggable' : ''}`}
        onPointerDown={startDrag}
      >
        <div className="kt-nb-head-left">
          {effectiveLayout === 'floating' && (
            <GripHorizontal size={14} className="muted" style={{ flex: 'none' }} />
          )}
          <NotebookPen size={15} color="var(--green)" style={{ flex: 'none' }} />
          <strong className="kt-nb-brand">学习笔记本</strong>
          <span className={`kt-nb-save-pill ${notebook.saveState}`}>{saveLabel}</span>
        </div>

        <div className="kt-nb-head-right">
          {canDock && (
            <button
              type="button"
              className="btn ghost sm"
              style={{ padding: '3px 8px', fontSize: 11.8 }}
              title={
                effectiveLayout === 'docked'
                  ? '切换为可拖拽悬浮窗'
                  : '切回右侧停靠分栏'
              }
              onClick={() =>
                notebook.setDesktopMode(
                  effectiveLayout === 'docked' ? 'floating' : 'docked',
                )
              }
            >
              {effectiveLayout === 'docked' ? (
                <>
                  <PictureInPicture2 size={13} /> <span>悬浮</span>
                </>
              ) : (
                <>
                  <PanelRight size={13} /> <span>停靠</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            className="btn ghost icon-only"
            title="关闭笔记本 (Alt+N)"
            onClick={() => notebook.setIsOpen(false)}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Multi-note switcher & inline rename strip */}
      <div className="kt-nb-tabs-bar">
        <div className="kt-nb-tabs-scroll">
          {notebook.notes.map((n) => {
            const isCurrent = n.id === notebook.activeNoteId;
            if (renamingId === n.id) {
              return (
                <form
                  key={n.id}
                  className="kt-nb-rename-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleConfirmRename();
                  }}
                >
                  <input
                    className="input kt-nb-rename-input"
                    value={renameDraft}
                    autoFocus
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={handleConfirmRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setRenamingId(null);
                    }}
                  />
                </form>
              );
            }
            return (
              <button
                key={n.id}
                type="button"
                className={`kt-nb-tab ${isCurrent ? 'active' : ''}`}
                title="点击切换；双击重命名"
                onClick={() => notebook.selectNote(n.id)}
                onDoubleClick={() => handleStartRename(n.id, n.title)}
              >
                <span className="kt-nb-tab-title">{n.title}</span>
              </button>
            );
          })}
        </div>

        <div className="kt-nb-tabs-actions">
          <button
            type="button"
            className="btn ghost icon-only"
            title="新建一篇笔记"
            onClick={async () => {
              const created = await notebook.createNote();
              if (created) notify(`📝 已新建《${created.title}》`);
            }}
          >
            <Plus size={14} />
          </button>
          {notebook.activeNote && (
            <button
              type="button"
              className="btn ghost icon-only"
              title="重命名当前笔记"
              onClick={() =>
                handleStartRename(notebook.activeNote!.id, notebook.activeNote!.title)
              }
            >
              <Pencil size={13} />
            </button>
          )}
          <button
            type="button"
            className="btn ghost icon-only"
            disabled={notebook.notes.length <= 1}
            title={
              notebook.notes.length <= 1
                ? '每棵树至少保留 1 篇笔记'
                : '删除当前笔记'
            }
            onClick={handleDeleteActiveNote}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {/* Mode Switch + Markdown Formatting Toolbar */}
      <div className="kt-nb-toolbar">
        <div className="seg-toggle kt-nb-mode-toggle" role="group" aria-label="笔记视图模式">
          <button
            type="button"
            className={effectiveEditorMode === 'edit' ? 'active' : ''}
            onClick={() => notebook.setEditorMode('edit')}
          >
            <Edit3 size={11} /> 编辑
          </button>
          <button
            type="button"
            className={effectiveEditorMode === 'preview' ? 'active' : ''}
            onClick={() => notebook.setEditorMode('preview')}
          >
            <Eye size={11} /> 预览
          </button>
          {effectiveLayout !== 'drawer' && (
            <button
              type="button"
              className={effectiveEditorMode === 'split' ? 'active' : ''}
              title="宽窗左编右览"
              onClick={() => notebook.setEditorMode('split')}
            >
              <Columns2 size={11} /> 分屏
            </button>
          )}
        </div>

        {effectiveEditorMode !== 'preview' && (
          <div className="kt-nb-fmt-group">
            <button
              type="button"
              className="kt-nb-fmt-btn"
              title="二级标题 (##)"
              onClick={() => applyFormat('heading')}
            >
              <Heading2 size={13} />
            </button>
            <button
              type="button"
              className="kt-nb-fmt-btn"
              title="加粗 (⌘B)"
              onClick={() => applyFormat('bold')}
            >
              <Bold size={13} />
            </button>
            <button
              type="button"
              className="kt-nb-fmt-btn"
              title="引用块 (>)"
              onClick={() => applyFormat('quote')}
            >
              <Quote size={13} />
            </button>
            <button
              type="button"
              className="kt-nb-fmt-btn"
              title="无序列表 (-)"
              onClick={() => applyFormat('bullet')}
            >
              <List size={13} />
            </button>
            <button
              type="button"
              className="kt-nb-fmt-btn"
              title="待办清单 (- [ ])"
              onClick={() => applyFormat('todo')}
            >
              <CheckSquare size={13} />
            </button>
            <button
              type="button"
              className="kt-nb-fmt-btn"
              title="代码"
              onClick={() => applyFormat('code')}
            >
              <Code size={13} />
            </button>
            <button
              type="button"
              className="kt-nb-fmt-btn text"
              title="插入当前阅读出处"
              onClick={() => applyFormat('source')}
            >
              <MapPin size={12} /> 出处
            </button>
          </div>
        )}
      </div>

      {locateBanner && <div className="kt-nb-locate-banner">{locateBanner}</div>}

      {/* Main Editor / Preview Canvas */}
      <div className={`kt-nb-body mode-${effectiveEditorMode}`}>
        {notebook.loading ? (
          <div className="muted" style={{ padding: 24, textAlign: 'center', fontSize: 13 }}>
            正在载入本树笔记本…
          </div>
        ) : (
          <>
            {effectiveEditorMode !== 'preview' && (
              <textarea
                ref={textareaRef}
                className="kt-nb-textarea"
                value={notebook.draftContent}
                onChange={(e) => notebook.updateDraft(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                placeholder={`在此记录你的思考、疑问与提炼（支持 Markdown / Mermaid / KaTeX）…\n\n小技巧：\n• 在左侧正文中划选任意段落，点「记入笔记」即可自动附带出处摘录并高亮原文\n• 按 Cmd/Ctrl+S 立即保存，按 Alt+N 随时收起/唤醒笔记本`}
              />
            )}
            {effectiveEditorMode !== 'edit' && (
              <div ref={previewRef} className="kt-nb-preview">
                {notebook.draftContent.trim() ? (
                  <MarkdownView text={notebook.draftContent} />
                ) : (
                  <div className="muted" style={{ fontSize: 13.2, padding: '8px 2px' }}>
                    还没有笔记内容。可在左侧正文划词点击「记入笔记」，或切换到「编辑」开始书写 Markdown（支持 Mermaid 图表与 KaTeX 公式）。
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer Actions */}
      <div className="kt-nb-foot">
        <div className="kt-nb-foot-stats">
          <span>{notebook.draftContent.length} 字</span>
          {activeNoteHighlightsCount > 0 && (
            <span className="kt-nb-hl-count" title="本篇笔记关联的正文高亮数量">
              · {activeNoteHighlightsCount} 处高亮
            </span>
          )}
        </div>
        <div className="kt-nb-foot-actions">
          <button
            type="button"
            className="btn ghost sm"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={handleCopyMarkdown}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
          <button
            type="button"
            className="btn ghost sm"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={handleExportMarkdown}
          >
            <Download size={12} />
            <span>导出 .md</span>
          </button>
          <button
            type="button"
            className="btn primary sm"
            style={{ padding: '3px 9px', fontSize: 12 }}
            disabled={notebook.saveState === 'saving'}
            title="立即保存 (Cmd/Ctrl+S)"
            onClick={async () => {
              const ok = await notebook.flushSave();
              if (ok) notify('💾 笔记已保存');
            }}
          >
            <Save size={12} />
            <span>保存</span>
          </button>
        </div>
      </div>
    </>
  );

  if (effectiveLayout === 'docked') {
    return (
      <aside
        className={`kt-notebook-docked${hasHairline ? ' with-hairline' : ''}${
          effectiveEditorMode === 'split' ? ' split-wide' : ''
        }`}
        aria-label="学习笔记本"
      >
        {panelBody}
      </aside>
    );
  }

  if (effectiveLayout === 'floating') {
    return createPortal(
      <section
        ref={floatRef}
        className={`kt-notebook-floating${
          effectiveEditorMode === 'split' ? ' split-wide' : ''
        }`}
        style={{ left: floatPos.x, top: floatPos.y }}
        aria-label="悬浮学习笔记本"
      >
        {panelBody}
      </section>,
      document.body,
    );
  }

  // Mobile / tablet fallback: slide-over drawer
  return createPortal(
    <div className="drawer-backdrop" onClick={() => notebook.setIsOpen(false)}>
      <aside
        className="drawer-panel right kt-notebook-drawer"
        aria-label="学习笔记本"
        onClick={(e) => e.stopPropagation()}
      >
        {panelBody}
      </aside>
    </div>,
    document.body,
  );
};
