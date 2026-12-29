import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Compass,
  Droplets,
  FileText,
  Globe,
  Map as MapIcon,
  Network,
  Pencil,
  Plus,
  Scissors,
  Sparkles,
  Sprout,
  Trash2,
  Trees,
  Upload,
  X,
} from 'lucide-react';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  STAGES,
  type AISettingsPublic,
  type CalibrationResult,
  type CognitiveLevel,
  type GenerationMode,
  type QuickstartResult,
  type SoilSpark,
  type SourceTreeCreateResult,
  type StudyPace,
  type StudyPulse,
  type TreeSummary,
} from '../../shared/types';
import { LivingTreeSvg } from '../components/LivingTreeSvg';
import { ForestMapView } from './ForestMapView';
import { CalibrationModal } from '../components/CalibrationModal';
import { api, streamCreateSourceTree, streamQuickstart } from '../api/client';
import { useToast } from '../components/Toast';
import type { OpenTreeOptions } from '../App';

interface HomeViewProps {
  trees: TreeSummary[];
  globalSoil: SoilSpark[];
  studyPulse: StudyPulse | null;
  settings: AISettingsPublic | null;
  onOpenTree: (treeId: string, focusNodeId?: string | null, opts?: OpenTreeOptions) => void;
  onQuickstartReady: (res: QuickstartResult) => void;
  onSourceTreeReady: (res: SourceTreeCreateResult) => void;
  onRefresh: () => Promise<void>;
}

const ACCEPTED_SOURCE_FILES = '.html,.htm,.pdf,.docx,.md,.markdown,.txt,.epub,.mobi,.azw3';

