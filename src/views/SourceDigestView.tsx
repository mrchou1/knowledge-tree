import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Download,
  FileText,
  GitCompare,
  Globe,
  Leaf,
  Map as MapIcon,
  MessageCircle,
  NotebookPen,
  PanelLeftOpen,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  cognitiveToLessonLevel,
  type AISettingsPublic,
  type CognitiveLevel,
  type StudyPace,
  type TreeCourseOutline,
  type TreeDetail,
  type TreeSourceMeta,
} from '../../shared/types';
import { api, streamReanalyzeTreeSources } from '../api/client';
import {
  CourseOutlineSidebar,
  useCourseOutlineLayout,
  type DigestAnchorItem,
} from '../components/CourseOutlineSidebar';
import { ExportModal } from '../components/ExportModal';
import { MarkdownView } from '../components/MarkdownView';
import { SourceReaderDrawer } from '../components/SourceReaderDrawer';
import { CoachPanel } from '../components/CoachPanel';
import { NotebookPanel } from '../components/NotebookPanel';
import { SelectionPopover } from '../components/SelectionPopover';
import { GenerationJobBanner } from '../components/GenerationJobBanner';
import { useToast } from '../components/Toast';
import type { TreeNotebookController } from '../hooks/useTreeNotebook';
import type { TreeGenerationJobController } from '../hooks/useTreeGenerationJob';
import { useTextHighlights } from '../utils/textHighlight';

interface SourceDigestViewProps {
  detail: TreeDetail;
  settings: AISettingsPublic | null;
  notebook: TreeNotebookController;
  generationJob: TreeGenerationJobController;
  nodeLessonProgress?: Record<string, { completed: number; total: number }>;
  onDetailChange: (d: TreeDetail) => void;
  onBackHome: () => void;
  onEnterImmersive: (nodeId?: string | null, lessonId?: string | null) => void;
  onSwitchToPanorama: (focusNodeId?: string | null) => void;
  onOpenSettings: () => void;
}

const ACCEPTED_FILES = '.html,.htm,.pdf,.docx,.md,.markdown,.txt,.epub,.mobi,.azw3';

/**
 * Compacts verbose source provenance labels (e.g. stripping redundant repeated 50-char document title
 * in single-document Source Trees, or trimming long book titles in multi-doc trees) while keeping
 * chapter & section numbers crystal clear.
 */
function formatCompactSourceRef(raw: string, sources: TreeSourceMeta[]): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const parts = trimmed
    .split(/\s*\/\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  const singleTitle = sources.length === 1 ? sources[0].title.trim() : '';

  const cleaned = parts.map((seg) => {
    let s = seg;
    if (singleTitle) {
      const wrapped = `《${singleTitle}》`;
      if (s.startsWith(wrapped)) {
        const rest = s.slice(wrapped.length).trim();
        if (rest) return rest;
      }
      // Also strip any long 《...》 prefix when single-source doc title is slightly truncated/normalized
      const m = s.match(/^《([^》]{18,})》\s*(.+)$/);
      if (m && m[2].trim()) {
        return m[2].trim();
      }
    }
    // For multi-document trees, shorten overly long 《book title》 prefixes to keep pills scannable
    s = s.replace(/《([^》]{22,})》/g, (_m, inner: string) => `《${inner.slice(0, 18)}…》`);
    return s;
  });

  // Deduplicate identical cleaned segments
  const unique = Array.from(new Set(cleaned));
  const joined = unique.join(' · ');
  return joined.length > 140 ? `${joined.slice(0, 138)}…` : joined;
}

