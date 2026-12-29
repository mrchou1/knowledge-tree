import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_STAGE_STATES,
  normalizeCognitiveLevel,
  normalizeLessonLevel,
  normalizeStudyPace,
  type CalibrationResult,
  type ChatMessage,
  type CognitiveLevel,
  type GenerationJob,
  type GenerationJobCheckpoint,
  type GenerationJobFailure,
  type GenerationJobMode,
  type GenerationJobPhase,
  type GenerationJobStatus,
  type InboxDiagnosis,
  type LeafInboxItem,
  type LessonCheckQuiz,
  type LessonCitation,
  type LessonGlossaryTerm,
  type LessonLevel,
  type LessonRedTeamAudit,
  type LessonTakeawayLeaf,
  type MasteryLevel,
  type NodeLesson,
  type NodeTask,
  type NodeType,
  type NoteHighlight,
  type NoteHighlightTargetType,
  type PruningRecord,
  type QuickQuizItem,
  type SoilSpark,
  type SourceChunk,
  type SourceDigest,
  type SourceFormat,
  type StageKey,
  type StageStates,
  type StudyPace,
  type Tree,
  type TreeActionSuggestion,
  type TreeKind,
  type TreeNode,
  type TreeNote,
  type TreeSourceMeta,
} from '../../shared/types.js';

export interface DbContext {
  db: DatabaseSync;
  dbPath: string;
}

let singleton: DbContext | null = null;

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function createDatabase(customPath?: string): DbContext {
  const dbPath =
    customPath ??
    process.env.KT_DB_PATH ??
    path.join(process.cwd(), 'data', 'knowledge-tree.db');

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  migrate(db);
  return { db, dbPath };
}

export function getDb(): DbContext {
  if (!singleton) {
    singleton = createDatabase();
  }
  return singleton;
}

