import React, { useState } from 'react';
import {
  BookOpenCheck,
  CheckCircle2,
  Mic,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type { TreeDetail, TreeNode } from '../../../shared/types';
import { api } from '../../api/client';
import { VoiceFeynman } from '../../components/VoiceFeynman';
import { QuickQuizCard } from '../../components/QuickQuizCard';

interface TrunkStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
  onFocusNode: (node: TreeNode) => void;
  onGoNext: () => void;
}

export const TrunkStage: React.FC<TrunkStageProps> = ({
  detail,
  onDetailChange,
  onAskCoach,
  onFocusNode,
  onGoNext,
}) => {
  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const [testingNodeId, setTestingNodeId] = useState<string | null>(null);
  const [quizNodeId, setQuizNodeId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editExample, setEditExample] = useState('');

  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [example, setExample] = useState('');
  const [saving, setSaving] = useState(false);

  const verifiedCount = trunks.filter((t) => t.feynmanPassed).length;

  const refresh = async () => {
    onDetailChange(await api.getTree(detail.tree.id));
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await api.createNode(detail.tree.id, {
        nodeType: 'trunk',
        title: title.trim(),
        summary: summary.trim(),
        example: example.trim(),
        mastery: 'partial',
      });
      await refresh();
      setTitle('');
      setSummary('');
      setExample('');
      setShowAdd(false);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (t: TreeNode) => {
    setEditingId(t.id);
    setEditTitle(t.title);
    setEditSummary(t.summary);
    setEditExample(t.example);
  };

  const saveEdit = async (id: string) => {
    if (!editTitle.trim()) return;
    await api.updateNode(id, {
      title: editTitle.trim(),
      summary: editSummary.trim(),
      example: editExample.trim(),
    });
    setEditingId(null);
    await refresh();
  };

  const handleDelete = async (id: string) => {
    if (!confirm('删除该树干概念？（挂在它下面的叶子将保留为待挂载）')) return;
    await api.deleteNode(id);
    await refresh();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        className="card green-tint"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <strong style={{ color: 'var(--green-d)', fontSize: 15 }}>
            树干闯关进度：已闭卷检验 {verifiedCount} / {trunks.length} 个核心概念
          </strong>
          <div className="muted" style={{ fontSize: 13 }}>
            零基础没干货？点「微课学习室」让 AI 讲师系统精讲，再做「⚡ 情景快测」与「🎤 闭卷大声讲」彻底站稳树干。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              onAskCoach(
                `我想学「${detail.tree.topic}」，目标：${detail.tree.rootGoal || '掌握基础并完成实践'}。请给我撑起这个领域其他一切的 3–5 个树干概念，每个用两句 12 岁能听懂的话解释并举一个生活例子，输出 add_trunk 沉淀卡片，在我理解它们之前不要给任何细节。`,
              )
            }
          >
            <Sparkles size={13} /> AI 提炼 3–5 个树干
          </button>
          <button type="button" className="btn primary sm" onClick={() => setShowAdd((v) => !v)}>
            <Plus size={14} /> 手动添一根树干
          </button>
        </div>
      </div>

      {trunks.length > 5 && (
        <div className="soft-gate-banner">
          <span>
            当前树干已有 {trunks.length} 个，超过建议上限（3–5 个）。树干太多会占满工作记忆，建议把偏细的概念移到「枝」或「叶」。
          </span>
        </div>
      )}

      {showAdd && (
        <form className="card" onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ fontSize: 16 }}>新增树干核心概念</h3>
          <div className="field">
            <label>概念名称</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：热的作用 / 权限边界 / 复利"
            />
          </div>
          <div className="field">
            <label>用 12 岁孩子能听懂的两句话讲清它</label>
            <textarea
              className="textarea"
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="抓住底层因果，不堆砌术语..."
            />
          </div>
          <div className="field">
            <label>一个日常生活中的例子</label>
            <input
              className="input"
              value={example}
              onChange={(e) => setExample(e.target.value)}
              placeholder="例如：湿牛排下锅像水煮，擦干水分才能瞬间焦香"
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn primary sm" disabled={saving || !title.trim()}>
              保存树干
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setShowAdd(false)}>
              取消
            </button>
          </div>
        </form>
      )}

      {trunks.length === 0 ? (
        <div className="card soft" style={{ textAlign: 'center', padding: '32px 20px' }}>
          <p style={{ fontFamily: 'var(--serif)', fontSize: 18, marginBottom: 8 }}>
            这棵树还没有立起树干
          </p>
          <p className="muted" style={{ fontSize: 13.5 }}>
            点击上方「AI 提炼 3–5 个树干」或手动写下三本入门书目录里都出现的底层概念。
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {trunks.map((t, idx) => {
            const passedQuiz = t.quizHistory.some((q) => q.passed);
            return (
              <div key={t.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {editingId === t.id ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <input
                      className="input"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="概念标题"
                    />
                    <textarea
                      className="textarea"
                      rows={2}
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      placeholder="12岁能听懂的核心原理"
                    />
                    <input
                      className="input"
                      value={editExample}
                      onChange={(e) => setEditExample(e.target.value)}
                      placeholder="生活例子"
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn primary sm" onClick={() => saveEdit(t.id)}>
                        <Save size={13} /> 保存修改
                      </button>
                      <button type="button" className="btn ghost sm" onClick={() => setEditingId(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="badge green">树干 {idx + 1}</span>
                        <h3 style={{ fontSize: 19 }}>{t.title}</h3>
                        {t.feynmanPassed ? (
                          <span className="badge green">
                            <CheckCircle2 size={12} /> L2 闭卷通过
                          </span>
                        ) : passedQuiz ? (
                          <span className="badge green">L1 快测通过 · 待闭卷</span>
                        ) : (
                          <span className="badge gold">待检验</span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => {
                            setTestingNodeId(null);
                            setQuizNodeId(quizNodeId === t.id ? null : t.id);
                          }}
                        >
                          <Zap size={13} /> {quizNodeId === t.id ? '收起快测' : '情景快测'}
                        </button>
                        <button
                          type="button"
                          className={`btn sm ${t.feynmanPassed ? '' : 'primary'}`}
                          onClick={() => {
                            setQuizNodeId(null);
                            setTestingNodeId(testingNodeId === t.id ? null : t.id);
                          }}
                        >
                          <Mic size={13} />
                          {testingNodeId === t.id ? '收起复述' : t.feynmanPassed ? '再复温' : '闭卷大声讲'}
                        </button>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => onFocusNode(t)}
                        >
                          <BookOpenCheck size={13} /> 微课学习室
                        </button>
                        <button
                          type="button"
                          className="btn ghost icon-only"
                          title="编辑树干"
                          onClick={() => startEdit(t)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn ghost icon-only"
                          title="删除树干"
                          onClick={() => handleDelete(t.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {testingNodeId !== t.id && (
                      <>
                        <p style={{ fontSize: 14.5 }}>{t.summary || '（待补充原理说明）'}</p>
                        {t.example && (
                          <p className="muted" style={{ fontSize: 13.5 }}>
                            <b>生活例子：</b>
                            {t.example}
                          </p>
                        )}
                        {t.feynmanFeedback && (
                          <div
                            style={{
                              background: 'var(--bg2)',
                              border: '1px solid var(--line-soft)',
                              borderRadius: 10,
                              padding: '10px 12px',
                              fontSize: 13,
                            }}
                          >
                            <b style={{ color: 'var(--green-d)' }}>上次闭卷点评：</b>
                            {t.feynmanFeedback}
                          </div>
                        )}
                      </>
                    )}

                    {quizNodeId === t.id && (
                      <QuickQuizCard
                        node={t}
                        onNodeUpdated={() => refresh()}
                        onStartFeynman={() => {
                          setQuizNodeId(null);
                          setTestingNodeId(t.id);
                        }}
                      />
                    )}

                    {testingNodeId === t.id && (
                      <VoiceFeynman
                        node={t}
                        onUpdated={() => refresh()}
                        onClose={() => setTestingNodeId(null)}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn primary" onClick={onGoNext}>
          下一步：04 枝（拆解模块与微任务）→
        </button>
      </div>
    </div>
  );
};
