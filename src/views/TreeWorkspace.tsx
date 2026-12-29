import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  FileText,
  Inbox,
  LayoutList,
  MessageSquare,
  MoreHorizontal,
  Network,
  NotebookPen,
  PanelRightOpen,
  Pencil,
  Search,
  Settings,
  Sparkles,
  Sun,
  Trees,
  X,
} from 'lucide-react';
import {
  STAGES,
  type AISettingsPublic,
  type NodeLesson,
  type StageKey,
  type TreeCounts,
  type TreeDetail,
  type TreeNode,
} from '../../shared/types';
import { api } from '../api/client';
import { LivingTreeSvg } from '../components/LivingTreeSvg';
import { StepRibbon } from '../components/StepRibbon';
import { CoachPanel } from '../components/CoachPanel';
import { ExportModal } from '../components/ExportModal';
import { NodeFocusRoom } from '../components/NodeFocusRoom';
import { SemanticTreeGraph } from '../components/SemanticTreeGraph';
import { OrganizeTreeModal } from '../components/OrganizeTreeModal';
import { ArtifactView } from '../components/ArtifactView';
import { WarmupModal } from '../components/WarmupModal';
import { BlueprintPlannerModal } from '../components/BlueprintPlannerModal';
import { NotebookPanel } from '../components/NotebookPanel';
import { GenerationJobBanner } from '../components/GenerationJobBanner';
import { useToast } from '../components/Toast';
import type { TreeNotebookController } from '../hooks/useTreeNotebook';
import type { TreeGenerationJobController } from '../hooks/useTreeGenerationJob';
import { RootsStage } from './stages/RootsStage';
import { SoilStage } from './stages/SoilStage';
import { TrunkStage } from './stages/TrunkStage';
import { BranchesStage } from './stages/BranchesStage';
import { SunStage } from './stages/SunStage';
import { LeavesStage } from './stages/LeavesStage';
import { PruningStage } from './stages/PruningStage';

interface TreeWorkspaceProps {
  detail: TreeDetail;
  initialFocusNodeId?: string | null;
  initialOpenBlueprint?: boolean;
  notebook: TreeNotebookController;
  generationJob: TreeGenerationJobController;
  nodeLessonProgress?: Record<string, { completed: number; total: number }>;
  onConsumeInitialBlueprint?: () => void;
  onSwitchToDigest?: () => void;
  onSwitchToImmersive?: (nodeId?: string | null) => void;
  pendingInboxCount: number;
  settings: AISettingsPublic | null;
  onDetailChange: (d: TreeDetail) => void;
  onBackHome: () => void;
  onOpenTree: (treeId: string, focusNodeId?: string | null) => void;
  onOpenInbox: () => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
}