export function setDbForTesting(ctx: DbContext | null): void {
  if (singleton && singleton !== ctx) {
    try {
      singleton.db.close();
    } catch {
      // ignore
    }
  }
  singleton = ctx;
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trees (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      topic TEXT NOT NULL,
      root_goal TEXT NOT NULL DEFAULT '',
      root_deadline TEXT NOT NULL DEFAULT '',
      root_project TEXT NOT NULL DEFAULT '',
      root_stuck_points_json TEXT NOT NULL DEFAULT '[]',
      root_stuck_done_json TEXT NOT NULL DEFAULT '[]',
      current_stage TEXT NOT NULL DEFAULT 'roots',
      stage_states_json TEXT NOT NULL DEFAULT '{}',
      cycle_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      parent_id TEXT,
      node_type TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      example TEXT NOT NULL DEFAULT '',
      mastery TEXT NOT NULL DEFAULT 'none',
      sort_order INTEGER NOT NULL DEFAULT 0,
      this_week_focus INTEGER NOT NULL DEFAULT 0,
      tasks_json TEXT NOT NULL DEFAULT '[]',
      quiz_history_json TEXT NOT NULL DEFAULT '[]',
      feynman_transcript TEXT NOT NULL DEFAULT '',
      feynman_feedback TEXT NOT NULL DEFAULT '',
      feynman_passed INTEGER NOT NULL DEFAULT 0,
      next_review_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_id) REFERENCES nodes(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_nodes_tree ON nodes(tree_id, node_type, sort_order);

    CREATE TABLE IF NOT EXISTS pruning_records (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      node_id TEXT,
      source TEXT NOT NULL DEFAULT 'ai_redteam',
      before_text TEXT NOT NULL DEFAULT '',
      critique_raw TEXT NOT NULL DEFAULT '',
      weakness_summary TEXT NOT NULL DEFAULT '',
      verify_method TEXT NOT NULL DEFAULT '',
      after_text TEXT NOT NULL DEFAULT '',
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pruning_tree ON pruning_records(tree_id, resolved);

    CREATE TABLE IF NOT EXISTS soil_sparks (
      id TEXT PRIMARY KEY,
      tree_id TEXT,
      topic TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      surprising_fact TEXT NOT NULL DEFAULT '',
      connection_note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'saved',
      sprouted_tree_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (sprouted_tree_id) REFERENCES trees(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_soil_tree ON soil_sparks(tree_id, status);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      stage TEXT NOT NULL,
      node_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      actions_json TEXT NOT NULL DEFAULT '[]',
      quick_replies_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_tree_stage ON chat_messages(tree_id, stage, created_at);

    CREATE TABLE IF NOT EXISTS leaf_inbox (
      id TEXT PRIMARY KEY,
      tree_id TEXT,
      source_type TEXT NOT NULL DEFAULT 'text',
      title TEXT NOT NULL,
      source_ref TEXT NOT NULL DEFAULT '',
      raw_content TEXT NOT NULL,
      ai_diagnosis_json TEXT NOT NULL DEFAULT 'null',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inbox_status ON leaf_inbox(status, created_at);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cross_tree_links (
      id TEXT PRIMARY KEY,
      source_tree_id TEXT NOT NULL,
      source_node_id TEXT NOT NULL,
      target_tree_id TEXT NOT NULL,
      target_node_id TEXT NOT NULL,
      metaphor_note TEXT NOT NULL,
      created_by TEXT NOT NULL DEFAULT 'ai',
      created_at TEXT NOT NULL,
      FOREIGN KEY (source_tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (source_node_id) REFERENCES nodes(id) ON DELETE CASCADE,
      FOREIGN KEY (target_tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (target_node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_cross_links ON cross_tree_links(source_tree_id, target_tree_id);

    CREATE TABLE IF NOT EXISTS node_lessons (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT 'beginner',
      content_md TEXT NOT NULL DEFAULT '',
      misconception TEXT NOT NULL DEFAULT '',
      project_example TEXT NOT NULL DEFAULT '',
      verify_hints_json TEXT NOT NULL DEFAULT '[]',
      check_quiz_json TEXT NOT NULL DEFAULT 'null',
      takeaway_leaves_json TEXT NOT NULL DEFAULT '[]',
      citations_json TEXT NOT NULL DEFAULT '[]',
      used_web_search INTEGER NOT NULL DEFAULT 0,
      search_note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'outlined',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_node_lessons ON node_lessons(node_id, sort_order);

    CREATE TABLE IF NOT EXISTS tree_sources (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      title TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'text',
      source_ref TEXT NOT NULL DEFAULT '',
      char_count INTEGER NOT NULL DEFAULT 0,
      chapter_count INTEGER NOT NULL DEFAULT 0,
      outline_summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tree_sources ON tree_sources(tree_id, created_at);

    CREATE TABLE IF NOT EXISTS source_chunks (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      tree_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL DEFAULT 0,
      chapter_title TEXT NOT NULL DEFAULT '',
      location_label TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (source_id) REFERENCES tree_sources(id) ON DELETE CASCADE,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_source_chunks ON source_chunks(tree_id, source_id, chunk_index);

    CREATE TABLE IF NOT EXISTS tree_notes (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '学习笔记',
      content_md TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tree_notes ON tree_notes(tree_id, sort_order, created_at);

    CREATE TABLE IF NOT EXISTS note_highlights (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      note_id TEXT,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_label TEXT NOT NULL DEFAULT '',
      quote_text TEXT NOT NULL,
      prefix_ctx TEXT NOT NULL DEFAULT '',
      suffix_ctx TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'warm_yellow',
      created_at TEXT NOT NULL,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE,
      FOREIGN KEY (note_id) REFERENCES tree_notes(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_note_highlights_tree ON note_highlights(tree_id, target_type, target_id);
    CREATE INDEX IF NOT EXISTS idx_note_highlights_note ON note_highlights(note_id);

    CREATE TABLE IF NOT EXISTS generation_jobs (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'full_all',
      status TEXT NOT NULL DEFAULT 'queued',
      phase TEXT NOT NULL DEFAULT 'syllabus',
      concurrency INTEGER NOT NULL DEFAULT 2,
      level TEXT,
      use_web_search INTEGER,
      total_nodes INTEGER NOT NULL DEFAULT 0,
      outlined_nodes INTEGER NOT NULL DEFAULT 0,
      total_lessons INTEGER NOT NULL DEFAULT 0,
      completed_lessons INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      failures_json TEXT NOT NULL DEFAULT '[]',
      checkpoint_json TEXT NOT NULL DEFAULT 'null',
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      started_at TEXT,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (tree_id) REFERENCES trees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_generation_jobs_tree ON generation_jobs(tree_id, created_at DESC);
  `);

  // Non-destructive V1.2 / V2.0 / V4.5 / V5.0 migrations for existing local SQLite databases
  ensureColumn(db, 'trees', 'root_stuck_done_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'trees', 'artifact_draft', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'trees', 'tree_kind', "TEXT NOT NULL DEFAULT 'topic'");
  ensureColumn(db, 'trees', 'source_digest_json', "TEXT NOT NULL DEFAULT 'null'");
  ensureColumn(db, 'trees', 'source_map_cache_json', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'trees', 'cognitive_level', "TEXT NOT NULL DEFAULT 'novice'");
  ensureColumn(db, 'trees', 'study_pace', "TEXT NOT NULL DEFAULT 'auto'");
  ensureColumn(db, 'trees', 'prior_knowledge_note', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'trees', 'calibration_json', "TEXT NOT NULL DEFAULT 'null'");
  ensureColumn(db, 'nodes', 'tasks_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'nodes', 'quiz_history_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'nodes', 'review_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'nodes', 'cognitive_override', 'TEXT');
  ensureColumn(db, 'node_lessons', 'tldr', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'node_lessons', 'analogy_boundary', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'node_lessons', 'source_chunk_ids_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'node_lessons', 'glossary_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'node_lessons', 'redteam_audit_json', "TEXT NOT NULL DEFAULT 'null'");
  ensureColumn(db, 'chat_messages', 'node_id', 'TEXT');
  ensureColumn(db, 'chat_messages', 'quick_replies_json', "TEXT NOT NULL DEFAULT '[]'");

  recoverInterruptedGenerationJobs(db);
}

export function recoverInterruptedGenerationJobs(db: DatabaseSync): number {
  const ts = nowIso();
  const res = db
    .prepare(
      `UPDATE generation_jobs
       SET status = 'paused',
           error_message = CASE
             WHEN TRIM(COALESCE(error_message, '')) = '' THEN '服务曾重启，已自动保留断点进度，可一键继续生成'
             ELSE error_message
           END,
           updated_at = ?
       WHERE status IN ('queued', 'running')`,
    )
    .run(ts);
  return Number(res.changes ?? 0);
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapTreeRow(row: Record<string, unknown>): Tree {
  const parsedStates = safeJsonParse<Partial<StageStates>>(row.stage_states_json, {});
  const stuckPoints = safeJsonParse<string[]>(row.root_stuck_points_json, []);
  const stuckDoneRaw = safeJsonParse<boolean[]>(row.root_stuck_done_json, []);
  const rootStuckDone = stuckPoints.map((_, i) => Boolean(stuckDoneRaw[i]));
  const rawKind = String(row.tree_kind ?? 'topic');
  const treeKind: TreeKind = rawKind === 'source' ? 'source' : 'topic';
  const cognitiveLevel: CognitiveLevel = normalizeCognitiveLevel(
    row.cognitive_level ? String(row.cognitive_level) : 'novice',
  );
  const studyPace: StudyPace = normalizeStudyPace(
    row.study_pace ? String(row.study_pace) : 'auto',
  );
  return {
    id: String(row.id),
    title: String(row.title),
    topic: String(row.topic),
    treeKind,
    cognitiveLevel,
    studyPace,
    priorKnowledgeNote: String(row.prior_knowledge_note ?? ''),
    calibration: safeJsonParse<CalibrationResult | null>(row.calibration_json, null),
    sourceDigest: safeJsonParse<SourceDigest | null>(row.source_digest_json, null),
    rootGoal: String(row.root_goal ?? ''),
    rootDeadline: String(row.root_deadline ?? ''),
    rootProject: String(row.root_project ?? ''),
    rootStuckPoints: stuckPoints,
    rootStuckDone,
    artifactDraft: String(row.artifact_draft ?? ''),
    currentStage: String(row.current_stage || 'roots') as StageKey,
    stageStates: { ...DEFAULT_STAGE_STATES, ...parsedStates },
    cycleCount: Number(row.cycle_count ?? 1),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastActiveAt: String(row.last_active_at),
  };
}

export function mapNodeRow(row: Record<string, unknown>): TreeNode {
  const rawOverride = row.cognitive_override ? String(row.cognitive_override) : '';
  const cognitiveOverride: CognitiveLevel | null =
    rawOverride === 'novice' || rawOverride === 'intermediate' || rawOverride === 'expert'
      ? rawOverride
      : null;
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    parentId: row.parent_id ? String(row.parent_id) : null,
    nodeType: String(row.node_type) as NodeType,
    title: String(row.title),
    summary: String(row.summary ?? ''),
    example: String(row.example ?? ''),
    mastery: String(row.mastery ?? 'none') as MasteryLevel,
    cognitiveOverride,
    sortOrder: Number(row.sort_order ?? 0),
    thisWeekFocus: Boolean(row.this_week_focus),
    tasks: safeJsonParse<NodeTask[]>(row.tasks_json, []),
    quizHistory: safeJsonParse<QuickQuizItem[]>(row.quiz_history_json, []),
    feynmanTranscript: String(row.feynman_transcript ?? ''),
    feynmanFeedback: String(row.feynman_feedback ?? ''),
    feynmanPassed: Boolean(row.feynman_passed),
    reviewCount: Number(row.review_count ?? 0),
    nextReviewAt: row.next_review_at ? String(row.next_review_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapPruningRow(row: Record<string, unknown>): PruningRecord {
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    nodeId: row.node_id ? String(row.node_id) : null,
    source: String(row.source) === 'human_feedback' ? 'human_feedback' : 'ai_redteam',
    beforeText: String(row.before_text ?? ''),
    critiqueRaw: String(row.critique_raw ?? ''),
    weaknessSummary: String(row.weakness_summary ?? ''),
    verifyMethod: String(row.verify_method ?? ''),
    afterText: String(row.after_text ?? ''),
    resolved: Boolean(row.resolved),
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

export function mapSoilRow(row: Record<string, unknown>): SoilSpark {
  return {
    id: String(row.id),
    treeId: row.tree_id ? String(row.tree_id) : null,
    topic: String(row.topic),
    summary: String(row.summary ?? ''),
    surprisingFact: String(row.surprising_fact ?? ''),
    connectionNote: String(row.connection_note ?? ''),
    status: String(row.status || 'saved') as SoilSpark['status'],
    sproutedTreeId: row.sprouted_tree_id ? String(row.sprouted_tree_id) : null,
    createdAt: String(row.created_at),
  };
}

export function mapChatRow(row: Record<string, unknown>): ChatMessage {
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    stage: String(row.stage) as StageKey,
    nodeId: row.node_id ? String(row.node_id) : null,
    role: String(row.role) === 'user' ? 'user' : 'assistant',
    content: String(row.content ?? ''),
    actions: safeJsonParse<TreeActionSuggestion[]>(row.actions_json, []),
    quickReplies: safeJsonParse<string[]>(row.quick_replies_json, []),
    createdAt: String(row.created_at),
  };
}

export function mapInboxRow(row: Record<string, unknown>): LeafInboxItem {
  const rawType = String(row.source_type ?? 'text');
  const sourceType: LeafInboxItem['sourceType'] =
    rawType === 'url' || rawType === 'pdf' || rawType === 'voice' ? rawType : 'text';
  const rawStatus = String(row.status ?? 'pending');
  const status: LeafInboxItem['status'] =
    rawStatus === 'processed' || rawStatus === 'archived' ? rawStatus : 'pending';
  return {
    id: String(row.id),
    treeId: row.tree_id ? String(row.tree_id) : null,
    sourceType,
    title: String(row.title ?? '未命名素材'),
    sourceRef: String(row.source_ref ?? ''),
    rawContent: String(row.raw_content ?? ''),
    diagnosis: safeJsonParse<InboxDiagnosis | null>(row.ai_diagnosis_json, null),
    status,
    createdAt: String(row.created_at),
  };
}

export function mapLessonRow(row: Record<string, unknown>): NodeLesson {
  const level: LessonLevel = normalizeLessonLevel(String(row.level ?? 'beginner'));
  const rawStatus = String(row.status ?? 'outlined');
  const status: NodeLesson['status'] =
    rawStatus === 'completed' || rawStatus === 'generated' ? rawStatus : 'outlined';
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    nodeId: String(row.node_id),
    sortOrder: Number(row.sort_order ?? 0),
    title: String(row.title ?? '微课课时'),
    goal: String(row.goal ?? ''),
    level,
    tldr: String(row.tldr ?? ''),
    contentMd: String(row.content_md ?? ''),
    analogyBoundary: String(row.analogy_boundary ?? ''),
    misconception: String(row.misconception ?? ''),
    projectExample: String(row.project_example ?? ''),
    verifyHints: safeJsonParse<string[]>(row.verify_hints_json, []),
    checkQuiz: safeJsonParse<LessonCheckQuiz | null>(row.check_quiz_json, null),
    takeawayLeaves: safeJsonParse<LessonTakeawayLeaf[]>(row.takeaway_leaves_json, []),
    glossary: safeJsonParse<LessonGlossaryTerm[]>(row.glossary_json, []),
    redTeamAudit: safeJsonParse<LessonRedTeamAudit | null>(row.redteam_audit_json, null),
    citations: safeJsonParse<LessonCitation[]>(row.citations_json, []),
    sourceChunkIds: safeJsonParse<string[]>(row.source_chunk_ids_json, []),
    usedWebSearch: Boolean(row.used_web_search),
    searchNote: String(row.search_note ?? ''),
    status,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapSourceRow(
  row: Record<string, unknown>,
  chunkCount = 0,
): TreeSourceMeta {
  const rawFmt = String(row.format ?? 'text');
  const validFormats: SourceFormat[] = [
    'url',
    'html',
    'pdf',
    'docx',
    'md',
    'txt',
    'epub',
    'mobi',
    'azw3',
    'text',
  ];
  const format: SourceFormat = validFormats.includes(rawFmt as SourceFormat)
    ? (rawFmt as SourceFormat)
    : 'text';
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    title: String(row.title ?? '未命名资料'),
    format,
    sourceRef: String(row.source_ref ?? ''),
    charCount: Number(row.char_count ?? 0),
    chapterCount: Number(row.chapter_count ?? 0),
    chunkCount: Number(row.chunk_count ?? chunkCount),
    outlineSummary: String(row.outline_summary ?? ''),
    createdAt: String(row.created_at),
  };
}

export function mapSourceChunkRow(row: Record<string, unknown>): SourceChunk {
  return {
    id: String(row.id),
    sourceId: String(row.source_id),
    treeId: String(row.tree_id),
    sourceTitle: String(row.source_title ?? ''),
    chunkIndex: Number(row.chunk_index ?? 0),
    chapterTitle: String(row.chapter_title ?? ''),
    locationLabel: String(row.location_label ?? ''),
    content: String(row.content ?? ''),
    summary: String(row.summary ?? ''),
  };
}

export function mapTreeNoteRow(row: Record<string, unknown>): TreeNote {
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    title: String(row.title ?? '学习笔记'),
    contentMd: String(row.content_md ?? ''),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapNoteHighlightRow(row: Record<string, unknown>): NoteHighlight {
  const rawType = String(row.target_type ?? 'lesson');
  const targetType: NoteHighlightTargetType =
    rawType === 'digest' || rawType === 'source_chunk' ? rawType : 'lesson';
  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    noteId: row.note_id ? String(row.note_id) : null,
    targetType,
    targetId: String(row.target_id ?? ''),
    targetLabel: String(row.target_label ?? ''),
    quoteText: String(row.quote_text ?? ''),
    prefixCtx: String(row.prefix_ctx ?? ''),
    suffixCtx: String(row.suffix_ctx ?? ''),
    color: String(row.color ?? 'warm_yellow'),
    createdAt: String(row.created_at),
  };
}

export function mapGenerationJobRow(row: Record<string, unknown>): GenerationJob {
  const rawMode = String(row.mode ?? 'full_all');
  const mode: GenerationJobMode = rawMode === 'outline_all' ? 'outline_all' : 'full_all';
  const rawStatus = String(row.status ?? 'queued');
  const validStatuses: GenerationJobStatus[] = [
    'queued',
    'running',
    'paused',
    'completed',
    'completed_with_errors',
    'cancelled',
    'failed',
  ];
  const status: GenerationJobStatus = validStatuses.includes(rawStatus as GenerationJobStatus)
    ? (rawStatus as GenerationJobStatus)
    : 'paused';
  const rawPhase = String(row.phase ?? 'syllabus');
  const phase: GenerationJobPhase =
    rawPhase === 'lessons' || rawPhase === 'done' ? rawPhase : 'syllabus';
  const levelRaw = row.level ? String(row.level) : '';
  const level: LessonLevel | null =
    levelRaw === 'beginner' || levelRaw === 'intermediate' || levelRaw === 'advanced'
      ? normalizeLessonLevel(levelRaw)
      : null;
  const useWebSearch =
    row.use_web_search === null || row.use_web_search === undefined
      ? null
      : Boolean(Number(row.use_web_search));

  return {
    id: String(row.id),
    treeId: String(row.tree_id),
    mode,
    status,
    phase,
    concurrency: Math.max(1, Math.min(4, Number(row.concurrency ?? 2) || 2)),
    level,
    useWebSearch,
    totalNodes: Number(row.total_nodes ?? 0),
    outlinedNodes: Number(row.outlined_nodes ?? 0),
    totalLessons: Number(row.total_lessons ?? 0),
    completedLessons: Number(row.completed_lessons ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    skippedCount: Number(row.skipped_count ?? 0),
    activeItems: [],
    failures: safeJsonParse<GenerationJobFailure[]>(row.failures_json, []),
    lastCheckpoint: safeJsonParse<GenerationJobCheckpoint | null>(row.checkpoint_json, null),
    errorMessage: String(row.error_message ?? ''),
    createdAt: String(row.created_at),
    startedAt: row.started_at ? String(row.started_at) : null,
    updatedAt: String(row.updated_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  };
}

export function touchTree(db: DatabaseSync, treeId: string): void {
  const ts = nowIso();
  db.prepare('UPDATE trees SET updated_at = ?, last_active_at = ? WHERE id = ?').run(ts, ts, treeId);
}
