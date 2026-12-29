import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  Globe,
  Leaf,
  Lightbulb,
  MessageCircleQuestion,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  type AISettingsPublic,
  type LeafInboxItem,
  type LessonGlossaryTerm,
  type LessonLevel,
  type NodeLesson,
  type TreeDetail,
  type TreeNode,
} from '../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { RedTeamAuditCard } from './RedTeamAuditCard';
import { SelectionPopover } from './SelectionPopover';
import { useToast } from './Toast';
import type { TreeNotebookController } from '../hooks/useTreeNotebook';
import { useTextHighlights } from '../utils/textHighlight';

interface LessonCoursePanelProps {
  detail: TreeDetail;
  node: TreeNode;
  settings: AISettingsPublic | null;
  notebook?: TreeNotebookController;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
  onActiveLessonChange: (lesson: NodeLesson | null) => void;
  onOpenSettings: () => void;
  onGoVerify: () => void;
}

const LETTERS = ['A', 'B', 'C', 'D'];

export const LessonCoursePanel: React.FC<LessonCoursePanelProps> = ({
  detail,
  node,
  settings,
  notebook,
  onDetailChange,
  onAskCoach,
  onActiveLessonChange,
  onOpenSettings,
  onGoVerify,
}) => {
  const { notify } = useToast();
  const [lessons, setLessons] = useState<NodeLesson[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);

  const [level, setLevel] = useState<LessonLevel>(() =>
    cognitiveToLessonLevel(node.cognitiveOverride ?? detail.tree.cognitiveLevel),
  );
  const [useWebSearch, setUseWebSearch] = useState<boolean>(settings?.webSearchEnabled ?? true);

  const [inboxItems, setInboxItems] = useState<LeafInboxItem[]>([]);
  const [selectedInboxIds, setSelectedInboxIds] = useState<string[]>([]);
  const [showInboxPicker, setShowInboxPicker] = useState(false);

  const [generatingSyllabus, setGeneratingSyllabus] = useState(false);
  const [generatingLessonId, setGeneratingLessonId] = useState<string | null>(null);
  const [answeringQuiz, setAnsweringQuiz] = useState(false);
  const [harvestingId, setHarvestingId] = useState<string | null>(null);

  const [showAddManual, setShowAddManual] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualGoal, setManualGoal] = useState('');

  const [errorMsg, setErrorMsg] = useState('');
  const lessonBodyRef = useRef<HTMLDivElement | null>(null);

  const [auditingLessonId, setAuditingLessonId] = useState<string | null>(null);
  const [auditError, setAuditError] = useState('');
  const [pruningIssueId, setPruningIssueId] = useState<string | null>(null);
  const [auditExpandToken, setAuditExpandToken] = useState(0);
  const redTeamSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLevel(cognitiveToLessonLevel(node.cognitiveOverride ?? detail.tree.cognitiveLevel));
  }, [node.id, node.cognitiveOverride, detail.tree.cognitiveLevel]);

  useEffect(() => {
    if (settings) {
      setUseWebSearch(settings.webSearchEnabled ?? true);
    }
  }, [settings?.webSearchEnabled]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorMsg('');

    Promise.all([api.listLessons(node.id), api.listInbox().catch(() => [])])
      .then(([list, inbox]) => {
        if (cancelled) return;
        setLessons(list);
        setInboxItems(inbox.filter((it) => it.status !== 'archived').slice(0, 12));
        const firstUnfinished = list.find((l) => l.status !== 'completed') ?? list[0] ?? null;
        setActiveLessonId(firstUnfinished?.id ?? null);
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [node.id]);

  const activeLesson = useMemo(
    () => lessons.find((l) => l.id === activeLessonId) ?? lessons[0] ?? null,
    [lessons, activeLessonId],
  );

  const activeLessonHighlights = useMemo(
    () =>
      activeLesson && notebook
        ? notebook.highlights.filter(
            (h) => h.targetType === 'lesson' && h.targetId === activeLesson.id,
          )
        : [],
    [activeLesson, notebook],
  );
  const lessonProseKey = `${activeLesson?.id ?? ''}:${activeLesson?.updatedAt ?? ''}:${
    activeLesson?.contentMd?.length ?? 0
  }`;
  useTextHighlights(lessonBodyRef, activeLessonHighlights, lessonProseKey);

  useEffect(() => {
    onActiveLessonChange(activeLesson);
  }, [activeLesson, onActiveLessonChange]);

  useEffect(() => {
    return () => {
      onActiveLessonChange(null);
    };
  }, [onActiveLessonChange]);

  const completedCount = lessons.filter((l) => l.status === 'completed').length;
  const activeIdx = activeLesson ? lessons.findIndex((l) => l.id === activeLesson.id) : -1;
  const nextLesson = activeIdx >= 0 && activeIdx < lessons.length - 1 ? lessons[activeIdx + 1] : null;
  const isSourceTree = detail.tree.treeKind === 'source' || (detail.sources?.length ?? 0) > 0;
  const isSearchGloballyOff = settings?.searchMode === 'off';

  const handleGenerateSyllabus = async (replaceExisting = false) => {
    if (replaceExisting && lessons.length > 0) {
      if (!confirm('重新备课会替换当前节点的已有微课目录，确定继续？')) return;
    }
    setGeneratingSyllabus(true);
    setErrorMsg('');
    try {
      const res = await api.generateSyllabus(node.id, {
        level,
        useWebSearch,
        inboxIds: selectedInboxIds,
        replaceExisting,
      });
      setLessons(res.lessons);
      setActiveLessonId(res.lessons[0]?.id ?? null);
      notify(
        res.generatedBy === 'ai'
          ? `✨ AI 讲师已备好 ${res.lessons.length} 节${level === 'beginner' ? '零基础' : '进阶'}微课`
          : `已生成 ${res.lessons.length} 节默认大纲（配置 AI 密钥后可定制精讲）`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingSyllabus(false);
    }
  };

  const handleGenerateLesson = async (lesson: NodeLesson) => {
    setGeneratingLessonId(lesson.id);
    setErrorMsg('');
    try {
      const res = await api.generateLesson(lesson.id, {
        level,
        useWebSearch,
        inboxIds: selectedInboxIds,
      });
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      notify(
        res.lesson.usedWebSearch
          ? `🌐 已联网精讲《${res.lesson.title}》`
          : `📖 已精讲完成《${res.lesson.title}》`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingLessonId(null);
    }
  };

  const handleAnswerQuiz = async (lesson: NodeLesson, idx: number) => {
    if (answeringQuiz) return;
    setAnsweringQuiz(true);
    try {
      const res = await api.answerLessonQuiz(lesson.id, idx);
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      const refreshed = await api.getTree(detail.tree.id);
      onDetailChange(refreshed);
      notify(
        res.passed ? '🎉 随堂检核通过！本节已标记学透' : '已记录答案，对照解析把盲点补上',
        res.passed ? 'green' : 'gold',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAnsweringQuiz(false);
    }
  };

  const handleHarvestLeaf = async (lesson: NodeLesson, takeawayId: string) => {
    setHarvestingId(takeawayId);
    try {
      const res = await api.harvestLessonLeaf(lesson.id, takeawayId);
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      onDetailChange(res.detail);
      notify(`🍃 已挂为叶子，依附到「${node.title}」`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setHarvestingId(null);
    }
  };

  const handleRunRedTeamAudit = async (lesson: NodeLesson, force = true) => {
    if (auditingLessonId === lesson.id) return;
    setAuditingLessonId(lesson.id);
    setAuditError('');
    setAuditExpandToken((t) => t + 1);
    try {
      const res = await api.auditLessonRedTeam(lesson.id, { force });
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
      setAuditingLessonId((cur) => (cur === lesson.id ? null : cur));
    }
  };

  const handlePruneRedTeamIssue = async (lesson: NodeLesson, issueId: string) => {
    if (pruningIssueId) return;
    setPruningIssueId(issueId);
    try {
      const res = await api.pruneRedTeamIssue(lesson.id, issueId);
      setLessons((prev) => prev.map((l) => (l.id === res.lesson.id ? res.lesson : l)));
      onDetailChange(res.detail);
      notify('✂️ 已收入「07 修剪」待复盘');
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : String(err));
    } finally {
      setPruningIssueId(null);
    }
  };

  const handleAskGlossaryTerm = (term: LessonGlossaryTerm) => {
    onAskCoach(
      `我正在看微课《${activeLesson?.title ?? ''}》，对术语「${term.term}」（白话卡：${term.plain}）想再吃透一点，请结合我的项目举 1 个具体例子。`,
    );
  };

  const handleAddManualLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    try {
      const created = await api.createLesson(node.id, {
        title: manualTitle.trim(),
        goal: manualGoal.trim(),
        level,
      });
      setLessons((prev) => [...prev, created]);
      setActiveLessonId(created.id);
      setManualTitle('');
      setManualGoal('');
      setShowAddManual(false);
      notify(`✓ 已新增课时《${created.title}》`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteLesson = async (lesson: NodeLesson, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm(`删除微课《${lesson.title}》？`)) return;
    await api.deleteLesson(lesson.id);
    const nextList = lessons.filter((l) => l.id !== lesson.id);
    setLessons(nextList);
    if (activeLessonId === lesson.id) {
      setActiveLessonId(nextList[0]?.id ?? null);
    }
    notify('已删除该课时');
  };

  const handleHarvestSelection = async (quoteText: string) => {
    if (!quoteText) return;
    await api.createNode(detail.tree.id, {
      nodeType: 'leaf',
      title: quoteText.split(/[。！？\n]/)[0].slice(0, 36),
      summary: quoteText.slice(0, 360),
      example: activeLesson ? `摘自微课《${activeLesson.title}》` : '',
      parentId: node.id,
      thisWeekFocus: true,
      mastery: 'partial',
    });
    const refreshed = await api.getTree(detail.tree.id);
    onDetailChange(refreshed);
    notify(`🍃 已摘为叶子并挂入「${node.title}」`);
  };

  const toggleInboxAttachment = (id: string) => {
    setSelectedInboxIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) {
        notify('每次备课/精讲最多附带 3 份收集箱教材', 'gold');
        return prev;
      }
      return [...prev, id];
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Course Control Bar */}
      <div className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: 17.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <BookOpen size={17} color="var(--green)" /> AI 讲师微课室
            </h3>
            {lessons.length > 0 && (
              <span className="badge green">
                已学透 {completedCount} / {lessons.length} 节
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {/* Level Segmented Toggle */}
            <div className="seg-toggle" role="group" aria-label="微课讲解深度">
              <button
                type="button"
                className={level === 'beginner' ? 'active' : ''}
                onClick={() => setLevel('beginner')}
              >
                零基础
              </button>
              <button
                type="button"
                className={level === 'intermediate' ? 'active' : ''}
                onClick={() => setLevel('intermediate')}
              >
                略知一二
              </button>
              <button
                type="button"
                className={level === 'advanced' ? 'active' : ''}
                onClick={() => setLevel('advanced')}
              >
                专家深研
              </button>
            </div>

            {isSourceTree ? (
              <span
                className="badge"
                title="文档深读模式默认严格锚定上传原文切片，不混入联网检索"
                style={{ fontSize: 12, padding: '4px 9px' }}
              >
                📚 锚定原文
              </span>
            ) : (
              <button
                type="button"
                className={`btn sm ${useWebSearch && !isSearchGloballyOff ? 'primary' : ''}`}
                disabled={isSearchGloballyOff}
                title={
                  isSearchGloballyOff
                    ? '已在「AI 设置」中全局关闭联网检索，如需启用请先在设置中切换策略'
                    : '开启后优先调用已配置的外部搜索 API，或自动使用模型原生联网（如 DeepSeek / Gemini / Claude / 百炼）'
                }
                onClick={() => setUseWebSearch((v) => !v)}
              >
                <Globe size={13} />{' '}
                {isSearchGloballyOff
                  ? '联网：已全局关闭'
                  : useWebSearch
                    ? '联网查证：开'
                    : '联网查证：关'}
              </button>
            )}

            {inboxItems.length > 0 && (
              <button
                type="button"
                className={`btn sm ${selectedInboxIds.length > 0 ? 'primary' : ''}`}
                title="把收集箱里的 PDF/网页文章作为本节微课的专属参考教材"
                onClick={() => setShowInboxPicker((v) => !v)}
              >
                <FileText size={13} /> 教材({selectedInboxIds.length})
              </button>
            )}

            <button
              type="button"
              className="btn sm"
              onClick={() => setShowAddManual((v) => !v)}
            >
              <Plus size={13} /> 加课时
            </button>

            {lessons.length > 0 && (
              <button
                type="button"
                className="btn sm"
                disabled={generatingSyllabus}
                onClick={() => handleGenerateSyllabus(true)}
              >
                <RefreshCw size={13} /> {generatingSyllabus ? '备课中...' : '重编目录'}
              </button>
            )}
          </div>
        </div>

        {/* Inbox Material Picker */}
        {showInboxPicker && inboxItems.length > 0 && (
          <div className="card soft" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--green-d)' }}>
              勾选落叶收集箱里的 PDF / 网页作为本次备课与精讲的参考教材（最多 3 份）：
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {inboxItems.map((it) => {
                const picked = selectedInboxIds.includes(it.id);
                return (
                  <button
                    key={it.id}
                    type="button"
                    className={`btn sm ${picked ? 'primary' : ''}`}
                    onClick={() => toggleInboxAttachment(it.id)}
                  >
                    {picked && <Check size={12} />}
                    <span style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      [{it.sourceType.toUpperCase()}] {it.title}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Manual Lesson Form */}
        {showAddManual && (
          <form
            onSubmit={handleAddManualLesson}
            className="card soft"
            style={{ padding: '10px 12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}
          >
            <input
              className="input"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder="你想让 AI 专门讲什么课时标题？"
              required
            />
            <input
              className="input"
              value={manualGoal}
              onChange={(e) => setManualGoal(e.target.value)}
              placeholder="学完这节想搞懂什么？（选填）"
            />
            <button type="submit" className="btn primary sm" disabled={!manualTitle.trim()}>
              <Plus size={13} /> 加入微课目录
            </button>
          </form>
        )}
      </div>

      {errorMsg && (
        <div className="card brick-tint" style={{ padding: '10px 14px', fontSize: 13, color: 'var(--brick)' }}>
          {errorMsg}
        </div>
      )}

      {/* Loading / Empty State */}
      {loading ? (
        <div className="card soft" style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>
          正在读取本节点的微课记录…
        </div>
      ) : lessons.length === 0 ? (
        <div
          className="card green-tint"
          style={{
            padding: '24px 22px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--green-d)', fontWeight: 700, fontSize: 18 }}>
            <Sparkles size={19} />
            脑子里对「{node.title}」还没有干货？让 AI 讲师先给你系统讲一遍！
          </div>
          <p style={{ fontSize: 14, color: 'var(--ink)', lineHeight: 1.7 }}>
            不用跳出系统到处翻零散文章。点击下方按钮，AI 讲师会围绕你的真实目标把「<b>{node.title}</b>」拆成 <b>3–5 节循序渐进的微课</b>：
            每节包含<b>生活大白话类比 → 核心结构对比表 → 贴合你项目的案例 → 1 号误区排雷 → 30 秒随堂检核题 → 一键摘为叶子</b>。
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', paddingTop: 4 }}>
            <button
              type="button"
              className="btn primary"
              disabled={generatingSyllabus}
              onClick={() => handleGenerateSyllabus(false)}
            >
              <Sparkles size={15} />
              {generatingSyllabus
                ? 'AI 讲师正在备课编排目录...'
                : `AI 讲师一键备课（${level === 'beginner' ? '零基础通俗版' : '进阶实战版'}）`}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                onAskCoach(
                  `我对「${node.title}」几乎零基础，请先用 1 个生活类比告诉我它到底是什么，然后用短回合一步步带我入门。`,
                )
              }
            >
              <MessageCircleQuestion size={15} /> 先直接和右侧私教聊
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Syllabus Numbered Pills */}
          <div className="lesson-syllabus-grid">
            {lessons.map((les, idx) => {
              const isActive = activeLesson?.id === les.id;
              return (
                <div
                  key={les.id}
                  role="button"
                  tabIndex={0}
                  className={`lesson-pill ${isActive ? 'active' : ''} ${les.status === 'completed' ? 'completed' : ''}`}
                  onClick={() => {
                    setActiveLessonId(les.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActiveLessonId(les.id);
                    }
                  }}
                >
                  <span className="lesson-pill-no">
                    {les.status === 'completed' ? (
                      <Check size={13} />
                    ) : (
                      String(idx + 1).padStart(2, '0')
                    )}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="lesson-pill-title">{les.title}</div>
                    <div className="lesson-pill-meta">
                      {les.status === 'completed'
                        ? '✓ 已过关'
                        : les.status === 'generated'
                          ? '已备好讲义'
                          : '点击开始精讲'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn ghost icon-only lesson-pill-del"
                    title="删除本节"
                    onClick={(e) => handleDeleteLesson(les, e)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Active Lesson Stage */}
          {activeLesson && (
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', marginBottom: 4 }}>
                    <span className="badge green">
                      第 {String(activeIdx + 1).padStart(2, '0')} / {String(lessons.length).padStart(2, '0')} 节
                    </span>
                    <span className="badge">
                      {activeLesson.level === 'advanced'
                        ? '🌲 专家深研'
                        : activeLesson.level === 'intermediate'
                          ? '🌿 略知一二'
                          : '🌱 零基础'}
                    </span>
                    {activeLesson.status !== 'outlined' && (
                      <span className={`badge ${activeLesson.usedWebSearch ? 'green' : ''}`}>
                        {activeLesson.usedWebSearch ? '🌐 已联网查证' : '🧠 模型内建知识'}
                      </span>
                    )}
                  </div>
                  <h3 style={{ fontSize: 21, lineHeight: 1.35 }}>{activeLesson.title}</h3>
                  {activeLesson.goal && (
                    <p className="muted" style={{ fontSize: 13.5, marginTop: 4 }}>
                      <b>本节学完你能：</b>
                      {activeLesson.goal}
                    </p>
                  )}
                </div>

                {activeLesson.status !== 'outlined' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
                      onClick={() => {
                        if (activeLesson.redTeamAudit) {
                          setAuditExpandToken((t) => t + 1);
                          redTeamSectionRef.current?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'center',
                          });
                        } else {
                          handleRunRedTeamAudit(activeLesson, true);
                        }
                      }}
                    >
                      {auditingLessonId === activeLesson.id ? (
                        <>
                          <ShieldAlert size={12} /> 体检中…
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
                    <button
                      type="button"
                      className="btn sm"
                      disabled={generatingLessonId === activeLesson.id}
                      onClick={() => handleGenerateLesson(activeLesson)}
                    >
                      <RefreshCw size={13} />
                      {generatingLessonId === activeLesson.id ? '重新精讲中...' : '重新精讲'}
                    </button>
                  </div>
                )}
              </div>

              {activeLesson.searchNote && activeLesson.status !== 'outlined' && (
                <div className="muted" style={{ fontSize: 12, marginTop: -8 }}>
                  {activeLesson.searchNote}
                </div>
              )}

              {/* Outlined state: CTA to generate full interactive lesson */}
              {activeLesson.status === 'outlined' ? (
                <div
                  className="card soft"
                  style={{
                    padding: '22px 20px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    textAlign: 'center',
                    gap: 12,
                  }}
                >
                  <BookOpen size={30} color="var(--green)" />
                  <div style={{ fontWeight: 700, fontSize: 16 }}>
                    准备好了吗？让 AI 讲师按「
                    {level === 'advanced'
                      ? '专家深研'
                      : level === 'intermediate'
                        ? '略知一二'
                        : '零基础'}
                    」精讲本节
                  </div>
                  <p className="muted" style={{ fontSize: 13.5, maxWidth: 480 }}>
                    大约 5–10 秒，生成 600+ 字通俗讲义、结构对比表、贴合你项目的落地案例、初学者排雷提醒、随堂 1 题与可一键挂入的精华叶子。
                  </p>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={generatingLessonId === activeLesson.id}
                    onClick={() => handleGenerateLesson(activeLesson)}
                  >
                    <Sparkles size={15} />
                    {generatingLessonId === activeLesson.id
                      ? 'AI 讲师正在备课精讲中，请稍候...'
                      : '开始精讲本节'}
                  </button>
                </div>
              ) : (
                <>
                  {activeLesson.tldr && (
                    <div className="lesson-tldr-strip">
                      <span className="lesson-tldr-tag">核心结论</span>
                      <span>{activeLesson.tldr}</span>
                    </div>
                  )}

                  {/* Main Lesson Prose with Floating Selection Bubble & Safe Highlights */}
                  <div ref={lessonBodyRef} className="lesson-prose">
                    <div key={lessonProseKey}>
                      <MarkdownView
                        text={activeLesson.contentMd}
                        glossary={activeLesson.glossary ?? []}
                        enableGlossary={
                          lessonToCognitiveLevel(activeLesson.level ?? level) !== 'expert'
                        }
                        onAskTerm={handleAskGlossaryTerm}
                      />
                    </div>
                  </div>
                  <SelectionPopover
                    containerRef={lessonBodyRef}
                    defaultTargetType="lesson"
                    defaultTargetId={activeLesson.id}
                    defaultTargetLabel={`微课《${activeLesson.title}》`}
                    highlights={activeLessonHighlights}
                    noteTitleById={notebook?.noteTitleById}
                    onSaveToNote={
                      notebook
                        ? async (anchor) => {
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
                          }
                        : undefined
                    }
                    onAskCoach={(anchor) => {
                      onAskCoach(
                        `我正在看微课《${activeLesson.title}》，这段没完全听透：「${anchor.quoteText.slice(0, 220)}」。请用更通俗的日常类比给我再讲一遍，并出 1 个小例子确认我听懂了。`,
                      );
                    }}
                    onHarvestLeaf={(anchor) => handleHarvestSelection(anchor.quoteText)}
                    onLocateHighlight={
                      notebook ? (hl) => notebook.locateHighlightInNote(hl) : undefined
                    }
                    onRemoveHighlight={
                      notebook
                        ? async (hl) => {
                            await notebook.removeHighlight(hl.id);
                            notify('已取消该处正文高亮（笔记内容保留）');
                          }
                        : undefined
                    }
                  />

                  {activeLesson.analogyBoundary && (
                    <div className="analogy-boundary-note">
                      <strong>⚠ 类比边界提醒：</strong>
                      <span>{activeLesson.analogyBoundary}</span>
                    </div>
                  )}

                  {/* Project Example & Misconception Cards */}
                  {(activeLesson.projectExample || activeLesson.misconception) && (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                        gap: 12,
                      }}
                    >
                      {activeLesson.projectExample && (
                        <div className="card green-tint" style={{ padding: '12px 14px' }}>
                          <div
                            style={{
                              fontWeight: 700,
                              fontSize: 13.5,
                              color: 'var(--green-d)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              marginBottom: 6,
                            }}
                          >
                            <Lightbulb size={15} /> 贴合你项目的落地案例
                          </div>
                          <div style={{ fontSize: 13.5, lineHeight: 1.65 }}>
                            <MarkdownView text={activeLesson.projectExample} />
                          </div>
                        </div>
                      )}
                      {activeLesson.misconception && (
                        <div className="card brick-tint" style={{ padding: '12px 14px' }}>
                          <div
                            style={{
                              fontWeight: 700,
                              fontSize: 13.5,
                              color: 'var(--brick)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              marginBottom: 6,
                            }}
                          >
                            <AlertTriangle size={15} /> 初学者 1 号误区排雷
                          </div>
                          <div style={{ fontSize: 13.5, lineHeight: 1.65 }}>
                            <MarkdownView text={activeLesson.misconception} />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Verify Hints */}
                  {activeLesson.verifyHints.length > 0 && (
                    <div
                      style={{
                        padding: '9px 12px',
                        borderRadius: 10,
                        background: 'var(--gold-l)',
                        border: '1px solid #EBD6A8',
                        fontSize: 12.5,
                        color: 'var(--gold-d)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>
                        <Search size={13} /> 前沿核对关键词：
                      </span>
                      {activeLesson.verifyHints.map((hint, hi) => (
                        <span
                          key={hi}
                          style={{
                            background: 'rgba(255,255,255,0.75)',
                            padding: '2px 8px',
                            borderRadius: 999,
                            fontSize: 12,
                          }}
                        >
                          {hint}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Citations */}
                  {activeLesson.citations.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <Globe size={13} /> 联网参考来源（{activeLesson.citations.length}）
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {activeLesson.citations.map((cit, ci) => (
                          <a
                            key={ci}
                            href={cit.url}
                            target="_blank"
                            rel="noreferrer"
                            className="citation-chip"
                            title={cit.snippet || cit.url}
                          >
                            <span>[{ci + 1}] {cit.title}</span>
                            <ExternalLink size={11} />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* V5.2 Red-Team Fact-Check Panel */}
                  <div ref={redTeamSectionRef}>
                    <RedTeamAuditCard
                      lesson={activeLesson}
                      settings={settings}
                      auditing={auditingLessonId === activeLesson.id}
                      auditError={auditError}
                      pruningIssueId={pruningIssueId}
                      forceExpandedToken={auditExpandToken}
                      onRunAudit={(force) => handleRunRedTeamAudit(activeLesson, force)}
                      onPruneIssue={(issueId) => handlePruneRedTeamIssue(activeLesson, issueId)}
                      onAskCoach={onAskCoach}
                      onOpenSettings={onOpenSettings}
                    />
                  </div>

                  {/* 30s Interactive Check Quiz */}
                  {activeLesson.checkQuiz && (
                    <div className="quiz-box">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--green-d)' }}>
                          ✅ 30 秒随堂小检核（答完标记本节学透）
                        </span>
                        {activeLesson.checkQuiz.userIndex !== undefined && (
                          <span className={`badge ${activeLesson.checkQuiz.passed ? 'green' : 'gold'}`}>
                            {activeLesson.checkQuiz.passed ? '答对了！' : '已检核'}
                          </span>
                        )}
                      </div>
                      <p style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.55 }}>
                        {activeLesson.checkQuiz.scenario}
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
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
                              onClick={() => handleAnswerQuiz(activeLesson, oi)}
                            >
                              <strong style={{ minWidth: 18 }}>{LETTERS[oi] ?? oi + 1}.</strong>
                              <span>{opt}</span>
                            </button>
                          );
                        })}
                      </div>

                      {activeLesson.checkQuiz.userIndex !== undefined && (
                        <div
                          className="card"
                          style={{
                            padding: '10px 12px',
                            fontSize: 13.2,
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 200 }}>
                            <b style={{ color: 'var(--green-d)' }}>讲师解析：</b>
                            <MarkdownView text={activeLesson.checkQuiz.explanation} />
                          </div>
                          {nextLesson ? (
                            <button
                              type="button"
                              className="btn primary sm"
                              onClick={() => {
                                setActiveLessonId(nextLesson.id);
                              }}
                            >
                              下一节：{nextLesson.title.slice(0, 12)} <ArrowRight size={13} />
                            </button>
                          ) : (
                            <button type="button" className="btn primary sm" onClick={onGoVerify}>
                              <CheckCircle2 size={13} /> 去闭卷检验过关
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Harvestable Takeaway Leaves */}
                  {activeLesson.takeawayLeaves.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Leaf size={15} /> 本节干货一键挂叶（挂入「{node.title}」）
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                        {activeLesson.takeawayLeaves.map((tl) => {
                          const done = Boolean(tl.harvestedLeafId);
                          return (
                            <div key={tl.id} className="action-card" style={{ alignItems: 'flex-start' }}>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--green-d)' }}>
                                  {tl.title}
                                </div>
                                <div className="muted" style={{ fontSize: 12.5, marginTop: 3 }}>
                                  {tl.summary}
                                </div>
                              </div>
                              <button
                                type="button"
                                className={`btn sm ${done ? '' : 'primary'}`}
                                style={{ flex: 'none' }}
                                disabled={done || harvestingId === tl.id}
                                onClick={() => handleHarvestLeaf(activeLesson, tl.id)}
                              >
                                {done ? (
                                  <>
                                    <Check size={12} /> 已挂叶
                                  </>
                                ) : harvestingId === tl.id ? (
                                  '挂入中...'
                                ) : (
                                  <>
                                    <Leaf size={12} /> 挂入节点
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Seamless Handoff to Right-Side Short-Turn Tutor */}
                  <div
                    className="card soft"
                    style={{
                      padding: '10px 14px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span className="muted" style={{ fontSize: 13 }}>
                      划选讲义中任意一段可直接追问；右侧私教已自动读取本节讲义，随时开聊！
                    </span>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() =>
                        onAskCoach(
                          `我刚读完微课《${activeLesson.title}》，请用 1 句核心直觉帮我复盘最关键的知识点，再针对我的项目出 1 个实战追问考我。`,
                        )
                      }
                    >
                      <MessageCircleQuestion size={13} /> 找右侧私教聊透本节
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
