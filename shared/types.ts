export type StageKey =
  | 'roots'
  | 'soil'
  | 'trunk'
  | 'branches'
  | 'sun'
  | 'leaves'
  | 'pruning';

export type StageStatus = 'todo' | 'in_progress' | 'verified' | 'skipped';

export type NodeType = 'trunk' | 'branch' | 'leaf' | 'sun_book' | 'sun_expert';

export type MasteryLevel = 'none' | 'partial' | 'solid';

export type NodeHealth = 'solid' | 'stale' | 'needs_pruning';

export interface StageMeta {
  key: StageKey;
  no: string;
  name: string;
  en: string;
  subtitle: string;
  question: string;
  deliverable: string;
  coachRole: string;
}

export const STAGES: StageMeta[] = [
  {
    key: 'roots',
    no: '01',
    name: '根',
    en: 'Roots',
    subtitle: '知道你为什么要学它',
    question: '我为什么要学它？两周内要做出什么真实成果？',
    deliverable: '一句带日期的真实目标 + 一个马上动手的小项目',
    coachRole: '动机挖掘官',
  },
  {
    key: 'soil',
    no: '02',
    name: '土壤',
    en: 'Soil',
    subtitle: '广泛地读一点',
    question: '这个领域周围都有什么有趣连接？',
    deliverable: '记下 1–3 件让你惊讶的事，遇到无聊果断跳过',
    coachRole: '好奇心策展人',
  },
  {
    key: 'trunk',
    no: '03',
    name: '树干',
    en: 'Trunk',
    subtitle: '先学撑起一切的 3–5 个概念',
    question: '撑起其他一切的是哪 3–5 个核心原理？',
    deliverable: '12岁能听懂的原理卡 + 情景快测 & 闭卷大声讲出来',
    coachRole: '第一性原理考官',
  },
  {
    key: 'branches',
    no: '04',
    name: '枝',
    en: 'Branches',
    subtitle: '把大主题拆成可学的部分',
    question: '它由哪 3–6 个部分构成？为了目标先学哪个？',
    deliverable: '模块拆解、掌握度自评与可执行微任务清单',
    coachRole: '路径架构师',
  },
  {
    key: 'sun',
    no: '05',
    name: '太阳',
    en: 'Sun',
    subtitle: '先读书，再向行家请教',
    question: '谁已经会了？他会推荐哪本入门书？',
    deliverable: '入门书单未解卡点 + 7 个书本答不了的行家问题',
    coachRole: '行家对接参谋',
  },
  {
    key: 'leaves',
    no: '06',
    name: '叶',
    en: 'Leaves',
    subtitle: '细节留到最后，并挂到枝上',
    question: '这周的项目需要哪些细节？每个挂在哪根枝上？',
    deliverable: '每个细节都有归属概念，并完成闭卷回忆抽测',
    coachRole: '反囤积挂载官',
  },
  {
    key: 'pruning',
    no: '07',
    name: '修剪',
    en: 'Pruning',
    subtitle: '主动索取批评，剪掉错误',
    question: '最弱的部分在哪里？哪里是我过度自信的误区？',
    deliverable: '暴露并修正至少一个错误认知，再展示一次',
    coachRole: '严厉红队评审',
  },
];

export type StageStates = Record<StageKey, StageStatus>;

export const DEFAULT_STAGE_STATES: StageStates = {
  roots: 'in_progress',
  soil: 'todo',
  trunk: 'todo',
  branches: 'todo',
  sun: 'todo',
  leaves: 'todo',
  pruning: 'todo',
};

export type TreeKind = 'topic' | 'source';

export type CognitiveLevel = 'novice' | 'intermediate' | 'expert';

export type LessonLevel = 'beginner' | 'intermediate' | 'advanced';

export type StudyPace = 'compact' | 'auto' | 'deep';

export type ContentScale = 'micro' | 'standard' | 'large' | 'xlarge';

