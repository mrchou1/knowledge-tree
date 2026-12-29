import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  NoteHighlight,
  NoteHighlightTargetType,
  TreeNote,
} from '../../shared/types';
import { api } from '../api/client';

const MODE_STORAGE_KEY = 'kt.notebook.desktopMode';
const AUTOSAVE_DELAY_MS = 1500;

export type NotebookDesktopMode = 'docked' | 'floating';
export type NotebookEditorMode = 'edit' | 'preview' | 'split';
export type NotebookSaveState = 'saved' | 'dirty' | 'saving' | 'error';

export interface NotebookLocateRequest {
  noteId: string;
  query: string;
  nonce: number;
}

export interface AppendQuoteParams {
  targetType: NoteHighlightTargetType;
  targetId: string;
  targetLabel: string;
  quoteText: string;
  prefixCtx: string;
  suffixCtx: string;
  openPanel?: boolean;
}

export interface TreeNotebookController {
  treeId: string | null;
  notes: TreeNote[];
  highlights: NoteHighlight[];
  noteTitleById: Map<string, string>;
  activeNote: TreeNote | null;
  activeNoteId: string | null;
  draftContent: string;
  loading: boolean;
  isOpen: boolean;
  desktopMode: NotebookDesktopMode;
  editorMode: NotebookEditorMode;
  saveState: NotebookSaveState;
  locateRequest: NotebookLocateRequest | null;
  setIsOpen: (open: boolean) => void;
  toggleOpen: () => void;
  setDesktopMode: (mode: NotebookDesktopMode) => void;
  setEditorMode: (mode: NotebookEditorMode) => void;
  selectNote: (noteId: string) => Promise<void>;
  updateDraft: (nextMd: string) => void;
  flushSave: () => Promise<boolean>;
  createNote: (title?: string) => Promise<TreeNote | null>;
  renameNote: (noteId: string, title: string) => Promise<TreeNote | null>;
  deleteNote: (noteId: string) => Promise<void>;
  appendQuoteAndHighlight: (
    params: AppendQuoteParams,
  ) => Promise<{ note: TreeNote; highlight: NoteHighlight } | null>;
  removeHighlight: (highlightId: string) => Promise<void>;
  locateHighlightInNote: (highlight: NoteHighlight) => Promise<void>;
  clearLocateRequest: () => void;
}

function formatQuoteBlock(quoteText: string, targetLabel: string): string {
  const cleanQuote = quoteText.trim();
  const quotedLines = cleanQuote
    .split(/\r?\n/)
    .map((line) => `> ${line.trim()}`)
    .join('\n');
  const cleanLabel = targetLabel.trim();
  const attribution = cleanLabel ? `\n> —— *出处：${cleanLabel}*` : '';
  return `${quotedLines}${attribution}\n\n`;
}

