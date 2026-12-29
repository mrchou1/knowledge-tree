import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDb,
  mapNoteHighlightRow,
  mapTreeNoteRow,
  newId,
  nowIso,
  touchTree,
} from '../db/client.js';
import type { NoteHighlightTargetType, TreeNote } from '../../shared/types.js';

export const notesRoutes = new Hono();

const VALID_TARGET_TYPES = new Set<NoteHighlightTargetType>([
  'lesson',
  'digest',
  'source_chunk',
]);

function treeExists(db: DatabaseSync, treeId: string): boolean {
  const row = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId) as
    | { id: string }
    | undefined;
  return Boolean(row?.id);
}

function safeFilename(name: string, ext: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '_').trim() || '学习笔记';
  return `${cleaned}.${ext}`;
}

export function ensureDefaultTreeNotes(db: DatabaseSync, treeId: string): TreeNote[] {
  const rows = db
    .prepare('SELECT * FROM tree_notes WHERE tree_id = ? ORDER BY sort_order ASC, created_at ASC')
    .all(treeId) as Array<Record<string, unknown>>;
  if (rows.length > 0) {
    return rows.map(mapTreeNoteRow);
  }
  const id = newId('note');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO tree_notes (id, tree_id, title, content_md, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, '', 0, ?, ?)`,
  ).run(id, treeId, '学习笔记', ts, ts);
  const created = db.prepare('SELECT * FROM tree_notes WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return [mapTreeNoteRow(created)];
}

// List all notes for a tree (auto-creates default 《学习笔记》 if none exists)
notesRoutes.get('/trees/:treeId/notes', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  if (!treeExists(db, treeId)) {
    return c.json({ error: '找不到该知识树' }, 404);
  }
  const notes = ensureDefaultTreeNotes(db, treeId);
  return c.json(notes);
});

// Create a new note under a tree
notesRoutes.post('/trees/:treeId/notes', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  if (!treeExists(db, treeId)) {
    return c.json({ error: '找不到该知识树' }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    contentMd?: string;
  };

  const countRow = db
    .prepare(
      'SELECT COUNT(*) as cnt, COALESCE(MAX(sort_order), -1) as max_sort FROM tree_notes WHERE tree_id = ?',
    )
    .get(treeId) as { cnt: number; max_sort: number };

  const defaultTitle = countRow.cnt === 0 ? '学习笔记' : `笔记 ${countRow.cnt + 1}`;
  const title = (body.title ?? '').trim().slice(0, 80) || defaultTitle;
  const contentMd = typeof body.contentMd === 'string' ? body.contentMd : '';
  const sortOrder = Number(countRow.max_sort) + 1;
  const id = newId('note');
  const ts = nowIso();

  db.prepare(
    `INSERT INTO tree_notes (id, tree_id, title, content_md, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, treeId, title, contentMd, sortOrder, ts, ts);
  touchTree(db, treeId);

  const row = db.prepare('SELECT * FROM tree_notes WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapTreeNoteRow(row), 201);
});

// Update note title, contentMd, or sortOrder
notesRoutes.patch('/notes/:noteId', async (c) => {
  const { db } = getDb();
  const noteId = c.req.param('noteId');
  const existing = db.prepare('SELECT * FROM tree_notes WHERE id = ?').get(noteId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    return c.json({ error: '找不到该笔记' }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    contentMd?: string;
    sortOrder?: number;
  };

  const nextTitle =
    typeof body.title === 'string' && body.title.trim()
      ? body.title.trim().slice(0, 80)
      : String(existing.title);
  const nextContent =
    typeof body.contentMd === 'string' ? body.contentMd : String(existing.content_md ?? '');
  const nextSort =
    typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
      ? Math.round(body.sortOrder)
      : Number(existing.sort_order ?? 0);
  const ts = nowIso();

  db.prepare(
    'UPDATE tree_notes SET title = ?, content_md = ?, sort_order = ?, updated_at = ? WHERE id = ?',
  ).run(nextTitle, nextContent, nextSort, ts, noteId);
  touchTree(db, String(existing.tree_id));

  const updated = db.prepare('SELECT * FROM tree_notes WHERE id = ?').get(noteId) as Record<
    string,
    unknown
  >;
  return c.json(mapTreeNoteRow(updated));
});

// Delete a note
notesRoutes.delete('/notes/:noteId', (c) => {
  const { db } = getDb();
  const noteId = c.req.param('noteId');
  const existing = db.prepare('SELECT tree_id FROM tree_notes WHERE id = ?').get(noteId) as
    | { tree_id: string }
    | undefined;
  if (!existing) {
    return c.json({ error: '找不到该笔记' }, 404);
  }

  db.prepare('DELETE FROM tree_notes WHERE id = ?').run(noteId);
  touchTree(db, existing.tree_id);
  return c.json({ ok: true });
});

// Export single note as downloadable .md
notesRoutes.get('/notes/:noteId/export/markdown', (c) => {
  const { db } = getDb();
  const noteId = c.req.param('noteId');
  const row = db
    .prepare(
      `SELECT n.*, t.title AS tree_title
       FROM tree_notes n
       LEFT JOIN trees t ON t.id = n.tree_id
       WHERE n.id = ?`,
    )
    .get(noteId) as (Record<string, unknown> & { tree_title?: string }) | undefined;
  if (!row) {
    return c.json({ error: '找不到该笔记' }, 404);
  }

  const note = mapTreeNoteRow(row);
  const treeTitle = String(row.tree_title ?? '').trim();
  const content = note.contentMd.trim()
    ? note.contentMd.endsWith('\n')
      ? note.contentMd
      : `${note.contentMd}\n`
    : `# ${note.title}\n`;
  const baseName = treeTitle ? `${treeTitle}-${note.title}` : note.title;
  const filename = encodeURIComponent(safeFilename(baseName, 'md'));

  return new Response(content, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    },
  });
});

