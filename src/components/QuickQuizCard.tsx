import React, { useState } from 'react';
import { CheckCircle2, Mic, RefreshCw, XCircle, Zap } from 'lucide-react';
import type { QuickQuizItem, TreeNode } from '../../shared/types';
import { api } from '../api/client';

interface QuickQuizCardProps {
  node: TreeNode;
  onNodeUpdated: (node: TreeNode) => void;
  onStartFeynman?: () => void;
}

const OPTION_LETTERS = ['A', 'B', 'C'];

export const QuickQuizCard: React.FC<QuickQuizCardProps> = ({
  node,
  onNodeUpdated,
  onStartFeynman,
}) => {
  const [loading, setLoading] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState('');
  const [activeQuiz, setActiveQuiz] = useState<QuickQuizItem | null>(node.quizHistory[0] ?? null);

  const handleGenerate = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.generateQuiz(node.id);
      setActiveQuiz(res.quiz);
      onNodeUpdated(res.node);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleAnswer = async (idx: number) => {
    if (!activeQuiz || activeQuiz.userIndex !== undefined || answering) return;
    setAnswering(true);
    try {
      const res = await api.answerQuiz(node.id, activeQuiz.id, idx);
      const updatedQuiz = res.node.quizHistory.find((q) => q.id === activeQuiz.id) ?? activeQuiz;
      setActiveQuiz(updatedQuiz);
      onNodeUpdated(res.node);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnswering(false);
    }
  };

  return (
    <div className="quiz-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--green-d)', fontSize: 14 }}>
          <Zap size={15} />
          <span>L1 情景应用快测（30 秒热身）</span>
        </div>
        <button
          type="button"
          className="btn sm"
          disabled={loading}
          onClick={handleGenerate}
        >
          <RefreshCw size={13} />
          {loading ? '出题中...' : activeQuiz ? '换一道新场景题' : '立刻出 1 道场景题'}
        </button>
      </div>

      {error && <div style={{ fontSize: 12.5, color: 'var(--brick)' }}>{error}</div>}

      {!activeQuiz ? (
        <p className="muted" style={{ fontSize: 13 }}>
          不确定自己算不算真懂「{node.title}」？先用一道 30 秒实战情景题热身，比直接背诵顺手得多。
        </p>
      ) : (
        <>
          <p style={{ fontSize: 14, fontWeight: 600 }}>{activeQuiz.scenario}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {activeQuiz.options.map((opt, idx) => {
              const answered = activeQuiz.userIndex !== undefined;
              const isCorrect = idx === activeQuiz.answerIndex;
              const isPicked = idx === activeQuiz.userIndex;
              let cls = 'quiz-option';
              if (answered && isCorrect) cls += ' correct';
              else if (answered && isPicked && !isCorrect) cls += ' wrong';
              return (
                <button
                  key={idx}
                  type="button"
                  className={cls}
                  disabled={answered || answering}
                  onClick={() => handleAnswer(idx)}
                >
                  <span className="badge" style={{ flex: 'none' }}>
                    {OPTION_LETTERS[idx] ?? idx + 1}
                  </span>
                  <span>{opt}</span>
                </button>
              );
            })}
          </div>

          {activeQuiz.userIndex !== undefined && (
            <div
              className={`card ${activeQuiz.passed ? 'green-tint' : 'brick-tint'}`}
              style={{ padding: '10px 13px', display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontWeight: 700,
                  fontSize: 13.5,
                  color: activeQuiz.passed ? 'var(--green-d)' : 'var(--brick)',
                }}
              >
                {activeQuiz.passed ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                <span>
                  {activeQuiz.passed
                    ? '答对了！底层直觉很准'
                    : `正确答案是 ${OPTION_LETTERS[activeQuiz.answerIndex]}，趁现在把误区拧正`}
                </span>
              </div>
              <p style={{ fontSize: 13 }}>{activeQuiz.explanation}</p>
              {onStartFeynman && (
                <div style={{ marginTop: 4 }}>
                  <button type="button" className="btn primary sm" onClick={onStartFeynman}>
                    <Mic size={13} /> 趁热打铁：进入 L2 闭卷大声讲出来 →
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
