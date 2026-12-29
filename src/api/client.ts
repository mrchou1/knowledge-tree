import type {
  AISettingsPublic,
  AISettingsUpdate,
  CalibrationQuestion,
  CalibrationResult,
  ChatMessage,
  CognitiveLevel,
  CourseExportMeta,
  ForestData,
  GenerationJobMode,
  GenerationMode,
  LeafInboxItem,
  LessonLevel,
  LessonRedTeamAudit,
  MasteryLevel,
  NodeLesson,
  NodeTask,
  NodeType,
  NoteHighlight,
  NoteHighlightTargetType,
  OrganizeProposal,
  PruningRecord,
  QuickQuizItem,
  QuickstartResult,
  SearchResultItem,
  SearchTestResult,
  SoilSpark,
  SourceChunk,
  SourceDigest,
  SourceTreeCreateResult,
  StageKey,
  StageStates,
  StudyPace,
  StudyPulse,
  TreeActionSuggestion,
  TreeBlueprintPlan,
  TreeCourseOutline,
  TreeDetail,
  TreeGenerationStatusResponse,
  TreeNode,
  TreeNote,
  TreeSourceMeta,
  TreeSummary,
} from '../../shared/types';

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  // Trees
  listTrees: () => jsonReq<TreeSummary[]>('/api/trees'),
  createTree: (payload: {
    title?: string;
    topic: string;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
    calibration?: CalibrationResult | null;
    rootGoal?: string;
    rootDeadline?: string;
    rootProject?: string;
    sproutFromSoilId?: string;
  }) => jsonReq<TreeDetail>('/api/trees', { method: 'POST', body: JSON.stringify(payload) }),
  getTree: (id: string) => jsonReq<TreeDetail>(`/api/trees/${id}`),
  updateTree: (
    id: string,
    patch: Partial<{
      title: string;
      topic: string;
      cognitiveLevel: CognitiveLevel;
      studyPace: StudyPace;
      priorKnowledgeNote: string;
      calibration: CalibrationResult | null;
      rootGoal: string;
      rootDeadline: string;
      rootProject: string;
      rootStuckPoints: string[];
      rootStuckDone: boolean[];
      artifactDraft: string;
      currentStage: StageKey;
      stageStates: Partial<StageStates>;
      cycleCount: number;
    }>,
  ) => jsonReq<TreeDetail>(`/api/trees/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTree: (id: string) => jsonReq<{ ok: boolean }>(`/api/trees/${id}`, { method: 'DELETE' }),
  startNewCycle: (id: string, targetStage: StageKey) =>
    jsonReq<TreeDetail>(`/api/trees/${id}/cycle`, {
      method: 'POST',
      body: JSON.stringify({ targetStage }),
    }),

  // Nodes
  createNode: (
    treeId: string,
    payload: {
      nodeType: NodeType;
      title: string;
      summary?: string;
      example?: string;
      parentId?: string | null;
      mastery?: MasteryLevel;
      thisWeekFocus?: boolean;
      tasks?: NodeTask[];
    },
  ) =>
    jsonReq<TreeNode>(`/api/trees/${treeId}/nodes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateNode: (
    nodeId: string,
    patch: Partial<{
      title: string;
      summary: string;
      example: string;
      parentId: string | null;
      mastery: MasteryLevel;
      cognitiveOverride: CognitiveLevel | null;
      sortOrder: number;
      thisWeekFocus: boolean;
      tasks: NodeTask[];
      feynmanPassed: boolean;
    }>,
  ) => jsonReq<TreeNode>(`/api/nodes/${nodeId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteNode: (nodeId: string) =>
    jsonReq<{ ok: boolean }>(`/api/nodes/${nodeId}`, { method: 'DELETE' }),
  reorderNodes: (treeId: string, orderedIds: string[]) =>
    jsonReq<TreeDetail>(`/api/trees/${treeId}/nodes/reorder`, {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    }),
  applyAction: (
    treeId: string,
    payload: { messageId?: string; actionId?: string; action: TreeActionSuggestion },
  ) =>
    jsonReq<TreeDetail>(`/api/trees/${treeId}/apply-action`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  applyActionsBatch: (treeId: string, messageId: string) =>
    jsonReq<{ appliedCount: number; mergedCount: number; detail: TreeDetail }>(
      `/api/trees/${treeId}/apply-actions-batch`,
      { method: 'POST', body: JSON.stringify({ messageId }) },
    ),
  taskToLeaf: (nodeId: string, taskId: string, payload: { title?: string; reflection?: string }) =>
    jsonReq<{ leafId: string; detail: TreeDetail }>(`/api/nodes/${nodeId}/tasks/${taskId}/to-leaf`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  fetchUrl: (url: string) =>
    jsonReq<{ title: string; text: string; url: string }>('/api/fetch-url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  // V4.5 Source & Book Deep-Reading Engine
  listTreeSources: (treeId: string) =>
    jsonReq<{ sources: TreeSourceMeta[]; digest: SourceDigest | null }>(
      `/api/trees/${treeId}/sources`,
    ),
  getSourceChunks: (
    treeId: string,
    params: { sourceId?: string; q?: string; nodeId?: string; ids?: string[]; limit?: number } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.sourceId) sp.set('sourceId', params.sourceId);
    if (params.q) sp.set('q', params.q);
    if (params.nodeId) sp.set('nodeId', params.nodeId);
    if (params.ids && params.ids.length > 0) sp.set('ids', params.ids.join(','));
    if (params.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return jsonReq<SourceChunk[]>(`/api/trees/${treeId}/sources/chunks${qs ? `?${qs}` : ''}`);
  },
  addTreeSources: async (
    treeId: string,
    payload: { files?: File[]; urls?: string[]; rawText?: string; reanalyze?: boolean },
  ): Promise<{ addedCount: number; warnings: string[]; detail: TreeDetail }> => {
    const fd = new FormData();
    for (const f of payload.files ?? []) fd.append('files', f);
    if (payload.urls?.length) fd.append('urls', JSON.stringify(payload.urls));
    if (payload.rawText) fd.append('rawText', payload.rawText);
    fd.append('reanalyze', String(payload.reanalyze ?? true));
    const res = await fetch(`/api/trees/${treeId}/sources/add`, { method: 'POST', body: fd });
    const data = (await res.json().catch(() => ({}))) as {
      addedCount: number;
      warnings: string[];
      detail: TreeDetail;
      error?: string;
    };
    if (!res.ok) throw new Error(data.error || `追加资料失败 (${res.status})`);
    return data;
  },
  deleteTreeSource: (treeId: string, sourceId: string) =>
    jsonReq<{ ok: boolean; detail: TreeDetail }>(`/api/trees/${treeId}/sources/${sourceId}`, {
      method: 'DELETE',
    }),
  reanalyzeTreeSources: (
    treeId: string,
    payload: {
      readingGoal?: string;
      level?: LessonLevel;
      cognitiveLevel?: CognitiveLevel;
      studyPace?: StudyPace;
      priorKnowledgeNote?: string;
    } = {},
  ) =>
    jsonReq<{ detail: TreeDetail; digest: SourceDigest }>(`/api/trees/${treeId}/sources/reanalyze`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // V5.0 Optional 30-Second 3-Question Cognitive Calibration
  generateCalibrationQuestions: (payload: {
    topic?: string;
    prompt?: string;
    priorKnowledgeNote?: string;
    treeId?: string;
  }) =>
    jsonReq<{ topic: string; generatedBy: 'ai' | 'local'; questions: CalibrationQuestion[] }>(
      '/api/study/calibrate/questions',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  evaluateCalibration: (payload: {
    topic?: string;
    questions: CalibrationQuestion[];
    answers: Array<number | null>;
    treeId?: string;
  }) =>
    jsonReq<{ result: CalibrationResult; detail: TreeDetail | null }>(
      '/api/study/calibrate/evaluate',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  // V4.0 Study Pulse & One-Shot Quickstart
  getStudyPulse: () => jsonReq<StudyPulse>('/api/study/pulse'),

  // V3.5 First-Principles One-Click Learning Blueprint
  previewBlueprint: (
    treeId: string,
    payload: {
      rootGoal?: string;
      rootProject?: string;
      rootDeadline?: string;
      level?: LessonLevel;
      cognitiveLevel?: CognitiveLevel;
      studyPace?: StudyPace;
      priorKnowledgeNote?: string;
      useWebSearch?: boolean;
    } = {},
  ) =>
    jsonReq<TreeBlueprintPlan>(`/api/trees/${treeId}/blueprint/preview`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  applyBlueprint: (
    treeId: string,
    payload: {
      plan: TreeBlueprintPlan;
      rootGoal?: string;
      rootProject?: string;
      rootDeadline?: string;
      level?: LessonLevel;
      cognitiveLevel?: CognitiveLevel;
      studyPace?: StudyPace;
      priorKnowledgeNote?: string;
    },
  ) =>
    jsonReq<{
      detail: TreeDetail;
      firstTrunkId: string | null;
      stats: {
        stuckPoints: number;
        soil: number;
        trunks: number;
        branches: number;
        sunItems: number;
        lessons: number;
      };
    }>(`/api/trees/${treeId}/blueprint/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // V3.0 AI Interactive Micro-Courses
  getTreeCourseOutline: (treeId: string) =>
    jsonReq<TreeCourseOutline>(`/api/trees/${treeId}/course-outline`),
  getCourseExportMeta: (treeId: string) =>
    jsonReq<CourseExportMeta>(`/api/trees/${treeId}/export/course-meta`),
  renderCourseBookHtml: async (
    treeId: string,
    payload: { mermaidSvgs?: Record<string, string> } = {},
  ): Promise<{ html: string; filename: string }> => {
    const res = await fetch(`/api/trees/${treeId}/export/course-html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `导出课程 HTML 失败 (${res.status})`);
    }
    const html = await res.text();
    const disp = res.headers.get('Content-Disposition') || '';
    const m = disp.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = m ? decodeURIComponent(m[1]) : 'course-book.html';
    return { html, filename };
  },
  listLessons: (nodeId: string) => jsonReq<NodeLesson[]>(`/api/nodes/${nodeId}/lessons`),
  createLesson: (
    nodeId: string,
    payload: { title: string; goal?: string; level?: LessonLevel },
  ) =>
    jsonReq<NodeLesson>(`/api/nodes/${nodeId}/lessons`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generateSyllabus: (
    nodeId: string,
    payload: {
      level?: LessonLevel;
      useWebSearch?: boolean;
      inboxIds?: string[];
      replaceExisting?: boolean;
    } = {},
  ) =>
    jsonReq<{
      generatedBy: 'ai' | 'local';
      usedWebSearch: boolean;
      searchNote: string;
      lessons: NodeLesson[];
    }>(`/api/nodes/${nodeId}/lessons/syllabus`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generateLesson: (
    lessonId: string,
    payload: { level?: LessonLevel; useWebSearch?: boolean; inboxIds?: string[] } = {},
  ) =>
    jsonReq<{ generatedBy: 'ai' | 'local'; lesson: NodeLesson }>(
      `/api/lessons/${lessonId}/generate`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  answerLessonQuiz: (lessonId: string, userIndex: number) =>
    jsonReq<{ passed: boolean; autoPruned?: boolean; lesson: NodeLesson }>(
      `/api/lessons/${lessonId}/answer`,
      {
        method: 'POST',
        body: JSON.stringify({ userIndex }),
      },
    ),
  harvestLessonLeaf: (lessonId: string, takeawayId: string) =>
    jsonReq<{ leafId: string; lesson: NodeLesson; detail: TreeDetail }>(
      `/api/lessons/${lessonId}/harvest`,
      {
        method: 'POST',
        body: JSON.stringify({ takeawayId }),
      },
    ),
  auditLessonRedTeam: (lessonId: string, payload: { force?: boolean } = {}) =>
    jsonReq<{ cached: boolean; audit: LessonRedTeamAudit; lesson: NodeLesson }>(
      `/api/lessons/${lessonId}/redteam`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  pruneRedTeamIssue: (lessonId: string, issueId: string) =>
    jsonReq<{ record: PruningRecord; lesson: NodeLesson; detail: TreeDetail }>(
      `/api/lessons/${lessonId}/redteam/${encodeURIComponent(issueId)}/prune`,
      { method: 'POST' },
    ),
  deleteLesson: (lessonId: string) =>
    jsonReq<{ ok: boolean }>(`/api/lessons/${lessonId}`, { method: 'DELETE' }),

  // Interactive Quiz, Tasks & Feynman
  generateQuiz: (nodeId: string) =>
    jsonReq<{ quiz: QuickQuizItem; generatedBy: 'ai' | 'local'; node: TreeNode }>(
      `/api/nodes/${nodeId}/quiz`,
      { method: 'POST' },
    ),
  answerQuiz: (nodeId: string, quizId: string, userIndex: number) =>
    jsonReq<{ passed: boolean; autoPruned?: boolean; node: TreeNode }>(
      `/api/nodes/${nodeId}/quiz/${quizId}/answer`,
      {
        method: 'POST',
        body: JSON.stringify({ userIndex }),
      },
    ),
  generateTasks: (nodeId: string) =>
    jsonReq<{ addedCount: number; generatedBy: 'ai' | 'local'; node: TreeNode }>(
      `/api/nodes/${nodeId}/generate-tasks`,
      { method: 'POST' },
    ),
  evaluateFeynman: (nodeId: string, transcript: string) =>
    jsonReq<{
      node: TreeNode;
      evaluation: {
        passed: boolean;
        score: number;
        strengths: string[];
        gaps: string[];
        feedback: string;
        followUpQuestion: string;
        evaluatedBy: 'ai' | 'local';
      };
    }>(`/api/nodes/${nodeId}/feynman`, {
      method: 'POST',
      body: JSON.stringify({ transcript }),
    }),

  // Pruning
  createPruning: (
    treeId: string,
    payload: {
      nodeId?: string | null;
      source?: 'ai_redteam' | 'human_feedback';
      beforeText?: string;
      critiqueRaw?: string;
      weaknessSummary: string;
      verifyMethod?: string;
      afterText?: string;
      resolved?: boolean;
    },
  ) =>
    jsonReq<PruningRecord>(`/api/trees/${treeId}/pruning`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePruning: (
    recordId: string,
    patch: Partial<{
      nodeId: string | null;
      beforeText: string;
      critiqueRaw: string;
      weaknessSummary: string;
      verifyMethod: string;
      afterText: string;
      resolved: boolean;
    }>,
  ) =>
    jsonReq<PruningRecord>(`/api/pruning/${recordId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deletePruning: (recordId: string) =>
    jsonReq<{ ok: boolean }>(`/api/pruning/${recordId}`, { method: 'DELETE' }),
  parseHumanFeedback: (treeId: string, payload: { beforeText?: string; critiqueRaw: string }) =>
    jsonReq<{ createdCount: number; usedAI: boolean; detail: TreeDetail }>(
      `/api/trees/${treeId}/pruning/parse-feedback`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  // Soil
  listSoil: (treeId?: string) =>
    jsonReq<SoilSpark[]>(treeId ? `/api/soil?treeId=${encodeURIComponent(treeId)}` : '/api/soil'),
  createSoil: (payload: {
    treeId?: string | null;
    topic: string;
    summary?: string;
    surprisingFact?: string;
    connectionNote?: string;
    status?: 'exploring' | 'saved' | 'skipped';
  }) => jsonReq<SoilSpark>('/api/soil', { method: 'POST', body: JSON.stringify(payload) }),
  updateSoil: (sparkId: string, patch: Partial<SoilSpark>) =>
    jsonReq<SoilSpark>(`/api/soil/${sparkId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteSoil: (sparkId: string) =>
    jsonReq<{ ok: boolean }>(`/api/soil/${sparkId}`, { method: 'DELETE' }),
  sproutSoil: (sparkId: string) =>
    jsonReq<TreeDetail>(`/api/soil/${sparkId}/sprout`, { method: 'POST' }),

  // Leaf Inbox (URL / PDF / Text)
  listInbox: (status?: string) =>
    jsonReq<LeafInboxItem[]>(status ? `/api/inbox?status=${encodeURIComponent(status)}` : '/api/inbox'),
  addInboxText: (payload: { title?: string; content: string; sourceType?: 'text' | 'voice'; treeId?: string | null }) =>
    jsonReq<LeafInboxItem>('/api/inbox/text', { method: 'POST', body: JSON.stringify(payload) }),
  addInboxUrl: (payload: { url: string; treeId?: string | null }) =>
    jsonReq<LeafInboxItem>('/api/inbox/url', { method: 'POST', body: JSON.stringify(payload) }),
  uploadInboxPdf: async (file: File, treeId?: string | null): Promise<LeafInboxItem> => {
    const fd = new FormData();
    fd.append('file', file);
    if (treeId) fd.append('treeId', treeId);
    const res = await fetch('/api/inbox/pdf', { method: 'POST', body: fd });
    const data = (await res.json().catch(() => ({}))) as LeafInboxItem & { error?: string };
    if (!res.ok) throw new Error(data.error || `上传 PDF 失败 (${res.status})`);
    return data;
  },
  diagnoseInbox: (id: string) =>
    jsonReq<{ usedAI: boolean; item: LeafInboxItem }>(`/api/inbox/${id}/diagnose`, {
      method: 'POST',
    }),
  applyInboxItem: (
    id: string,
    payload: { suggestionId: string; overrideTreeId?: string; overrideParentNodeId?: string | null },
  ) =>
    jsonReq<LeafInboxItem>(`/api/inbox/${id}/apply-item`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateInbox: (id: string, status: 'pending' | 'processed' | 'archived') =>
    jsonReq<LeafInboxItem>(`/api/inbox/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  deleteInbox: (id: string) =>
    jsonReq<{ ok: boolean }>(`/api/inbox/${id}`, { method: 'DELETE' }),

  // Chat helpers
  clearChat: (treeId: string, stage: StageKey, nodeId?: string | null) =>
    jsonReq<{ ok: boolean }>(
      nodeId
        ? `/api/trees/${treeId}/chat/${stage}?nodeId=${encodeURIComponent(nodeId)}`
        : `/api/trees/${treeId}/chat/${stage}`,
      { method: 'DELETE' },
    ),
  extractMessageActions: (treeId: string, msgId: string) =>
    jsonReq<{ detail: TreeDetail }>(`/api/trees/${treeId}/chat/${msgId}/extract`, {
      method: 'POST',
    }),

  // Tree Organizer
  organizePreview: (treeId: string) =>
    jsonReq<OrganizeProposal>(`/api/trees/${treeId}/organize/preview`, { method: 'POST' }),
  organizeApply: (
    treeId: string,
    payload: {
      merges: Array<{ keepId: string; dropId: string }>;
      relinks: Array<{ nodeId: string; parentId: string }>;
    },
  ) =>
    jsonReq<{ mergedCount: number; relinkedCount: number; detail: TreeDetail }>(
      `/api/trees/${treeId}/organize/apply`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  // Forest & Global Search
  getForest: () => jsonReq<ForestData>('/api/forest'),
  discoverForestLinks: () =>
    jsonReq<{ addedCount: number; usedAI: boolean; message?: string; forest: ForestData }>(
      '/api/forest/discover-links',
      { method: 'POST' },
    ),
  createForestLink: (payload: { sourceNodeId: string; targetNodeId: string; metaphorNote: string }) =>
    jsonReq<ForestData>('/api/forest/links', { method: 'POST', body: JSON.stringify(payload) }),
  deleteForestLink: (linkId: string) =>
    jsonReq<ForestData>(`/api/forest/links/${linkId}`, { method: 'DELETE' }),
  searchAll: (q: string) =>
    jsonReq<SearchResultItem[]>(`/api/search?q=${encodeURIComponent(q)}`),

  // Export
  getReviewCard: (treeId: string, type: 'pruning' | 'sun') =>
    jsonReq<{ type: string; markdown: string }>(
      `/api/trees/${treeId}/export/review-card?type=${type}`,
    ),

  // V5.3 Stage B: Markdown Notebook & Text-Quote Highlights
  listTreeNotes: (treeId: string) => jsonReq<TreeNote[]>(`/api/trees/${treeId}/notes`),
  createTreeNote: (treeId: string, payload: { title?: string; contentMd?: string } = {}) =>
    jsonReq<TreeNote>(`/api/trees/${treeId}/notes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTreeNote: (
    noteId: string,
    patch: Partial<{ title: string; contentMd: string; sortOrder: number }>,
  ) =>
    jsonReq<TreeNote>(`/api/notes/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteTreeNote: (noteId: string) =>
    jsonReq<{ ok: boolean }>(`/api/notes/${noteId}`, { method: 'DELETE' }),
  listNoteHighlights: (
    treeId: string,
    params: { targetType?: NoteHighlightTargetType; targetId?: string; noteId?: string } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.targetType) sp.set('targetType', params.targetType);
    if (params.targetId) sp.set('targetId', params.targetId);
    if (params.noteId) sp.set('noteId', params.noteId);
    const qs = sp.toString();
    return jsonReq<NoteHighlight[]>(`/api/trees/${treeId}/highlights${qs ? `?${qs}` : ''}`);
  },
  createNoteHighlight: (
    treeId: string,
    payload: {
      noteId?: string | null;
      targetType: NoteHighlightTargetType;
      targetId: string;
      targetLabel?: string;
      quoteText: string;
      prefixCtx?: string;
      suffixCtx?: string;
      color?: string;
    },
  ) =>
    jsonReq<NoteHighlight>(`/api/trees/${treeId}/highlights`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteNoteHighlight: (highlightId: string) =>
    jsonReq<{ ok: boolean }>(`/api/highlights/${highlightId}`, { method: 'DELETE' }),

  // V5.4 Background Batch Generation Jobs
  getTreeGenerationJob: (treeId: string) =>
    jsonReq<TreeGenerationStatusResponse>(`/api/trees/${treeId}/generation-job`),
  startTreeGenerationJob: (
    treeId: string,
    payload: {
      mode: GenerationJobMode;
      concurrency?: number;
      level?: LessonLevel;
      useWebSearch?: boolean;
      retryOnly?: boolean;
    },
  ) =>
    jsonReq<TreeGenerationStatusResponse>(`/api/trees/${treeId}/generation-jobs`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pauseTreeGenerationJob: (treeId: string, jobId: string) =>
    jsonReq<TreeGenerationStatusResponse>(
      `/api/trees/${treeId}/generation-jobs/${jobId}/pause`,
      { method: 'POST' },
    ),
  resumeTreeGenerationJob: (
    treeId: string,
    jobId: string,
    payload: { retryOnly?: boolean; mode?: GenerationJobMode } = {},
  ) =>
    jsonReq<TreeGenerationStatusResponse>(
      `/api/trees/${treeId}/generation-jobs/${jobId}/resume`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  cancelTreeGenerationJob: (treeId: string, jobId: string) =>
    jsonReq<TreeGenerationStatusResponse>(
      `/api/trees/${treeId}/generation-jobs/${jobId}/cancel`,
      { method: 'POST' },
    ),

  // Settings
  getSettings: () => jsonReq<AISettingsPublic>('/api/settings'),
  saveSettings: (patch: AISettingsUpdate) =>
    jsonReq<AISettingsPublic>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  testSettings: () =>
    jsonReq<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>(
      '/api/settings/test',
      { method: 'POST' },
    ),
  testSearchSettings: () =>
    jsonReq<SearchTestResult>('/api/settings/test-search', { method: 'POST' }),

  // V2.5 Spaced Repetition, Warmup, Seed & Backup, Audio Transcribe
  markNodeReviewed: (nodeId: string) =>
    jsonReq<{ intervalDays: number; node: TreeNode }>(`/api/nodes/${nodeId}/review-done`, {
      method: 'POST',
    }),
  finishWarmup: (treeId: string, reviewedNodeIds: string[]) =>
    jsonReq<TreeDetail>(`/api/trees/${treeId}/warmup-done`, {
      method: 'POST',
      body: JSON.stringify({ reviewedNodeIds }),
    }),
  importSeed: (seedPayload: Record<string, unknown>) =>
    jsonReq<TreeDetail>('/api/trees/import-seed', {
      method: 'POST',
      body: JSON.stringify(seedPayload),
    }),
  importBackup: (payload: Record<string, unknown>, mode: 'merge' | 'replace' = 'merge') =>
    jsonReq<{ ok: boolean; importedTrees: number; importedNodes: number }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify({ ...payload, mode }),
    }),
  transcribeAudio: async (blob: Blob): Promise<{ text: string }> => {
    const fd = new FormData();
    fd.append('file', new File([blob], 'voice.webm', { type: blob.type || 'audio/webm' }));
    const res = await fetch('/api/transcribe', { method: 'POST', body: fd });
    const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!res.ok) throw new Error(data.error || `语音转写失败 (${res.status})`);
    return { text: data.text ?? '' };
  },
};

export async function streamCoachChat(params: {
  treeId: string;
  stage: StageKey;
  nodeId?: string | null;
  lessonId?: string | null;
  shortTurn?: boolean;
  message: string;
  onUserSaved?: (info: { id: string; createdAt: string }) => void;
  onDelta: (delta: string) => void;
  onDone: (msg: ChatMessage) => void;
  onError: (errMsg: string) => void;
}): Promise<void> {
  const res = await fetch(`/api/trees/${params.treeId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stage: params.stage,
      nodeId: params.nodeId ?? null,
      lessonId: params.lessonId ?? null,
      shortTurn: Boolean(params.shortTurn),
      message: params.message,
    }),
  });

  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    params.onError(err.error || `对话请求失败 (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = 'message';
        continue;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (currentEvent === 'user_saved' && params.onUserSaved) {
            params.onUserSaved(parsed as { id: string; createdAt: string });
          } else if (currentEvent === 'delta' && typeof parsed.delta === 'string') {
            params.onDelta(parsed.delta);
          } else if (currentEvent === 'done' && parsed.message) {
            params.onDone(parsed.message as ChatMessage);
          } else if (currentEvent === 'error' && typeof parsed.error === 'string') {
            params.onError(parsed.error);
          }
        } catch {
          // ignore
        }
      }
    }
  }
}

export async function streamQuickstart(params: {
  prompt: string;
  level?: LessonLevel;
  cognitiveLevel?: CognitiveLevel;
  studyPace?: StudyPace;
  generationMode?: GenerationMode;
  priorKnowledgeNote?: string;
  calibration?: CalibrationResult | null;
  useWebSearch?: boolean;
  onProgress: (info: { step: number; message: string }) => void;
  onDone: (res: QuickstartResult) => void;
  onError: (errMsg: string) => void;
}): Promise<void> {
  const res = await fetch('/api/study/quickstart', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      prompt: params.prompt,
      level: params.level,
      cognitiveLevel: params.cognitiveLevel,
      studyPace: params.studyPace,
      generationMode: params.generationMode,
      priorKnowledgeNote: params.priorKnowledgeNote,
      calibration: params.calibration ?? null,
      useWebSearch: params.useWebSearch,
    }),
  });

  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    params.onError(err.error || `极速开课失败 (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = 'message';
        continue;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (currentEvent === 'progress') {
            params.onProgress(parsed as { step: number; message: string });
          } else if (currentEvent === 'done') {
            params.onDone(parsed as unknown as QuickstartResult);
          } else if (currentEvent === 'error' && typeof parsed.error === 'string') {
            params.onError(parsed.error);
          }
        } catch {
          // ignore
        }
      }
    }
  }
}

export async function streamCreateSourceTree(params: {
  files: File[];
  urls: string[];
  rawText?: string;
  title?: string;
  readingGoal?: string;
  level?: LessonLevel;
  cognitiveLevel?: CognitiveLevel;
  studyPace?: StudyPace;
  generationMode?: GenerationMode;
  priorKnowledgeNote?: string;
  onProgress: (info: { step: number; message: string }) => void;
  onDone: (res: SourceTreeCreateResult) => void;
  onError: (errMsg: string) => void;
}): Promise<void> {
  const fd = new FormData();
  for (const f of params.files) fd.append('files', f);
  if (params.urls.length > 0) fd.append('urls', JSON.stringify(params.urls));
  if (params.rawText?.trim()) fd.append('rawText', params.rawText.trim());
  if (params.title?.trim()) fd.append('title', params.title.trim());
  if (params.readingGoal?.trim()) fd.append('readingGoal', params.readingGoal.trim());
  if (params.level) fd.append('level', params.level);
  if (params.cognitiveLevel) fd.append('cognitiveLevel', params.cognitiveLevel);
  if (params.studyPace) fd.append('studyPace', params.studyPace);
  if (params.generationMode) fd.append('generationMode', params.generationMode);
  if (params.priorKnowledgeNote?.trim()) {
    fd.append('priorKnowledgeNote', params.priorKnowledgeNote.trim());
  }

  const res = await fetch('/api/sources/create-tree', {
    method: 'POST',
    headers: { Accept: 'text/event-stream' },
    body: fd,
  });

  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    params.onError(err.error || `精读建树失败 (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = 'message';
        continue;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (currentEvent === 'progress') {
            params.onProgress(parsed as { step: number; message: string });
          } else if (currentEvent === 'done') {
            params.onDone(parsed as unknown as SourceTreeCreateResult);
          } else if (currentEvent === 'error' && typeof parsed.error === 'string') {
            params.onError(parsed.error);
          }
        } catch {
          // ignore
        }
      }
    }
  }
}