// List highlights for a tree (optional filters: targetType, targetId, noteId)
notesRoutes.get('/trees/:treeId/highlights', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  if (!treeExists(db, treeId)) {
    return c.json({ error: '找不到该知识树' }, 404);
  }

  const targetType = c.req.query('targetType');
  const targetId = c.req.query('targetId');
  const noteId = c.req.query('noteId');

  const clauses = ['tree_id = ?'];
  const params: Array<string> = [treeId];

  if (targetType && VALID_TARGET_TYPES.has(targetType as NoteHighlightTargetType)) {
    clauses.push('target_type = ?');
    params.push(targetType);
  }
  if (targetId) {
    clauses.push('target_id = ?');
    params.push(targetId);
  }
  if (noteId) {
    clauses.push('note_id = ?');
    params.push(noteId);
  }

  const rows = db
    .prepare(`SELECT * FROM note_highlights WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC`)
    .all(...params) as Array<Record<string, unknown>>;

  return c.json(rows.map(mapNoteHighlightRow));
});

// Create a text-quote highlight anchor
notesRoutes.post('/trees/:treeId/highlights', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('treeId');
  if (!treeExists(db, treeId)) {
    return c.json({ error: '找不到该知识树' }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    noteId?: string | null;
    targetType?: string;
    targetId?: string;
    targetLabel?: string;
    quoteText?: string;
    prefixCtx?: string;
    suffixCtx?: string;
    color?: string;
  };

  const targetType = String(body.targetType ?? '') as NoteHighlightTargetType;
  if (!VALID_TARGET_TYPES.has(targetType)) {
    return c.json({ error: '无效的 targetType（仅支持 lesson / digest / source_chunk）' }, 400);
  }

  const targetId = String(body.targetId ?? '').trim();
  const quoteText = String(body.quoteText ?? '').trim();
  if (!targetId || !quoteText) {
    return c.json({ error: 'targetId 与 quoteText 不能为空' }, 400);
  }

  let resolvedNoteId: string | null = null;
  if (body.noteId) {
    const noteRow = db
      .prepare('SELECT id FROM tree_notes WHERE id = ? AND tree_id = ?')
      .get(String(body.noteId), treeId) as { id: string } | undefined;
    resolvedNoteId = noteRow?.id ?? null;
  }

  const targetLabel = String(body.targetLabel ?? '').trim().slice(0, 140);
  const clippedQuote = quoteText.slice(0, 1200);
  const prefixCtx = String(body.prefixCtx ?? '').slice(-80);
  const suffixCtx = String(body.suffixCtx ?? '').slice(0, 80);
  const color = String(body.color ?? 'warm_yellow').trim().slice(0, 32) || 'warm_yellow';

  // Deduplicate identical highlight anchor on the same target
  const existing = db
    .prepare(
      `SELECT * FROM note_highlights
       WHERE tree_id = ? AND target_type = ? AND target_id = ?
         AND quote_text = ? AND prefix_ctx = ? AND suffix_ctx = ?
       LIMIT 1`,
    )
    .get(treeId, targetType, targetId, clippedQuote, prefixCtx, suffixCtx) as
    | Record<string, unknown>
    | undefined;

  if (existing) {
    if (resolvedNoteId && existing.note_id !== resolvedNoteId) {
      db.prepare('UPDATE note_highlights SET note_id = ? WHERE id = ?').run(
        resolvedNoteId,
        String(existing.id),
      );
      const updated = db
        .prepare('SELECT * FROM note_highlights WHERE id = ?')
        .get(String(existing.id)) as Record<string, unknown>;
      return c.json(mapNoteHighlightRow(updated), 200);
    }
    return c.json(mapNoteHighlightRow(existing), 200);
  }

  const id = newId('hl');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO note_highlights (
      id, tree_id, note_id, target_type, target_id, target_label,
      quote_text, prefix_ctx, suffix_ctx, color, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    treeId,
    resolvedNoteId,
    targetType,
    targetId,
    targetLabel,
    clippedQuote,
    prefixCtx,
    suffixCtx,
    color,
    ts,
  );
  touchTree(db, treeId);

  const created = db.prepare('SELECT * FROM note_highlights WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapNoteHighlightRow(created), 201);
});

// Delete a highlight anchor
notesRoutes.delete('/highlights/:highlightId', (c) => {
  const { db } = getDb();
  const highlightId = c.req.param('highlightId');
  const existing = db
    .prepare('SELECT tree_id FROM note_highlights WHERE id = ?')
    .get(highlightId) as { tree_id: string } | undefined;
  if (!existing) {
    return c.json({ error: '找不到该高亮记录' }, 404);
  }

  db.prepare('DELETE FROM note_highlights WHERE id = ?').run(highlightId);
  touchTree(db, existing.tree_id);
  return c.json({ ok: true });
});
