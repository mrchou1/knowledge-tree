import React, { useEffect, useState } from 'react';
import { Clock, Play, Pause, RotateCcw, Sparkles, Sprout, Plus, Trash2 } from 'lucide-react';
import type { TreeDetail } from '../../../shared/types';
import { api } from '../../api/client';

interface SoilStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onOpenTree: (treeId: string) => void;
  onAskCoach: (prompt: string) => void;
  onGoNext: () => void;
}

export const SoilStage: React.FC<SoilStageProps> = ({
  detail,
  onDetailChange,
  onOpenTree,
  onAskCoach,
  onGoNext,
}) => {
  const [secondsLeft, setSecondsLeft] = useState(15 * 60);
  const [running, setRunning] = useState(false);
  const [topic, setTopic] = useState('');
  const [surprisingFact, setSurprisingFact] = useState('');
  const [connectionNote, setConnectionNote] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          setRunning(false);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const ss = String(secondsLeft % 60).padStart(2, '0');

  const handleAddSpark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim()) return;
    setAdding(true);
    try {
      await api.createSoil({
        treeId: detail.tree.id,
        topic: topic.trim(),
        surprisingFact: surprisingFact.trim(),
        connectionNote: connectionNote.trim(),
        status: 'saved',
      });
      await api.updateTree(detail.tree.id, { stageStates: { soil: 'verified' } });
      const updated = await api.getTree(detail.tree.id);
      onDetailChange(updated);
      setTopic('');
      setSurprisingFact('');
      setConnectionNote('');
    } finally {
      setAdding(false);
    }
  };

  const handleSprout = async (sparkId: string) => {
    const newTree = await api.sproutSoil(sparkId);
    onOpenTree(newTree.tree.id);
  };

  const handleDelete = async (sparkId: string) => {
    await api.deleteSoil(sparkId);
    onDetailChange(await api.getTree(detail.tree.id));
  };

  const activeSparks = detail.soilSparks.filter((s) => s.status !== 'skipped');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 15-min guilt-free curiosity timer */}
      <div className="card gold-tint" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Clock size={22} color="var(--gold-d)" />
          <div>
            <div style={{ fontWeight: 700, color: 'var(--gold-d)' }}>
              15 分钟土壤漫游计时器 · <span style={{ fontFamily: 'monospace', fontSize: 17 }}>{mm}:{ss}</span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--gold-d)' }}>
              围绕「{detail.tree.topic}」广泛读一点——读几段觉得无聊就毫不愧疚地换下一个，只记下让你惊讶的事。
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm primary" onClick={() => setRunning((r) => !r)}>
            {running ? <Pause size={14} /> : <Play size={14} />}
            {running ? '暂停' : '开始漫游'}
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setRunning(false);
              setSecondsLeft(15 * 60);
            }}
          >
            <RotateCcw size={13} /> 重置
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              onAskCoach(
                `给我一个和「${detail.tree.topic}」相关或跨界呼应、我大概率不知道的有趣概念（200字以内），包含一个令人惊讶的事实以及和我已有知识的连接，然后问我“深入，还是下一个？”。`,
              )
            }
          >
            <Sparkles size={13} /> AI 推一个惊喜主题
          </button>
        </div>
      </div>

      {/* Add surprising discovery */}
      <form className="card" onSubmit={handleAddSpark} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 style={{ fontSize: 17 }}>记下让你惊讶的事（目标：1–3 件）</h3>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field">
            <label>探索到的主题 / 视角</label>
            <input
              className="input"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="例如：美拉德反应与咖啡烘焙"
            />
          </div>
          <div className="field">
            <label>它和我已知知识的联想</label>
            <input
              className="input"
              value={connectionNote}
              onChange={(e) => setConnectionNote(e.target.value)}
              placeholder="例如：就像电源稳压器 / 临界阈值"
            />
          </div>
        </div>
        <div className="field">
          <label>让我惊讶的事实</label>
          <input
            className="input"
            value={surprisingFact}
            onChange={(e) => setSurprisingFact(e.target.value)}
            placeholder="记下一句颠覆直觉或让你眼前一亮的发现..."
          />
        </div>
        <div>
          <button type="submit" className="btn primary sm" disabled={adding || !topic.trim()}>
            <Plus size={14} /> 记入土壤库
          </button>
        </div>
      </form>

      {/* Saved sparks list */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        {activeSparks.map((s) => (
          <div key={s.id} className="card soft" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <strong style={{ fontSize: 15.5, fontFamily: 'var(--serif)' }}>{s.topic}</strong>
              <button
                type="button"
                className="btn ghost icon-only"
                title="删除"
                onClick={() => handleDelete(s.id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
            {s.summary && <p style={{ fontSize: 13.5 }}>{s.summary}</p>}
            {s.surprisingFact && (
              <div style={{ fontSize: 13, color: 'var(--green-d)', background: 'var(--green-xl)', padding: '7px 10px', borderRadius: 8 }}>
                <b>惊讶点：</b>
                {s.surprisingFact}
              </div>
            )}
            {s.connectionNote && (
              <div className="muted" style={{ fontSize: 12.5 }}>
                <b>跨界联想：</b>
                {s.connectionNote}
              </div>
            )}
            <div style={{ marginTop: 'auto', paddingTop: 6 }}>
              {s.sproutedTreeId ? (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => onOpenTree(s.sproutedTreeId!)}
                >
                  已发芽 → 打开这棵树
                </button>
              ) : (
                <button type="button" className="btn sm" onClick={() => handleSprout(s.id)}>
                  <Sprout size={14} /> 将来为它种一棵新树
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <button
          type="button"
          className="btn ghost sm"
          onClick={async () => {
            const updated = await api.updateTree(detail.tree.id, {
              stageStates: { soil: 'skipped' },
              currentStage: 'trunk',
            });
            onDetailChange(updated);
          }}
        >
          方向已明确，跳过土壤直奔树干
        </button>
        <button type="button" className="btn primary" onClick={onGoNext}>
          下一步：03 树干（核心原理）→
        </button>
      </div>
    </div>
  );
};
