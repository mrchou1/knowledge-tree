import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Globe,
  LayoutList,
  Leaf,
  Lightbulb,
  ListTree,
  Map as MapIcon,
  MessageCircle,
  Mic,
  MoreHorizontal,
  NotebookPen,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  type AISettingsPublic,
  type CognitiveLevel,
  type LessonGlossaryTerm,
  type LessonLevel,
  type NodeLesson,
  type TreeCourseOutline,
  type TreeDetail,
  type TreeNode,
} from '../../shared/types';
import { api } from '../api/client';
import {
  CourseOutlineSidebar,
  useCourseOutlineLayout,
} from '../components/CourseOutlineSidebar';
import { ExportModal } from '../components/ExportModal';
import { MarkdownView } from '../components/MarkdownView';
import { CoachPanel } from '../components/CoachPanel';
import { VoiceFeynman } from '../components/VoiceFeynman';
import { SourceReaderDrawer } from '../components/SourceReaderDrawer';
import { RedTeamAuditCard } from '../components/RedTeamAuditCard';
import { NotebookPanel } from '../components/NotebookPanel';
import { SelectionPopover } from '../components/SelectionPopover';
import { GenerationJobBanner } from '../components/GenerationJobBanner';
import { useToast } from '../components/Toast';
import type { TreeNotebookController } from '../hooks/useTreeNotebook';
import type { TreeGenerationJobController } from '../hooks/useTreeGenerationJob';
import { useTextHighlights } from '../utils/textHighlight';

interface ImmersiveStudyViewProps {
  detail: TreeDetail;
  initialNodeId?: string | null;
  initialLessonId?: string | null;
  settings: AISettingsPublic | null;
  notebook: TreeNotebookController;
  generationJob: TreeGenerationJobController;
  nodeLessonProgress?: Record<string, { completed: number; total: number }>;
  onDetailChange: (d: TreeDetail) => void;
  onBackHome: () => void;
  onOpenDigest?: () => void;
  onSwitchToPanorama: (focusNodeId?: string | null) => void;
  onOpenSettings: () => void;
}

const LETTERS = ['A', 'B', 'C', 'D'];
const SPEEDS = [1, 1.25, 1.5] as const;

function stripMarkdownForSpeech(md: string): string {
  return md
    .replace(/```mermaid[\s\S]*?```/gi, '（此处有一张逻辑图解，请查看屏幕）')
    .replace(/```(?:math|latex|tex)[\s\S]*?```/gi, '（此处有一个数学公式，请查看屏幕）')
    .replace(/```[\s\S]*?```/g, '（此处有一段代码示例，请查看屏幕）')
    .replace(/\$\$[\s\S]*?\$\$/g, '（此处有一个数学公式）')
    .replace(/\\\[[\s\S]*?\\\]/g, '（此处有一个数学公式）')
    .replace(
      /^:::\s*(?:think|recall)\s*(.*)\n([\s\S]*?)^:::\s*$/gim,
      (_m, q: string, body: string) => `先想三秒，${q.trim()}。参考思路：${body.trim()}。`,
    )
    .replace(/\\\(([^)]+)\\\)/g, '公式')
    .replace(/\[C\d+(?:\s*[,，、]\s*C?\d+)*\]/gi, '')
    .replace(/\|[-:\s|]+\|/g, '')
    .replace(/\|/g, '，')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[#>*\-\d.、\s]+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/[。，]{2,}/g, '。')
    .trim();
}