export const TreeWorkspace: React.FC<TreeWorkspaceProps> = ({
  detail,
  initialFocusNodeId = null,
  initialOpenBlueprint = false,
  notebook,
  generationJob,
  nodeLessonProgress = {},
  onConsumeInitialBlueprint,
  onSwitchToDigest,
  onSwitchToImmersive,
  pendingInboxCount,
  settings,
  onDetailChange,
  onBackHome,
  onOpenTree,
  onOpenInbox,
  onOpenSettings,
  onOpenSearch,
}) => {
  const [stage, setStage] = useState<StageKey>(detail.tree.currentStage);
  const [viewMode, setViewMode] = useState<'workspace' | 'artifact' | 'graph'>('workspace');
  const [focusNodeId, setFocusNodeId] = useState<string | null>(initialFocusNodeId);
  const [activeLesson, setActiveLesson] = useState<NodeLesson | null>(null);
  const [wideCoach, setWideCoach] = useState(false);
  const [coachCollapsed, setCoachCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('kt.workspace.coachCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const [collapseTreeSvg, setCollapseTreeSvg] = useState(false);
  const [hideNextBanner, setHideNextBanner] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(96);

  const toggleCoachCollapsed = (next: boolean) => {
    setCoachCollapsed(next);
    try {
      localStorage.setItem('kt.workspace.coachCollapsed', next ? '1' : '0');
    } catch {
      // ignore storage failure
    }
  };

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const sync = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 40) setHeaderHeight(h);
    };
    sync();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);

  // Inline tree title/topic rename
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(detail.tree.title);
  const [topicDraft, setTopicDraft] = useState(detail.tree.topic);

  const [hoverStage, setHoverStage] = useState<StageKey | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [showOrganize, setShowOrganize] = useState(false);
  const [showWarmup, setShowWarmup] = useState(false);
  const [showBlueprint, setShowBlueprint] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const [warmedTreeIds, setWarmedTreeIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!showToolsMenu) return;
    const onDown = (e: MouseEvent) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setShowToolsMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowToolsMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showToolsMenu]);
  const [mobilePane, setMobilePane] = useState<'tree' | 'stage' | 'coach'>('stage');
  const { notify } = useToast();

  const daysSinceActive = useMemo(() => {
    const ms = Date.parse(detail.tree.lastActiveAt);
    if (!ms) return 0;
    return Math.max(0, Math.floor((Date.now() - ms) / 86400_000));
  }, [detail.tree.lastActiveAt]);

  useEffect(() => {
    if (daysSinceActive >= 3 && !warmedTreeIds.has(detail.tree.id)) {
      setShowWarmup(true);
      setWarmedTreeIds((prev) => new Set(prev).add(detail.tree.id));
    }
  }, [daysSinceActive, detail.tree.id, warmedTreeIds]);

  useEffect(() => {
    setStage(detail.tree.currentStage);
    setTitleDraft(detail.tree.title);
    setTopicDraft(detail.tree.topic);
    window.scrollTo(0, 0);
  }, [detail.tree.id, detail.tree.currentStage, detail.tree.title, detail.tree.topic]);

  useEffect(() => {
    if (initialFocusNodeId) {
      setFocusNodeId(initialFocusNodeId);
      setViewMode('workspace');
    }
  }, [initialFocusNodeId]);

  useEffect(() => {
    if (initialOpenBlueprint) {
      setShowBlueprint(true);
      onConsumeInitialBlueprint?.();
    }
  }, [initialOpenBlueprint, onConsumeInitialBlueprint]);

  useEffect(() => {
    setActiveLesson(null);
  }, [focusNodeId]);

  useEffect(() => {
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
    });
  }, [detail.tree.id, focusNodeId, viewMode, stage]);

  const focusNode = useMemo(
    () => (focusNodeId ? detail.nodes.find((n) => n.id === focusNodeId) ?? null : null),
    [detail.nodes, focusNodeId],
  );

  const counts: TreeCounts = useMemo(() => {
    const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
    const nowMs = Date.now();
    return {
      trunks: trunks.length,
      trunksVerified: trunks.filter((t) => t.feynmanPassed).length,
      branches: detail.nodes.filter((n) => n.nodeType === 'branch').length,
      leaves: detail.nodes.filter((n) => n.nodeType === 'leaf').length,
      sunItems: detail.nodes.filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert')
        .length,
      openPrunings: detail.pruningRecords.filter((p) => !p.resolved).length,
      resolvedPrunings: detail.pruningRecords.filter((p) => p.resolved).length,
      soilSaved: detail.soilSparks.filter((s) => s.status !== 'skipped').length,
      dueReviews: detail.nodes.filter(
        (n) => Boolean(n.nextReviewAt && Date.parse(n.nextReviewAt) <= nowMs),
      ).length,
    };
  }, [detail]);

  const switchStage = async (next: StageKey) => {
    setViewMode('workspace');
    setFocusNodeId(null);
    setStage(next);
    setMobilePane('stage');
    if (next !== detail.tree.currentStage) {
      const updated = await api.updateTree(detail.tree.id, { currentStage: next });
      onDetailChange(updated);
    }
  };

  const openFocusNode = (node: TreeNode) => {
    setViewMode('workspace');
    setFocusNodeId(node.id);
    setMobilePane('stage');
  };

  const askCoach = (prompt: string) => {
    if (coachCollapsed) toggleCoachCollapsed(false);
    setPendingPrompt(prompt);
    setMobilePane('coach');
  };

  const saveTreeTitle = async () => {
    if (!titleDraft.trim()) return;
    const updated = await api.updateTree(detail.tree.id, {
      title: titleDraft.trim(),
      topic: topicDraft.trim() || titleDraft.trim(),
    });
    onDetailChange(updated);
    setEditingTitle(false);
    notify('✓ 已更新知识树名称与主题');
  };

  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const leaves = detail.nodes.filter((n) => n.nodeType === 'leaf');
  const unlinkedBranches = branches.filter((b) => !b.parentId);
  const openPrunings = detail.pruningRecords.filter((p) => !p.resolved);
  const openPruneNodeIds = new Set(openPrunings.filter((p) => p.nodeId).map((p) => p.nodeId!));

  const leafCountByParent = useMemo(() => {
    const map = new Map<string, number>();
    leaves.forEach((l) => {
      if (l.parentId) map.set(l.parentId, (map.get(l.parentId) ?? 0) + 1);
    });
    return map;
  }, [leaves]);

  const nextSuggestion = useMemo(() => {
    if (!detail.tree.rootGoal.trim()) {
      return {
        text: '先花 2 分钟定好带截止日的强目标与小项目',
        cta: '去定根目标',
        run: () => switchStage('roots'),
      };
    }
    if (trunks.length === 0) {
      return {
        text: '根已扎稳！下一步提炼撑起这个领域的 3–5 个核心树干概念',
        cta: '去立树干',
        run: () => switchStage('trunk'),
      };
    }
    const unverifiedTrunk = trunks.find((t) => !t.feynmanPassed);
    if (unverifiedTrunk) {
      return {
        text: `已立起 ${trunks.length} 根树干，推荐花 1 分钟过一遍「${unverifiedTrunk.title}」的快测或三句话盲填`,
        cta: `聚焦「${unverifiedTrunk.title.length > 12 ? `${unverifiedTrunk.title.slice(0, 12)}…` : unverifiedTrunk.title}」`,
        run: () => openFocusNode(unverifiedTrunk),
      };
    }
    if (branches.length === 0) {
      return {
        text: '树干已稳固！把大主题拆成 3–6 个可逐个击破的分枝并排序',
        cta: '去拆分枝',
        run: () => switchStage('branches'),
      };
    }
    const focusBranch = branches.find((b) => b.thisWeekFocus) ?? branches[0];
    if (openPrunings.length > 0) {
      return {
        text: `有 ${openPrunings.length} 处暴露出来的认知误区待修剪，修正一处胜过重读十本书`,
        cta: '去修剪纠偏',
        run: () => switchStage('pruning'),
      };
    }
    return {
      text: `进入分枝「${focusBranch.title}」开启 20 分钟实操，边干边拼装项目成品`,
      cta: '进入学习室',
      run: () => openFocusNode(focusBranch),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, trunks.length, branches.length, openPrunings.length]);

  const stageMeta = STAGES.find((s) => s.key === stage)!;

  return (
    <div
      className={`workspace-shell ws-slim-shell ${mobilePane === 'coach' ? 'mobile-coach-open' : ''}`}
      style={{ ['--ws-header-h' as string]: `${headerHeight}px` }}
    >
      {/* Slim Unified Workspace Header (replaces double topbar, +35% vertical canvas!) */}
      <header ref={headerRef} className="ws-slim-header">
        <div className="ws-slim-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap', minWidth: 0, flex: '1 1 220px' }}>
            <button type="button" className="btn sm ghost" onClick={onBackHome} style={{ padding: '4px 8px', flex: 'none' }}>
              <ArrowLeft size={14} /> 森林
            </button>

            {editingTitle ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                <input
                  className="input"
                  style={{ width: 185, padding: '4px 9px', fontSize: 13.5 }}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  placeholder="知识树标题"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveTreeTitle();
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                />
                <input
                  className="input"
                  style={{ width: 135, padding: '4px 9px', fontSize: 13.5 }}
                  value={topicDraft}
                  onChange={(e) => setTopicDraft(e.target.value)}
                  placeholder="核心主题词"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveTreeTitle();
                  }}
                />
                <button type="button" className="btn primary sm" onClick={saveTreeTitle}>
                  <Check size={13} />
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setEditingTitle(false)}>
                  <X size={13} />
                </button>
              </div>
            ) : (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, maxWidth: '100%' }}>
                <h1
                  title={detail.tree.title}
                  style={{
                    fontSize: 17.5,
                    maxWidth: 'min(34vw, 320px)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {detail.tree.title}
                </h1>
                <button
                  type="button"
                  className="btn ghost icon-only"
                  style={{ flex: 'none' }}
                  title="修改树名与学习主题"
                  onClick={() => {
                    setTitleDraft(detail.tree.title);
                    setTopicDraft(detail.tree.topic);
                    setEditingTitle(true);
                  }}
                >
                  <Pencil size={12} />
                </button>
                <span className="badge green" style={{ fontSize: 11, flex: 'none' }}>
                  第 {detail.tree.cycleCount} 轮
                </span>
              </div>
            )}
          </div>

          {/* Center/Right Mode Tabs + Compact Utility Menu (Progressive Disclosure!) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {onSwitchToDigest && (
              <button
                type="button"
                className="btn sm"
                title="查看精读核心观点总览页"
                onClick={onSwitchToDigest}
              >
                <LayoutList size={13} /> 观点总览
              </button>
            )}
            {onSwitchToImmersive && (trunks.length > 0 || branches.length > 0) && (
              <button
                type="button"
                className="btn primary sm"
                title="切回零干扰沉浸学习模式"
                onClick={() => onSwitchToImmersive(focusNodeId)}
              >
                <BookOpen size={13} /> 沉浸学习
              </button>
            )}
            <div className="ws-mode-tabs" role="tablist">
              <button
                type="button"
                className={`ws-mode-btn ${viewMode === 'workspace' ? 'active' : ''}`}
                onClick={() => setViewMode('workspace')}
              >
                <BookOpen size={13} /> 工作台
              </button>
              <button
                type="button"
                className={`ws-mode-btn ${viewMode === 'artifact' ? 'active' : ''}`}
                onClick={() => setViewMode('artifact')}
              >
                <FileText size={13} /> 成品
              </button>
              <button
                type="button"
                className={`ws-mode-btn ${viewMode === 'graph' ? 'active' : ''}`}
                onClick={() => setViewMode('graph')}
              >
                <Network size={13} /> 图谱
              </button>
            </div>

            <button
              type="button"
              className={`btn sm ${notebook.isOpen ? 'primary' : ''}`}
              title="打开悬浮学习笔记本 (Alt+N)"
              onClick={notebook.toggleOpen}
            >
              <NotebookPen size={13} /> <span>笔记</span>
            </button>
            <button
              type="button"
              className="btn sm desktop-only"
              title="跨全森林秒搜与速记 (⌘K)"
              onClick={onOpenSearch}
            >
              <Search size={13} /> ⌘K
            </button>
            <button type="button" className="btn sm desktop-only" title="落叶收集箱" onClick={onOpenInbox}>
              <Inbox size={13} />
              {pendingInboxCount > 0 && <span className="badge green" style={{ padding: '0 5px', fontSize: 10.5 }}>{pendingInboxCount}</span>}
            </button>
            {viewMode === 'workspace' && coachCollapsed && (
              <button
                type="button"
                className="btn sm desktop-only"
                title="展开右侧 AI 教练"
                onClick={() => toggleCoachCollapsed(false)}
              >
                <PanelRightOpen size={13} /> AI 教练
              </button>
            )}

            <div ref={toolsMenuRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="btn sm"
                title="更多工具（复温浇水、收集箱、导出、AI 设置）"
                onClick={() => setShowToolsMenu((v) => !v)}
              >
                <MoreHorizontal size={14} />
                {counts.dueReviews > 0 && (
                  <span className="badge gold" style={{ padding: '0 5px', fontSize: 10 }}>
                    {counts.dueReviews}
                  </span>
                )}
              </button>
              {showToolsMenu && (
                <div className="immersive-popover" style={{ right: 0, width: 205 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {trunks.length > 0 && (
                      <button
                        type="button"
                        className="btn sm"
                        style={{ justifyContent: 'flex-start' }}
                        onClick={() => {
                          setShowToolsMenu(false);
                          setShowWarmup(true);
                        }}
                      >
                        <Sun size={13} /> {counts.dueReviews > 0 ? `90 秒复温浇水 (${counts.dueReviews})` : '90 秒复温浇水'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn sm"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={() => {
                        setShowToolsMenu(false);
                        onOpenInbox();
                      }}
                    >
                      <Inbox size={13} /> 落叶收集箱{pendingInboxCount > 0 ? ` (${pendingInboxCount})` : ''}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={() => {
                        setShowToolsMenu(false);
                        setShowExport(true);
                      }}
                    >
                      <Download size={13} /> 导出与分享卡
                    </button>
                    {!generationJob.isRunning && generationJob.hasRemainingWork && (
                      <button
                        type="button"
                        className="btn sm"
                        style={{ justifyContent: 'flex-start', color: 'var(--green-d)' }}
                        disabled={generationJob.busyAction !== null}
                        onClick={() => {
                          setShowToolsMenu(false);
                          generationJob.startJob('full_all');
                        }}
                      >
                        <Sparkles size={13} /> 一键生成全部剩余课程
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn sm"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={() => {
                        setShowToolsMenu(false);
                        onOpenSettings();
                      }}
                    >
                      <Settings size={13} /> AI 模型与联网设置
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <StepRibbon
          currentStage={stage}
          stageStates={detail.tree.stageStates}
          onSelect={switchStage}
        />
      </header>

      {generationJob.job &&
        generationJob.job.status !== 'cancelled' &&
        (generationJob.isRunning || generationJob.dismissedJobId !== generationJob.job.id) && (
          <div style={{ maxWidth: 1460, margin: '10px auto 0', padding: '0 16px' }}>
            <GenerationJobBanner
              controller={generationJob}
              onOpenExport={() => setShowExport(true)}
            />
          </div>
        )}

      {/* Mode A: Semantic Tree Graph */}
      {viewMode === 'graph' ? (
        <SemanticTreeGraph
          detail={detail}
          onDetailChange={onDetailChange}
          onFocusNode={openFocusNode}
          onJumpStage={switchStage}
          onOpenOrganize={() => setShowOrganize(true)}
        />
      ) : viewMode === 'artifact' ? (
        /* Mode B: Project Deliverable Artifact Assembler */
        <ArtifactView
          detail={detail}
          onDetailChange={onDetailChange}
          onSendToPruning={(draftText) => {
            setViewMode('workspace');
            setFocusNodeId(null);
            setStage('pruning');
            askCoach(
              `以下是我最新拼装的项目成品草稿，请扮演严厉公正的红队审稿人，禁止表扬，从最致命的逻辑漏洞/空话/缺失处开刀，给出可验证的修改建议并输出 add_pruning 沉淀卡：\n"""\n${draftText.slice(0, 4500)}\n"""`,
            );
          }}
        />
      ) : (
        /* Mode C: 3-Column Workspace */
        <>
          <div
            className={`workspace-body ${
              coachCollapsed ? 'coach-collapsed' : wideCoach ? 'wide-coach' : ''
            }`}
          >
            {/* Left: Collapsible Living Tree SVG + Indented Parent-Child Outline */}
            <aside className={`pane-tree ${mobilePane !== 'tree' ? 'mobile-hidden' : ''}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--green-d)' }}>
                  活树与知识大纲
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn ghost sm"
                    style={{ padding: '2px 7px', fontSize: 11.5 }}
                    title="AI 一键梳理悬空分枝与清理重复节点"
                    onClick={() => setShowOrganize(true)}
                  >
                    <Sparkles size={12} /> 梳理
                  </button>
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    title={collapseTreeSvg ? '展开活树插图' : '收起活树腾出大纲空间'}
                    onClick={() => setCollapseTreeSvg((v) => !v)}
                  >
                    {collapseTreeSvg ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                  </button>
                </div>
              </div>

              {!collapseTreeSvg && (
                <div className="tree-svg-wrap">
                  <LivingTreeSvg
                    counts={counts}
                    hasRoot={Boolean(detail.tree.rootGoal)}
                    highlight={hoverStage ?? stage}
                    soilWords={detail.soilSparks.map((s) => s.topic)}
                    onSelectStage={switchStage}
                  />
                </div>
              )}

              <div className="outline-group">
                <div className="outline-title">
                  树干 ↳ 依附分枝（{counts.trunksVerified}/{counts.trunks} 稳固）
                </div>
                {trunks.length === 0 ? (
                  <div className="muted" style={{ fontSize: 12.5, padding: '2px 8px' }}>
                    尚未立起树干
                  </div>
                ) : (
                  trunks.map((t) => {
                    const isDue = Boolean(t.nextReviewAt && Date.parse(t.nextReviewAt) <= Date.now());
                    const health = openPruneNodeIds.has(t.id)
                      ? 'needs_pruning'
                      : t.feynmanPassed && !isDue
                        ? 'solid'
                        : 'stale';
                    const childBranches = branches.filter((b) => b.parentId === t.id);
                    const trunkLeaves = leafCountByParent.get(t.id) ?? 0;
                    const trunkLessons = nodeLessonProgress[t.id];
                    return (
                      <div key={t.id}>
                        <button
                          type="button"
                          className="outline-item"
                          style={
                            focusNodeId === t.id
                              ? { background: 'var(--green-l)', fontWeight: 700, color: 'var(--green-d)' }
                              : { fontWeight: 600 }
                          }
                          onMouseEnter={() => setHoverStage('trunk')}
                          onMouseLeave={() => setHoverStage(null)}
                          onClick={() => openFocusNode(t)}
                        >
                          <span className={`health-dot ${health}`} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            {t.title}
                          </span>
                          {isDue && (
                            <span title="间隔复习已到期，点此复温浇水" style={{ fontSize: 11 }}>
                              💧
                            </span>
                          )}
                          {trunkLessons && trunkLessons.total > 0 && (
                            <span className="muted" style={{ fontSize: 10.5 }}>
                              📖{trunkLessons.completed}/{trunkLessons.total}
                            </span>
                          )}
                          {trunkLeaves > 0 && (
                            <span className="muted" style={{ fontSize: 11 }}>
                              🍃{trunkLeaves}
                            </span>
                          )}
                        </button>

                        {childBranches.map((cb) => {
                          const bHealth = openPruneNodeIds.has(cb.id)
                            ? 'needs_pruning'
                            : cb.mastery === 'solid'
                              ? 'solid'
                              : 'stale';
                          const bLeaves = leafCountByParent.get(cb.id) ?? 0;
                          return (
                            <button
                              key={cb.id}
                              type="button"
                              className="outline-item outline-branch-indent"
                              style={
                                focusNodeId === cb.id
                                  ? { background: 'var(--green-l)', fontWeight: 700, color: 'var(--green-d)' }
                                  : undefined
                              }
                              onMouseEnter={() => setHoverStage('branches')}
                              onMouseLeave={() => setHoverStage(null)}
                              onClick={() => openFocusNode(cb)}
                            >
                              <span className={`health-dot ${bHealth}`} />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                                ↳ {cb.title}
                              </span>
                              {(bLeaves > 0 || cb.tasks.length > 0) && (
                                <span className="muted" style={{ fontSize: 10.5 }}>
                                  {bLeaves > 0 ? `🍃${bLeaves}` : `${cb.tasks.filter((tk) => tk.done).length}/${cb.tasks.length}`}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })
                )}

                {unlinkedBranches.length > 0 && (
                  <>
                    <div
                      className="outline-title"
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <span>未连树干分枝（{unlinkedBranches.length}）</span>
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ padding: '1px 6px', fontSize: 11 }}
                        onClick={() => setShowOrganize(true)}
                      >
                        一键归属
                      </button>
                    </div>
                    {unlinkedBranches.map((b) => {
                      const health = openPruneNodeIds.has(b.id)
                        ? 'needs_pruning'
                        : b.mastery === 'solid'
                          ? 'solid'
                          : 'stale';
                      const bLeaves = leafCountByParent.get(b.id) ?? 0;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          className="outline-item"
                          style={
                            focusNodeId === b.id
                              ? { background: 'var(--green-l)', fontWeight: 700, color: 'var(--green-d)' }
                              : undefined
                          }
                          onMouseEnter={() => setHoverStage('branches')}
                          onMouseLeave={() => setHoverStage(null)}
                          onClick={() => openFocusNode(b)}
                        >
                          <span className={`health-dot ${health}`} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            {b.title}
                          </span>
                          {(bLeaves > 0 || b.tasks.length > 0) && (
                            <span className="muted" style={{ fontSize: 11 }}>
                              {bLeaves > 0 ? `🍃${bLeaves}` : `${b.tasks.filter((tk) => tk.done).length}/${b.tasks.length}`}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </>
                )}

                <div className="outline-title">生命体征</div>
                <div className="muted" style={{ display: 'flex', gap: 10, fontSize: 11.5, padding: '2px 6px' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span className="health-dot solid" /> 稳固
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span className="health-dot stale" /> 待检验
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span className="health-dot needs_pruning" /> 待修剪
                  </span>
                </div>
              </div>
            </aside>

            {/* Center: Focus Learning Room OR 7-Stage Canvas */}
            <section className={`pane-stage ${mobilePane !== 'stage' ? 'mobile-hidden' : ''}`}>
              {focusNode ? (
                <NodeFocusRoom
                  detail={detail}
                  node={focusNode}
                  settings={settings}
                  notebook={notebook}
                  onDetailChange={onDetailChange}
                  onBack={() => setFocusNodeId(null)}
                  onAskCoach={askCoach}
                  onActiveLessonChange={setActiveLesson}
                  onOpenSettings={onOpenSettings}
                />
              ) : (
                <>
                  {!hideNextBanner && (
                    <div className="next-action-bar" style={{ padding: '7px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, fontSize: 12.5 }}>
                        <Compass size={15} color="var(--green)" style={{ flex: 'none' }} />
                        <span>
                          <b style={{ color: 'var(--green-d)' }}>下一步：</b>
                          {nextSuggestion.text}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <button type="button" className="btn primary sm" onClick={nextSuggestion.run}>
                          {nextSuggestion.cta} <ArrowRight size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn ghost icon-only"
                          title="收起提示条"
                          onClick={() => setHideNextBanner(true)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                  )}

                  <header className="stage-head" style={{ paddingBottom: 10 }}>
                    <div className="stage-head-left">
                      <span className="stage-no" style={{ fontSize: 34 }}>{stageMeta.no}</span>
                      <div>
                        <h2 style={{ fontSize: 23 }}>
                          {stageMeta.name}{' '}
                          <span style={{ fontStyle: 'italic', fontSize: 15, fontWeight: 400, color: 'var(--muted)' }}>
                            {stageMeta.en}
                          </span>
                        </h2>
                        <p style={{ color: 'var(--green)', fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 14 }}>
                          {stageMeta.subtitle}
                        </p>
                      </div>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--muted)', maxWidth: 310 }}>
                      <b>完成标志：</b>
                      {stageMeta.deliverable}
                    </div>
                  </header>

                  {stage === 'roots' && (
                    <RootsStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onAskCoach={askCoach}
                      onOpenBlueprint={() => setShowBlueprint(true)}
                      onGoNext={() => switchStage('soil')}
                    />
                  )}
                  {stage === 'soil' && (
                    <SoilStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onOpenTree={(id) => onOpenTree(id)}
                      onAskCoach={askCoach}
                      onGoNext={() => switchStage('trunk')}
                    />
                  )}
                  {stage === 'trunk' && (
                    <TrunkStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onAskCoach={askCoach}
                      onFocusNode={openFocusNode}
                      onGoNext={() => switchStage('branches')}
                    />
                  )}
                  {stage === 'branches' && (
                    <BranchesStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onAskCoach={askCoach}
                      onFocusNode={openFocusNode}
                      onGoNext={() => switchStage('sun')}
                    />
                  )}
                  {stage === 'sun' && (
                    <SunStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onAskCoach={askCoach}
                      onGoNext={() => switchStage('leaves')}
                    />
                  )}
                  {stage === 'leaves' && (
                    <LeavesStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onAskCoach={askCoach}
                      onJumpToTrunk={() => switchStage('trunk')}
                      onOpenInbox={onOpenInbox}
                      onGoNext={() => switchStage('pruning')}
                    />
                  )}
                  {stage === 'pruning' && (
                    <PruningStage
                      detail={detail}
                      onDetailChange={onDetailChange}
                      onAskCoach={askCoach}
                    />
                  )}
                </>
              )}
            </section>

            {/* Right: Sticky AI Coach Copilot (direct Grid child so position: sticky works cleanly!) */}
            <CoachPanel
              detail={detail}
              stage={stage}
              focusNode={focusNode}
              activeLesson={activeLesson}
              settings={settings}
              wideMode={wideCoach}
              className={`${mobilePane !== 'coach' ? 'mobile-hidden' : ''}${coachCollapsed ? ' desktop-coach-hidden' : ''}`.trim()}
              onToggleWide={() => setWideCoach((v) => !v)}
              onCollapse={() => toggleCoachCollapsed(true)}
              onClearFocusNode={() => setFocusNodeId(null)}
              pendingPrompt={pendingPrompt}
              onConsumePendingPrompt={() => setPendingPrompt(null)}
              onDetailChange={onDetailChange}
              onOpenSettings={onOpenSettings}
            />
          </div>

          <nav className="mobile-pane-tabs" aria-label="移动端视图切换">
            <button
              type="button"
              className={`mobile-tab ${mobilePane === 'tree' ? 'active' : ''}`}
              onClick={() => setMobilePane('tree')}
            >
              <Trees size={18} />
              <span>活树</span>
            </button>
            <button
              type="button"
              className={`mobile-tab ${mobilePane === 'stage' ? 'active' : ''}`}
              onClick={() => setMobilePane('stage')}
            >
              <BookOpen size={18} />
              <span>{focusNode ? '学习室' : `${stageMeta.name}画布`}</span>
            </button>
            <button
              type="button"
              className={`mobile-tab ${mobilePane === 'coach' ? 'active' : ''}`}
              onClick={() => setMobilePane('coach')}
            >
              <MessageSquare size={18} />
              <span>AI 教练</span>
            </button>
          </nav>
        </>
      )}

      {showExport && (
        <ExportModal
          detail={detail}
          generationJob={generationJob}
          onClose={() => setShowExport(false)}
        />
      )}
      {showOrganize && (
        <OrganizeTreeModal
          detail={detail}
          onDetailChange={onDetailChange}
          onClose={() => setShowOrganize(false)}
        />
      )}
      {showWarmup && (
        <WarmupModal
          detail={detail}
          daysSinceActive={daysSinceActive}
          onDetailChange={onDetailChange}
          onClose={() => setShowWarmup(false)}
        />
      )}
      {showBlueprint && (
        <BlueprintPlannerModal
          detail={detail}
          settings={settings}
          onApplied={(updated, openTrunkId) => {
            onDetailChange(updated);
            setShowBlueprint(false);
            setStage('trunk');
            setViewMode('workspace');
            setMobilePane('stage');
            if (openTrunkId && onSwitchToImmersive) {
              onSwitchToImmersive(openTrunkId);
            } else if (openTrunkId) {
              setFocusNodeId(openTrunkId);
            }
          }}
          onClose={() => setShowBlueprint(false)}
        />
      )}

      <NotebookPanel
        notebook={notebook}
        surface="panorama"
        currentContextLabel={
          activeLesson
            ? `微课《${activeLesson.title}》`
            : focusNode
              ? `${detail.tree.title} · ${focusNode.title}`
              : `${detail.tree.title} · ${stageMeta.no} ${stageMeta.name}`
        }
      />
    </div>
  );
};