export const SourceDigestView: React.FC<SourceDigestViewProps> = ({
  detail,
  settings,
  notebook,
  generationJob,
  nodeLessonProgress = {},
  onDetailChange,
  onBackHome,
  onEnterImmersive,
  onSwitchToPanorama,
  onOpenSettings,
}) => {
  const { notify } = useToast();
  const digest = detail.tree.sourceDigest;
  const sources: TreeSourceMeta[] = detail.sources ?? [];
  const trunks = detail.nodes
    .filter((n) => n.nodeType === 'trunk')
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const [showReader, setShowReader] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showCoachDrawer, setShowCoachDrawer] = useState(false);
  const [pendingCoachPrompt, setPendingCoachPrompt] = useState<string | null>(null);
  const [readerChunkIds, setReaderChunkIds] = useState<string[]>([]);
  const [courseOutline, setCourseOutline] = useState<TreeCourseOutline | null>(null);
  const outlineLayout = useCourseOutlineLayout();
  const [cogLevel, setCogLevel] = useState<CognitiveLevel>(detail.tree.cognitiveLevel);
  const [studyPace, setStudyPace] = useState<StudyPace>(detail.tree.studyPace ?? 'auto');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(detail.tree.title);
  const [showAddSource, setShowAddSource] = useState(false);
  const digestProseRef = useRef<HTMLDivElement | null>(null);
  const autoCollapsedOutlineRef = useRef(false);

  const digestHighlights = useMemo(
    () =>
      notebook.highlights.filter(
        (h) => h.targetType === 'digest' && h.targetId === detail.tree.id,
      ),
    [detail.tree.id, notebook.highlights],
  );
  const digestContentKey = `${detail.tree.id}:${digest?.generatedAt ?? 'none'}`;
  useTextHighlights(digestProseRef, digestHighlights, digestContentKey);

  // Mutual exclusivity between right Notebook and right AI Coach Drawer + mid-width outline auto-collapse
  useEffect(() => {
    if (notebook.isOpen) {
      setShowCoachDrawer(false);
      if (
        notebook.desktopMode === 'docked' &&
        outlineLayout.isWide &&
        outlineLayout.open &&
        typeof window !== 'undefined' &&
        window.innerWidth < 1440
      ) {
        autoCollapsedOutlineRef.current = true;
        outlineLayout.setTempPinnedOpen(false);
      }
    } else if (autoCollapsedOutlineRef.current) {
      autoCollapsedOutlineRef.current = false;
      if (outlineLayout.isWide) {
        outlineLayout.setTempPinnedOpen(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notebook.isOpen, notebook.desktopMode]);

  useEffect(() => {
    if (showCoachDrawer && notebook.isOpen) {
      notebook.setIsOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCoachDrawer]);

  const openCoachWith = (prompt: string) => {
    if (notebook.isOpen) notebook.setIsOpen(false);
    setPendingCoachPrompt(prompt);
    setShowCoachDrawer(true);
  };

  useEffect(() => {
    let cancelled = false;
    api
      .getTreeCourseOutline(detail.tree.id)
      .then((res) => {
        if (!cancelled) setCourseOutline(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detail.tree.id, detail.tree.updatedAt, detail.nodes.length, generationJob.revision]);

  const digestAnchors = useMemo<DigestAnchorItem[]>(() => {
    if (!digest) return [];
    const list: DigestAnchorItem[] = [{ id: 'digest-hero', label: '核心主张' }];
    if (digest.executiveSummary) list.push({ id: 'digest-summary', label: 'AI 全文总结' });
    if (digest.crossSourceInsights.length > 0) {
      list.push({
        id: 'digest-cross',
        label: '多资料交叉对比',
        badge: `${digest.crossSourceInsights.length}`,
      });
    }
    if (digest.coreTheses.length > 0) {
      list.push({
        id: 'digest-theses',
        label: '核心论点提炼',
        badge: `${digest.coreTheses.length}`,
      });
    }
    if (digest.criticalLimitations.length > 0 || digest.keyQuotes.length > 0) {
      list.push({ id: 'digest-critical', label: '批判局限与金句' });
    }
    return list;
  }, [digest]);

  const scrollToAnchor = (anchorId: string) => {
    const el = document.getElementById(anchorId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSaveTitle = async () => {
    const clean = titleDraft.trim();
    if (!clean || clean === detail.tree.title) {
      setEditingTitle(false);
      return;
    }
    try {
      const updated = await api.updateTree(detail.tree.id, { title: clean, topic: clean });
      onDetailChange(updated);
      notify(`✓ 已重命名为《${clean}》`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setEditingTitle(false);
    }
  };
  const [addUrl, setAddUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [reanalyzeProgress, setReanalyzeProgress] = useState('');
  const [harvestedQuotes, setHarvestedQuotes] = useState<Set<number>>(new Set());
  const [prunedLimits, setPrunedLimits] = useState<Set<number>>(new Set());
  const fileRef = useRef<HTMLInputElement | null>(null);

  const openReaderWithChunks = (chunkIds: string[] = []) => {
    setReaderChunkIds(chunkIds);
    setShowReader(true);
  };

  const totalChars = sources.reduce((sum, s) => sum + s.charCount, 0);
  const firstTrunkId = digest?.coreTheses[0]?.linkedNodeId ?? trunks[0]?.id ?? null;

  const handleAddFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setAdding(true);
    try {
      const res = await api.addTreeSources(detail.tree.id, {
        files: Array.from(fileList),
        reanalyze: true,
      });
      onDetailChange(res.detail);
      setShowAddSource(false);
      notify(`📚 已追加 ${res.addedCount} 份资料并更新核心观点对照！`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setAdding(false);
    }
  };

  const handleAddUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addUrl.trim()) return;
    setAdding(true);
    try {
      const res = await api.addTreeSources(detail.tree.id, {
        urls: [addUrl.trim()],
        reanalyze: true,
      });
      onDetailChange(res.detail);
      setAddUrl('');
      setShowAddSource(false);
      notify('🌐 已抓取链接并合并更新核心观点对照！');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setAdding(false);
    }
  };

  const handleReanalyze = async (nextCog = cogLevel, nextPace = studyPace) => {
    setReanalyzing(true);
    setReanalyzeProgress('正在准备全量正文分析…');
    try {
      let failed = '';
      await streamReanalyzeTreeSources({
        treeId: detail.tree.id,
        cognitiveLevel: nextCog,
        studyPace: nextPace,
        level: cognitiveToLessonLevel(nextCog),
        onProgress: (msg) => setReanalyzeProgress(msg),
        onDone: (res) => {
          onDetailChange(res.detail);
          generationJob.refresh().catch(() => {});
          const paceText =
            nextPace === 'compact' ? '精炼速通' : nextPace === 'deep' ? '全面深拆' : '智能适中';
          notify(
            `✨ 已按「${nextCog === 'expert' ? '专家去水直出' : nextCog === 'intermediate' ? '略知一二提炼' : '零基础导读'} · ${paceText}」100% 全量提炼核心观点`,
          );
        },
        onError: (errMsg) => {
          failed = errMsg;
        },
      });
      if (failed) notify(failed, 'brick');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'brick');
    } finally {
      setReanalyzing(false);
      setReanalyzeProgress('');
    }
  };

  const handleDeleteSource = async (s: TreeSourceMeta) => {
    if (sources.length <= 1) {
      notify('精读树至少保留 1 份原始资料', 'gold');
      return;
    }
    if (!confirm(`从本精读树移除资料《${s.title}》？`)) return;
    const res = await api.deleteTreeSource(detail.tree.id, s.id);
    onDetailChange(res.detail);
    notify(`已移除《${s.title}》`);
  };

  const handleHarvestQuote = async (idx: number, quote: string, sourceRef: string) => {
    await api.createNode(detail.tree.id, {
      nodeType: 'leaf',
      title: quote.slice(0, 32),
      summary: quote,
      example: `原文出处：${sourceRef}`,
      parentId: firstTrunkId,
      thisWeekFocus: true,
      mastery: 'partial',
    });
    onDetailChange(await api.getTree(detail.tree.id));
    setHarvestedQuotes((prev) => new Set(prev).add(idx));
    notify('🍃 已将原文金句挂为叶子');
  };

  const handleSendLimitationToPruning = async (idx: number, text: string) => {
    await api.createPruning(detail.tree.id, {
      nodeId: firstTrunkId,
      source: 'ai_redteam',
      weaknessSummary: `批判性阅读检验：${text.slice(0, 90)}`,
      critiqueRaw: text,
      verifyMethod: '对照现实案例或反方资料，验证作者这一前提是否成立',
    });
    onDetailChange(await api.getTree(detail.tree.id));
    setPrunedLimits((prev) => new Set(prev).add(idx));
    notify('✂ 已记入「07 修剪」批判性验证清单', 'brick');
  };

  return (
    <div className="immersive-shell">
      {/* Ultra-clean 3-group Topbar */}
      <header className="immersive-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
          <button type="button" className="btn ghost sm" onClick={onBackHome} style={{ padding: '5px 8px', flex: 'none' }}>
            <ArrowLeft size={15} /> <span>森林</span>
          </button>
          {(!outlineLayout.open || !outlineLayout.isWide) && (
            <button
              type="button"
              className="btn ghost sm"
              style={{ padding: '5px 8px', flex: 'none' }}
              title="展开左侧课程目录"
              onClick={outlineLayout.toggleOpen}
            >
              <PanelLeftOpen size={15} /> <span>目录</span>
            </button>
          )}
        </div>

        {editingTitle ? (
          <form
            style={{ display: 'flex', alignItems: 'center', gap: 5, flex: 1, maxWidth: 420 }}
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveTitle();
            }}
          >
            <input
              className="input"
              style={{ fontSize: 13.5, padding: '4px 10px', fontWeight: 700 }}
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditingTitle(false);
              }}
            />
            <button type="submit" className="btn primary icon-only" title="保存标题">
              <Check size={14} />
            </button>
            <button type="button" className="btn ghost icon-only" title="取消" onClick={() => setEditingTitle(false)}>
              <X size={14} />
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="immersive-crumb"
            title="点击重命名这棵精读树"
            onClick={() => {
              setTitleDraft(detail.tree.title);
              setEditingTitle(true);
            }}
          >
            <BookOpen size={14} color="var(--green)" style={{ flex: 'none' }} />
            <span className="immersive-crumb-text">
              <b>{detail.tree.title}</b>
              <span className="muted desktop-only"> · 精读核心观点总览</span>
            </span>
            <Pencil size={12} style={{ flex: 'none', opacity: 0.55 }} />
          </button>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flex: 'none' }}>
          <button type="button" className="btn ghost sm" onClick={() => openReaderWithChunks([])}>
            <FileText size={14} /> <span>原文</span>
          </button>
          <button
            type="button"
            className="btn ghost sm desktop-only"
            title="导出完整离线课程书 HTML / Markdown"
            onClick={() => setShowExport(true)}
          >
            <Download size={14} /> <span>导出</span>
          </button>
          <button
            type="button"
            className="btn ghost sm desktop-only"
            onClick={() => onSwitchToPanorama(null)}
          >
            <MapIcon size={14} /> <span>全景</span>
          </button>
          <button
            type="button"
            className={`btn sm ${notebook.isOpen ? 'primary' : ''}`}
            title="边读边记 Markdown 笔记本 (Alt+N)"
            onClick={() => {
              if (!notebook.isOpen) setShowCoachDrawer(false);
              notebook.toggleOpen();
            }}
          >
            <NotebookPen size={14} /> <span>笔记</span>
          </button>
          <button
            type="button"
            className={`btn sm desktop-only ${showCoachDrawer ? 'primary' : ''}`}
            title="向 AI 私教追问这份资料的核心观点"
            onClick={() => {
              if (!showCoachDrawer && notebook.isOpen) notebook.setIsOpen(false);
              setShowCoachDrawer((v) => !v);
            }}
          >
            <MessageCircle size={14} /> <span>私教</span>
          </button>
          <button
            type="button"
            className="btn primary sm"
            onClick={() => onEnterImmersive(firstTrunkId)}
          >
            <BookOpen size={14} /> <span><span className="desktop-only">开始</span>精读</span>
          </button>
        </div>
      </header>

      <div className="reader-layout">
        <CourseOutlineSidebar
          detail={detail}
          mode="digest"
          outline={courseOutline}
          nodeLessonProgress={nodeLessonProgress}
          digestAnchors={digestAnchors}
          generationJob={generationJob}
          isWide={outlineLayout.isWide}
          open={outlineLayout.open}
          onClose={() => outlineLayout.setOpen(false)}
          onSelectDigestAnchor={scrollToAnchor}
          onSelectNode={(nodeId) => onEnterImmersive(nodeId, null)}
          onSelectLesson={(nodeId, lessonId) => onEnterImmersive(nodeId, lessonId)}
          onSwitchToPanorama={() => onSwitchToPanorama(null)}
          onOpenExport={() => setShowExport(true)}
        />

        <div className="reader-main-wrap">
          <main className="immersive-main" style={{ maxWidth: 800 }}>
        <GenerationJobBanner
          controller={generationJob}
          onOpenExport={() => setShowExport(true)}
        />

        {/* Source Library Strip */}
        <div className="card soft" style={{ padding: '12px 15px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <FileText size={14} />
              已载入 {sources.length} 份一手资料（约 {Math.max(1, Math.round(totalChars / 100) / 10)} 千字）
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="seg-toggle" role="group" aria-label="精读认知视角">
                <button
                  type="button"
                  className={cogLevel === 'novice' ? 'active' : ''}
                  disabled={reanalyzing}
                  onClick={() => setCogLevel('novice')}
                >
                  🌱 零基础
                </button>
                <button
                  type="button"
                  className={cogLevel === 'intermediate' ? 'active' : ''}
                  disabled={reanalyzing}
                  onClick={() => setCogLevel('intermediate')}
                >
                  🌿 略知一二
                </button>
                <button
                  type="button"
                  className={cogLevel === 'expert' ? 'active' : ''}
                  disabled={reanalyzing}
                  onClick={() => setCogLevel('expert')}
                >
                  🌲 专家直出
                </button>
              </div>
              <div className="seg-toggle" role="group" aria-label="精读拆解节奏">
                <button
                  type="button"
                  className={studyPace === 'compact' ? 'active' : ''}
                  disabled={reanalyzing}
                  onClick={() => setStudyPace('compact')}
                >
                  ⚡ 精炼
                </button>
                <button
                  type="button"
                  className={studyPace === 'auto' ? 'active' : ''}
                  disabled={reanalyzing}
                  onClick={() => setStudyPace('auto')}
                >
                  ✨ 智能
                </button>
                <button
                  type="button"
                  className={studyPace === 'deep' ? 'active' : ''}
                  disabled={reanalyzing}
                  onClick={() => setStudyPace('deep')}
                >
                  🔬 深拆
                </button>
              </div>
              <button
                type="button"
                className="btn sm"
                onClick={() => setShowAddSource((v) => !v)}
              >
                <Plus size={12} /> 追加资料
              </button>
              <button
                type="button"
                className="btn sm primary"
                disabled={reanalyzing}
                onClick={() => handleReanalyze(cogLevel, studyPace)}
              >
                <RefreshCw size={12} /> {reanalyzing ? '提炼中...' : '按当前视角提炼'}
              </button>
              {!generationJob.isRunning && generationJob.hasRemainingWork && (
                <button
                  type="button"
                  className="btn sm"
                  style={{
                    borderColor: '#BDD5BF',
                    background: 'var(--green-xl)',
                    color: 'var(--green-d)',
                  }}
                  disabled={reanalyzing || generationJob.busyAction !== null}
                  title="后台以 2 路并发一键补齐全部剩余课程目录与微课正文，不阻塞当前阅读"
                  onClick={() => generationJob.startJob('full_all')}
                >
                  <Sparkles size={12} /> 一键生成全套微课
                </button>
              )}
            </div>
          </div>

          {reanalyzing && reanalyzeProgress && (
            <div
              style={{
                fontSize: 12.5,
                color: 'var(--green-d)',
                background: 'var(--green-xl)',
                border: '1px solid #C2DBC5',
                borderRadius: 10,
                padding: '7px 11px',
                display: 'flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <RefreshCw size={13} className="spin" />
              <span>{reanalyzeProgress}</span>
            </div>
          )}

          {(digest?.coverageNote || digest?.sizingNote) && (
            <div className="muted" style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
              {digest?.coverageNote && <div>📖 覆盖度：{digest.coverageNote}</div>}
              {digest?.sizingNote && <div>📐 拆解体量：{digest.sizingNote}</div>}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {sources.map((s) => (
              <div
                key={s.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: 'var(--paper)',
                  border: '1px solid var(--line)',
                  borderRadius: 999,
                  padding: '4px 10px',
                  fontSize: 12,
                  maxWidth: '100%',
                  minWidth: 0,
                }}
              >
                <span className="badge green" style={{ fontSize: 10, padding: '0 6px', flex: 'none' }}>
                  {s.format.toUpperCase()}
                </span>
                <span style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }} title={s.title}>
                  {s.title}
                </span>
                <span className="muted" style={{ fontSize: 11, flex: 'none' }}>
                  {s.chapterCount}节 · {Math.max(1, Math.round(s.charCount / 100) / 10)}k字
                </span>
                {sources.length > 1 && (
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    style={{ width: 18, height: 18, flex: 'none' }}
                    title="移除该资料"
                    onClick={() => handleDeleteSource(s)}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>

          {showAddSource && (
            <div className="card" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  accept={ACCEPTED_FILES}
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    handleAddFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={adding}
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={13} /> {adding ? '解析合并中...' : '选择文档 / 电子书（支持多选）'}
                </button>
                <span className="muted" style={{ fontSize: 12 }}>
                  支持 HTML(.html/.htm) / PDF / Word(.docx) / MD / TXT / EPUB / 无加密 MOBI·AZW3
                </span>
              </div>
              <form onSubmit={handleAddUrl} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ fontSize: 13, flex: '1 1 200px', minWidth: 0 }}
                  value={addUrl}
                  onChange={(e) => setAddUrl(e.target.value)}
                  placeholder="或粘贴另一篇文章的 URL（https://...）合并交叉对比"
                />
                <button type="submit" className="btn sm" style={{ flex: 'none' }} disabled={adding || !addUrl.trim()}>
                  <Globe size={13} /> 抓取合并
                </button>
              </form>
            </div>
          )}
        </div>

        {/* One-Sentence Executive Thesis Hero */}
        {digest ? (
          <div
            ref={digestProseRef}
            style={{ display: 'flex', flexDirection: 'column', gap: 18 }}
          >
            <div key={digestContentKey} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <section id="digest-hero" className="card green-tint scroll-anchor" style={{ padding: '22px 24px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div data-no-highlight="true" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge green">
                  <Sparkles size={11} /> 一句话看透核心主张
                </span>
                <span className="muted" style={{ fontSize: 12 }}>
                  2 分钟鸟瞰全文，点下方任意核心论点立即进入伴读微课
                </span>
              </div>
              <h1 style={{ fontSize: 'clamp(20px, 2.8vw, 25px)', lineHeight: 1.4, color: 'var(--green-d)' }}>
                {digest.oneSentenceThesis}
              </h1>
              {detail.tree.rootGoal && (
                <div className="muted" style={{ fontSize: 13 }}>
                  <b>你的阅读问题：</b>
                  {detail.tree.rootGoal}
                </div>
              )}
            </section>

            {/* Structured Executive Summary */}
            {digest.executiveSummary && (
              <section id="digest-summary" className="card scroll-anchor" style={{ padding: '22px 26px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <h2 style={{ fontSize: 18, color: 'var(--green-d)' }}>AI 结构化全文总结</h2>
                  <button type="button" className="btn ghost sm" onClick={() => openReaderWithChunks([])}>
                    <FileText size={13} /> 对照原文切片
                  </button>
                </div>
                <div className="immersive-prose" style={{ fontSize: 14.8 }}>
                  <MarkdownView text={digest.executiveSummary} />
                </div>
              </section>
            )}

            {/* Multi-Document Cross-Source Synthesis (when >= 2 sources!) */}
            {digest.crossSourceInsights.length > 0 && (
              <section id="digest-cross" className="card scroll-anchor" style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <h2 style={{ fontSize: 18, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <GitCompare size={17} /> 多资料交叉对比与洞察（{sources.length} 份合并视角）
                </h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 10 }}>
                  {digest.crossSourceInsights.map((ins, i) => (
                    <div key={i} className="card soft" style={{ padding: '12px 14px' }}>
                      <div style={{ fontWeight: 700, fontSize: 13.8, color: 'var(--green-d)', marginBottom: 4 }}>
                        {ins.dimension}
                      </div>
                      <p style={{ fontSize: 13.2, lineHeight: 1.65 }}>{ins.synthesis}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Core Theses -> Clickable Trunk Cards leading straight into Immersive Study */}
            <section id="digest-theses" className="scroll-anchor" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <h2 style={{ fontSize: 20 }}>
                  核心论点提炼（知识树 {digest.coreTheses.length} 根树干）
                </h2>
                <span className="muted" style={{ fontSize: 13 }}>
                  点击任意论点，直接进入锚定原文的通俗伴读微课
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {digest.coreTheses.map((th, idx) => {
                  const targetNode =
                    (th.linkedNodeId ? trunks.find((t) => t.id === th.linkedNodeId) : null) ??
                    trunks[idx] ??
                    null;
                  const prog = targetNode ? nodeLessonProgress[targetNode.id] : undefined;
                  return (
                    <article
                      key={idx}
                      className="card digest-thesis-card"
                      onClick={(e) => {
                        if ((e.target as HTMLElement | null)?.closest('mark.kt-note-highlight')) {
                          return;
                        }
                        const sel = window.getSelection();
                        if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) return;
                        onEnterImmersive(targetNode?.id ?? firstTrunkId);
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '1 1 220px', minWidth: 0 }}>
                          <span className="badge green">核心论点 0{idx + 1}</span>
                          <h3 style={{ fontSize: 18, minWidth: 0 }}>{th.title}</h3>
                          {targetNode?.feynmanPassed && (
                            <span className="badge green">
                              <Check size={11} /> 已闭卷吃透
                            </span>
                          )}
                          {prog && prog.total > 0 && (
                            <span className="badge">
                              📖 微课 {prog.completed}/{prog.total}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn primary sm"
                          style={{ flex: 'none' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEnterImmersive(targetNode?.id ?? firstTrunkId);
                          }}
                        >
                          伴读微课 <ArrowRight size={13} />
                        </button>
                      </div>

                      <p style={{ fontSize: 14.5, lineHeight: 1.7 }}>{th.claim}</p>
                      {th.evidence && (
                        <p className="muted" style={{ fontSize: 13.3, lineHeight: 1.6 }}>
                          <b>原文论据：</b>
                          {th.evidence}
                        </p>
                      )}
                      {th.sourceRef && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                          <button
                            type="button"
                            className="source-ref-pill"
                            title={`点击直达并高亮对应原文段落：${th.sourceRef}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openReaderWithChunks(th.chunkIds ?? []);
                            }}
                          >
                            <span>
                              📍 出处：{formatCompactSourceRef(th.sourceRef, sources)}
                              {th.chunkIds && th.chunkIds.length > 0 ? ' · 点击查看原文 →' : ''}
                            </span>
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>

            {/* Critical Limitations + Key Quotes */}
            <div id="digest-critical" className="scroll-anchor" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 290px), 1fr))', gap: 14 }}>
              {digest.criticalLimitations.length > 0 && (
                <section className="card brick-tint" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontWeight: 700, fontSize: 14.5, color: 'var(--brick)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={16} /> 批判性阅读 · 作者前提与局限
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {digest.criticalLimitations.map((lim, li) => (
                      <div key={li} style={{ fontSize: 13.3, lineHeight: 1.6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div>• {lim}</div>
                        <div>
                          <button
                            type="button"
                            className="btn sm"
                            style={{ fontSize: 11.5, padding: '2px 8px' }}
                            disabled={prunedLimits.has(li)}
                            onClick={() => handleSendLimitationToPruning(li, lim)}
                          >
                            <Scissors size={11} />
                            {prunedLimits.has(li) ? '已记入 07 修剪' : '记入 07 修剪待验证'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {digest.keyQuotes.length > 0 && (
                <section className="card soft" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontWeight: 700, fontSize: 14.5, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Quote size={15} /> 原文金句与关键原话
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {digest.keyQuotes.map((q, qi) => (
                      <div
                        key={qi}
                        className="card"
                        style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {q.verifiedVerbatim ? (
                            <span className="badge green" style={{ fontSize: 10.5, padding: '1px 7px' }}>
                              ✓ 原文直引
                            </span>
                          ) : (
                            <span className="badge" style={{ fontSize: 10.5, padding: '1px 7px' }}>
                              💡 核心提炼
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 13.4,
                            lineHeight: 1.7,
                            fontStyle: q.verifiedVerbatim ? 'italic' : 'normal',
                          }}
                        >
                          {q.verifiedVerbatim ? `“${q.quote}”` : q.quote}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                          <button
                            type="button"
                            className="link-btn muted"
                            title={q.sourceRef}
                            style={{
                              fontSize: 11.5,
                              textDecoration: q.chunkId ? 'underline' : 'none',
                              textAlign: 'left',
                              maxWidth: '100%',
                              overflowWrap: 'anywhere',
                            }}
                            onClick={() => openReaderWithChunks(q.chunkId ? [q.chunkId] : [])}
                          >
                            —— {formatCompactSourceRef(q.sourceRef, sources)}
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            style={{ fontSize: 11.5, padding: '2px 8px' }}
                            disabled={harvestedQuotes.has(qi)}
                            onClick={() => handleHarvestQuote(qi, q.quote, q.sourceRef)}
                          >
                            <Leaf size={11} />
                            {harvestedQuotes.has(qi) ? '已挂叶' : '摘为叶子'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>

            {/* Dominant Bottom CTA */}
            <div data-no-highlight="true" className="immersive-next-footer" style={{ paddingTop: 18 }}>
              <button
                type="button"
                className="btn primary immersive-cta-btn"
                onClick={() => onEnterImmersive(firstTrunkId)}
              >
                <BookOpen size={17} />
                <span>
                  进入第 1 个核心论点沉浸伴读：{digest.coreTheses[0]?.title || trunks[0]?.title || ''}
                </span>
                <ArrowRight size={17} />
              </button>
            </div>
            </div>
            <SelectionPopover
              containerRef={digestProseRef}
              defaultTargetType="digest"
              defaultTargetId={detail.tree.id}
              defaultTargetLabel={`核心观点总览《${detail.tree.title}》`}
              highlights={digestHighlights}
              noteTitleById={notebook.noteTitleById}
              onSaveToNote={async (anchor) => {
                const res = await notebook.appendQuoteAndHighlight({
                  targetType: 'digest',
                  targetId: detail.tree.id,
                  targetLabel: `核心观点总览《${detail.tree.title}》`,
                  quoteText: anchor.quoteText,
                  prefixCtx: anchor.prefixCtx,
                  suffixCtx: anchor.suffixCtx,
                  openPanel: true,
                });
                if (res) {
                  notify(`📝 已记入《${res.note.title}》并高亮正文`);
                }
              }}
              onAskCoach={(anchor) => {
                openCoachWith(
                  `我正在读《${detail.tree.title}》的核心观点总览，想请你围绕这段内容展开讲透并结合原文举个具体例子：「${anchor.quoteText.slice(0, 220)}」`,
                );
              }}
              onHarvestLeaf={async (anchor) => {
                await api.createNode(detail.tree.id, {
                  nodeType: 'leaf',
                  title: anchor.quoteText.split(/[。！？\n]/)[0].slice(0, 36),
                  summary: anchor.quoteText.slice(0, 360),
                  example: `摘自核心观点总览《${detail.tree.title}》`,
                  parentId: firstTrunkId,
                  thisWeekFocus: true,
                  mastery: 'partial',
                });
                onDetailChange(await api.getTree(detail.tree.id));
                notify('🍃 已将所选观点摘为叶子');
              }}
              onLocateHighlight={(hl) => {
                setShowCoachDrawer(false);
                notebook.locateHighlightInNote(hl);
              }}
              onRemoveHighlight={async (hl) => {
                await notebook.removeHighlight(hl.id);
                notify('已取消该处正文高亮（笔记内容保留）');
              }}
            />
          </div>
        ) : (
          <div className="card soft" style={{ padding: 28, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
            <p className="muted">尚未生成核心观点总览。</p>
            <button type="button" className="btn primary" disabled={reanalyzing} onClick={() => handleReanalyze(cogLevel)}>
              <Sparkles size={15} /> {reanalyzing ? '正在提炼核心观点...' : '立即提炼全文核心观点'}
            </button>
          </div>
        )}
          </main>
        </div>

        <NotebookPanel
          notebook={notebook}
          surface="reader"
          currentContextLabel={`核心观点总览《${detail.tree.title}》`}
        />
      </div>

      {showExport && (
        <ExportModal
          detail={detail}
          generationJob={generationJob}
          onClose={() => setShowExport(false)}
        />
      )}

      {showReader && (
        <SourceReaderDrawer
          treeId={detail.tree.id}
          sources={sources}
          highlightChunkIds={readerChunkIds}
          notebook={notebook}
          onAskCoach={openCoachWith}
          onHarvestExcerpt={async (title, content, sourceRef) => {
            await api.createNode(detail.tree.id, {
              nodeType: 'leaf',
              title,
              summary: content,
              example: `出处：${sourceRef}`,
              parentId: firstTrunkId,
              thisWeekFocus: true,
              mastery: 'partial',
            });
            onDetailChange(await api.getTree(detail.tree.id));
          }}
          onClose={() => setShowReader(false)}
        />
      )}

      {showCoachDrawer && (
        <div className="drawer-backdrop" onClick={() => setShowCoachDrawer(false)}>
          <div className="drawer-panel right" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--line)', background: 'var(--bg2)' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--green-d)' }}>
                💬 精读总览随堂私教（已关联原文资料）
              </span>
              <button type="button" className="btn ghost icon-only" onClick={() => setShowCoachDrawer(false)}>
                <X size={17} />
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <CoachPanel
                detail={detail}
                stage="trunk"
                focusNode={trunks[0] ?? null}
                activeLesson={null}
                settings={settings}
                wideMode={false}
                onToggleWide={() => {}}
                onClearFocusNode={() => setShowCoachDrawer(false)}
                pendingPrompt={pendingCoachPrompt}
                onConsumePendingPrompt={() => setPendingCoachPrompt(null)}
                onDetailChange={onDetailChange}
                onOpenSettings={onOpenSettings}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
