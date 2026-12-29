import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Layers,
  Loader2,
  Map as MapIcon,
  PanelLeftClose,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CourseOutlineLessonItem,
  NodeLesson,
  TreeCourseOutline,
  TreeDetail,
  TreeNode,
} from '../../shared/types';
import type { TreeGenerationJobController } from '../hooks/useTreeGenerationJob';

export interface DigestAnchorItem {
  id: string;
  label: string;
  badge?: string;
}

const PINNED_STORAGE_KEY = 'kt.courseOutline.pinned';
const WIDE_MEDIA_QUERY = '(min-width: 1120px)';

export function useCourseOutlineLayout() {
  const [isWide, setIsWide] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia(WIDE_MEDIA_QUERY).matches;
  });

  const [pinnedOpen, setPinnedOpen] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(PINNED_STORAGE_KEY);
      // Default pinned open on desktop wide screens!
      return raw === null ? true : raw !== '0';
    } catch {
      return true;
    }
  });

  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(WIDE_MEDIA_QUERY);
    const onChange = (e: MediaQueryListEvent) => {
      setIsWide(e.matches);
      if (e.matches) setDrawerOpen(false);
    };
    setIsWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setOpen = (next: boolean) => {
    if (isWide) {
      setPinnedOpen(next);
      try {
        localStorage.setItem(PINNED_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
    } else {
      setDrawerOpen(next);
    }
  };

  /** Temporarily collapse or restore the wide sidebar without overwriting the user's localStorage preference */
  const setTempPinnedOpen = (next: boolean) => {
    if (isWide) {
      setPinnedOpen(next);
    } else {
      setDrawerOpen(next);
    }
  };

  const toggleOpen = () => {
    setOpen(!(isWide ? pinnedOpen : drawerOpen));
  };

  return {
    isWide,
    open: isWide ? pinnedOpen : drawerOpen,
    pinnedOpen,
    setOpen,
    setTempPinnedOpen,
    toggleOpen,
  };
}

interface CourseOutlineSidebarProps {
  detail: TreeDetail;
  mode: 'digest' | 'immersive';
  outline: TreeCourseOutline | null;
  activeNodeId?: string | null;
  activeLessonId?: string | null;
  activeNodeLessons?: NodeLesson[];
  nodeLessonProgress?: Record<string, { completed: number; total: number }>;
  digestAnchors?: DigestAnchorItem[];
  generationJob?: TreeGenerationJobController;
  isWide: boolean;
  open: boolean;
  hasHairline?: boolean;
  onClose: () => void;
  onSelectDigestAnchor?: (anchorId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectLesson: (nodeId: string, lessonId: string) => void;
  onSwitchToPanorama: () => void;
  onOpenExport?: () => void;
}

export const CourseOutlineSidebar: React.FC<CourseOutlineSidebarProps> = ({
  detail,
  mode,
  outline,
  activeNodeId = null,
  activeLessonId = null,
  activeNodeLessons,
  nodeLessonProgress = {},
  digestAnchors = [],
  generationJob,
  isWide,
  open,
  hasHairline = false,
  onClose,
  onSelectDigestAnchor,
  onSelectNode,
  onSelectLesson,
  onSwitchToPanorama,
  onOpenExport,
}) => {
  const trunkNodes = useMemo(
    () =>
      detail.nodes
        .filter((n) => n.nodeType === 'trunk')
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [detail.nodes],
  );

  const branchNodes = useMemo(
    () =>
      detail.nodes
        .filter((n) => n.nodeType === 'branch')
        .sort((a, b) => {
          if (a.thisWeekFocus !== b.thisWeekFocus) return a.thisWeekFocus ? -1 : 1;
          return a.sortOrder - b.sortOrder;
        }),
    [detail.nodes],
  );

  const trunkTitleById = useMemo(
    () => new Map(trunkNodes.map((t) => [t.id, t.title])),
    [trunkNodes],
  );

  // Merge live activeNodeLessons (from ImmersiveStudyView) with full-tree outline metadata
  const lessonsByNode = useMemo(() => {
    const map: Record<string, CourseOutlineLessonItem[]> = {
      ...(outline?.lessonsByNode ?? {}),
    };
    if (activeNodeId && activeNodeLessons && activeNodeLessons.length > 0) {
      map[activeNodeId] = activeNodeLessons.map((l) => ({
        id: l.id,
        nodeId: l.nodeId,
        sortOrder: l.sortOrder,
        title: l.title,
        goal: l.goal,
        level: l.level,
        status: l.status,
        hasContent: l.status !== 'outlined' && Boolean(l.contentMd?.trim()),
      }));
    }
    return map;
  }, [outline, activeNodeId, activeNodeLessons]);

  const totalGenerated = useMemo(() => {
    let count = 0;
    Object.values(lessonsByNode).forEach((arr) => {
      arr.forEach((l) => {
        if (l.hasContent) count++;
      });
    });
    return count;
  }, [lessonsByNode]);

  const activeSyllabusNodeIds = useMemo(() => {
    const s = new Set<string>();
    for (const it of generationJob?.job?.activeItems ?? []) {
      if (it.stage === 'syllabus') s.add(it.nodeId);
    }
    return s;
  }, [generationJob?.job?.activeItems]);

  const activeLessonIds = useMemo(() => {
    const s = new Set<string>();
    for (const it of generationJob?.job?.activeItems ?? []) {
      if (it.stage === 'lesson' && it.lessonId) s.add(it.lessonId);
    }
    return s;
  }, [generationJob?.job?.activeItems]);

  const missingSyllabusCount = useMemo(() => {
    const allStudy = [...trunkNodes, ...branchNodes];
    return allStudy.filter((n) => (lessonsByNode[n.id]?.length ?? 0) === 0).length;
  }, [trunkNodes, branchNodes, lessonsByNode]);

  const remainingOutlinedCount = useMemo(() => {
    let count = 0;
    Object.values(lessonsByNode).forEach((arr) => {
      arr.forEach((l) => {
        if (!l.hasContent) count++;
      });
    });
    return count;
  }, [lessonsByNode]);

  const hasRemainingToPrep =
    generationJob?.hasRemainingWork || missingSyllabusCount > 0 || remainingOutlinedCount > 0;
  const hasMissingSyl = generationJob?.hasMissingSyllabus || missingSyllabusCount > 0;

  // Expand nodes that are active or already have lessons
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    if (activeNodeId) initial.add(activeNodeId);
    return initial;
  });

  useEffect(() => {
    if (activeNodeId) {
      setExpandedNodes((prev) => {
        if (prev.has(activeNodeId)) return prev;
        const next = new Set(prev);
        next.add(activeNodeId);
        return next;
      });
    }
  }, [activeNodeId]);

  // On digest view, auto-expand nodes that already have generated lessons when outline loads
  useEffect(() => {
    if (mode !== 'digest' || !outline) return;
    setExpandedNodes((prev) => {
      if (prev.size > 0) return prev;
      const next = new Set<string>();
      for (const [nodeId, list] of Object.entries(outline.lessonsByNode)) {
        if (list.some((l) => l.hasContent)) {
          next.add(nodeId);
        }
      }
      return next;
    });
  }, [mode, outline]);

  const toggleExpand = (nodeId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  if (!open) return null;

  const groups: Array<{
    key: 'trunk' | 'branch';
    label: string;
    items: TreeNode[];
  }> = (
    [
      { key: 'trunk' as const, label: `🪵 核心树干（${trunkNodes.length}）`, items: trunkNodes },
      { key: 'branch' as const, label: `🌿 实战分枝（${branchNodes.length}）`, items: branchNodes },
    ]
  ).filter((g) => g.items.length > 0);

  const innerContent = (
    <>
      <div className="course-outline-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <BookOpen size={15} color="var(--green)" style={{ flex: 'none' }} />
          <strong style={{ fontSize: 13.5, color: 'var(--green-d)', whiteSpace: 'nowrap' }}>
            课程目录
          </strong>
          {totalGenerated > 0 && (
            <span className="badge green" style={{ fontSize: 10.5, padding: '0 6px' }}>
              已生成 {totalGenerated} 节
            </span>
          )}
        </div>
        <button
          type="button"
          className="btn ghost icon-only"
          title={isWide ? '隐藏左侧课程目录' : '关闭目录'}
          onClick={onClose}
        >
          {isWide ? <PanelLeftClose size={15} /> : <X size={16} />}
        </button>
      </div>

      <div className="course-outline-body">
        {mode === 'digest' && digestAnchors.length > 0 && (
          <div className="course-outline-section">
            <div className="outline-title" style={{ padding: '2px 6px 4px', marginTop: 0 }}>
              本页导览
            </div>
            <div className="course-anchor-list">
              {digestAnchors.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="course-anchor-btn"
                  onClick={() => {
                    onSelectDigestAnchor?.(a.id);
                    if (!isWide) onClose();
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {a.label}
                  </span>
                  {a.badge && (
                    <span className="muted" style={{ fontSize: 11, flex: 'none' }}>
                      {a.badge}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {groups.map((group) => (
          <div key={group.key} className="course-outline-section">
            <div className="outline-title" style={{ padding: '4px 6px 5px', marginTop: 2 }}>
              {group.label}
            </div>
            {group.items.map((n, idx) => {
              const isCurrent = n.id === activeNodeId;
              const nodeLessons = lessonsByNode[n.id] ?? [];
              const hasLessons = nodeLessons.length > 0;
              const isExpanded = expandedNodes.has(n.id);
              const prog = hasLessons
                ? {
                    completed: nodeLessons.filter((l) => l.status === 'completed').length,
                    generated: nodeLessons.filter((l) => l.hasContent).length,
                    total: nodeLessons.length,
                  }
                : nodeLessonProgress[n.id]
                  ? {
                      completed: nodeLessonProgress[n.id].completed,
                      generated: nodeLessonProgress[n.id].completed,
                      total: nodeLessonProgress[n.id].total,
                    }
                  : null;
              const parentTrunkName =
                n.nodeType === 'branch' && n.parentId
                  ? trunkTitleById.get(n.parentId) ?? null
                  : null;

              return (
                <div key={n.id} className="course-node-block">
                  <div className={`course-node-row ${isCurrent ? 'active' : ''}`}>
                    {hasLessons ? (
                      <button
                        type="button"
                        className="course-expand-btn"
                        aria-label={isExpanded ? '收起微课列表' : '展开微课列表'}
                        onClick={(e) => toggleExpand(n.id, e)}
                      >
                        {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </button>
                    ) : (
                      <span className="course-expand-spacer">
                        {activeSyllabusNodeIds.has(n.id) ? (
                          <Loader2 size={11} className="spin" color="var(--green)" />
                        ) : (
                          <span className={`health-dot ${n.feynmanPassed ? 'solid' : 'stale'}`} />
                        )}
                      </span>
                    )}

                    <button
                      type="button"
                      className="course-node-btn"
                      title={
                        mode === 'digest'
                          ? `进入「${n.title}」伴读微课`
                          : `切换到「${n.title}」`
                      }
                      onClick={() => {
                        onSelectNode(n.id);
                        if (!isWide && !isCurrent) onClose();
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span className="course-node-title">
                          {idx + 1}. {n.title}
                        </span>
                        {parentTrunkName && (
                          <span className="course-node-sub">↳ {parentTrunkName}</span>
                        )}
                      </div>
                      {prog && prog.total > 0 ? (
                        <span
                          className="course-node-stat"
                          title={`已学透 ${prog.completed} / 已生成 ${prog.generated} / 共 ${prog.total} 节`}
                        >
                          {prog.completed}/{prog.total}
                        </span>
                      ) : mode === 'digest' ? (
                        <ArrowRight size={12} className="course-node-arrow" />
                      ) : null}
                    </button>
                  </div>

                  {hasLessons && isExpanded && (
                    <div className="course-lesson-list">
                      {nodeLessons.map((les, li) => {
                        const isLessonActive = isCurrent && les.id === activeLessonId;
                        return (
                          <button
                            key={les.id}
                            type="button"
                            className={`course-lesson-item ${isLessonActive ? 'active' : ''} ${
                              les.hasContent ? 'ready' : 'outlined'
                            }`}
                            title={
                              les.hasContent
                                ? `已生成：${les.title}`
                                : `点击自动精讲：${les.title}`
                            }
                            onClick={() => {
                              onSelectLesson(n.id, les.id);
                              if (!isWide) onClose();
                            }}
                          >
                            <span className={`course-lesson-dot ${les.status}`}>
                              {activeLessonIds.has(les.id) ? (
                                <Loader2 size={10} className="spin" />
                              ) : les.status === 'completed' ? (
                                <Check size={10} strokeWidth={3} />
                              ) : (
                                String(li + 1).padStart(2, '0')
                              )}
                            </span>
                            <span className="course-lesson-title">{les.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="course-outline-foot">
        {generationJob && (
          <div className="course-outline-batch">
            {generationJob.isRunning ? (
              <div className="course-outline-running-pill">
                <Loader2 size={12} className="spin" color="var(--green)" style={{ flex: 'none' }} />
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {generationJob.job?.mode === 'outline_all'
                    ? `补齐目录 ${generationJob.coverage?.outlinedNodes ?? 0}/${generationJob.coverage?.totalStudyNodes ?? 0}`
                    : `后台生成 ${generationJob.coverage?.generatedLessons ?? 0}/${generationJob.coverage?.totalLessons ?? 0} 节`}
                  {(generationJob.job?.failedCount ?? 0) > 0
                    ? ` · ${generationJob.job?.failedCount}失败`
                    : ''}
                </span>
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 11.5, flex: 'none' }}
                  disabled={generationJob.busyAction !== null}
                  onClick={() => generationJob.pauseJob()}
                >
                  暂停
                </button>
              </div>
            ) : hasRemainingToPrep ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <button
                  type="button"
                  className="btn sm"
                  style={{
                    width: '100%',
                    justifyContent: 'center',
                    borderColor: '#BDD5BF',
                    background: 'var(--green-xl)',
                    color: 'var(--green-d)',
                  }}
                  disabled={generationJob.busyAction !== null}
                  title="后台以 2 路并发一键补齐全部剩余目录与微课正文（支持随时暂停与断点续跑）"
                  onClick={() => generationJob.startJob('full_all')}
                >
                  <Sparkles size={12.5} />
                  <span>
                    生成全部剩余课程
                    {remainingOutlinedCount > 0 || missingSyllabusCount > 0
                      ? ` (${
                          missingSyllabusCount > 0 && remainingOutlinedCount > 0
                            ? `${remainingOutlinedCount}节+${missingSyllabusCount}模块`
                            : remainingOutlinedCount > 0
                              ? `余${remainingOutlinedCount}节`
                              : `${missingSyllabusCount}模块`
                        })`
                      : ''}
                  </span>
                </button>
                {hasMissingSyl && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    style={{ width: '100%', justifyContent: 'center', fontSize: 11.8 }}
                    disabled={generationJob.busyAction !== null}
                    title="仅补齐所有尚未排课模块的目录列表，正文仍按需生成"
                    onClick={() => generationJob.startJob('outline_all')}
                  >
                    <Layers size={12} /> 仅补齐完整目录 ({missingSyllabusCount} 模块)
                  </button>
                )}
              </div>
            ) : null}
          </div>
        )}
        {onOpenExport && (
          <button
            type="button"
            className="btn sm primary"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => {
              if (!isWide) onClose();
              onOpenExport();
            }}
          >
            <Download size={13} /> 导出离线课程书 HTML
          </button>
        )}
        <button
          type="button"
          className="btn sm"
          style={{ width: '100%', justifyContent: 'center' }}
          onClick={() => {
            if (!isWide) onClose();
            onSwitchToPanorama();
          }}
        >
          <MapIcon size={13} /> 完整七步法工作台
        </button>
      </div>
    </>
  );

  if (isWide) {
    return (
      <aside
        className={`course-outline-sidebar${hasHairline ? ' with-hairline' : ''}`}
        aria-label="课程目录"
      >
        {innerContent}
      </aside>
    );
  }

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-panel left course-outline-drawer"
        aria-label="课程目录"
        onClick={(e) => e.stopPropagation()}
      >
        {innerContent}
      </aside>
    </div>
  );
};