export async function streamReanalyzeTreeSources(params: {
  treeId: string;
  readingGoal?: string;
  level?: LessonLevel;
  cognitiveLevel?: CognitiveLevel;
  studyPace?: StudyPace;
  priorKnowledgeNote?: string;
  replaceSkeleton?: boolean;
  forceRemap?: boolean;
  onProgress: (message: string) => void;
  onDone: (res: { detail: TreeDetail; digest: SourceDigest }) => void;
  onError: (errMsg: string) => void;
}): Promise<void> {
  const res = await fetch(`/api/trees/${params.treeId}/sources/reanalyze`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      readingGoal: params.readingGoal,
      level: params.level,
      cognitiveLevel: params.cognitiveLevel,
      studyPace: params.studyPace,
      priorKnowledgeNote: params.priorKnowledgeNote,
      replaceSkeleton: params.replaceSkeleton,
      forceRemap: params.forceRemap,
    }),
  });

  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    params.onError(err.error || `重新提炼失败 (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = 'message';
        continue;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (currentEvent === 'progress' && typeof parsed.message === 'string') {
            params.onProgress(parsed.message);
          } else if (currentEvent === 'done') {
            params.onDone(parsed as unknown as { detail: TreeDetail; digest: SourceDigest });
          } else if (currentEvent === 'error' && typeof parsed.error === 'string') {
            params.onError(parsed.error);
          }
        } catch {
          // ignore
        }
      }
    }
  }
}