export interface SizingBudget {
  pace: StudyPace;
  scale: ContentScale;
  trunkRange: [number, number];
  branchRange: [number, number];
  trunkLessonRange: [number, number];
  branchLessonRange: [number, number];
  rationaleHint: string;
}

export function normalizeStudyPace(raw?: string | null): StudyPace {
  if (raw === 'compact' || raw === 'deep') return raw;
  return 'auto';
}

export interface CalibrationQuestion {
  id: string;
  tier: CognitiveLevel;
  question: string;
  options: string[];
  answerIndex: number;
  conceptTag: string;
}

export interface CalibrationResult {
  questions: CalibrationQuestion[];
  userAnswers: Array<number | null>; // null or options.length means "unsure / skip"
  recommendedLevel: CognitiveLevel;
  knownSummary: string[];
  focusGaps: string[];
  priorNoteDraft: string;
  summary: string;
  calibratedAt: string;
}

export function normalizeCognitiveLevel(raw?: string | null): CognitiveLevel {
  if (raw === 'expert' || raw === 'advanced') return 'expert';
  if (raw === 'intermediate') return 'intermediate';
  return 'novice';
}

export function cognitiveToLessonLevel(level: CognitiveLevel): LessonLevel {
  if (level === 'expert') return 'advanced';
  if (level === 'intermediate') return 'intermediate';
  return 'beginner';
}

export function lessonToCognitiveLevel(level?: string | null): CognitiveLevel {
  return normalizeCognitiveLevel(level);
}

export function normalizeLessonLevel(raw?: string | null): LessonLevel {
  if (raw === 'advanced' || raw === 'expert') return 'advanced';
  if (raw === 'intermediate') return 'intermediate';
  return 'beginner';
}

export type SourceFormat =
  | 'url'
  | 'html'
  | 'pdf'
  | 'docx'
  | 'md'
  | 'txt'
  | 'epub'
  | 'mobi'
  | 'azw3'
  | 'text';

export interface SourceThesis {
  title: string;
  claim: string;
  evidence: string;
  sourceRef: string;
  chunkIds?: string[];
  linkedNodeId?: string | null;
}

export interface SourceComparisonPoint {
  dimension: string;
  synthesis: string;
}

export interface SourceKeyQuote {
  quote: string;
  sourceRef: string;
  chunkId?: string | null;
  verifiedVerbatim?: boolean;
}

export interface SourceDigest {
  oneSentenceThesis: string;
  executiveSummary: string;
  coreTheses: SourceThesis[];
  crossSourceInsights: SourceComparisonPoint[];
  criticalLimitations: string[];
  keyQuotes: SourceKeyQuote[];
  cognitiveLevel?: CognitiveLevel;
  studyPace?: StudyPace;
  sizingNote?: string;
  coverageNote?: string;
  generatedBy: 'ai' | 'local';
  generatedAt: string;
}

export interface TreeSourceMeta {
  id: string;
  treeId: string;
  title: string;
  format: SourceFormat;
  sourceRef: string;
  charCount: number;
  chapterCount: number;
  chunkCount: number;
  outlineSummary: string;
  createdAt: string;
}

export interface SourceChunk {
  id: string;
  sourceId: string;
  treeId: string;
  sourceTitle: string;
  chunkIndex: number;
  chapterTitle: string;
  locationLabel: string;
  content: string;
  summary: string;
}

export interface Tree {
  id: string;
  title: string;
  topic: string;
  treeKind: TreeKind;
  cognitiveLevel: CognitiveLevel;
  studyPace: StudyPace;
  priorKnowledgeNote: string;
  calibration: CalibrationResult | null;
  sourceDigest: SourceDigest | null;
  rootGoal: string;
  rootDeadline: string;
  rootProject: string;
  rootStuckPoints: string[];
  rootStuckDone: boolean[];
  artifactDraft: string;
  currentStage: StageKey;
  stageStates: StageStates;
  cycleCount: number;
  createdAt: string;
  updatedAt: string;
  lastActiveAt: string;
}