export function useTreeNotebook(treeId: string | null): TreeNotebookController {
  const [notes, setNotes] = useState<TreeNote[]>([]);
  const [highlights, setHighlights] = useState<NoteHighlight[]>([]);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [isOpen, setIsOpenState] = useState(false);
  const [desktopMode, setDesktopModeState] = useState<NotebookDesktopMode>(() => {
    try {
      const saved = localStorage.getItem(MODE_STORAGE_KEY);
      return saved === 'floating' ? 'floating' : 'docked';
    } catch {
      return 'docked';
    }
  });
  const [editorMode, setEditorMode] = useState<NotebookEditorMode>('edit');
  const [saveState, setSaveState] = useState<NotebookSaveState>('saved');
  const [locateRequest, setLocateRequest] = useState<NotebookLocateRequest | null>(null);

  const notesRef = useRef<TreeNote[]>(notes);
  notesRef.current = notes;
  const activeNoteIdRef = useRef<string | null>(activeNoteId);
  activeNoteIdRef.current = activeNoteId;
  const draftContentRef = useRef<string>(draftContent);
  draftContentRef.current = draftContent;
  const dirtyNoteIdRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const flushSave = useCallback(async (): Promise<boolean> => {
    clearSaveTimer();
    const targetId = dirtyNoteIdRef.current;
    if (!targetId) return true;

    const contentToSave = draftContentRef.current;
    dirtyNoteIdRef.current = null;
    setSaveState('saving');
    try {
      const updated = await api.updateTreeNote(targetId, { contentMd: contentToSave });
      setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
      // Keep status 'saved' only if no new edits occurred during save flight
      if (!dirtyNoteIdRef.current) {
        setSaveState('saved');
      }
      return true;
    } catch {
      dirtyNoteIdRef.current = targetId;
      setSaveState('error');
      return false;
    }
  }, [clearSaveTimer]);

  // Load notes + highlights whenever active tree changes
  useEffect(() => {
    let cancelled = false;

    // Flush any pending save from previous tree before switching
    if (dirtyNoteIdRef.current) {
      flushSave().catch(() => {});
    }

    if (!treeId) {
      setNotes([]);
      setHighlights([]);
      setActiveNoteId(null);
      setDraftContent('');
      setIsOpenState(false);
      setSaveState('saved');
      setLocateRequest(null);
      return;
    }

    setLoading(true);
    setLocateRequest(null);
    Promise.all([api.listTreeNotes(treeId), api.listNoteHighlights(treeId)])
      .then(([noteList, hlList]) => {
        if (cancelled) return;
        setNotes(noteList);
        setHighlights(hlList);
        const first = noteList[0] ?? null;
        setActiveNoteId(first?.id ?? null);
        setDraftContent(first?.contentMd ?? '');
        dirtyNoteIdRef.current = null;
        setSaveState('saved');
      })
      .catch(() => {
        if (!cancelled) {
          setNotes([]);
          setHighlights([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treeId]);

  // Global Alt+N shortcut (uses e.code === 'KeyN' to work reliably on macOS where Option+N produces '˜')
  useEffect(() => {
    if (!treeId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.metaKey && !e.ctrlKey && (e.code === 'KeyN' || e.key.toLowerCase() === 'n')) {
        e.preventDefault();
        setIsOpenState((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [treeId]);

  // Cleanup debounce timer on unmount
  useEffect(() => () => clearSaveTimer(), [clearSaveTimer]);

  const setIsOpen = useCallback(
    (open: boolean) => {
      if (!open && dirtyNoteIdRef.current) {
        flushSave().catch(() => {});
      }
      setIsOpenState(open);
    },
    [flushSave],
  );

  const toggleOpen = useCallback(() => {
    setIsOpenState((prev) => {
      if (prev && dirtyNoteIdRef.current) {
        flushSave().catch(() => {});
      }
      return !prev;
    });
  }, [flushSave]);

  const setDesktopMode = useCallback((mode: NotebookDesktopMode) => {
    setDesktopModeState(mode);
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  }, []);

  const updateDraft = useCallback(
    (nextMd: string) => {
      const id = activeNoteIdRef.current;
      if (!id) return;
      setDraftContent(nextMd);
      draftContentRef.current = nextMd;
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, contentMd: nextMd } : n)));
      dirtyNoteIdRef.current = id;
      setSaveState('dirty');
      clearSaveTimer();
      saveTimerRef.current = window.setTimeout(() => {
        flushSave().catch(() => {});
      }, AUTOSAVE_DELAY_MS);
    },
    [clearSaveTimer, flushSave],
  );

  const selectNote = useCallback(
    async (noteId: string) => {
      if (noteId === activeNoteIdRef.current) return;
      await flushSave();
      const target = notesRef.current.find((n) => n.id === noteId);
      if (!target) return;
      setActiveNoteId(target.id);
      setDraftContent(target.contentMd);
      dirtyNoteIdRef.current = null;
      setSaveState('saved');
    },
    [flushSave],
  );

  const createNote = useCallback(
    async (title?: string): Promise<TreeNote | null> => {
      if (!treeId) return null;
      await flushSave();
      const created = await api.createTreeNote(treeId, title ? { title } : {});
      setNotes((prev) => [...prev, created]);
      setActiveNoteId(created.id);
      setDraftContent(created.contentMd);
      dirtyNoteIdRef.current = null;
      setSaveState('saved');
      return created;
    },
    [flushSave, treeId],
  );

  const renameNote = useCallback(
    async (noteId: string, title: string): Promise<TreeNote | null> => {
      const clean = title.trim();
      if (!clean) return null;
      const updated = await api.updateTreeNote(noteId, { title: clean });
      setNotes((prev) => prev.map((n) => (n.id === updated.id ? { ...n, title: updated.title, updatedAt: updated.updatedAt } : n)));
      return updated;
    },
    [],
  );

  const deleteNote = useCallback(
    async (noteId: string) => {
      if (!treeId) return;
      if (dirtyNoteIdRef.current === noteId) {
        clearSaveTimer();
        dirtyNoteIdRef.current = null;
      } else {
        await flushSave();
      }
      await api.deleteTreeNote(noteId);
      let remaining = notesRef.current.filter((n) => n.id !== noteId);
      if (remaining.length === 0) {
        remaining = await api.listTreeNotes(treeId);
      }
      setNotes(remaining);
      setHighlights((prev) =>
        prev.map((h) => (h.noteId === noteId ? { ...h, noteId: null } : h)),
      );
      if (activeNoteIdRef.current === noteId) {
        const next = remaining[0] ?? null;
        setActiveNoteId(next?.id ?? null);
        setDraftContent(next?.contentMd ?? '');
        setSaveState('saved');
      }
    },
    [clearSaveTimer, flushSave, treeId],
  );

  const appendQuoteAndHighlight = useCallback(
    async (
      params: AppendQuoteParams,
    ): Promise<{ note: TreeNote; highlight: NoteHighlight } | null> => {
      if (!treeId) return null;
      await flushSave();

      let currentNotes = notesRef.current;
      if (currentNotes.length === 0) {
        currentNotes = await api.listTreeNotes(treeId);
        setNotes(currentNotes);
      }
      const targetNote =
        currentNotes.find((n) => n.id === activeNoteIdRef.current) ?? currentNotes[0];
      if (!targetNote) return null;

      const existing =
        targetNote.id === activeNoteIdRef.current ? draftContentRef.current : targetNote.contentMd;
      const sep = existing.trim().length > 0 ? (existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n') : '';
      const block = formatQuoteBlock(params.quoteText, params.targetLabel);
      const nextMd = `${existing}${sep}${block}`;

      const [updatedNote, highlight] = await Promise.all([
        api.updateTreeNote(targetNote.id, { contentMd: nextMd }),
        api.createNoteHighlight(treeId, {
          noteId: targetNote.id,
          targetType: params.targetType,
          targetId: params.targetId,
          targetLabel: params.targetLabel,
          quoteText: params.quoteText,
          prefixCtx: params.prefixCtx,
          suffixCtx: params.suffixCtx,
        }),
      ]);

      setNotes((prev) => {
        const exists = prev.some((n) => n.id === updatedNote.id);
        return exists
          ? prev.map((n) => (n.id === updatedNote.id ? updatedNote : n))
          : [...prev, updatedNote];
      });
      setActiveNoteId(updatedNote.id);
      setDraftContent(updatedNote.contentMd);
      draftContentRef.current = updatedNote.contentMd;
      dirtyNoteIdRef.current = null;
      setSaveState('saved');

      setHighlights((prev) => {
        const idx = prev.findIndex((h) => h.id === highlight.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = highlight;
          return copy;
        }
        return [...prev, highlight];
      });

      if (params.openPanel !== false) {
        setIsOpenState(true);
      }
      setLocateRequest({
        noteId: updatedNote.id,
        query: params.quoteText,
        nonce: Date.now(),
      });

      return { note: updatedNote, highlight };
    },
    [flushSave, treeId],
  );

  const removeHighlight = useCallback(async (highlightId: string) => {
    await api.deleteNoteHighlight(highlightId);
    setHighlights((prev) => prev.filter((h) => h.id !== highlightId));
  }, []);

  const locateHighlightInNote = useCallback(
    async (highlight: NoteHighlight) => {
      setIsOpenState(true);
      let targetNoteId = activeNoteIdRef.current;
      if (highlight.noteId && notesRef.current.some((n) => n.id === highlight.noteId)) {
        if (highlight.noteId !== targetNoteId) {
          await selectNote(highlight.noteId);
        }
        targetNoteId = highlight.noteId;
      } else if (!targetNoteId && notesRef.current[0]) {
        targetNoteId = notesRef.current[0].id;
        setActiveNoteId(targetNoteId);
        setDraftContent(notesRef.current[0].contentMd);
      }
      if (targetNoteId) {
        setLocateRequest({
          noteId: targetNoteId,
          query: highlight.quoteText,
          nonce: Date.now(),
        });
      }
    },
    [selectNote],
  );

  const clearLocateRequest = useCallback(() => setLocateRequest(null), []);

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeNoteId) ?? notes[0] ?? null,
    [notes, activeNoteId],
  );

  const noteTitleById = useMemo(
    () => new Map(notes.map((n) => [n.id, n.title])),
    [notes],
  );

  return {
    treeId,
    notes,
    highlights,
    noteTitleById,
    activeNote,
    activeNoteId,
    draftContent,
    loading,
    isOpen,
    desktopMode,
    editorMode,
    saveState,
    locateRequest,
    setIsOpen,
    toggleOpen,
    setDesktopMode,
    setEditorMode,
    selectNote,
    updateDraft,
    flushSave,
    createNote,
    renameNote,
    deleteNote,
    appendQuoteAndHighlight,
    removeHighlight,
    locateHighlightInNote,
    clearLocateRequest,
  };
}
