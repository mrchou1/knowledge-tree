import React, { useEffect, useState } from 'react';
import { CheckCircle2, Compass, HelpCircle, RefreshCw, Sparkles, X } from 'lucide-react';
import type {
  CalibrationQuestion,
  CalibrationResult,
  CognitiveLevel,
  TreeDetail,
} from '../../shared/types';
import { api } from '../api/client';

interface CalibrationModalProps {
  topic: string;
  promptHint?: string;
  priorKnowledgeNote?: string;
  treeId?: string;
  onApply: (result: CalibrationResult, updatedDetail?: TreeDetail | null) => void;
  onClose: () => void;
}

const LETTERS = ['A', 'B', 'C'];

function tierBadge(tier: CognitiveLevel): { label: string; cls: string } {
  if (tier === 'expert') return { label: '第 3 关 · 边界与权衡', cls: 'badge gold' };
  if (tier === 'intermediate') return { label: '第 2 关 · 机制与易混点', cls: 'badge green' };
  return { label: '第 1 关 · 基础直觉', cls: 'badge' };
}

function levelDisplay(level: CognitiveLevel): string {
  if (level === 'expert') return '🌲 领域专家 / 深研';
  if (level === 'intermediate') return '🌿 略知一二 / 进阶梳理';
  return '🌱 完全零基础';
}

export const CalibrationModal: React.FC<CalibrationModalProps> = ({
  topic,
  promptHint = '',
  priorKnowledgeNote = '',
  treeId,
  onApply,
  onClose,
}) => {
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [questions, setQuestions] = useState<CalibrationQuestion[]>([]);
  // null = unanswered, -1 = "unsure / never learned", 0..2 = chosen option
  const [answers, setAnswers] = useState<Array<number | null>>([]);
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [updatedDetail, setUpdatedDetail] = useState<TreeDetail | null>(null);

  const loadQuestions = async () => {
    setLoading(true);
    setErrorMsg('');
    setResult(null);
    try {
      const res = await api.generateCalibrationQuestions({
        topic,
        prompt: promptHint,
        priorKnowledgeNote,
        treeId,
      });
      setQuestions(res.questions);
      setAnswers(res.questions.map(() => null));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadQuestions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic, treeId]);

  const allAnswered =
    questions.length > 0 && answers.length === questions.length && answers.every((a) => a !== null);

  const handleEvaluate = async () => {
    if (!allAnswered || evaluating) return;
    setEvaluating(true);
    setErrorMsg('');
    try {
      const payloadAnswers = answers.map((a) => (a === null || a < 0 ? null : a));
      const res = await api.evaluateCalibration({
        topic,
        questions,
        answers: payloadAnswers,
        treeId,
      });
      setResult(res.result);
      setUpdatedDetail(res.detail);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: 640 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="30 秒认知起点定标"
      >
        <div className="modal-head">
          <div>
            <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Compass size={18} color="var(--green)" /> 30 秒 3 题极速定标
            </h3>
            <div className="muted" style={{ fontSize: 12.8, marginTop: 2 }}>
              主题「{topic}」 · 不会就直接点“不确定”，帮你跳过已经懂的基础、直击真正盲区
            </div>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {loading ? (
          <div className="card green-tint" style={{ padding: '28px 18px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <Sparkles size={24} color="var(--green)" />
            <div style={{ fontWeight: 700, color: 'var(--green-d)' }}>
              正在为「{topic}」出 3 道梯度探针题…
            </div>
            <div className="muted" style={{ fontSize: 12.8 }}>
              第 1 题测直觉 · 第 2 题测机制 · 第 3 题测边界权衡
            </div>
          </div>
        ) : errorMsg ? (
          <div className="card brick-tint" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ color: 'var(--brick)', fontSize: 13.5 }}>{errorMsg}</div>
            <div>
              <button type="button" className="btn sm primary" onClick={loadQuestions}>
                <RefreshCw size={12} /> 重试出题
              </button>
            </div>
          </div>
        ) : result ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="card green-tint" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <CheckCircle2 size={18} color="var(--green)" />
                <strong style={{ fontSize: 16, color: 'var(--green-d)' }}>
                  推荐起点：{levelDisplay(result.recommendedLevel)}
                </strong>
              </div>
              <p style={{ fontSize: 14, lineHeight: 1.7 }}>{result.summary}</p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
              <div className="card soft" style={{ padding: '12px 14px' }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--green-d)', marginBottom: 6 }}>
                  ✓ 已有基础（跳过纯科普）
                </div>
                {result.knownSummary.length > 0 ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {result.knownSummary.map((k, i) => (
                      <span key={i} className="badge green">
                        {k}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    暂未检出已稳固基础，将从最清晰的心理模型开始
                  </div>
                )}
              </div>

              <div className="card soft" style={{ padding: '12px 14px' }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--gold-d)', marginBottom: 6 }}>
                  🎯 优先打通的核心盲区
                </div>
                {result.focusGaps.length > 0 ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {result.focusGaps.map((g, i) => (
                      <span key={i} className="badge gold">
                        {g}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    三关全通！将直奔前沿争议与极端边界压测
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn ghost sm" onClick={loadQuestions}>
                <RefreshCw size={12} /> 换 3 题重测
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => onApply(result, updatedDetail)}
              >
                应用此定标起点
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {questions.map((q, qi) => {
              const badge = tierBadge(q.tier);
              const picked = answers[qi];
              return (
                <div key={q.id} className="card soft" style={{ padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 9 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <span className={badge.cls} style={{ fontSize: 11.5 }}>
                      {badge.label}
                    </span>
                    <span className="muted" style={{ fontSize: 12 }}>
                      测：{q.conceptTag}
                    </span>
                  </div>
                  <div style={{ fontSize: 14.2, fontWeight: 600, lineHeight: 1.6 }}>
                    {qi + 1}. {q.question}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {q.options.map((opt, oi) => (
                      <button
                        key={oi}
                        type="button"
                        className={`quiz-option ${picked === oi ? 'selected-cal' : ''}`}
                        style={
                          picked === oi
                            ? {
                                borderColor: 'var(--green)',
                                background: 'var(--green-l)',
                                color: 'var(--green-d)',
                                fontWeight: 600,
                              }
                            : undefined
                        }
                        onClick={() =>
                          setAnswers((prev) => prev.map((v, idx) => (idx === qi ? oi : v)))
                        }
                      >
                        <strong style={{ minWidth: 18 }}>{LETTERS[oi] ?? oi + 1}.</strong>
                        <span>{opt}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      className="quiz-option"
                      style={
                        picked === -1
                          ? {
                              borderColor: 'var(--gold)',
                              background: 'var(--gold-l)',
                              color: 'var(--gold-d)',
                              fontWeight: 600,
                            }
                          : { color: 'var(--muted)' }
                      }
                      onClick={() =>
                        setAnswers((prev) => prev.map((v, idx) => (idx === qi ? -1 : v)))
                      }
                    >
                      <HelpCircle size={14} style={{ flex: 'none', marginTop: 2 }} />
                      <span>不太确定 / 还没接触过（跳过这题）</span>
                    </button>
                  </div>
                </div>
              );
            })}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 12.2 }}>
                已完成 {answers.filter((a) => a !== null).length} / {questions.length} 题
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn ghost" onClick={onClose}>
                  暂不定标
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!allAnswered || evaluating}
                  onClick={handleEvaluate}
                >
                  <Sparkles size={14} /> {evaluating ? '正在分析起点…' : '查看我的认知起点'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