export interface NodeTask {
  id: string;
  text: string;
  done: boolean;
  reflection?: string;
  workNotes?: string;
  minutesSpent?: number;
  convertedLeafId?: string | null;
}

export interface QuickQuizItem {
  id: string;
  scenario: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  userIndex?: number;
  passed?: boolean;
  createdAt: string;
}

export interface TreeNode {
  id: string;
  treeId: string;
  parentId: string | null;
  nodeType: NodeType;
  title: string;
  summary: string;
  example: string;
  mastery: MasteryLevel;
  cognitiveOverride: CognitiveLevel | null;
  sortOrder: number;
  thisWeekFocus: boolean;
  tasks: NodeTask[];
  quizHistory: QuickQuizItem[];
  feynmanTranscript: string;
  feynmanFeedback: string;
  feynmanPassed: boolean;
  reviewCount: number;
  nextReviewAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PruningRecord {
  id: string;
  treeId: string;
  nodeId: string | null;
  source: 'ai_redteam' | 'human_feedback';
  beforeText: string;
  critiqueRaw: string;
  weaknessSummary: string;
  verifyMethod: string;
  afterText: string;
  resolved: boolean;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SoilSpark {
  id: string;
  treeId: string | null;
  topic: string;
  summary: string;
  surprisingFact: string;
  connectionNote: string;
  status: 'exploring' | 'saved' | 'sprouted' | 'skipped';
  sproutedTreeId: string | null;
  createdAt: string;
}

export type TreeActionKind =
  | 'update_root'
  | 'add_soil'
  | 'add_trunk'
  | 'add_branch'
  | 'add_sun_book'
  | 'add_sun_expert'
  | 'add_leaf'
  | 'add_pruning'
  | 'add_task';

export interface TreeActionSuggestion {
  id: string;
  kind: TreeActionKind;
  label: string;
  payload: Record<string, unknown>;
  applied?: boolean;
}

export interface ChatMessage {
  id: string;
  treeId: string;
  stage: StageKey;
  nodeId: string | null;
  role: 'user' | 'assistant';
  content: string;
  actions: TreeActionSuggestion[];
  quickReplies: string[];
  createdAt: string;
}

export interface InboxSuggestedItem {
  id: string;
  kind: 'leaf' | 'soil';
  title: string;
  summary: string;
  example?: string;
  targetTreeId?: string | null;
  targetTreeTitle?: string;
  parentNodeId?: string | null;
  parentNodeTitle?: string;
  thisWeekFocus?: boolean;
  applied?: boolean;
}

export interface InboxDiagnosis {
  verdict: 'mount' | 'soil' | 'ignore';
  reason: string;
  suggestedItems: InboxSuggestedItem[];
}

export interface LeafInboxItem {
  id: string;
  treeId: string | null;
  sourceType: 'url' | 'pdf' | 'text' | 'voice';
  title: string;
  sourceRef: string;
  rawContent: string;
  diagnosis: InboxDiagnosis | null;
  status: 'pending' | 'processed' | 'archived';
  createdAt: string;
}

export interface TreeCounts {
  trunks: number;
  trunksVerified: number;
  branches: number;
  leaves: number;
  sunItems: number;
  openPrunings: number;
  resolvedPrunings: number;
  soilSaved: number;
  dueReviews: number;
  sourceCount?: number;
}

export interface TreeSummary {
  tree: Tree;
  counts: TreeCounts;
  daysSinceActive: number;
  needsWarmup: boolean;
}

export interface TreeDetail {
  tree: Tree;
  nodes: TreeNode[];
  pruningRecords: PruningRecord[];
  soilSparks: SoilSpark[];
  messages: ChatMessage[];
  sources?: TreeSourceMeta[];
}

export type ProviderType = 'openai_compatible' | 'gemini' | 'anthropic';

export type SearchMode = 'auto' | 'native' | 'search_api' | 'off';

export type NativeSearchStyle =
  | 'auto'
  | 'deepseek_web_search'
  | 'openai_web_search'
  | 'enable_search'
  | 'model_builtin';

export type SearchApiProvider = 'none' | 'deepseek' | 'tavily' | 'bocha' | 'brave';

export interface LessonCitation {
  title: string;
  url: string;
  snippet?: string;
}

export interface LessonCheckQuiz {
  scenario: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  userIndex?: number;
  passed?: boolean;
}

export interface LessonTakeawayLeaf {
  id: string;
  title: string;
  summary: string;
  example?: string;
  harvestedLeafId?: string | null;
}

export interface LessonGlossaryTerm {
  term: string;
  plain: string;
  analogy?: string;
}

export type LessonRedTeamSeverity = 'high' | 'medium' | 'low';

export type LessonRedTeamCategory =
  | 'factual'
  | 'hidden_assumption'
  | 'formula_code'
  | 'oversimplification'
  | 'ambiguity';

export interface LessonRedTeamIssue {
  id: string;
  severity: LessonRedTeamSeverity;
  category: LessonRedTeamCategory;
  quote: string;
  issue: string;
  correction: string;
  verifyMethod: string;
  prunedRecordId?: string | null;
}

export interface LessonRedTeamAudit {
  verdict: 'solid' | 'caution' | 'flawed';
  confidenceScore: number;
  summary: string;
  issues: LessonRedTeamIssue[];
  strengths: string[];
  auditedModel: string;
  auditedBy: 'ai' | 'local';
  auditedAt: string;
}

export interface NodeLesson {
  id: string;
  treeId: string;
  nodeId: string;
  sortOrder: number;
  title: string;
  goal: string;
  level: LessonLevel;
  tldr: string;
  contentMd: string;
  analogyBoundary: string;
  misconception: string;
  projectExample: string;
  verifyHints: string[];
  checkQuiz: LessonCheckQuiz | null;
  takeawayLeaves: LessonTakeawayLeaf[];
  glossary: LessonGlossaryTerm[];
  redTeamAudit: LessonRedTeamAudit | null;
  citations: LessonCitation[];
  sourceChunkIds: string[];
  usedWebSearch: boolean;
  searchNote: string;
  status: 'outlined' | 'generated' | 'completed';
  createdAt: string;
  updatedAt: string;
}

export interface AISettingsPublic {
  provider: ProviderType;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  model: string;
  pruningModel: string;
  whisperBaseUrl: string;
  whisperApiKeyMasked: string;
  hasWhisperKey: boolean;
  whisperModel: string;
  userProfile: string;
  webSearchEnabled: boolean;
  searchMode: SearchMode;
  nativeSearchStyle: NativeSearchStyle;
  searchModel: string;
  searchApiProvider: SearchApiProvider;
  searchApiKeyMasked: string;
  hasSearchApiKey: boolean;
  defaultLessonLevel: LessonLevel;
}

export interface AISettingsUpdate {
  provider?: ProviderType;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  pruningModel?: string;
  whisperBaseUrl?: string;
  whisperApiKey?: string;
  whisperModel?: string;
  userProfile?: string;
  webSearchEnabled?: boolean;
  searchMode?: SearchMode;
  nativeSearchStyle?: NativeSearchStyle;
  searchModel?: string;
  searchApiProvider?: SearchApiProvider;
  searchApiKey?: string;
  defaultLessonLevel?: LessonLevel;
}

export interface SearchTestResult {
  ok: boolean;
  latencyMs: number;
  usedWebSearch: boolean;
  strategyLabel: string;
  citationCount: number;
  citations: LessonCitation[];
  searchNote: string;
  replyPreview?: string;
  error?: string;
}

export interface CrossTreeLink {
  id: string;
  sourceTreeId: string;
  sourceTreeTitle: string;
  sourceNodeId: string;
  sourceNodeTitle: string;
  targetTreeId: string;
  targetTreeTitle: string;
  targetNodeId: string;
  targetNodeTitle: string;
  metaphorNote: string;
  createdBy: 'ai' | 'user';
  createdAt: string;
}

export interface GlobalPruningEvent extends PruningRecord {
  treeTitle: string;
  nodeTitle: string | null;
}

export interface ForestTreeNodeBrief {
  id: string;
  nodeType: NodeType;
  title: string;
  feynmanPassed: boolean;
  mastery: MasteryLevel;
}

export interface ForestData {
  trees: Array<{
    tree: Tree;
    counts: TreeCounts;
    trunks: ForestTreeNodeBrief[];
    branches: ForestTreeNodeBrief[];
  }>;
  links: CrossTreeLink[];
  pruningTimeline: GlobalPruningEvent[];
  soilSparks: SoilSpark[];
}

export interface SearchResultItem {
  kind: 'tree' | 'node' | 'pruning' | 'soil';
  id: string;
  treeId: string | null;
  treeTitle: string;
  title: string;
  snippet: string;
  nodeType?: NodeType;
}

export interface SeedTemplateFile {
  format: 'knowledge-tree-seed-v1';
  exportedAt: string;
  title: string;
  topic: string;
  rootGoalHint: string;
  trunks: Array<{ title: string; summary: string; example: string }>;
  branches: Array<{ title: string; summary: string; parentTitle?: string }>;
  books: Array<{ title: string; summary: string }>;
}

export interface OrganizeProposal {
  duplicates: Array<{
    nodeType: NodeType;
    title: string;
    keepId: string;
    dropId: string;
    reason: string;
  }>;
  relinks: Array<{
    nodeId: string;
    nodeType: NodeType;
    nodeTitle: string;
    suggestedParentId: string;
    suggestedParentTitle: string;
    reason: string;
  }>;
  usedAI: boolean;
}

export interface BlueprintStuckDraft {
  id: string;
  text: string;
  selected: boolean;
}

export interface BlueprintSoilDraft {
  id: string;
  topic: string;
  surprisingFact: string;
  connectionNote: string;
  selected: boolean;
}

export interface BlueprintTrunkDraft {
  id: string;
  title: string;
  summary: string;
  example: string;
  selected: boolean;
}

export interface BlueprintBranchDraft {
  id: string;
  title: string;
  summary: string;
  example: string;
  parentTrunkTitle: string;
  thisWeekFocus: boolean;
  tasks: string[];
  selected: boolean;
}

export interface BlueprintSunBookDraft {
  id: string;
  title: string;
  summary: string;
  selected: boolean;
}

export interface BlueprintSunExpertDraft {
  id: string;
  title: string;
  summary: string;
  selected: boolean;
}

export interface BlueprintLessonOutlineDraft {
  id: string;
  title: string;
  goal: string;
  selected: boolean;
}

export interface TreeBlueprintPlan {
  suggestedTreeTitle?: string;
  rationale: string;
  sizingNote?: string;
  studyPace?: StudyPace;
  suggestedProject: string;
  stuckPoints: BlueprintStuckDraft[];
  soilSparks: BlueprintSoilDraft[];
  trunks: BlueprintTrunkDraft[];
  branches: BlueprintBranchDraft[];
  sunBooks: BlueprintSunBookDraft[];
  sunExperts: BlueprintSunExpertDraft[];
  firstTrunkSyllabus: BlueprintLessonOutlineDraft[];
  generatedBy: 'ai' | 'local';
  usedWebSearch: boolean;
  searchNote: string;
}

export interface StudyActivityDay {
  date: string; // YYYY-MM-DD
  count: number;
}

export interface ResumeTarget {
  treeId: string;
  treeTitle: string;
  nodeId: string;
  nodeTitle: string;
  nodeType: NodeType;
  lessonId: string | null;
  lessonTitle: string | null;
  lessonIndex: number;
  lessonTotal: number;
  actionHint: string;
  estimatedMinutes: number;
}

export interface StudyPulse {
  resume: ResumeTarget | null;
  days28: StudyActivityDay[];
  activeDaysThisWeek: number;
  weeklyGoal: number;
  weekStats: {
    lessonsCompleted: number;
    leavesHarvested: number;
    pruningsResolved: number;
  };
  nodeLessonProgress: Record<string, { completed: number; total: number }>;
}

export interface QuickstartResult {
  detail: TreeDetail;
  firstTrunkId: string | null;
  firstLessonId: string | null;
  generationJob?: GenerationJob | null;
}

export interface SourceTreeCreateResult {
  detail: TreeDetail;
  warnings: string[];
  generationJob?: GenerationJob | null;
}

export interface CourseOutlineLessonItem {
  id: string;
  nodeId: string;
  sortOrder: number;
  title: string;
  goal: string;
  level: LessonLevel;
  status: 'outlined' | 'generated' | 'completed';
  hasContent: boolean;
}

export interface TreeCourseOutline {
  treeId: string;
  generatedCount: number;
  completedCount: number;
  totalCount: number;
  lessonsByNode: Record<string, CourseOutlineLessonItem[]>;
}

export interface CourseExportMermaidItem {
  key: string;
  code: string;
}

export interface CourseExportMeta {
  treeId: string;
  treeTitle: string;
  generatedLessonCount: number;
  totalLessonCount: number;
  outlinedLessonCount: number;
  missingSyllabusNodeCount: number;
  totalStudyNodeCount: number;
  nodeCountWithLessons: number;
  hasDigest: boolean;
  estimatedChars: number;
  mermaidBlocks: CourseExportMermaidItem[];
}

export type GenerationMode = 'on_demand' | 'outline_all' | 'full_all';

export type GenerationJobMode = 'outline_all' | 'full_all';

export function normalizeGenerationMode(raw?: string | null): GenerationMode {
  if (raw === 'outline_all' || raw === 'full_all') return raw;
  return 'on_demand';
}

export type GenerationJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'completed_with_errors'
  | 'cancelled'
  | 'failed';

export type GenerationJobPhase = 'syllabus' | 'lessons' | 'done';

export interface GenerationJobFailure {
  id: string;
  stage: 'syllabus' | 'lesson';
  nodeId: string;
  nodeTitle: string;
  lessonId: string | null;
  lessonTitle: string;
  error: string;
  attempts: number;
  failedAt: string;
}

export interface GenerationJobCheckpoint {
  phase: GenerationJobPhase;
  nodeId: string | null;
  nodeTitle: string;
  lessonId: string | null;
  lessonTitle: string;
  updatedAt: string;
}

export interface GenerationJobActiveItem {
  stage: 'syllabus' | 'lesson';
  nodeId: string;
  nodeTitle: string;
  lessonId?: string;
  lessonTitle?: string;
}

export interface GenerationJob {
  id: string;
  treeId: string;
  mode: GenerationJobMode;
  status: GenerationJobStatus;
  phase: GenerationJobPhase;
  concurrency: number;
  level: LessonLevel | null;
  useWebSearch: boolean | null;
  totalNodes: number;
  outlinedNodes: number;
  totalLessons: number;
  completedLessons: number;
  failedCount: number;
  skippedCount: number;
  activeItems: GenerationJobActiveItem[];
  failures: GenerationJobFailure[];
  lastCheckpoint: GenerationJobCheckpoint | null;
  errorMessage: string;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  finishedAt: string | null;
}

export interface TreeGenerationCoverage {
  totalStudyNodes: number;
  outlinedNodes: number;
  missingSyllabusNodes: number;
  totalLessons: number;
  generatedLessons: number;
  outlinedLessons: number;
}

export interface TreeGenerationStatusResponse {
  job: GenerationJob | null;
  coverage: TreeGenerationCoverage;
}

export type NoteHighlightTargetType = 'lesson' | 'digest' | 'source_chunk';

export interface TreeNote {
  id: string;
  treeId: string;
  title: string;
  contentMd: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NoteHighlight {
  id: string;
  treeId: string;
  noteId: string | null;
  targetType: NoteHighlightTargetType;
  targetId: string;
  targetLabel: string;
  quoteText: string;
  prefixCtx: string;
  suffixCtx: string;
  color: string;
  createdAt: string;
}
