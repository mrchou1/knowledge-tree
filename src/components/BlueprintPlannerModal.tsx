import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Compass,
  GitBranch,
  Globe,
  Leaf,
  Plus,
  RefreshCw,
  Sparkles,
  Sprout,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  cognitiveToLessonLevel,
  lessonToCognitiveLevel,
  type AISettingsPublic,
  type CognitiveLevel,
  type LessonLevel,
  type StudyPace,
  type TreeBlueprintPlan,
  type TreeDetail,
} from '../../shared/types';
import { api } from '../api/client';
import { CalibrationModal } from './CalibrationModal';
import { useToast } from './Toast';

interface BlueprintPlannerModalProps {
  detail: TreeDetail;
  settings: AISettingsPublic | null;
  onApplied: (updated: TreeDetail, openTrunkId: string | null) => void;
  onClose: () => void;
}

export const BlueprintPlannerModal: React.FC<BlueprintPlannerModalProps> = ({
  detail,
  settings,
  onApplied,
  onClose,
}) => {
  const { tree } = detail;
  const { notify } = useToast();

  const [level, setLevel] = useState<LessonLevel>(() =>
    cognitiveToLessonLevel(tree.cognitiveLevel),
  );
  const [studyPace, setStudyPace] = useState<StudyPace>(tree.studyPace ?? 'auto');
  const [priorNoteDraft, setPriorNoteDraft] = useState(tree.priorKnowledgeNote || '');
  const [showCalModal, setShowCalModal] = useState(false);
  const [useWebSearch, setUseWebSearch] = useState<boolean>(settings?.webSearchEnabled ?? true);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [plan, setPlan] = useState<TreeBlueprintPlan | null>(null);
  const [projectDraft, setProjectDraft] = useState(tree.rootProject);
  const [newStuckInput, setNewStuckInput] = useState('');

  const runPreview = async (
    nextLevel = level,
    nextSearch = useWebSearch,
    nextPrior = priorNoteDraft,
    nextPace = studyPace,
  ) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const nextCog: CognitiveLevel = lessonToCognitiveLevel(nextLevel);
      const generated = await api.previewBlueprint(tree.id, {
        rootGoal: tree.rootGoal,
        rootProject: tree.rootProject,
        rootDeadline: tree.rootDeadline,
        level: nextLevel,
        cognitiveLevel: nextCog,
        studyPace: nextPace,
        priorKnowledgeNote: nextPrior.trim(),
        useWebSearch: nextSearch,
      });
      setPlan(generated);
      setProjectDraft((prev) => prev.trim() || generated.suggestedProject || '');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runPreview(
      cognitiveToLessonLevel(tree.cognitiveLevel),
      settings?.webSearchEnabled ?? true,
      tree.priorKnowledgeNote || '',
      tree.studyPace ?? 'auto',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.id]);

  const handleApply = async (enterFirstTrunk: boolean) => {
    if (!plan || applying) return;
    setApplying(true);
    setErrorMsg('');
    try {
      const res = await api.applyBlueprint(tree.id, {
        plan,
        rootGoal: tree.rootGoal,
        rootProject: projectDraft.trim() || tree.rootProject,
        rootDeadline: tree.rootDeadline,
        level,
        cognitiveLevel: lessonToCognitiveLevel(level),
        studyPace,
        priorKnowledgeNote: priorNoteDraft.trim(),
      });
      const { stats } = res;
      notify(
        `🌱 蓝图已种入：树干 +${stats.trunks} · 分枝 +${stats.branches} · 卡点 +${stats.stuckPoints}${stats.lessons > 0 ? ` · 预备微课 ${stats.lessons} 节` : ''}`,
      );
      onApplied(res.detail, enterFirstTrunk ? res.firstTrunkId : null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const selectedStuck = plan?.stuckPoints.filter((s) => s.selected).length ?? 0;
  const selectedTrunks = plan?.trunks.filter((t) => t.selected).length ?? 0;
  const selectedBranches = plan?.branches.filter((b) => b.selected).length ?? 0;
  const selectedSoil = plan?.soilSparks.filter((s) => s.selected).length ?? 0;
  const selectedSun =
    (plan?.sunBooks.filter((b) => b.selected).length ?? 0) +
    (plan?.sunExperts.filter((e) => e.selected).length ?? 0);
  const selectedLessons = plan?.firstTrunkSyllabus.filter((l) => l.selected).length ?? 0;
  const firstSelectedTrunk = plan?.trunks.find((t) => t.selected) ?? null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal blueprint-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="AI 第一性原理学习蓝图预览"
      >
        {/* Header */}
        <div className="modal-head" style={{ alignItems: 'flex-start' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Sparkles size={18} color="var(--green)" /> AI 第一性原理学习蓝图
              </h3>
              {plan && (
                <span className={`badge ${plan.usedWebSearch ? 'green' : ''}`}>
                  {plan.usedWebSearch ? '🌐 已联网查证' : '🧠 模型内建推演'}
                </span>
              )}
            </div>
            <div className="muted" style={{ fontSize: 12.8, marginTop: 3 }}>
              主题《{tree.title}》 · 先勾选微调蓝图，确认后再非破坏性写入知识树
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <div className="seg-toggle" role="group" aria-label="规划认知深度">
              <button
                type="button"
                className={level === 'beginner' ? 'active' : ''}
                disabled={loading}
                onClick={() => setLevel('beginner')}
              >
                🌱 零基础
              </button>
              <button
                type="button"
                className={level === 'intermediate' ? 'active' : ''}
                disabled={loading}
                onClick={() => setLevel('intermediate')}
              >
                🌿 略知一二
              </button>
              <button
                type="button"
                className={level === 'advanced' ? 'active' : ''}
                disabled={loading}
                onClick={() => setLevel('advanced')}
              >
                🌲 专家深研
              </button>
            </div>
            <button
              type="button"
              className="btn sm"
              disabled={loading || applying}
              title="3 题 30 秒快速测出你已经会什么，跳过基础科普"
              onClick={() => setShowCalModal(true)}
            >
              <Compass size={12} /> 30秒定标
            </button>
            <button
              type="button"
              className={`btn sm ${useWebSearch && settings?.searchMode !== 'off' ? 'primary' : ''}`}
              disabled={loading || settings?.searchMode === 'off'}
              title={
                settings?.searchMode === 'off'
                  ? '已在「AI 设置」中全局关闭联网检索'
                  : '开启后推演蓝图时自动联网查证最新资料'
              }
              onClick={() => setUseWebSearch((v) => !v)}
            >
              <Globe size={12} />{' '}
              {settings?.searchMode === 'off'
                ? '联网：已全局关闭'
                : useWebSearch
                  ? '联网：开'
                  : '联网：关'}
            </button>
            <div className="seg-toggle" role="group" aria-label="拆解节奏">
              <button
                type="button"
                className={studyPace === 'compact' ? 'active' : ''}
                disabled={loading}
                onClick={() => setStudyPace('compact')}
              >
                ⚡ 精炼
              </button>
              <button
                type="button"
                className={studyPace === 'auto' ? 'active' : ''}
                disabled={loading}
                onClick={() => setStudyPace('auto')}
              >
                ✨ 智能
              </button>
              <button
                type="button"
                className={studyPace === 'deep' ? 'active' : ''}
                disabled={loading}
                onClick={() => setStudyPace('deep')}
              >
                🔬 深拆
              </button>
            </div>
            <button
              type="button"
              className="btn sm"
              disabled={loading || applying}
              onClick={() => runPreview(level, useWebSearch, priorNoteDraft, studyPace)}
            >
              <RefreshCw size={12} /> 重新推演
            </button>
            <button type="button" className="btn ghost icon-only" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Optional Prior Knowledge Anchor Bar */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="input"
            style={{ fontSize: 12.8, padding: '6px 10px' }}
            value={priorNoteDraft}
            onChange={(e) => setPriorNoteDraft(e.target.value)}
            placeholder="选填已有基础 / 想跳过什么（修改后点「重新推演」立即按新起点重排骨架）"
          />
        </div>

        {/* Body */}
        <div className="blueprint-scroll">
          {loading ? (
            <div
              className="card green-tint"
              style={{
                padding: '34px 22px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                gap: 10,
              }}
            >
              <Sparkles size={30} color="var(--green)" />
              <div style={{ fontWeight: 700, fontSize: 16.5, color: 'var(--green-d)' }}>
                AI 架构师正在按第一性原理推演整棵学习蓝图…
              </div>
              <p className="muted" style={{ fontSize: 13.5, maxWidth: 480 }}>
                正在从你的目标反推：实战卡点 → 3–5 根不可约简的核心树干 → 依附树干的分枝与微任务 → 土壤火花与推荐书单 → 第 1 根树干微课目录（约需 8–18 秒）。
              </p>
            </div>
          ) : errorMsg ? (
            <div className="card brick-tint" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ color: 'var(--brick)', fontWeight: 700, fontSize: 14 }}>蓝图推演遇到问题</div>
              <div style={{ color: 'var(--brick)', fontSize: 13 }}>{errorMsg}</div>
              <div>
                <button type="button" className="btn sm primary" onClick={() => runPreview(level, useWebSearch)}>
                  <RefreshCw size={13} /> 重试推演
                </button>
              </div>
            </div>
          ) : plan ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* First-principles rationale + suggested starter project */}
              <div className="card green-tint" style={{ padding: '12px 15px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Compass size={15} /> 第一性原理推演逻辑
                </div>
                <p style={{ fontSize: 13.5, lineHeight: 1.65 }}>{plan.rationale}</p>
                {plan.sizingNote && (
                  <div style={{ fontSize: 12.2, color: 'var(--green-d)', fontWeight: 600 }}>
                    📐 体量收敛：{plan.sizingNote}
                  </div>
                )}
                {plan.searchNote && (
                  <div className="muted" style={{ fontSize: 11.8 }}>
                    {plan.searchNote}
                  </div>
                )}
                <div className="field" style={{ marginTop: 2 }}>
                  <label style={{ fontSize: 12 }}>实战小项目（两周内可验收的真实成果）</label>
                  <input
                    className="input"
                    value={projectDraft}
                    onChange={(e) => setProjectDraft(e.target.value)}
                    placeholder="填写或微调你的两周实战小项目..."
                  />
                </div>
              </div>

              {/* 01 Stuck Points */}
              <section className="blueprint-section">
                <div className="blueprint-sec-head">
                  <strong>01 根 · 实战卡点清单（{selectedStuck}/{plan.stuckPoints.length}）</strong>
                  <span className="muted" style={{ fontSize: 12 }}>按先后会卡住的顺序排列</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {plan.stuckPoints.map((st) => (
                    <div key={st.id} className={`blueprint-row ${st.selected ? '' : 'dim'}`}>
                      <input
                        type="checkbox"
                        checked={st.selected}
                        onChange={() =>
                          setPlan((p) =>
                            p
                              ? {
                                  ...p,
                                  stuckPoints: p.stuckPoints.map((x) =>
                                    x.id === st.id ? { ...x, selected: !x.selected } : x,
                                  ),
                                }
                              : p,
                          )
                        }
                        style={{ accentColor: 'var(--green)', width: 16, height: 16, marginTop: 7, cursor: 'pointer' }}
                      />
                      <input
                        className="input"
                        style={{ flex: 1, fontSize: 13.2, padding: '6px 10px' }}
                        value={st.text}
                        onChange={(e) =>
                          setPlan((p) =>
                            p
                              ? {
                                  ...p,
                                  stuckPoints: p.stuckPoints.map((x) =>
                                    x.id === st.id ? { ...x, text: e.target.value } : x,
                                  ),
                                }
                              : p,
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        onClick={() =>
                          setPlan((p) =>
                            p
                              ? { ...p, stuckPoints: p.stuckPoints.filter((x) => x.id !== st.id) }
                              : p,
                          )
                        }
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      style={{ fontSize: 12.8, padding: '6px 10px' }}
                      value={newStuckInput}
                      onChange={(e) => setNewStuckInput(e.target.value)}
                      placeholder="补充一个你已经知道会卡住的点..."
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newStuckInput.trim()) {
                          e.preventDefault();
                          setPlan((p) =>
                            p
                              ? {
                                  ...p,
                                  stuckPoints: [
                                    ...p.stuckPoints,
                                    { id: `stk_${Date.now()}`, text: newStuckInput.trim(), selected: true },
                                  ],
                                }
                              : p,
                          );
                          setNewStuckInput('');
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn sm"
                      disabled={!newStuckInput.trim()}
                      onClick={() => {
                        if (!newStuckInput.trim()) return;
                        setPlan((p) =>
                          p
                            ? {
                                ...p,
                                stuckPoints: [
                                  ...p.stuckPoints,
                                  { id: `stk_${Date.now()}`, text: newStuckInput.trim(), selected: true },
                                ],
                              }
                            : p,
                        );
                        setNewStuckInput('');
                      }}
                    >
                      <Plus size={12} /> 加一条
                    </button>
                  </div>
                </div>
              </section>

              {/* 03 Trunks */}
              <section className="blueprint-section">
                <div className="blueprint-sec-head">
                  <strong>03 树干 · 第一性原理核心概念（{selectedTrunks}/{plan.trunks.length}）</strong>
                  <span className="badge gold" style={{ fontSize: 11 }}>
                    全部锁定为「待学习检验」
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {plan.trunks.map((tr, idx) => (
                    <div key={tr.id} className={`blueprint-row card soft ${tr.selected ? '' : 'dim'}`} style={{ padding: '10px 12px' }}>
                      <input
                        type="checkbox"
                        checked={tr.selected}
                        onChange={() =>
                          setPlan((p) =>
                            p
                              ? {
                                  ...p,
                                  trunks: p.trunks.map((x) =>
                                    x.id === tr.id ? { ...x, selected: !x.selected } : x,
                                  ),
                                }
                              : p,
                          )
                        }
                        style={{ accentColor: 'var(--green)', width: 16, height: 16, marginTop: 6, cursor: 'pointer' }}
                      />
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="badge green" style={{ fontSize: 11 }}>
                            树干 {idx + 1}
                          </span>
                          <input
                            className="input"
                            style={{ flex: 1, fontWeight: 700, fontSize: 13.8, padding: '4px 9px' }}
                            value={tr.title}
                            onChange={(e) =>
                              setPlan((p) =>
                                p
                                  ? {
                                      ...p,
                                      trunks: p.trunks.map((x) =>
                                        x.id === tr.id ? { ...x, title: e.target.value } : x,
                                      ),
                                    }
                                  : p,
                              )
                            }
                          />
                        </div>
                        <div className="muted" style={{ fontSize: 12.6, lineHeight: 1.55 }}>
                          {tr.summary}
                          {tr.example ? ` · 例：${tr.example}` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* 04 Branches */}
              <section className="blueprint-section">
                <div className="blueprint-sec-head">
                  <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <GitBranch size={14} color="var(--green)" /> 04 枝 · 可学模块与首周微任务（{selectedBranches}/{plan.branches.length}）
                  </strong>
                  <span className="muted" style={{ fontSize: 12 }}>已自动绑定对应树干</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {plan.branches.map((br) => (
                    <div key={br.id} className={`blueprint-row card soft ${br.selected ? '' : 'dim'}`} style={{ padding: '10px 12px' }}>
                      <input
                        type="checkbox"
                        checked={br.selected}
                        onChange={() =>
                          setPlan((p) =>
                            p
                              ? {
                                  ...p,
                                  branches: p.branches.map((x) =>
                                    x.id === br.id ? { ...x, selected: !x.selected } : x,
                                  ),
                                }
                              : p,
                          )
                        }
                        style={{ accentColor: 'var(--green)', width: 16, height: 16, marginTop: 6, cursor: 'pointer' }}
                      />
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <input
                            className="input"
                            style={{ flex: 1, minWidth: 160, fontWeight: 700, fontSize: 13.5, padding: '4px 9px' }}
                            value={br.title}
                            onChange={(e) =>
                              setPlan((p) =>
                                p
                                  ? {
                                      ...p,
                                      branches: p.branches.map((x) =>
                                        x.id === br.id ? { ...x, title: e.target.value } : x,
                                      ),
                                    }
                                  : p,
                              )
                            }
                          />
                          {br.parentTrunkTitle && (
                            <span className="badge green" style={{ fontSize: 11 }}>
                              ↳ 依附：{br.parentTrunkTitle}
                            </span>
                          )}
                          {br.thisWeekFocus && (
                            <span className="badge gold" style={{ fontSize: 11 }}>
                              本周主攻
                            </span>
                          )}
                        </div>
                        <div className="muted" style={{ fontSize: 12.5 }}>{br.summary}</div>
                        {br.tasks.length > 0 && (
                          <div style={{ fontSize: 12, color: 'var(--green-d)', marginTop: 2 }}>
                            ⚡ 预置微任务：{br.tasks.join(' ｜ ')}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* 02 Soil & 05 Sun side-by-side */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                <section className="blueprint-section">
                  <div className="blueprint-sec-head">
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Sprout size={14} color="var(--green)" /> 02 土壤火花（{selectedSoil}/{plan.soilSparks.length}）
                    </strong>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {plan.soilSparks.map((sp) => (
                      <label
                        key={sp.id}
                        className={`blueprint-row card soft ${sp.selected ? '' : 'dim'}`}
                        style={{ padding: '8px 10px', cursor: 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          checked={sp.selected}
                          onChange={() =>
                            setPlan((p) =>
                              p
                                ? {
                                    ...p,
                                    soilSparks: p.soilSparks.map((x) =>
                                      x.id === sp.id ? { ...x, selected: !x.selected } : x,
                                    ),
                                  }
                                : p,
                            )
                          }
                          style={{ accentColor: 'var(--green)', width: 15, height: 15, marginTop: 3 }}
                        />
                        <div style={{ fontSize: 12.5 }}>
                          <b>{sp.topic}</b>
                          <div className="muted">{sp.surprisingFact}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </section>

                <section className="blueprint-section">
                  <div className="blueprint-sec-head">
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Sun size={14} color="var(--gold-d)" /> 05 太阳书单与行家问题（{selectedSun}）
                    </strong>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {plan.sunBooks.map((bk) => (
                      <label
                        key={bk.id}
                        className={`blueprint-row card soft ${bk.selected ? '' : 'dim'}`}
                        style={{ padding: '8px 10px', cursor: 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          checked={bk.selected}
                          onChange={() =>
                            setPlan((p) =>
                              p
                                ? {
                                    ...p,
                                    sunBooks: p.sunBooks.map((x) =>
                                      x.id === bk.id ? { ...x, selected: !x.selected } : x,
                                    ),
                                  }
                                : p,
                            )
                          }
                          style={{ accentColor: 'var(--green)', width: 15, height: 15, marginTop: 3 }}
                        />
                        <div style={{ fontSize: 12.5 }}>
                          <span className="badge" style={{ fontSize: 10.5, marginRight: 5 }}>入门书</span>
                          <b>{bk.title}</b>
                          <div className="muted">{bk.summary}</div>
                        </div>
                      </label>
                    ))}
                    {plan.sunExperts.map((ex) => (
                      <label
                        key={ex.id}
                        className={`blueprint-row card soft ${ex.selected ? '' : 'dim'}`}
                        style={{ padding: '8px 10px', cursor: 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          checked={ex.selected}
                          onChange={() =>
                            setPlan((p) =>
                              p
                                ? {
                                    ...p,
                                    sunExperts: p.sunExperts.map((x) =>
                                      x.id === ex.id ? { ...x, selected: !x.selected } : x,
                                    ),
                                  }
                                : p,
                            )
                          }
                          style={{ accentColor: 'var(--green)', width: 15, height: 15, marginTop: 3 }}
                        />
                        <div style={{ fontSize: 12.5 }}>
                          <span className="badge gold" style={{ fontSize: 10.5, marginRight: 5 }}>行家问</span>
                          <b>{ex.title}</b>
                        </div>
                      </label>
                    ))}
                  </div>
                </section>
              </div>

              {/* First Trunk Micro-Course Syllabus Preview */}
              {plan.firstTrunkSyllabus.length > 0 && (
                <section className="blueprint-section">
                  <div className="blueprint-sec-head">
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <BookOpen size={14} color="var(--green)" />
                      已为第 1 根树干{firstSelectedTrunk ? `「${firstSelectedTrunk.title}」` : ''}预备微课目录（{selectedLessons} 节）
                    </strong>
                    <span className="badge green" style={{ fontSize: 11 }}>确认后直接开讲</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                    {plan.firstTrunkSyllabus.map((les, li) => (
                      <label
                        key={les.id}
                        className={`blueprint-row card soft ${les.selected ? '' : 'dim'}`}
                        style={{ padding: '8px 10px', cursor: 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          checked={les.selected}
                          onChange={() =>
                            setPlan((p) =>
                              p
                                ? {
                                    ...p,
                                    firstTrunkSyllabus: p.firstTrunkSyllabus.map((x) =>
                                      x.id === les.id ? { ...x, selected: !x.selected } : x,
                                    ),
                                  }
                                : p,
                            )
                          }
                          style={{ accentColor: 'var(--green)', width: 15, height: 15, marginTop: 3 }}
                        />
                        <div style={{ fontSize: 12.5 }}>
                          <b>
                            0{li + 1}. {les.title}
                          </b>
                          {les.goal && <div className="muted">{les.goal}</div>}
                        </div>
                      </label>
                    ))}
                  </div>
                </section>
              )}

              {/* Pedagogical Guardrail Banner: Why 06 Leaves & 07 Pruning Stay Blank */}
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'var(--gold-l)',
                  border: '1px solid #EBD6A8',
                  fontSize: 12.5,
                  color: 'var(--gold-d)',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                }}
              >
                <Leaf size={16} style={{ flex: 'none', marginTop: 2 }} />
                <div>
                  <b>为何刻意留白「06 叶」与「07 修剪」？</b>
                  知识树七步法禁止提前囤积细节：叶子会在你学习微课与动手做微任务时一键亲手挂上，修剪则来自你在闭卷检验和项目实战中真实暴露出来的盲区。
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Sticky Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            paddingTop: 10,
            borderTop: '1px solid var(--line)',
          }}
        >
          <div className="muted" style={{ fontSize: 12.5 }}>
            {plan
              ? `已选：卡点 ${selectedStuck} · 树干 ${selectedTrunks} · 分枝 ${selectedBranches} · 土壤/太阳 ${selectedSoil + selectedSun} · 预备微课 ${selectedLessons}`
              : '正在准备蓝图…'}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={loading || applying || !plan}
              onClick={() => handleApply(false)}
            >
              <Check size={14} /> 仅写入蓝图，留在工作台
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={loading || applying || !plan}
              onClick={() => handleApply(true)}
            >
              <Sparkles size={14} />
              {applying ? '正在种下蓝图...' : '确认种树并进入第 1 根树干开课'}
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </div>

      {showCalModal && (
        <CalibrationModal
          topic={tree.topic}
          promptHint={tree.rootGoal}
          priorKnowledgeNote={priorNoteDraft}
          treeId={tree.id}
          onApply={(res) => {
            const nextLv = cognitiveToLessonLevel(res.recommendedLevel);
            const nextPrior = res.priorNoteDraft || priorNoteDraft;
            setLevel(nextLv);
            setPriorNoteDraft(nextPrior);
            setShowCalModal(false);
            notify(`✓ 定标完成：正在按新起点重新推演蓝图…`);
            runPreview(nextLv, useWebSearch, nextPrior);
          }}
          onClose={() => setShowCalModal(false)}
        />
      )}
    </div>
  );
};