export const HomeView: React.FC<HomeViewProps> = ({
  trees,
  globalSoil,
  studyPulse,
  settings,
  onOpenTree,
  onQuickstartReady,
  onSourceTreeReady,
  onRefresh,
}) => {
  const [homeTab, setHomeTab] = useState<'trees' | 'soil' | 'forest_map' | 'timeline'>('trees');
  const [launcherMode, setLauncherMode] = useState<'topic' | 'source'>('topic');
  const [forestFilter, setForestFilter] = useState<'all' | 'pruning' | 'watering' | 'growing'>('all');
  const [forestSort, setForestSort] = useState<'recent' | 'attention' | 'solid'>('recent');

  // V4.0 One-Sentence Quickstart + V5.0 Cognitive Level + V5.3 Adaptive Study Pace state
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickCog, setQuickCog] = useState<CognitiveLevel>(() =>
    lessonToCognitiveLevel(settings?.defaultLessonLevel ?? 'beginner'),
  );
  const [quickPace, setQuickPace] = useState<StudyPace>('auto');
  const [quickGenMode, setQuickGenMode] = useState<GenerationMode>('on_demand');
  const [quickPriorNote, setQuickPriorNote] = useState('');
  const [quickCalibration, setQuickCalibration] = useState<CalibrationResult | null>(null);
  const [showCalModal, setShowCalModal] = useState(false);
  const [quickBusy, setQuickBusy] = useState<{ step: number; message: string } | null>(null);
  const [quickErr, setQuickErr] = useState('');

  // V4.5 Source / Book Deep-Reading Launcher state
  const [srcFiles, setSrcFiles] = useState<File[]>([]);
  const [srcUrls, setSrcUrls] = useState<string[]>([]);
  const [srcUrlInput, setSrcUrlInput] = useState('');
  const [srcRawText, setSrcRawText] = useState('');
  const [showRawText, setShowRawText] = useState(false);
  const [srcGoal, setSrcGoal] = useState('');
  const [srcDragOver, setSrcDragOver] = useState(false);
  const srcFileRef = useRef<HTMLInputElement | null>(null);

  // Custom create modal (tucked away for users who want manual setup)
  const [showCreate, setShowCreate] = useState(false);
  const [importingSeed, setImportingSeed] = useState(false);
  const seedFileRef = useRef<HTMLInputElement | null>(null);
  const { notify } = useToast();
  const [topic, setTopic] = useState('');
  const [customCog, setCustomCog] = useState<CognitiveLevel>('novice');
  const [customPace, setCustomPace] = useState<StudyPace>('auto');
  const [customPriorNote, setCustomPriorNote] = useState('');
  const [rootGoal, setRootGoal] = useState('');
  const [rootDeadline, setRootDeadline] = useState(
    new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10),
  );
  const [rootProject, setRootProject] = useState('');
  const [creatingMode, setCreatingMode] = useState<'step' | 'blueprint' | null>(null);

  const [newSparkTopic, setNewSparkTopic] = useState('');
  const [newSparkFact, setNewSparkFact] = useState('');

  // Quick 1-second inline rename on tree cards
  const [renamingTreeId, setRenamingTreeId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  const commitCardRename = async (treeId: string) => {
    const clean = renameDraft.trim();
    if (!clean || savingRename) {
      setRenamingTreeId(null);
      return;
    }
    setSavingRename(true);
    try {
      await api.updateTree(treeId, { title: clean, topic: clean });
      await onRefresh();
      notify(`✓ 已重命名为《${clean}》`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setSavingRename(false);
      setRenamingTreeId(null);
    }
  };

  const handleAddSourceUrl = () => {
    const u = srcUrlInput.trim();
    if (!u) return;
    if (!srcUrls.includes(u)) setSrcUrls((prev) => [...prev, u]);
    setSrcUrlInput('');
  };

  const handleSourceCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const pendingUrls = srcUrlInput.trim() ? [...srcUrls, srcUrlInput.trim()] : srcUrls;
    if (srcFiles.length === 0 && pendingUrls.length === 0 && srcRawText.trim().length < 20) {
      setQuickErr('请先拖入文档/电子书、粘贴文章链接，或粘贴一段正文（至少 20 字）');
      return;
    }
    if (quickBusy) return;
    setQuickErr('');
    setQuickBusy({ step: 1, message: '正在解析资料并建立章节索引…' });

    await streamCreateSourceTree({
      files: srcFiles,
      urls: pendingUrls,
      rawText: srcRawText.trim(),
      readingGoal: srcGoal.trim(),
      cognitiveLevel: quickCog,
      studyPace: quickPace,
      generationMode: quickGenMode,
      priorKnowledgeNote: quickPriorNote.trim(),
      level: cognitiveToLessonLevel(quickCog),
      onProgress: (info) => setQuickBusy(info),
      onDone: (res) => {
        setQuickBusy(null);
        setSrcFiles([]);
        setSrcUrls([]);
        setSrcUrlInput('');
        setSrcRawText('');
        setSrcGoal('');
        setQuickPriorNote('');
        setQuickCalibration(null);
        setShowRawText(false);
        if (res.warnings.length > 0) {
          notify(res.warnings[0], 'gold');
        } else if (quickGenMode === 'full_all') {
          notify(`📚 《${res.detail.tree.title}》观点总览已就绪，后台正以 2 路并发预备全套微课！`);
        } else if (quickGenMode === 'outline_all') {
          notify(`📑 《${res.detail.tree.title}》观点总览已就绪，后台正在生成完整课程目录！`);
        } else {
          notify(`📚 《${res.detail.tree.title}》核心观点总览已提炼完成！`);
        }
        onSourceTreeReady(res);
      },
      onError: (err) => {
        setQuickBusy(null);
        setQuickErr(err);
      },
    });
  };

  const handleQuickstart = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = quickPrompt.trim();
    if (!prompt || quickBusy) return;
    setQuickErr('');
    setQuickBusy({ step: 1, message: '正在按你的认知起点规划学习骨架…' });

    await streamQuickstart({
      prompt,
      cognitiveLevel: quickCog,
      studyPace: quickPace,
      generationMode: quickGenMode,
      priorKnowledgeNote: quickPriorNote.trim(),
      calibration: quickCalibration,
      level: cognitiveToLessonLevel(quickCog),
      useWebSearch: settings?.webSearchEnabled ?? true,
      onProgress: (info) => setQuickBusy(info),
      onDone: (res) => {
        setQuickBusy(null);
        setQuickPrompt('');
        setQuickPriorNote('');
        setQuickCalibration(null);
        if (quickGenMode === 'full_all') {
          notify(`🌱 《${res.detail.tree.title}》第 1 节已备好，后台正以 2 路并发生成剩余全套微课！`);
        } else if (quickGenMode === 'outline_all') {
          notify(`📑 《${res.detail.tree.title}》第 1 节已备好，后台正在补齐全部课程目录！`);
        } else {
          notify(`🌱 《${res.detail.tree.title}》第 1 节已备好，欢迎进入沉浸学习！`);
        }
        onQuickstartReady(res);
      },
      onError: (err) => {
        setQuickBusy(null);
        setQuickErr(err);
      },
    });
  };

  const createAndOpen = async (autoBlueprint: boolean) => {
    if (!topic.trim() || creatingMode) return;
    setCreatingMode(autoBlueprint ? 'blueprint' : 'step');
    try {
      const created = await api.createTree({
        topic: topic.trim(),
        title: topic.trim(),
        cognitiveLevel: customCog,
        studyPace: customPace,
        priorKnowledgeNote: customPriorNote.trim(),
        rootGoal: rootGoal.trim(),
        rootDeadline,
        rootProject: rootProject.trim(),
      });
      await onRefresh();
      setShowCreate(false);
      setTopic('');
      setCustomPriorNote('');
      setRootGoal('');
      setRootProject('');
      onOpenTree(created.tree.id, null, {
        autoOpenBlueprint: autoBlueprint,
        mode: 'panorama',
      });
    } finally {
      setCreatingMode(null);
    }
  };

  const handleAddGlobalSoil = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSparkTopic.trim()) return;
    await api.createSoil({
      treeId: null,
      topic: newSparkTopic.trim(),
      surprisingFact: newSparkFact.trim(),
      status: 'saved',
    });
    setNewSparkTopic('');
    setNewSparkFact('');
    await onRefresh();
  };

  const handleImportSeedFile = async (file: File | undefined) => {
    if (!file) return;
    setImportingSeed(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const created = await api.importSeed(parsed);
      await onRefresh();
      notify(`🌱 已从树种文件种下新树《${created.tree.title}》`);
      onOpenTree(created.tree.id, null, { mode: 'immersive' });
    } catch (err) {
      notify(`导入树种失败：${err instanceof Error ? err.message : String(err)}`, 'brick');
    } finally {
      setImportingSeed(false);
    }
  };

  const visibleTrees = [...trees]
    .filter((item) => {
      if (forestFilter === 'pruning') return item.counts.openPrunings > 0;
      if (forestFilter === 'watering') return item.counts.dueReviews > 0 || item.needsWarmup;
      if (forestFilter === 'growing') {
        return item.counts.trunks === 0 || item.counts.trunksVerified < item.counts.trunks;
      }
      return true;
    })
    .sort((a, b) => {
      if (forestSort === 'attention') {
        const scoreA = a.counts.openPrunings * 5 + a.counts.dueReviews * 4 + (a.needsWarmup ? 3 : 0);
        const scoreB = b.counts.openPrunings * 5 + b.counts.dueReviews * 4 + (b.needsWarmup ? 3 : 0);
        return scoreB - scoreA;
      }
      if (forestSort === 'solid') {
        const ratioA = a.counts.trunks > 0 ? a.counts.trunksVerified / a.counts.trunks : 0;
        const ratioB = b.counts.trunks > 0 ? b.counts.trunksVerified / b.counts.trunks : 0;
        return ratioB - ratioA;
      }
      return Date.parse(b.tree.lastActiveAt) - Date.parse(a.tree.lastActiveAt);
    });

  const resume = studyPulse?.resume ?? null;
  const activeSoilCount = globalSoil.filter((s) => s.status !== 'skipped').length;

  return (
    <main className="page-wrap" style={{ maxWidth: 1040 }}>
      {/* V4.0 Calm Focus Zone: One-Click Resume + One-Sentence Quickstart */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 16, marginBottom: 26 }}>
        {/* 1-Second Resume Card (when user already has an active tree) */}
        {resume && (
          <div className="resume-hero-card">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge green">接着学 · 约 {resume.estimatedMinutes} 分钟</span>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  《{resume.treeTitle}》 · {resume.nodeTitle}
                </span>
              </div>
              <h2 style={{ fontSize: 'clamp(19px, 2.4vw, 23px)', lineHeight: 1.3 }}>
                {resume.actionHint}
              </h2>
            </div>
            <div style={{ display: 'flex', gap: 8, flex: 'none', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn primary"
                style={{ padding: '10px 20px', fontSize: 14.5 }}
                onClick={() =>
                  onOpenTree(resume.treeId, resume.nodeId, {
                    mode: 'immersive',
                    focusNodeId: resume.nodeId,
                    lessonId: resume.lessonId,
                  })
                }
              >
                <BookOpen size={16} /> 继续沉浸学习 <ArrowRight size={15} />
              </button>
              <button
                type="button"
                className="btn ghost sm"
                title="进入完整七步法工作台"
                onClick={() => onOpenTree(resume.treeId, null, { mode: 'panorama' })}
              >
                <MapIcon size={14} /> 全景
              </button>
            </div>
          </div>
        )}

        {/* Dual-Origin Calm Launcher: Topic vs Source/Book Deep-Reading */}
        <div className="quickstart-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div className="seg-toggle" role="tablist" aria-label="选择学习起点">
              <button
                type="button"
                role="tab"
                aria-selected={launcherMode === 'topic'}
                className={launcherMode === 'topic' ? 'active' : ''}
                disabled={Boolean(quickBusy)}
                onClick={() => {
                  setLauncherMode('topic');
                  setQuickErr('');
                }}
              >
                🌱 学一个主题
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={launcherMode === 'source'}
                className={launcherMode === 'source' ? 'active' : ''}
                disabled={Boolean(quickBusy)}
                onClick={() => {
                  setLauncherMode('source');
                  setQuickErr('');
                }}
              >
                📚 精读文章 / 文档 / 电子书
              </button>
            </div>
            <span className="muted" style={{ fontSize: 12.2 }}>
              {launcherMode === 'topic'
                ? '一句话按第一性原理搭好骨架并精讲第 1 节，零配置直达阅读'
                : '支持多文件合并对照（HTML / PDF / Word / MD / TXT / EPUB / 网页 / 无加密 MOBI·AZW3）'}
            </span>
          </div>

          {quickBusy ? (
            <div className="card green-tint" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--green-d)', fontWeight: 700, fontSize: 14 }}>
                <Sparkles size={16} />
                <span>{quickBusy.message}</span>
              </div>
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: quickBusy.step === 1 ? '34%' : quickBusy.step === 2 ? '74%' : '100%' }}
                />
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {launcherMode === 'topic'
                  ? '① 规划第一性原理骨架 → ② 精讲第 1 节通俗微课 → ③ 直接进入沉浸阅读室'
                  : '① 解析多格式章节切片 → ② 分层提炼核心观点与跨文档对照 → ③ 打开一页式核心观点总览'}
              </div>
            </div>
          ) : launcherMode === 'topic' ? (
            <form onSubmit={handleQuickstart} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="quickstart-form">
                <input
                  className="input quickstart-input"
                  value={quickPrompt}
                  onChange={(e) => setQuickPrompt(e.target.value)}
                  placeholder="例如：两周内掌握 AI 智能体安全，做出基础红队测试清单 / 快速学懂财务报表分析"
                />
                <button
                  type="submit"
                  className="btn primary"
                  style={{ padding: '10px 18px', flex: 'none' }}
                  disabled={!quickPrompt.trim()}
                >
                  <Sparkles size={15} /> 直接开始学习 <ArrowRight size={15} />
                </button>
              </div>

              {/* V5.0 Zero-Friction 3-Tier Cognitive Level Bar + Optional 30s Calibration */}
              <div className="cog-launcher-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="muted" style={{ fontSize: 12.2, fontWeight: 600 }}>
                    对这个领域目前：
                  </span>
                  <div className="seg-toggle" role="group" aria-label="对当前主题的认知程度">
                    <button
                      type="button"
                      className={quickCog === 'novice' ? 'active' : ''}
                      onClick={() => setQuickCog('novice')}
                    >
                      🌱 完全不了解
                    </button>
                    <button
                      type="button"
                      className={quickCog === 'intermediate' ? 'active' : ''}
                      onClick={() => setQuickCog('intermediate')}
                    >
                      🌿 略知一二
                    </button>
                    <button
                      type="button"
                      className={quickCog === 'expert' ? 'active' : ''}
                      onClick={() => setQuickCog('expert')}
                    >
                      🌲 专家/深研
                    </button>
                  </div>
                  {quickCalibration && (
                    <span className="badge green" style={{ fontSize: 11.5 }}>
                      ✓ 已完成 30 秒定标
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="muted" style={{ fontSize: 12.2, fontWeight: 600 }}>
                      拆解节奏：
                    </span>
                    <div className="seg-toggle" role="group" aria-label="拆解节奏与体量">
                      <button
                        type="button"
                        className={quickPace === 'compact' ? 'active' : ''}
                        title="只提炼最核心的 1–3 根树干，最快闭环"
                        onClick={() => setQuickPace('compact')}
                      >
                        ⚡ 精炼速通
                      </button>
                      <button
                        type="button"
                        className={quickPace === 'auto' ? 'active' : ''}
                        title="默认：按主题跨度与认知起点自动决定树干与课时数，绝不凑数"
                        onClick={() => setQuickPace('auto')}
                      >
                        ✨ 智能适中
                      </button>
                      <button
                        type="button"
                        className={quickPace === 'deep' ? 'active' : ''}
                        title="系统全面拆解，适合长期体系化深研"
                        onClick={() => setQuickPace('deep')}
                      >
                        🔬 全面深拆
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="link-btn"
                    style={{ fontSize: 12.2, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    disabled={!quickPrompt.trim()}
                    title="完全可选：3 道梯度探针题，帮你跳过已懂部分、直击盲区"
                    onClick={() => setShowCalModal(true)}
                  >
                    <Compass size={13} /> 30 秒定标（可选）
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', width: '100%' }}>
                  <span className="muted" style={{ fontSize: 12.2, fontWeight: 600 }}>
                    内容预备：
                  </span>
                  <div className="seg-toggle" role="group" aria-label="课程内容预备方式">
                    <button
                      type="button"
                      className={quickGenMode === 'on_demand' ? 'active' : ''}
                      title="默认：读到哪节再生成哪节，最省 Token，随时可中途换挡"
                      onClick={() => setQuickGenMode('on_demand')}
                    >
                      ⚡ 按需逐步
                    </button>
                    <button
                      type="button"
                      className={quickGenMode === 'outline_all' ? 'active' : ''}
                      title="先一次性排齐全部树干与分枝的课程目录，正文依然按需生成"
                      onClick={() => setQuickGenMode('outline_all')}
                    >
                      📑 先出完整目录
                    </button>
                    <button
                      type="button"
                      className={quickGenMode === 'full_all' ? 'active' : ''}
                      title="第 1 节就绪后，后台自动以 2 路并发生成剩余全套微课，支持随时暂停与断点续跑"
                      onClick={() => setQuickGenMode('full_all')}
                    >
                      📚 一次生成全套
                    </button>
                  </div>
                  {quickGenMode !== 'on_demand' && (
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {quickGenMode === 'outline_all'
                        ? '进课后后台排齐全部目录（约十几秒，不消耗正文额度）'
                        : '进课后后台 2 路并发预备剩余微课，可边读边暂停/续跑'}
                    </span>
                  )}
                </div>
              </div>

              {(quickCog !== 'novice' || quickPriorNote.trim()) && (
                <input
                  className="input"
                  style={{ fontSize: 13, padding: '7px 11px' }}
                  value={quickPriorNote}
                  onChange={(e) => setQuickPriorNote(e.target.value)}
                  placeholder={
                    quickCog === 'expert'
                      ? '选填先验锚点：如“有 5 年分布式经验，跳过基础定义，聚焦极端边界与论文权衡”'
                      : '选填先验锚点：如“用过 RAG 但分不清重排和混合检索，跳过基础概念”'
                  }
                />
              )}
            </form>
          ) : (
            <form onSubmit={handleSourceCreate} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Multi-file Drag & Drop Zone */}
              <div
                className={`source-drop-zone ${srcDragOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setSrcDragOver(true);
                }}
                onDragLeave={() => setSrcDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setSrcDragOver(false);
                  const dropped = Array.from(e.dataTransfer.files);
                  if (dropped.length > 0) setSrcFiles((prev) => [...prev, ...dropped].slice(0, 8));
                }}
                onClick={() => srcFileRef.current?.click()}
              >
                <input
                  ref={srcFileRef}
                  type="file"
                  multiple
                  accept={ACCEPTED_SOURCE_FILES}
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    if (picked.length > 0) setSrcFiles((prev) => [...prev, ...picked].slice(0, 8));
                    e.target.value = '';
                  }}
                />
                <Upload size={18} color="var(--green)" />
                <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--green-d)' }}>
                  点击或拖拽上传 1 份或多份文档 / 电子书（支持多文档合并对照精读）
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  HTML(.html/.htm) · PDF · Word(.docx) · Markdown(.md) · TXT · EPUB · 无 DRM 加密 MOBI/AZW3
                </div>
              </div>

              {/* Multi-URL Input Row */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ fontSize: 13.5, flex: '1 1 220px', minWidth: 0 }}
                  value={srcUrlInput}
                  onChange={(e) => setSrcUrlInput(e.target.value)}
                  placeholder="粘贴文章网址（https://...），支持添加多个链接合并精读"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && srcUrlInput.trim()) {
                      e.preventDefault();
                      handleAddSourceUrl();
                    }
                  }}
                />
                <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={!srcUrlInput.trim()}
                    onClick={handleAddSourceUrl}
                  >
                    <Globe size={13} /> 添加链接
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => setShowRawText((v) => !v)}
                  >
                    <FileText size={13} /> {showRawText ? '收起正文' : '粘贴正文'}
                  </button>
                </div>
              </div>

              {showRawText && (
                <textarea
                  className="textarea"
                  rows={4}
                  value={srcRawText}
                  onChange={(e) => setSrcRawText(e.target.value)}
                  placeholder="直接粘贴文章正文、长篇笔记或章节摘录..."
                />
              )}

              {/* Attached Materials Chips */}
              {(srcFiles.length > 0 || srcUrls.length > 0) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {srcFiles.map((f, idx) => (
                    <span key={`${f.name}-${idx}`} className="badge green" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px' }}>
                      <FileText size={11} />
                      <span style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {f.name}
                      </span>
                      <button
                        type="button"
                        style={{ border: 'none', background: 'none', color: 'inherit', padding: 0, cursor: 'pointer', display: 'inline-flex' }}
                        onClick={() => setSrcFiles((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  {srcUrls.map((u, idx) => (
                    <span key={`${u}-${idx}`} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px' }}>
                      <Globe size={11} />
                      <span style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {u}
                      </span>
                      <button
                        type="button"
                        style={{ border: 'none', background: 'none', color: 'inherit', padding: 0, cursor: 'pointer', display: 'inline-flex' }}
                        onClick={() => setSrcUrls((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* Cognitive Depth & Adaptive Sizing Pace Selector for Source Deep-Reading */}
              <div className="cog-launcher-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="muted" style={{ fontSize: 12.2, fontWeight: 600 }}>
                    精读视角：
                  </span>
                  <div className="seg-toggle" role="group" aria-label="精读认知视角">
                    <button
                      type="button"
                      className={quickCog === 'novice' ? 'active' : ''}
                      onClick={() => setQuickCog('novice')}
                    >
                      🌱 零基础导读
                    </button>
                    <button
                      type="button"
                      className={quickCog === 'intermediate' ? 'active' : ''}
                      onClick={() => setQuickCog('intermediate')}
                    >
                      🌿 略知一二提炼
                    </button>
                    <button
                      type="button"
                      className={quickCog === 'expert' ? 'active' : ''}
                      onClick={() => setQuickCog('expert')}
                    >
                      🌲 专家去水直出
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="muted" style={{ fontSize: 12.2, fontWeight: 600 }}>
                    拆解节奏：
                  </span>
                  <div className="seg-toggle" role="group" aria-label="精读拆解节奏">
                    <button
                      type="button"
                      className={quickPace === 'compact' ? 'active' : ''}
                      title="只提炼最核心命题，最短路径读透"
                      onClick={() => setQuickPace('compact')}
                    >
                      ⚡ 精炼速通
                    </button>
                    <button
                      type="button"
                      className={quickPace === 'auto' ? 'active' : ''}
                      title="默认：按文章字数与章节密度自动收敛树干与微课数，短文绝不注水"
                      onClick={() => setQuickPace('auto')}
                    >
                      ✨ 智能适中
                    </button>
                    <button
                      type="button"
                      className={quickPace === 'deep' ? 'active' : ''}
                      title="深度展开拆解，适合厚书或技术规范大部头"
                      onClick={() => setQuickPace('deep')}
                    >
                      🔬 全面深拆
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', width: '100%' }}>
                  <span className="muted" style={{ fontSize: 12.2, fontWeight: 600 }}>
                    内容预备：
                  </span>
                  <div className="seg-toggle" role="group" aria-label="精读课程预备方式">
                    <button
                      type="button"
                      className={quickGenMode === 'on_demand' ? 'active' : ''}
                      title="默认：建树即看观点总览，读到哪节再生成哪节，最省额度"
                      onClick={() => setQuickGenMode('on_demand')}
                    >
                      ⚡ 按需逐步
                    </button>
                    <button
                      type="button"
                      className={quickGenMode === 'outline_all' ? 'active' : ''}
                      title="观点总览就绪后，后台自动排齐全部树干与分枝的完整目录，方便先看全局课表再跳读"
                      onClick={() => setQuickGenMode('outline_all')}
                    >
                      📑 先出完整目录
                    </button>
                    <button
                      type="button"
                      className={quickGenMode === 'full_all' ? 'active' : ''}
                      title="观点总览就绪后，后台自动以 2 路并发一次生成全部微课正文，适合零等待连读或导出完整离线书"
                      onClick={() => setQuickGenMode('full_all')}
                    >
                      📚 一次生成全套
                    </button>
                  </div>
                  {quickGenMode !== 'on_demand' && (
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {quickGenMode === 'outline_all'
                        ? '总览生成后后台补齐全部目录（轻量快捷，正文仍按需）'
                        : '总览就绪后后台 2 路并发生成全部微课（可随时暂停、断点续跑，不阻塞阅读）'}
                    </span>
                  )}
                </div>
              </div>

              {/* Optional Reading Focus + Submit */}
              <div className="quickstart-form">
                <input
                  className="input"
                  style={{ fontSize: 13.5 }}
                  value={srcGoal}
                  onChange={(e) => setSrcGoal(e.target.value)}
                  placeholder="选填：我最想从这些资料/这本书里搞懂什么问题？（留空则全面提炼核心框架）"
                />
                <button
                  type="submit"
                  className="btn primary"
                  style={{ padding: '10px 18px', flex: 'none' }}
                  disabled={
                    srcFiles.length === 0 &&
                    srcUrls.length === 0 &&
                    !srcUrlInput.trim() &&
                    srcRawText.trim().length < 20
                  }
                >
                  <Sparkles size={15} /> 提炼核心观点并精读 <ArrowRight size={15} />
                </button>
              </div>
            </form>
          )}

          {quickErr && (
            <div style={{ fontSize: 12.5, color: 'var(--brick)' }}>{quickErr}</div>
          )}

          {/* Subtle progressive-disclosure secondary actions */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12.5 }}>
            <span className="muted">需要精细控制？</span>
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowCreate(true)}
            >
              自定义目标 / 预览蓝图 / 逐步七步共创
            </button>
            <input
              ref={seedFileRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                handleImportSeedFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="link-btn"
              disabled={importingSeed}
              onClick={() => seedFileRef.current?.click()}
            >
              <Upload size={12} style={{ verticalAlign: '-1px', marginRight: 3 }} />
              {importingSeed ? '导入中...' : '导入树种 (.seed)'}
            </button>
          </div>
        </div>

        {/* Calm 28-Day Guilt-Free Growth Footprint */}
        {studyPulse && (
          <div className="footprint-strip">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--green-d)' }}>
                本周已浇灌 {studyPulse.activeDaysThisWeek} / {studyPulse.weeklyGoal} 天
                <span className="muted" style={{ fontWeight: 400, marginLeft: 8, fontSize: 12 }}>
                  近 7 天：学透 {studyPulse.weekStats.lessonsCompleted} 节微课 · 挂 {studyPulse.weekStats.leavesHarvested} 片叶 · 修剪 {studyPulse.weekStats.pruningsResolved} 处误区
                </span>
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>
                最近 28 天轻足迹（无断签清零，哪怕碎片 3 分钟读 1 节微课都算数）
              </div>
            </div>
            <div className="footprint-grid" aria-label="最近28天学习足迹">
              {studyPulse.days28.map((d) => {
                const lvl = d.count === 0 ? 0 : d.count <= 2 ? 1 : d.count <= 5 ? 2 : 3;
                return (
                  <span
                    key={d.date}
                    className={`footprint-cell lvl-${lvl}`}
                    title={`${d.date}：${d.count > 0 ? `${d.count} 次学习互动` : '休息日'}`}
                  />
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Clean Secondary Navigation Tabs */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <div className="ws-mode-tabs" role="tablist">
          <button
            type="button"
            className={`ws-mode-btn ${homeTab === 'trees' ? 'active' : ''}`}
            onClick={() => setHomeTab('trees')}
          >
            <Trees size={14} /> 我的知识树（{trees.length}）
          </button>
          <button
            type="button"
            className={`ws-mode-btn ${homeTab === 'soil' ? 'active' : ''}`}
            onClick={() => setHomeTab('soil')}
          >
            <Sprout size={14} /> 土壤种子（{activeSoilCount}）
          </button>
          <button
            type="button"
            className={`ws-mode-btn ${homeTab === 'forest_map' ? 'active' : ''}`}
            onClick={() => setHomeTab('forest_map')}
          >
            <Network size={14} /> 跨树图谱
          </button>
          <button
            type="button"
            className={`ws-mode-btn ${homeTab === 'timeline' ? 'active' : ''}`}
            onClick={() => setHomeTab('timeline')}
          >
            <Scissors size={14} /> 修剪进化史
          </button>
        </div>

        {/* Progressive disclosure: only show filter/sort when > 4 trees! */}
        {homeTab === 'trees' && trees.length > 4 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {(
              [
                ['all', '全部'],
                ['pruning', '待修剪'],
                ['watering', '待浇水'],
                ['growing', '生长中'],
              ] as Array<['all' | 'pruning' | 'watering' | 'growing', string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn sm ${forestFilter === k ? 'primary' : ''}`}
                onClick={() => setForestFilter(k)}
              >
                {label}
              </button>
            ))}
            <select
              className="select"
              style={{ width: 'auto', padding: '5px 10px', fontSize: 12.5 }}
              value={forestSort}
              onChange={(e) => setForestSort(e.target.value as 'recent' | 'attention' | 'solid')}
            >
              <option value="recent">最近活跃</option>
              <option value="attention">最需关注</option>
              <option value="solid">稳固度</option>
            </select>
          </div>
        )}
      </div>

      {homeTab === 'forest_map' ? (
        <ForestMapView mode="map" onOpenTree={(id) => onOpenTree(id, null, { mode: 'panorama' })} />
      ) : homeTab === 'timeline' ? (
        <ForestMapView mode="timeline" onOpenTree={(id) => onOpenTree(id, null, { mode: 'panorama' })} />
      ) : homeTab === 'soil' ? (
        <section className="card soft" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <h2 style={{ fontSize: 19, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sprout size={18} color="var(--green)" /> 跨界土壤种子库
            </h2>
            <p className="muted" style={{ fontSize: 13 }}>
              随手记下让你眼前一亮的陌生领域，哪天动心了，一键发芽长成新树。
            </p>
          </div>

          <form
            onSubmit={handleAddGlobalSoil}
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}
          >
            <input
              className="input"
              value={newSparkTopic}
              onChange={(e) => setNewSparkTopic(e.target.value)}
              placeholder="好奇主题（如：疫苗原理 / 博弈论）"
            />
            <input
              className="input"
              value={newSparkFact}
              onChange={(e) => setNewSparkFact(e.target.value)}
              placeholder="一件让你惊讶的事或跨界联想..."
            />
            <button type="submit" className="btn sm primary" disabled={!newSparkTopic.trim()}>
              <Plus size={14} /> 埋下种子
            </button>
          </form>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 12 }}>
            {globalSoil
              .filter((s) => s.status !== 'skipped')
              .map((s) => (
                <div key={s.id} className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                    <strong style={{ fontFamily: 'var(--serif)', fontSize: 15.5 }}>{s.topic}</strong>
                    <button
                      type="button"
                      className="btn ghost icon-only"
                      title="删除这条土壤种子"
                      onClick={async () => {
                        if (!confirm(`确定删除土壤种子「${s.topic}」吗？`)) return;
                        await api.deleteSoil(s.id);
                        await onRefresh();
                        notify(`已删除土壤种子「${s.topic}」`);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  {s.surprisingFact && <p style={{ fontSize: 13 }}>{s.surprisingFact}</p>}
                  {s.connectionNote && (
                    <p className="muted" style={{ fontSize: 12.5 }}>
                      {s.connectionNote}
                    </p>
                  )}
                  <div style={{ marginTop: 'auto', paddingTop: 6 }}>
                    {s.sproutedTreeId ? (
                      <button type="button" className="btn sm" onClick={() => onOpenTree(s.sproutedTreeId!)}>
                        已发芽 → 打开树
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={async () => {
                          const created = await api.sproutSoil(s.id);
                          await onRefresh();
                          onOpenTree(created.tree.id, null, { autoOpenBlueprint: true, mode: 'panorama' });
                        }}
                      >
                        <Sprout size={13} /> 发芽成新树
                      </button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        </section>
      ) : visibleTrees.length === 0 ? (
        <div className="card soft muted" style={{ textAlign: 'center', padding: 32 }}>
          还没有知识树——在上方输入一句话，立刻开始你的第一堂零基础微课！
        </div>
      ) : (
        <div className="forest-grid">
          {visibleTrees.map((item) => {
            const stageMeta = STAGES.find((s) => s.key === item.tree.currentStage);
            const hasSkeleton = item.counts.trunks > 0 || item.counts.branches > 0;
            const isSourceTree = item.tree.treeKind === 'source';
            return (
              <article
                key={item.tree.id}
                className="tree-card"
                onClick={() =>
                  onOpenTree(item.tree.id, null, {
                    mode: isSourceTree ? 'digest' : hasSkeleton ? 'immersive' : 'panorama',
                  })
                }
              >
                {/* Full-width Card Header: Title + Compact Action Icons */}
                <div className="tree-card-header">
                  {renamingTreeId === item.tree.id ? (
                    <form
                      style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}
                      onClick={(e) => e.stopPropagation()}
                      onSubmit={(e) => {
                        e.preventDefault();
                        commitCardRename(item.tree.id);
                      }}
                    >
                      <input
                        className="input"
                        style={{ fontSize: 14.5, padding: '4px 8px', fontWeight: 700 }}
                        value={renameDraft}
                        autoFocus
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setRenamingTreeId(null);
                          }
                        }}
                      />
                      <button
                        type="submit"
                        className="btn primary icon-only"
                        title="保存新标题"
                        disabled={savingRename || !renameDraft.trim()}
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        title="取消"
                        onClick={() => setRenamingTreeId(null)}
                      >
                        <X size={13} />
                      </button>
                    </form>
                  ) : (
                    <>
                      <h3 className="tree-card-title" title={item.tree.title}>
                        {item.tree.title}
                      </h3>
                      <div className="tree-card-actions">
                        <button
                          type="button"
                          className="btn ghost icon-only"
                          title="重命名知识树"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenamingTreeId(item.tree.id);
                            setRenameDraft(item.tree.title);
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn ghost icon-only"
                          title="进入七步法全景工作台"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenTree(item.tree.id, null, { mode: 'panorama' });
                          }}
                        >
                          <MapIcon size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn ghost icon-only"
                          title="删除这棵树"
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (!confirm(`确定删除知识树《${item.tree.title}》吗？`)) return;
                            await api.deleteTree(item.tree.id);
                            await onRefresh();
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {/* Middle Body: Compact Tree Thumbnail + Metadata Badges + Summary */}
                <div className="tree-card-top">
                  <div className="tree-card-thumb">
                    <LivingTreeSvg
                      counts={item.counts}
                      hasRoot={Boolean(item.tree.rootGoal)}
                      interactive={false}
                      compact
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {isSourceTree ? (
                        <span className="badge gold">
                          📚 精读树 · {item.counts.sourceCount || 1} 份资料
                        </span>
                      ) : (
                        <span className="badge green">
                          {hasSkeleton ? '🌱 主题树 · 沉浸学习' : `${stageMeta?.no} ${stageMeta?.name}`}
                        </span>
                      )}
                      {item.tree.cognitiveLevel === 'expert' && (
                        <span className="badge gold">🌲 专家深研</span>
                      )}
                      {item.tree.cognitiveLevel === 'intermediate' && (
                        <span className="badge">🌿 略知一二</span>
                      )}
                      {item.tree.studyPace === 'compact' && (
                        <span className="badge">⚡ 精炼速通</span>
                      )}
                      {item.tree.studyPace === 'deep' && (
                        <span className="badge">🔬 全面深拆</span>
                      )}
                      {item.tree.rootDeadline && (
                        <span className="badge">截止 {item.tree.rootDeadline}</span>
                      )}
                    </div>
                    <p
                      className="muted"
                      style={{
                        fontSize: 13.2,
                        lineHeight: 1.6,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {isSourceTree &&
                      item.tree.sourceDigest?.oneSentenceThesis &&
                      (!item.tree.rootGoal.trim() ||
                        item.tree.rootGoal.startsWith('精读并吃透《'))
                        ? item.tree.sourceDigest.oneSentenceThesis
                        : item.tree.rootGoal || '点击进入设定你的真实学习动机与小项目'}
                    </p>
                  </div>
                </div>

                <div className="tree-card-stats">
                  <span className="badge">
                    树干 {item.counts.trunksVerified}/{item.counts.trunks}
                  </span>
                  <span className="badge">分枝 {item.counts.branches}</span>
                  <span className="badge">叶 {item.counts.leaves}</span>
                  {item.counts.dueReviews > 0 && (
                    <span className="badge gold">
                      <Droplets size={11} /> 待浇水 {item.counts.dueReviews}
                    </span>
                  )}
                  {item.counts.openPrunings > 0 && (
                    <span className="badge brick">
                      <Scissors size={11} /> 待修剪 {item.counts.openPrunings}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Custom Create Tree Modal (Progressive Disclosure for manual / blueprint control) */}
      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <form
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              createAndOpen(false);
            }}
          >
            <div className="modal-head">
              <div>
                <h3>自定义新建知识树</h3>
                <div className="muted" style={{ fontSize: 13 }}>
                  可自行填好目标与截止日，再选择逐步共创或先预览勾选蓝图。
                </div>
              </div>
              <button type="button" className="btn ghost icon-only" onClick={() => setShowCreate(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="field">
              <label>想学习的主题 *</label>
              <input
                className="input"
                autoFocus
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="例如：Python 自动化 / 吉他弹唱 / 财务报表分析 / 火箭工程"
              />
            </div>

            <div className="field">
              <label>你对这个领域的现有认知程度</label>
              <div className="seg-toggle" style={{ alignSelf: 'flex-start' }}>
                <button
                  type="button"
                  className={customCog === 'novice' ? 'active' : ''}
                  onClick={() => setCustomCog('novice')}
                >
                  🌱 完全不了解
                </button>
                <button
                  type="button"
                  className={customCog === 'intermediate' ? 'active' : ''}
                  onClick={() => setCustomCog('intermediate')}
                >
                  🌿 略知一二
                </button>
                <button
                  type="button"
                  className={customCog === 'expert' ? 'active' : ''}
                  onClick={() => setCustomCog('expert')}
                >
                  🌲 专家/深研
                </button>
              </div>
              {customCog !== 'novice' && (
                <input
                  className="input"
                  style={{ marginTop: 4 }}
                  value={customPriorNote}
                  onChange={(e) => setCustomPriorNote(e.target.value)}
                  placeholder="可选：简述你已掌握哪些部分、想跳过什么或聚焦什么盲区"
                />
              )}
            </div>

            <div className="field">
              <label>拆解节奏（决定骨架体量与课时密度）</label>
              <div className="seg-toggle" style={{ alignSelf: 'flex-start' }}>
                <button
                  type="button"
                  className={customPace === 'compact' ? 'active' : ''}
                  onClick={() => setCustomPace('compact')}
                >
                  ⚡ 精炼速通
                </button>
                <button
                  type="button"
                  className={customPace === 'auto' ? 'active' : ''}
                  onClick={() => setCustomPace('auto')}
                >
                  ✨ 智能适中（推荐）
                </button>
                <button
                  type="button"
                  className={customPace === 'deep' ? 'active' : ''}
                  onClick={() => setCustomPace('deep')}
                >
                  🔬 全面深拆
                </button>
              </div>
            </div>

            <div className="field">
              <label>我为什么要学它（选填：一句话，带日期）</label>
              <input
                className="input"
                value={rootGoal}
                onChange={(e) => setRootGoal(e.target.value)}
                placeholder="我学这个，是为了能在两周内……"
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
              <div className="field">
                <label>目标截止日</label>
                <input
                  className="input"
                  type="date"
                  value={rootDeadline}
                  onChange={(e) => setRootDeadline(e.target.value)}
                />
              </div>
              <div className="field">
                <label>第一天就能开干的小项目（选填）</label>
                <input
                  className="input"
                  value={rootProject}
                  onChange={(e) => setRootProject(e.target.value)}
                  placeholder="例如：给自己的月度开销做一个自动分类脚本"
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn ghost" onClick={() => setShowCreate(false)}>
                取消
              </button>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  className="btn"
                  disabled={Boolean(creatingMode) || !topic.trim()}
                >
                  <Sprout size={15} /> {creatingMode === 'step' ? '正在种树...' : '种下并逐步引导'}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={Boolean(creatingMode) || !topic.trim()}
                  onClick={() => createAndOpen(true)}
                >
                  <Sparkles size={15} />
                  {creatingMode === 'blueprint' ? '准备推演蓝图...' : '预览蓝图并开学'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
      {showCalModal && quickPrompt.trim() && (
        <CalibrationModal
          topic={quickPrompt.trim().slice(0, 32)}
          promptHint={quickPrompt.trim()}
          priorKnowledgeNote={quickPriorNote}
          onApply={(res) => {
            setQuickCog(res.recommendedLevel);
            setQuickCalibration(res);
            if (res.priorNoteDraft && !quickPriorNote.trim()) {
              setQuickPriorNote(res.priorNoteDraft);
            }
            setShowCalModal(false);
            notify(`✓ 已定标：${res.summary.slice(0, 40)}…`);
          }}
          onClose={() => setShowCalModal(false)}
        />
      )}
    </main>
  );
};