export const ImmersiveStudyView: React.FC<ImmersiveStudyViewProps> = ({
  detail,
  initialNodeId = null,
  initialLessonId = null,
  settings,
  notebook,
  generationJob,
  nodeLessonProgress = {},
  onDetailChange,
  onBackHome,
  onOpenDigest,
  onSwitchToPanorama,
  onOpenSettings,
}) => {
  const { notify } = useToast();
  const sources = detail.sources ?? [];
  const hasSources = detail.tree.treeKind === 'source' || sources.length > 0;

  // Ordered sequence of learnable nodes: Trunks first, then Branches (focus first)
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
  const studyNodes = useMemo(() => [...trunkNodes, ...branchNodes], [trunkNodes, branchNodes]);

  const [activeNodeId, setActiveNodeId] = useState<string | null>(() => {
    if (initialNodeId && studyNodes.some((n) => n.id === initialNodeId)) return initialNodeId;
    return (
      studyNodes.find((n) => n.nodeType === 'trunk' && !n.feynmanPassed)?.id ??
      studyNodes[0]?.id ??
      null
    );
  });

  // Sync ONLY when switching to a different tree or receiving a fresh explicit initialNodeId prop
  useEffect(() => {
    if (initialNodeId && studyNodes.some((n) => n.id === initialNodeId)) {
      setActiveNodeId(initialNodeId);
    } else {
      setActiveNodeId(
        studyNodes.find((n) => n.nodeType === 'trunk' && !n.feynmanPassed)?.id ??
          studyNodes[0]?.id ??
          null,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.tree.id, initialNodeId]);

  // Guard only if the currently selected node was removed from the tree
  useEffect(() => {
    if (activeNodeId && !studyNodes.some((n) => n.id === activeNodeId)) {
      setActiveNodeId(studyNodes[0]?.id ?? null);
    }
  }, [studyNodes, activeNodeId]);

  const activeNode: TreeNode | null = useMemo(
    () => studyNodes.find((n) => n.id === activeNodeId) ?? studyNodes[0] ?? null,
    [studyNodes, activeNodeId],
  );

  const activeNodeIdx = activeNode ? studyNodes.findIndex((n) => n.id === activeNode.id) : -1;
  const activeGroupLabel = useMemo(() => {
    if (!activeNode) return '';
    if (activeNode.nodeType === 'trunk') {
      const idx = trunkNodes.findIndex((n) => n.id === activeNode.id);
      return `树干 ${idx + 1}/${trunkNodes.length}`;
    }
    const idx = branchNodes.findIndex((n) => n.id === activeNode.id);
    return `分枝 ${idx + 1}/${branchNodes.length}`;
  }, [activeNode, trunkNodes, branchNodes]);
  const nextNode =
    activeNodeIdx >= 0 && activeNodeIdx < studyNodes.length - 1
      ? studyNodes[activeNodeIdx + 1]
      : null;

  // Lessons state for active node
  const [lessons, setLessons] = useState<NodeLesson[]>([]);
  const [activeLessonId, setActiveLessonId] = useState<string | null>(initialLessonId);
  const [loadingLessons, setLoadingLessons] = useState(true);
  const [busyMessage, setBusyMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Preferences: inherit from node override -> tree cognitiveLevel -> settings default!
  const inheritedLevel = cognitiveToLessonLevel(
    activeNode?.cognitiveOverride ?? detail.tree.cognitiveLevel,
  );
  const [level, setLevel] = useState<LessonLevel>(inheritedLevel);
  const [useWebSearch, setUseWebSearch] = useState<boolean>(settings?.webSearchEnabled ?? true);
  const [showLessonMenu, setShowLessonMenu] = useState(false);
  const lessonMenuRef = useRef<HTMLDivElement | null>(null);
  const [showAddCustom, setShowAddCustom] = useState(false);

  useEffect(() => {
    if (!showLessonMenu) return;
    const onDown = (e: MouseEvent) => {
      if (lessonMenuRef.current && !lessonMenuRef.current.contains(e.target as Node)) {
        setShowLessonMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowLessonMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showLessonMenu]);
  const [customTitle, setCustomTitle] = useState('');

  // Drawers, sidebar & inline verification
  const outlineLayout = useCourseOutlineLayout();
  const [courseOutline, setCourseOutline] = useState<TreeCourseOutline | null>(null);
  const pendingLessonIdRef = useRef<string | null>(initialLessonId);
  const [showExport, setShowExport] = useState(false);
  const [showCoachDrawer, setShowCoachDrawer] = useState(false);
  const [showSourceDrawer, setShowSourceDrawer] = useState(false);
  const [sourceDrawerChunkIds, setSourceDrawerChunkIds] = useState<string[]>([]);
  const [pendingCoachPrompt, setPendingCoachPrompt] = useState<string | null>(null);
  const [showFeynman, setShowFeynman] = useState(false);

  const refreshCourseOutline = useCallback(() => {
    api
      .getTreeCourseOutline(detail.tree.id)
      .then((res) => setCourseOutline(res))
      .catch(() => {});
  }, [detail.tree.id]);

  useEffect(() => {
    refreshCourseOutline();
  }, [refreshCourseOutline, detail.nodes.length, generationJob.revision]);

  // Live-sync current node lessons when background batch job completes an item for this node
  useEffect(() => {
    const item = generationJob.lastCompletedItem;
    if (!item || !item.ok || !activeNode) return;
    if (item.nodeId !== activeNode.id) return;
    api
      .listLessons(activeNode.id)
      .then((list) => {
        setLessons(list);
        if (!activeLessonId && list.length > 0) {
          setActiveLessonId(list[0].id);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generationJob.lastCompletedItem?.at, activeNode?.id]);

  useEffect(() => {
    pendingLessonIdRef.current = initialLessonId;
  }, [initialLessonId]);

  // Interactions + Adaptive Streak Nudge
  const [answeringQuiz, setAnsweringQuiz] = useState(false);
  const [autoPrunedNotice, setAutoPrunedNotice] = useState(false);
  const [beginnerPassStreak, setBeginnerPassStreak] = useState(0);
  const [nudgeDismissed, setNudgeDismissed] = useState(false);
  const [harvestingId, setHarvestingId] = useState<string | null>(null);
  const proseRef = useRef<HTMLDivElement | null>(null);
  const autoCollapsedOutlineRef = useRef(false);

  // Mutual exclusivity between right Notebook and right AI Coach Drawer + narrow-screen auto-collapse of left outline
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

  // V5.2 Glossary tooltip preference (L1/L2 enabled by default, L3 always hidden) & Manual Red-Team audit
  const [glossaryEnabled, setGlossaryEnabled] = useState(true);
  const [auditingLessonId, setAuditingLessonId] = useState<string | null>(null);
  const [auditError, setAuditError] = useState('');
  const [pruningIssueId, setPruningIssueId] = useState<string | null>(null);
  const [auditExpandToken, setAuditExpandToken] = useState(0);
  const redTeamSectionRef = useRef<HTMLDivElement | null>(null);

  // Background preloading tracker
  const preloadingIdsRef = useRef<Set<string>>(new Set());
  const [preloadingNextId, setPreloadingNextId] = useState<string | null>(null);
  const autoStartedNodeRef = useRef<Set<string>>(new Set());

  // Native Web Speech TTS state
  const ttsSupported =
    typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  const [ttsState, setTtsState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [ttsRate, setTtsRate] = useState<(typeof SPEEDS)[number]>(1);

  const stopSpeech = useCallback(() => {
    if (ttsSupported) {
      window.speechSynthesis.cancel();
    }
    setTtsState('idle');
  }, [ttsSupported]);

  useEffect(() => {
    return () => {
      if (ttsSupported) window.speechSynthesis.cancel();
    };
  }, [ttsSupported]);

  useEffect(() => {
    setLevel(
      cognitiveToLessonLevel(activeNode?.cognitiveOverride ?? detail.tree.cognitiveLevel),
    );
  }, [activeNode?.id, activeNode?.cognitiveOverride, detail.tree.cognitiveLevel]);

  useEffect(() => {
    if (settings) {
      setUseWebSearch(settings.webSearchEnabled ?? true);
    }
  }, [settings?.webSearchEnabled]);

  // Load lessons when activeNode changes; auto-generate syllabus + Lesson 1 if completely empty!
  useEffect(() => {
    if (!activeNode) {
      setLessons([]);
      setLoadingLessons(false);
      return;
    }

    let cancelled = false;
    stopSpeech();
    setLoadingLessons(true);
    setErrorMsg('');
    setBusyMessage('');
    setShowFeynman(false);
    setAutoPrunedNotice(false);

    const loadOrAutoStart = async () => {
      try {
        let list = await api.listLessons(activeNode.id);
        if (cancelled) return;

        // Zero-click auto syllabus preparation for an empty node
        if (list.length === 0 && !autoStartedNodeRef.current.has(activeNode.id)) {
          autoStartedNodeRef.current.add(activeNode.id);
          setBusyMessage(`正在为「${activeNode.title}」编排零基础微课目录…`);
          const sylRes = await api.generateSyllabus(activeNode.id, {
            level,
            useWebSearch,
          });
          if (cancelled) return;
          list = sylRes.lessons;
        }

        setLessons(list);

        const preferredId = pendingLessonIdRef.current;
        pendingLessonIdRef.current = null;
        const targetLesson =
          (preferredId && list.find((l) => l.id === preferredId)) ||
          list.find((l) => l.status === 'generated') ||
          list.find((l) => l.status === 'outlined') ||
          list[0] ||
          null;

        setActiveLessonId(targetLesson?.id ?? null);
        setLoadingLessons(false);

        // Zero-click auto-generate the active lesson if it is still outlined!
        if (targetLesson && targetLesson.status === 'outlined') {
          setBusyMessage(`AI 讲师正在为你精讲《${targetLesson.title}》…`);
          try {
            const gen = await api.generateLesson(targetLesson.id, { level, useWebSearch });
            if (!cancelled) {
              setLessons((prev) => prev.map((l) => (l.id === gen.lesson.id ? gen.lesson : l)));
              setBusyMessage('');
              refreshCourseOutline();
            }
          } catch (err) {
            if (!cancelled) {
              setBusyMessage('');
              setErrorMsg(err instanceof Error ? err.message : String(err));
            }
          }
        } else {
          setBusyMessage('');
          refreshCourseOutline();
        }
      } catch (err) {
        if (!cancelled) {
          setLoadingLessons(false);
          setBusyMessage('');
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
    };

    loadOrAutoStart();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNode?.id]);

  const activeLesson = useMemo(
    () => lessons.find((l) => l.id === activeLessonId) ?? lessons[0] ?? null,
    [lessons, activeLessonId],
  );
  const activeLessonIdx = activeLesson ? lessons.findIndex((l) => l.id === activeLesson.id) : -1;
  const nextLesson =
    activeLessonIdx >= 0 && activeLessonIdx < lessons.length - 1
      ? lessons[activeLessonIdx + 1]
      : null;

  // Stop speech when switching lessons
  useEffect(() => {
    stopSpeech();
    setAutoPrunedNotice(false);
    setAuditError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [activeLesson?.id, stopSpeech]);

  const activeLessonHighlights = useMemo(
    () =>
      activeLesson
        ? notebook.highlights.filter(
            (h) => h.targetType === 'lesson' && h.targetId === activeLesson.id,
          )
        : [],
    [activeLesson, notebook.highlights],
  );

  const proseContentKey = `${activeLesson?.id ?? ''}:${activeLesson?.updatedAt ?? ''}:${
    activeLesson?.contentMd?.length ?? 0
  }:${glossaryEnabled}`;

  useTextHighlights(proseRef, activeLessonHighlights, proseContentKey);

  // Background silent preloading of the NEXT lesson for 0-second transition!
  // Skip when a full_all server batch job is already orchestrating this tree.
  useEffect(() => {
    if (generationJob.isRunning && generationJob.job?.mode === 'full_all') return;
    if (!activeLesson || activeLesson.status === 'outlined') return;
    if (!nextLesson || nextLesson.status !== 'outlined') return;
    if (preloadingIdsRef.current.has(nextLesson.id)) return;

    preloadingIdsRef.current.add(nextLesson.id);
    setPreloadingNextId(nextLesson.id);

    api
      .generateLesson(nextLesson.id, { level, useWebSearch })
      .then((res) => {
        setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
        refreshCourseOutline();
        generationJob.refresh().catch(() => {});
      })
      .catch(() => {
        // Silent fail; user can still generate on click
        preloadingIdsRef.current.delete(nextLesson.id);
      })
      .finally(() => {
        setPreloadingNextId((cur) => (cur === nextLesson.id ? null : cur));
      });
  }, [
    activeLesson?.id,
    activeLesson?.status,
    nextLesson?.id,
    nextLesson?.status,
    level,
    useWebSearch,
    generationJob.isRunning,
    generationJob.job?.mode,
    generationJob.refresh,
    refreshCourseOutline,
  ]);

  const selectAndEnsureLesson = async (lesson: NodeLesson) => {
    setActiveLessonId(lesson.id);
    if (!outlineLayout.isWide) outlineLayout.setOpen(false);
    setErrorMsg('');
    if (lesson.status === 'outlined' && !preloadingIdsRef.current.has(lesson.id)) {
      setBusyMessage(`AI 讲师正在为你精讲《${lesson.title}》…`);
      try {
        const res = await api.generateLesson(lesson.id, { level, useWebSearch });
        setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
        refreshCourseOutline();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyMessage('');
      }
    }
  };

  const handleSelectSidebarLesson = (nodeId: string, lessonId: string) => {
    if (activeNode && nodeId === activeNode.id) {
      const found = lessons.find((l) => l.id === lessonId);
      if (found) {
        selectAndEnsureLesson(found);
      }
      return;
    }
    pendingLessonIdRef.current = lessonId;
    setActiveNodeId(nodeId);
  };

  const levelName = (lv: LessonLevel): string => {
    if (lv === 'advanced') return '专家深研';
    if (lv === 'intermediate') return '略知一二';
    return '零基础';
  };

  const handleRegenerateLesson = async (overrideLevel?: LessonLevel, saveNodeOverride = false) => {
    if (!activeLesson || !activeNode) return;
    const targetLevel = overrideLevel ?? level;
    setLevel(targetLevel);
    setShowLessonMenu(false);
    setErrorMsg('');
    setBusyMessage(`正在按「${levelName(targetLevel)}」重新精讲《${activeLesson.title}》…`);
    try {
      if (saveNodeOverride) {
        const nextCog: CognitiveLevel = lessonToCognitiveLevel(targetLevel);
        await api.updateNode(activeNode.id, { cognitiveOverride: nextCog });
      }
      const res = await api.generateLesson(activeLesson.id, {
        level: targetLevel,
        useWebSearch,
      });
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      if (saveNodeOverride) {
        onDetailChange(await api.getTree(detail.tree.id));
      }
      notify(`📖 已切换为「${levelName(targetLevel)}」并更新本节讲义`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage('');
    }
  };

  const handleShiftDepth = async (dir: 'up' | 'down') => {
    const order: LessonLevel[] = ['beginner', 'intermediate', 'advanced'];
    const curIdx = order.indexOf(activeLesson?.level ?? level);
    const nextIdx =
      dir === 'up' ? Math.min(order.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
    if (nextIdx === curIdx) return;
    await handleRegenerateLesson(order[nextIdx], true);
  };

  const handleAddCustomLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNode || !customTitle.trim()) return;
    const created = await api.createLesson(activeNode.id, {
      title: customTitle.trim(),
      level,
    });
    setLessons((prev) => [...prev, created]);
    setCustomTitle('');
    setShowAddCustom(false);
    setShowLessonMenu(false);
    await selectAndEnsureLesson(created);
  };

  const handleAnswerQuiz = async (idx: number) => {
    if (!activeLesson || answeringQuiz) return;
    setAnsweringQuiz(true);
    try {
      const res = await api.answerLessonQuiz(activeLesson.id, idx);
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      const refreshed = await api.getTree(detail.tree.id);
      onDetailChange(refreshed);
      if (res.passed) {
        notify('🎉 答对了！本节已标记学透');
        if ((activeLesson.level ?? level) === 'beginner') {
          setBeginnerPassStreak((s) => s + 1);
        }
      } else {
        setBeginnerPassStreak(0);
        setAutoPrunedNotice(Boolean(res.autoPruned));
        notify(
          res.autoPruned
            ? '已对照解析，盲点已悄悄记入「07 修剪」待复盘'
            : '已记录答案，对照讲师解析把盲点补上',
          'gold',
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAnsweringQuiz(false);
    }
  };

  const handleHarvestLeaf = async (takeawayId: string) => {
    if (!activeLesson || !activeNode) return;
    setHarvestingId(takeawayId);
    try {
      const res = await api.harvestLessonLeaf(activeLesson.id, takeawayId);
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      onDetailChange(res.detail);
      notify(`🍃 已挂入「${activeNode.title}」`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setHarvestingId(null);
    }
  };

  const handleHarvestSelection = async (quoteText: string) => {
    if (!quoteText || !activeNode) return;
    await api.createNode(detail.tree.id, {
      nodeType: 'leaf',
      title: quoteText.split(/[。！？\n]/)[0].slice(0, 36),
      summary: quoteText.slice(0, 360),
      example: activeLesson ? `摘自微课《${activeLesson.title}》` : '',
      parentId: activeNode.id,
      thisWeekFocus: true,
      mastery: 'partial',
    });
    onDetailChange(await api.getTree(detail.tree.id));
    notify(`🍃 已摘为叶子并挂入「${activeNode.title}」`);
  };

  const handleCiteChunk = useCallback(
    (chunkNum: number) => {
      if (!hasSources) return;
      const ids = activeLesson?.sourceChunkIds ?? [];
      const exactId = ids[chunkNum - 1];
      setSourceDrawerChunkIds(exactId ? [exactId] : ids);
      setShowSourceDrawer(true);
    },
    [hasSources, activeLesson?.sourceChunkIds],
  );

  const openCoachWith = (prompt: string) => {
    if (notebook.isOpen) notebook.setIsOpen(false);
    setPendingCoachPrompt(prompt);
    setShowCoachDrawer(true);
  };

  const handleAskGlossaryTerm = useCallback(
    (term: LessonGlossaryTerm) => {
      openCoachWith(
        `我在微课《${activeLesson?.title ?? ''}》里看到术语「${term.term}」（白话卡解释：${term.plain}）。请结合我的项目再举 1 个具体正反例帮我彻底吃透它。`,
      );
    },
    [activeLesson?.title],
  );

  const handleRunRedTeamAudit = async (force = true) => {
    if (!activeLesson || auditingLessonId === activeLesson.id) return;
    const targetId = activeLesson.id;
    setAuditingLessonId(targetId);
    setAuditError('');
    setAuditExpandToken((t) => t + 1);
    try {
      const res = await api.auditLessonRedTeam(targetId, { force });
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      notify(
        res.audit.verdict === 'solid'
          ? `🛡️ 红队体检通过（严谨度 ${res.audit.confidenceScore} 分）`
          : `🛡️ 红队体检完成：发现 ${res.audit.issues.length} 处需留意要点`,
        res.audit.verdict === 'flawed' ? 'brick' : res.audit.verdict === 'caution' ? 'gold' : 'green',
      );
      window.setTimeout(() => {
        redTeamSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 80);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuditingLessonId((cur) => (cur === targetId ? null : cur));
    }
  };

  const handlePruneRedTeamIssue = async (issueId: string) => {
    if (!activeLesson || pruningIssueId) return;
    setPruningIssueId(issueId);
    try {
      const res = await api.pruneRedTeamIssue(activeLesson.id, issueId);
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      onDetailChange(res.detail);
      notify('✂️ 已收入「07 修剪」待复盘');
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : String(err));
    } finally {
      setPruningIssueId(null);
    }
  };

  // Native TTS play/pause/rate
  const startSpeech = (rateOverride?: (typeof SPEEDS)[number]) => {
    if (!ttsSupported || !activeLesson) return;
    const rate = rateOverride ?? ttsRate;
    window.speechSynthesis.cancel();
    const parts = [
      `第${activeLessonIdx + 1}节，${activeLesson.title}。`,
      stripMarkdownForSpeech(activeLesson.contentMd),
      activeLesson.projectExample
        ? `贴合你项目的落地案例：${stripMarkdownForSpeech(activeLesson.projectExample)}`
        : '',
      activeLesson.misconception
        ? `初学者一号误区排雷：${stripMarkdownForSpeech(activeLesson.misconception)}`
        : '',
    ]
      .filter(Boolean)
      .join('。');

    const utter = new SpeechSynthesisUtterance(parts);
    utter.lang = 'zh-CN';
    utter.rate = rate;
    utter.onend = () => setTtsState('idle');
    utter.onerror = () => setTtsState('idle');
    window.speechSynthesis.speak(utter);
    setTtsState('playing');
  };

  const togglePlayPauseSpeech = () => {
    if (!ttsSupported) return;
    if (ttsState === 'idle') {
      startSpeech();
    } else if (ttsState === 'playing') {
      window.speechSynthesis.pause();
      setTtsState('paused');
    } else {
      window.speechSynthesis.resume();
      setTtsState('playing');
    }
  };

  const cycleSpeechRate = () => {
    const next = SPEEDS[(SPEEDS.indexOf(ttsRate) + 1) % SPEEDS.length];
    setTtsRate(next);
    if (ttsState !== 'idle') {
      startSpeech(next);
    }
  };

  const estimatedMinutes = useMemo(() => {
    if (!activeLesson?.contentMd) return 3;
    const chars = activeLesson.contentMd.length + (activeLesson.projectExample?.length ?? 0);
    return Math.max(2, Math.min(8, Math.round(chars / 260)));
  }, [activeLesson]);

  // Empty tree fallback (e.g., user created tree via step-by-step and hasn't added trunks yet)
  if (!activeNode) {
    return (
      <div className="immersive-shell">
        <header className="immersive-topbar">
          <button type="button" className="btn ghost sm" onClick={onBackHome}>
            <ArrowLeft size={15} /> 森林
          </button>
          <span style={{ fontWeight: 700, fontSize: 15 }}>{detail.tree.title}</span>
          <button type="button" className="btn sm primary" onClick={() => onSwitchToPanorama(null)}>
            <MapIcon size={14} /> 进入全景工作台
          </button>
        </header>
        <main className="immersive-main">
          <div className="card green-tint" style={{ padding: 28, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
            <Sparkles size={28} color="var(--green)" />
            <h2 style={{ fontSize: 22 }}>这棵树还没有立起核心树干</h2>
            <p className="muted" style={{ maxWidth: 440 }}>
              点击进入全景工作台，用「01 根」的「AI 规划学习内容」或手动立起 3–5 根树干后，即可开启沉浸式微课学习。
            </p>
            <button type="button" className="btn primary" onClick={() => onSwitchToPanorama(null)}>
              <MapIcon size={15} /> 去全景工作台立起树干
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="immersive-shell">
      {/* Ultra-minimal 3-group Topbar (zero clutter!) */}
      <header className="immersive-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
          <button type="button" className="btn ghost sm" onClick={onBackHome} style={{ padding: '5px 8px' }}>
            <ArrowLeft size={15} /> <span>森林</span>
          </button>
          {(!outlineLayout.open || !outlineLayout.isWide) && (
            <button
              type="button"
              className="btn ghost sm"
              style={{ padding: '5px 8px' }}
              title="展开左侧课程目录"
              onClick={outlineLayout.toggleOpen}
            >
              <PanelLeftOpen size={15} /> <span className="desktop-only">目录</span>
            </button>
          )}
        </div>

        <button
          type="button"
          className="immersive-crumb"
          title={outlineLayout.open ? '收起课程目录' : '展开课程目录切换树干或课时'}
          onClick={outlineLayout.toggleOpen}
        >
          <ListTree size={14} color="var(--green)" style={{ flex: 'none' }} />
          <span className="immersive-crumb-text">
            <b>{detail.tree.title}</b>
            <span className="muted">
              {' '}
              · {activeGroupLabel}
              {lessons.length > 0 && activeLessonIdx >= 0
                ? ` · 第 ${activeLessonIdx + 1}/${lessons.length} 节`
                : ''}
            </span>
          </span>
          <ChevronDown size={14} style={{ flex: 'none', opacity: 0.65 }} />
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
          {hasSources && onOpenDigest && (
            <button
              type="button"
              className="btn ghost sm desktop-only"
              title="回到一页式核心观点与全文总结"
              onClick={onOpenDigest}
            >
              <LayoutList size={14} /> <span>总览</span>
            </button>
          )}
          {hasSources && (
            <button
              type="button"
              className={`btn ghost sm ${showSourceDrawer ? 'primary' : ''}`}
              title="对照查阅已上传的原文切片与章节"
              onClick={() => {
                setSourceDrawerChunkIds([]);
                setShowSourceDrawer((v) => !v);
              }}
            >
              <FileText size={14} /> <span>原文</span>
            </button>
          )}
          <button
            type="button"
            className="btn ghost sm desktop-only"
            title="导出完整离线课程书 HTML"
            onClick={() => setShowExport(true)}
          >
            <Download size={14} /> <span>导出</span>
          </button>
          <button
            type="button"
            className="btn ghost sm desktop-only"
            title="切换回完整七步法工作台（活树、语义图谱、收集箱、导出等）"
            onClick={() => onSwitchToPanorama(activeNode.id)}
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
            className={`btn sm ${showCoachDrawer ? 'primary' : ''}`}
            title="呼出右侧 AI 私教（已关联本节讲义）"
            onClick={() => {
              if (!showCoachDrawer && notebook.isOpen) notebook.setIsOpen(false);
              setShowCoachDrawer((v) => !v);
            }}
          >
            <MessageCircle size={14} /> <span>私教</span>
          </button>
        </div>
      </header>

      {/* Thin top progress hairline */}
      {lessons.length > 0 && (
        <div className="immersive-hairline">
          <div
            className="immersive-hairline-fill"
            style={{
              width: `${Math.round(
                ((lessons.filter((l) => l.status === 'completed').length || (activeLessonIdx + 1) * 0.35) /
                  lessons.length) *
                  100,
              )}%`,
            }}
          />
        </div>
      )}

      {/* Reader Layout: Optional Pinned Left Course Outline + Calm Centered 740px Reading Sanctuary */}
      <div className="reader-layout">
        <CourseOutlineSidebar
          detail={detail}
          mode="immersive"
          outline={courseOutline}
          activeNodeId={activeNode.id}
          activeLessonId={activeLesson?.id ?? null}
          activeNodeLessons={lessons}
          nodeLessonProgress={nodeLessonProgress}
          generationJob={generationJob}
          isWide={outlineLayout.isWide}
          open={outlineLayout.open}
          hasHairline={lessons.length > 0}
          onClose={() => outlineLayout.setOpen(false)}
          onSelectNode={(nodeId) => setActiveNodeId(nodeId)}
          onSelectLesson={handleSelectSidebarLesson}
          onSwitchToPanorama={() => onSwitchToPanorama(activeNode.id)}
          onOpenExport={() => setShowExport(true)}
        />

        <div className="reader-main-wrap">
          <main className="immersive-main">
        <GenerationJobBanner
          controller={generationJob}
          onOpenExport={() => setShowExport(true)}
        />

        {/* Node eyebrow + subtle "..." settings menu */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span className="badge green">
              {activeNode.nodeType === 'trunk' ? '核心树干' : '实战分枝'} · {activeNode.title}
            </span>
            <span className="badge" style={{ fontSize: 11.5 }}>
              {level === 'advanced' ? '🌲 专家深研' : level === 'intermediate' ? '🌿 略知一二' : '🌱 零基础'}
            </span>
            {activeLesson && activeLesson.status !== 'outlined' && (
              <span className="muted" style={{ fontSize: 12.5 }}>
                约 {estimatedMinutes} 分钟
              </span>
            )}
          </div>

          <div ref={lessonMenuRef} style={{ position: 'relative', flex: 'none' }}>
            <button
              type="button"
              className="btn ghost icon-only"
              title="课时偏好与更多操作"
              onClick={() => setShowLessonMenu((v) => !v)}
            >
              <MoreHorizontal size={17} />
            </button>
            {showLessonMenu && (
              <div className="immersive-popover" style={{ width: 256 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  本模块认知深度（可节点级覆盖）
                </div>
                <div className="seg-toggle" style={{ width: '100%', justifyContent: 'center', marginBottom: 8 }}>
                  <button
                    type="button"
                    style={{ flex: 1, padding: '4px 6px' }}
                    className={level === 'beginner' ? 'active' : ''}
                    onClick={() => setLevel('beginner')}
                  >
                    零基础
                  </button>
                  <button
                    type="button"
                    style={{ flex: 1, padding: '4px 6px' }}
                    className={level === 'intermediate' ? 'active' : ''}
                    onClick={() => setLevel('intermediate')}
                  >
                    略知一二
                  </button>
                  <button
                    type="button"
                    style={{ flex: 1, padding: '4px 6px' }}
                    className={level === 'advanced' ? 'active' : ''}
                    onClick={() => setLevel('advanced')}
                  >
                    专家深研
                  </button>
                </div>
                {hasSources ? (
                  <div
                    className="muted"
                    style={{
                      fontSize: 12,
                      marginBottom: 8,
                      padding: '5px 8px',
                      borderRadius: 8,
                      background: 'var(--bg2)',
                      lineHeight: 1.45,
                    }}
                  >
                    📚 文档深读模式默认锚定上传原文切片，不混入联网检索
                  </div>
                ) : (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12.5,
                      cursor: settings?.searchMode === 'off' ? 'not-allowed' : 'pointer',
                      opacity: settings?.searchMode === 'off' ? 0.65 : 1,
                      marginBottom: 8,
                    }}
                    title={
                      settings?.searchMode === 'off'
                        ? '已在「AI 设置」中全局关闭联网检索'
                        : '生成或重讲微课时联网查证最新资料'
                    }
                  >
                    <input
                      type="checkbox"
                      checked={settings?.searchMode === 'off' ? false : useWebSearch}
                      disabled={settings?.searchMode === 'off'}
                      onChange={(e) => setUseWebSearch(e.target.checked)}
                      style={{ accentColor: 'var(--green)' }}
                    />
                    {settings?.searchMode === 'off' ? '联网查证（已在设置全局关闭）' : '启用联网查证'}
                  </label>
                )}
                {lessonToCognitiveLevel(activeLesson?.level ?? level) !== 'expert' && (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12.5,
                      cursor: 'pointer',
                      marginBottom: 8,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={glossaryEnabled}
                      onChange={(e) => setGlossaryEnabled(e.target.checked)}
                      style={{ accentColor: 'var(--green)' }}
                    />
                    显示行内术语白话卡
                  </label>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => handleRegenerateLesson(level, true)}
                  >
                    <RefreshCw size={13} /> 按当前深度重讲并记住此模块
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => setShowAddCustom((v) => !v)}
                  >
                    <Plus size={13} /> 自定义加一节微课
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => {
                      setShowLessonMenu(false);
                      onSwitchToPanorama(activeNode.id);
                    }}
                  >
                    <MapIcon size={13} /> 切回完整七步法工作台
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => {
                      setShowLessonMenu(false);
                      setShowExport(true);
                    }}
                  >
                    <Download size={13} /> 导出离线课程书 HTML
                  </button>
                </div>
                {showAddCustom && (
                  <form onSubmit={handleAddCustomLesson} style={{ display: 'flex', gap: 5, marginTop: 8 }}>
                    <input
                      className="input"
                      style={{ fontSize: 12.5, padding: '5px 8px' }}
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                      placeholder="输入课时主题..."
                      autoFocus
                    />
                    <button type="submit" className="btn primary sm" disabled={!customTitle.trim()}>
                      加
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Loading / Auto-generation serene card */}
        {loadingLessons || busyMessage ? (
          <div
            className="card green-tint"
            style={{
              padding: '42px 24px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 12,
            }}
          >
            <Sparkles size={28} color="var(--green)" />
            <div style={{ fontFamily: 'var(--serif)', fontSize: 19, fontWeight: 700, color: 'var(--green-d)' }}>
              {busyMessage || '正在为你打开这一课…'}
            </div>
            <p className="muted" style={{ fontSize: 13.5, maxWidth: 420 }}>
              正在准备通俗生活类比、结构对比表与随堂 1 题；读完本节时，下一节会自动在后台静默备好。
            </p>
          </div>
        ) : errorMsg && (!activeLesson || activeLesson.status === 'outlined') ? (
          <div className="card brick-tint" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontWeight: 700, color: 'var(--brick)' }}>精讲加载遇到一点问题</div>
            <div style={{ fontSize: 13.5, color: 'var(--brick)' }}>{errorMsg}</div>
            <div>
              <button
                type="button"
                className="btn primary sm"
                onClick={() => activeLesson && selectAndEnsureLesson(activeLesson)}
              >
                <RefreshCw size={13} /> 重试精讲本节
              </button>
            </div>
          </div>
        ) : activeLesson ? (
          <article className="immersive-article">
            {/* Lesson Title + Compact Native TTS Bar */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h1 style={{ fontSize: 'clamp(22px, 3vw, 28px)', lineHeight: 1.32 }}>
                {activeLesson.title}
              </h1>
              {activeLesson.goal && (
                <p className="muted" style={{ fontSize: 14.5 }}>
                  本节目标：{activeLesson.goal}
                </p>
              )}

              {/* Compact Audio TTS + Grounding bar */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
                {ttsSupported && activeLesson.contentMd && (
                  <div className="tts-bar">
                    <button
                      type="button"
                      className={`btn sm ${ttsState === 'playing' ? 'primary' : ''}`}
                      onClick={togglePlayPauseSpeech}
                    >
                      {ttsState === 'playing' ? (
                        <>
                          <Pause size={13} /> 暂停朗读
                        </>
                      ) : ttsState === 'paused' ? (
                        <>
                          <Play size={13} /> 继续听课
                        </>
                      ) : (
                        <>
                          <Volume2 size={13} /> 语音听课
                        </>
                      )}
                    </button>
                    {ttsState !== 'idle' && (
                      <button type="button" className="btn ghost icon-only" title="停止朗读" onClick={stopSpeech}>
                        <Square size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn ghost sm"
                      style={{ fontSize: 11.5, padding: '3px 7px' }}
                      title="切换朗读语速"
                      onClick={cycleSpeechRate}
                    >
                      {ttsRate}x
                    </button>
                  </div>
                )}

                {activeLesson.usedWebSearch && (
                  <span className="badge green" style={{ fontSize: 11.5 }}>
                    <Globe size={11} /> 已联网查证
                  </span>
                )}
                {!activeLesson.usedWebSearch &&
                  (activeLesson.sourceChunkIds.length > 0 || activeLesson.searchNote.startsWith('📚')) && (
                    <button
                      type="button"
                      className="badge gold"
                      style={{ fontSize: 11.5, cursor: 'pointer' }}
                      onClick={() => {
                        setSourceDrawerChunkIds(activeLesson.sourceChunkIds);
                        setShowSourceDrawer(true);
                      }}
                    >
                      📚 锚定原文{activeLesson.sourceChunkIds.length > 0 ? ` (${activeLesson.sourceChunkIds.length}段)` : ''} · 点此对照
                    </button>
                  )}
                {!activeLesson.usedWebSearch &&
                  activeLesson.sourceChunkIds.length === 0 &&
                  !activeLesson.searchNote.startsWith('📚') && (
                    <span className="badge" style={{ fontSize: 11.5 }} title={activeLesson.searchNote}>
                      🧠 模型内建知识
                    </span>
                  )}
                {activeLesson.status === 'completed' && (
                  <span className="badge green" style={{ fontSize: 11.5 }}>
                    <Check size={11} /> 已学透
                  </span>
                )}

                {/* V5.2 On-Demand Red-Team Fact-Check Pill */}
                {activeLesson.status !== 'outlined' && (
                  <button
                    type="button"
                    className={`redteam-trigger-pill ${
                      auditingLessonId === activeLesson.id
                        ? 'busy'
                        : activeLesson.redTeamAudit
                          ? activeLesson.redTeamAudit.verdict
                          : ''
                    }`}
                    disabled={auditingLessonId === activeLesson.id}
                    title="让红队审校本节是否存在事实硬伤、隐含前提或公式代码漏洞"
                    onClick={() => {
                      if (activeLesson.redTeamAudit) {
                        setAuditExpandToken((t) => t + 1);
                        redTeamSectionRef.current?.scrollIntoView({
                          behavior: 'smooth',
                          block: 'center',
                        });
                      } else {
                        handleRunRedTeamAudit(true);
                      }
                    }}
                  >
                    {auditingLessonId === activeLesson.id ? (
                      <>
                        <ShieldAlert size={12} /> 红队体检中…
                      </>
                    ) : activeLesson.redTeamAudit ? (
                      activeLesson.redTeamAudit.verdict === 'solid' ? (
                        <>
                          <ShieldCheck size={12} /> 红队 {activeLesson.redTeamAudit.confidenceScore}分
                        </>
                      ) : (
                        <>
                          <ShieldAlert size={12} /> 红队 {activeLesson.redTeamAudit.issues.length}处提醒
                        </>
                      )
                    ) : (
                      <>
                        <ShieldCheck size={12} /> 红队体检
                      </>
                    )}
                  </button>
                )}

                {lessonToCognitiveLevel(activeLesson.level ?? level) !== 'expert' &&
                  glossaryEnabled &&
                  (activeLesson.glossary?.length ?? 0) > 0 && (
                    <span
                      className="muted"
                      style={{ fontSize: 11.5 }}
                      title="正文带绿色虚线下划线的术语可悬停或点击查看大白话解释"
                    >
                      · 含 {activeLesson.glossary.length} 个术语白话卡
                    </span>
                  )}

                {/* V5.0 One-Click Dynamic Depth Re-Calibration Pills */}
                <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 5, flexWrap: 'wrap' }}>
                  {(activeLesson.level ?? level) !== 'beginner' && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      style={{ fontSize: 11.8, padding: '3px 8px' }}
                      onClick={() => handleShiftDepth('down')}
                    >
                      太深 · 讲通俗点 ↙
                    </button>
                  )}
                  {(activeLesson.level ?? level) !== 'advanced' && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      style={{ fontSize: 11.8, padding: '3px 8px' }}
                      onClick={() => handleShiftDepth('up')}
                    >
                      太浅 · 上深度 ↗
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* V5.0 TL;DR Lead Strip (Scannable 1-2 sentence anchor to reduce reading fatigue!) */}
            {activeLesson.tldr && (
              <div className="lesson-tldr-strip">
                <span className="lesson-tldr-tag">核心结论</span>
                <span>{activeLesson.tldr}</span>
              </div>
            )}

            {/* Gentle Adaptive Streak Nudge */}
            {beginnerPassStreak >= 2 && !nudgeDismissed && (activeLesson.level ?? level) === 'beginner' && (
              <div className="card green-tint" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
                <span>你已经连续答对 {beginnerPassStreak} 节，上手很顺。要不要切换到「略知一二」，跳过基础科普直奔机制与易混点？</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn ghost sm" onClick={() => setNudgeDismissed(true)}>
                    先保持
                  </button>
                  <button
                    type="button"
                    className="btn primary sm"
                    onClick={() => {
                      setNudgeDismissed(true);
                      handleRegenerateLesson('intermediate', true);
                    }}
                  >
                    切到略知一二 ↗
                  </button>
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="card brick-tint" style={{ padding: '9px 12px', fontSize: 13, color: 'var(--brick)' }}>
                {errorMsg}
              </div>
            )}

            {/* Pure Lesson Reading Prose with Floating Selection Bubble & Safe Highlights */}
            <div ref={proseRef} className="immersive-prose">
              <div key={proseContentKey}>
                <MarkdownView
                  text={activeLesson.contentMd}
                  onCiteChunk={hasSources ? handleCiteChunk : undefined}
                  glossary={activeLesson.glossary ?? []}
                  enableGlossary={
                    glossaryEnabled &&
                    lessonToCognitiveLevel(activeLesson.level ?? level) !== 'expert'
                  }
                  onAskTerm={handleAskGlossaryTerm}
                />
              </div>
            </div>
            <SelectionPopover
              containerRef={proseRef}
              defaultTargetType="lesson"
              defaultTargetId={activeLesson.id}
              defaultTargetLabel={`微课《${activeLesson.title}》`}
              highlights={activeLessonHighlights}
              noteTitleById={notebook.noteTitleById}
              onSaveToNote={async (anchor) => {
                const res = await notebook.appendQuoteAndHighlight({
                  targetType: 'lesson',
                  targetId: activeLesson.id,
                  targetLabel: `微课《${activeLesson.title}》`,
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
                  `我正在看微课《${activeLesson.title}》，这段没完全听透：「${anchor.quoteText.slice(0, 220)}」。请用更通俗的生活类比讲透，并出 1 个小例子确认我听懂了。`,
                );
              }}
              onHarvestLeaf={(anchor) => handleHarvestSelection(anchor.quoteText)}
              onLocateHighlight={(hl) => {
                setShowCoachDrawer(false);
                notebook.locateHighlightInNote(hl);
              }}
              onRemoveHighlight={async (hl) => {
                await notebook.removeHighlight(hl.id);
                notify('已取消该处正文高亮（笔记内容保留）');
              }}
            />

            {/* V5.0 Analogy Distortion Boundary Reminder (Accuracy Guard!) */}
            {activeLesson.analogyBoundary && (
              <div className="analogy-boundary-note">
                <strong>⚠ 类比边界提醒：</strong>
                <span>{activeLesson.analogyBoundary}</span>
              </div>
            )}

            {/* Project Example & Misconception (Airy stacked layout for low-fatigue reading) */}
            {(activeLesson.projectExample || activeLesson.misconception) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {activeLesson.projectExample && (
                  <div className="card green-tint" style={{ padding: '15px 18px' }}>
                    <div style={{ fontWeight: 700, fontSize: 13.8, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                      <Lightbulb size={15} /> 贴合你项目的落地画面
                    </div>
                    <div style={{ fontSize: 14.5, lineHeight: 1.8 }}>
                      <MarkdownView
                        text={activeLesson.projectExample}
                        onCiteChunk={hasSources ? handleCiteChunk : undefined}
                      />
                    </div>
                  </div>
                )}
                {activeLesson.misconception && (
                  <div className="card brick-tint" style={{ padding: '15px 18px' }}>
                    <div style={{ fontWeight: 700, fontSize: 13.8, color: 'var(--brick)', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                      <AlertTriangle size={15} />{' '}
                      {(activeLesson.level ?? level) === 'advanced'
                        ? '隐含前提与边界失效警告'
                        : (activeLesson.level ?? level) === 'intermediate'
                          ? '高频伪直觉与易混排雷'
                          : '最容易踩的 1 号认知误区'}
                    </div>
                    <div style={{ fontSize: 14.5, lineHeight: 1.8 }}>
                      <MarkdownView
                        text={activeLesson.misconception}
                        onCiteChunk={hasSources ? handleCiteChunk : undefined}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* V5.0 Verify Hints (Surfacing official verification terms when not live-searched) */}
            {activeLesson.verifyHints.length > 0 && (
              <div className="verify-hints-strip">
                <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                  🔍 如涉及具体版本/参数，建议核对一手官方条目：
                </span>
                {activeLesson.verifyHints.map((hint, hi) => (
                  <span key={hi} className="badge" style={{ fontSize: 11.8 }}>
                    {hint}
                  </span>
                ))}
              </div>
            )}

            {/* Citations (when live web searched) */}
            {activeLesson.citations.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: 12 }}>参考来源：</span>
                {activeLesson.citations.map((cit, ci) => (
                  <a
                    key={ci}
                    href={cit.url}
                    target="_blank"
                    rel="noreferrer"
                    className="citation-chip"
                  >
                    <span>[{ci + 1}] {cit.title}</span>
                    <ExternalLink size={11} />
                  </a>
                ))}
              </div>
            )}

            {/* V5.2 On-Demand / Auto Red-Team Audit Panel */}
            <div ref={redTeamSectionRef}>
              <RedTeamAuditCard
                lesson={activeLesson}
                settings={settings}
                auditing={auditingLessonId === activeLesson.id}
                auditError={auditError}
                pruningIssueId={pruningIssueId}
                forceExpandedToken={auditExpandToken}
                onRunAudit={(force) => handleRunRedTeamAudit(force)}
                onPruneIssue={handlePruneRedTeamIssue}
                onAskCoach={openCoachWith}
                onOpenSettings={onOpenSettings}
              />
            </div>

            {/* 30s Check Quiz (Wrong answer silently logs to 07 Pruning!) */}
            {activeLesson.checkQuiz && (
              <div className="quiz-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, fontSize: 14.5, color: 'var(--green-d)' }}>
                    ✅ 30 秒随堂小检核
                  </span>
                  {activeLesson.checkQuiz.userIndex !== undefined && (
                    <span className={`badge ${activeLesson.checkQuiz.passed ? 'green' : 'gold'}`}>
                      {activeLesson.checkQuiz.passed ? '答对了 · 本节过关' : '已检核'}
                    </span>
                  )}
                </div>
                <p style={{ fontSize: 14.5, fontWeight: 600, lineHeight: 1.6 }}>
                  {activeLesson.checkQuiz.scenario}
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {activeLesson.checkQuiz.options.map((opt, oi) => {
                    const answered = activeLesson.checkQuiz!.userIndex !== undefined;
                    const isCorrect = oi === activeLesson.checkQuiz!.answerIndex;
                    const isPicked = oi === activeLesson.checkQuiz!.userIndex;
                    const cls = answered
                      ? isCorrect
                        ? 'correct'
                        : isPicked
                          ? 'wrong'
                          : ''
                      : '';
                    return (
                      <button
                        key={oi}
                        type="button"
                        className={`quiz-option ${cls}`}
                        disabled={answeringQuiz}
                        onClick={() => handleAnswerQuiz(oi)}
                      >
                        <strong style={{ minWidth: 18 }}>{LETTERS[oi] ?? oi + 1}.</strong>
                        <span>{opt}</span>
                      </button>
                    );
                  })}
                </div>
                {activeLesson.checkQuiz.userIndex !== undefined && (
                  <div className="card" style={{ padding: '10px 13px', fontSize: 13.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>
                      <b style={{ color: 'var(--green-d)' }}>讲师解析：</b>
                      <MarkdownView text={activeLesson.checkQuiz.explanation} />
                    </div>
                    {autoPrunedNotice && (
                      <div style={{ fontSize: 12, color: 'var(--brick)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Scissors size={12} /> 这处盲点已悄悄收入「07 修剪」待复盘，继续往下学即可
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* One-click Harvest Takeaway Leaves */}
            {activeLesson.takeawayLeaves.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Leaf size={14} /> 带走本节精华（一键挂为叶子）
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {activeLesson.takeawayLeaves.map((tl) => {
                    const done = Boolean(tl.harvestedLeafId);
                    return (
                      <div key={tl.id} className="action-card">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 700, fontSize: 13.8, color: 'var(--green-d)' }}>{tl.title}</div>
                          <div className="muted" style={{ fontSize: 12.8, marginTop: 2 }}>{tl.summary}</div>
                        </div>
                        <button
                          type="button"
                          className={`btn sm ${done ? '' : 'primary'}`}
                          style={{ flex: 'none' }}
                          disabled={done || harvestingId === tl.id}
                          onClick={() => handleHarvestLeaf(tl.id)}
                        >
                          {done ? (
                            <>
                              <Check size={12} /> 已挂叶
                            </>
                          ) : harvestingId === tl.id ? (
                            '挂入中...'
                          ) : (
                            <>
                              <Leaf size={12} /> 挂叶
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Inline Closed-Book Feynman Verification when user reaches end of node */}
            {showFeynman && (
              <VoiceFeynman
                node={activeNode}
                onUpdated={async () => {
                  onDetailChange(await api.getTree(detail.tree.id));
                }}
                onClose={() => setShowFeynman(false)}
              />
            )}

            {/* Single Dominant Flow-Relay CTA Footer */}
            <div className="immersive-next-footer">
              {nextLesson ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, width: '100%' }}>
                  <button
                    type="button"
                    className="btn primary immersive-cta-btn"
                    onClick={() => selectAndEnsureLesson(nextLesson)}
                  >
                    <span>
                      继续第 {activeLessonIdx + 2} 节：{nextLesson.title}
                    </span>
                    <ArrowRight size={17} />
                  </button>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {nextLesson.status !== 'outlined'
                      ? '⚡ 下一节已静默预备完成 · 点击 0 秒秒开'
                      : preloadingNextId === nextLesson.id
                        ? '✨ 后台正在悄悄为你预备下一节讲义…'
                        : '划选正文任意一段可直接向私教追问'}
                  </span>
                </div>
              ) : !activeNode.feynmanPassed && !showFeynman ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, width: '100%' }}>
                  <button
                    type="button"
                    className="btn primary immersive-cta-btn"
                    onClick={() => setShowFeynman(true)}
                  >
                    <Mic size={17} />
                    <span>
                      {level === 'advanced'
                        ? '本模块已学完 · 1 分钟闭卷同行答辩'
                        : '本模块微课已学完 · 1 分钟闭卷 3 句话通关'}
                    </span>
                  </button>
                  {nextNode && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => setActiveNodeId(nextNode.id)}
                    >
                      先跳过检验，直接学下一模块「{nextNode.title}」→
                    </button>
                  )}
                </div>
              ) : nextNode ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, width: '100%' }}>
                  <button
                    type="button"
                    className="btn primary immersive-cta-btn"
                    onClick={() => setActiveNodeId(nextNode.id)}
                  >
                    <CheckCircle2 size={17} />
                    <span>进入下一模块：{nextNode.title}</span>
                    <ArrowRight size={17} />
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => onSwitchToPanorama(activeNode.id)}
                  >
                    去全景工作台做 20 分钟实战微任务
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, width: '100%' }}>
                  <button
                    type="button"
                    className="btn primary immersive-cta-btn"
                    onClick={() => onSwitchToPanorama(null)}
                  >
                    <CheckCircle2 size={17} />
                    <span>本轮核心模块已全部走通 · 去全景工作台复盘与修剪</span>
                    <ArrowRight size={17} />
                  </button>
                </div>
              )}
            </div>
          </article>
        ) : null}
          </main>
        </div>

        <NotebookPanel
          notebook={notebook}
          surface="reader"
          hasHairline={lessons.length > 0}
          currentContextLabel={
            activeLesson ? `微课《${activeLesson.title}》` : `${detail.tree.title} · ${activeNode.title}`
          }
        />
      </div>

      {showExport && (
        <ExportModal
          detail={detail}
          generationJob={generationJob}
          onClose={() => setShowExport(false)}
        />
      )}

      {/* Slide-Over Source Text Reference Drawer (for Source Deep-Reading Trees) */}
      {showSourceDrawer && hasSources && (
        <SourceReaderDrawer
          treeId={detail.tree.id}
          sources={sources}
          focusNodeId={activeNode.id}
          focusNodeTitle={activeNode.title}
          highlightChunkIds={sourceDrawerChunkIds}
          notebook={notebook}
          onAskCoach={(prompt) => openCoachWith(prompt)}
          onHarvestExcerpt={async (title, content, sourceRef) => {
            await api.createNode(detail.tree.id, {
              nodeType: 'leaf',
              title,
              summary: content,
              example: `出处：${sourceRef}`,
              parentId: activeNode.id,
              thisWeekFocus: true,
              mastery: 'partial',
            });
            onDetailChange(await api.getTree(detail.tree.id));
          }}
          onClose={() => setShowSourceDrawer(false)}
        />
      )}

      {/* Slide-Over Private Tutor Drawer (hidden by default!) */}
      {showCoachDrawer && (
        <div className="drawer-backdrop" onClick={() => setShowCoachDrawer(false)}>
          <div className="drawer-panel right" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--line)', background: 'var(--bg2)' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--green-d)' }}>
                💬 随堂短回合私教（随时关闭恢复专注）
              </span>
              <button type="button" className="btn ghost icon-only" onClick={() => setShowCoachDrawer(false)}>
                <X size={17} />
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <CoachPanel
                detail={detail}
                stage={activeNode.nodeType === 'trunk' ? 'trunk' : 'branches'}
                focusNode={activeNode}
                activeLesson={activeLesson}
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
