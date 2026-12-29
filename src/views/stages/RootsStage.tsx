import React, { useEffect, useState } from 'react';
import { Check, Pencil, Plus, Save, Sparkles, Trash2 } from 'lucide-react';
import type { TreeDetail } from '../../../shared/types';
import { api } from '../../api/client';

interface RootsStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
  onOpenBlueprint: () => void;
  onGoNext: () => void;
}

export const RootsStage: React.FC<RootsStageProps> = ({
  detail,
  onDetailChange,
  onAskCoach,
  onOpenBlueprint,
  onGoNext,
}) => {
  const { tree } = detail;
  const [rootGoal, setRootGoal] = useState(tree.rootGoal);
  const [rootDeadline, setRootDeadline] = useState(tree.rootDeadline);
  const [rootProject, setRootProject] = useState(tree.rootProject);
  const [stuckPoints, setStuckPoints] = useState<string[]>(tree.rootStuckPoints);
  const [stuckDone, setStuckDone] = useState<boolean[]>(tree.rootStuckDone);
  const [newStuck, setNewStuck] = useState('');
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editStuckVal, setEditStuckVal] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);

  useEffect(() => {
    setRootGoal(tree.rootGoal);
    setRootDeadline(tree.rootDeadline);
    setRootProject(tree.rootProject);
    setStuckPoints(tree.rootStuckPoints);
    setStuckDone(tree.rootStuckDone);
  }, [
    tree.id,
    tree.rootGoal,
    tree.rootDeadline,
    tree.rootProject,
    tree.rootStuckPoints,
    tree.rootStuckDone,
  ]);

  const persist = async (
    nextPoints = stuckPoints,
    nextDone = stuckDone,
    markVerified = false,
  ) => {
    setSaving(true);
    try {
      const updated = await api.updateTree(tree.id, {
        rootGoal,
        rootDeadline,
        rootProject,
        rootStuckPoints: nextPoints,
        rootStuckDone: nextDone,
        ...(markVerified || rootGoal.trim() ? { stageStates: { roots: 'verified' } } : {}),
      });
      onDetailChange(updated);
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 1600);
    } finally {
      setSaving(false);
    }
  };

  const addStuckPoint = async () => {
    if (!newStuck.trim()) return;
    const nextP = [...stuckPoints, newStuck.trim()];
    const nextD = [...stuckDone, false];
    setStuckPoints(nextP);
    setStuckDone(nextD);
    setNewStuck('');
    await persist(nextP, nextD);
  };

  const toggleStuckDone = async (idx: number) => {
    const nextD = stuckPoints.map((_, i) => (i === idx ? !stuckDone[i] : Boolean(stuckDone[i])));
    setStuckDone(nextD);
    await persist(stuckPoints, nextD);
  };

  const saveEditStuck = async (idx: number) => {
    if (!editStuckVal.trim()) return;
    const nextP = stuckPoints.map((p, i) => (i === idx ? editStuckVal.trim() : p));
    setStuckPoints(nextP);
    setEditingIdx(null);
    await persist(nextP, stuckDone);
  };

  const removeStuck = async (idx: number) => {
    const nextP = stuckPoints.filter((_, i) => i !== idx);
    const nextD = stuckDone.filter((_, i) => i !== idx);
    setStuckPoints(nextP);
    setStuckDone(nextD);
    await persist(nextP, nextD);
  };

  const doneCount = stuckDone.filter(Boolean).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card green-tint" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <strong style={{ color: 'var(--green-d)', fontSize: 15 }}>
            补完这句话，给大脑一个保留知识的理由
          </strong>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              onAskCoach(
                `我想学「${tree.topic}」，但我怕半途而废。请一次问我 1 个简短问题（共 5 个），帮我挖出真实目的，然后建议 3 个两周内能完成的小项目。`,
              )
            }
          >
            <Sparkles size={13} /> 让 AI 5 问帮我挖目标
          </button>
        </div>

        <div className="field">
          <label>一句带日期的强理由（我学这个，是为了能在 __ 前 __）</label>
          <input
            className="input"
            value={rootGoal}
            onChange={(e) => setRootGoal(e.target.value)}
            placeholder={`例如：我学${tree.topic}，是为了能在两周内独立做出……`}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
          <div className="field">
            <label>真实截止日期</label>
            <input
              className="input"
              type="date"
              value={rootDeadline}
              onChange={(e) => setRootDeadline(e.target.value)}
            />
          </div>
          <div className="field">
            <label>第一天就开干的真实小项目</label>
            <input
              className="input"
              value={rootProject}
              onChange={(e) => setRootProject(e.target.value)}
              placeholder="在你觉得准备好之前就开始做的具体作品/实战任务"
            />
          </div>
        </div>

        {/* V3.5 Dual-Path Accelerator: One-Click First-Principles Blueprint */}
        <div
          className="card"
          style={{
            padding: '12px 14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            borderColor: '#BFD8C2',
          }}
        >
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--green-d)' }}>
              明确目标后，想直接跳进学习状态？
            </div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
              点击由 AI 从第一性原理一次规划「卡点清单 + 土壤 + 核心树干 + 分枝微任务 + 书单 + 第 1 课微课目录」（预览勾选后入树，刻意留白叶子与修剪）。
            </div>
          </div>
          <button
            type="button"
            className="btn primary sm"
            disabled={saving}
            onClick={async () => {
              await persist(stuckPoints, stuckDone, Boolean(rootGoal.trim()));
              onOpenBlueprint();
            }}
          >
            <Sparkles size={14} /> AI 规划学习内容（预览蓝图）
          </button>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h3 style={{ fontSize: 17 }}>实战卡点闯关清单</h3>
              {stuckPoints.length > 0 && (
                <span className="badge green">
                  已打通 {doneCount} / {stuckPoints.length}
                </span>
              )}
            </div>
            <p className="muted" style={{ fontSize: 13 }}>
              每次卡住只学刚好够用的知识，打通一个勾掉一个。
            </p>
          </div>
          {rootProject.trim() && (
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                onAskCoach(
                  `我选定的实战小项目是：「${rootProject}」（截止日：${rootDeadline || '两周内'}）。请按“我会先后卡在哪里”的顺序列出 3–5 个卡点，并给出 update_root 沉淀卡。`,
                )
              }
            >
              <Sparkles size={13} /> AI 推演卡点路线
            </button>
          )}
        </div>

        {stuckPoints.length > 0 && (
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${Math.round((doneCount / stuckPoints.length) * 100)}%` }}
            />
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {stuckPoints.map((pt, idx) => {
            const checked = Boolean(stuckDone[idx]);
            return (
              <div
                key={idx}
                className={`checklist-row ${checked ? 'done' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleStuckDone(idx)}
                  style={{ accentColor: 'var(--green)', width: 17, height: 17, marginTop: 2, cursor: 'pointer' }}
                />
                {editingIdx === idx ? (
                  <div style={{ flex: 1, display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      value={editStuckVal}
                      onChange={(e) => setEditStuckVal(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          saveEditStuck(idx);
                        }
                      }}
                    />
                    <button type="button" className="btn primary sm" onClick={() => saveEditStuck(idx)}>
                      保存
                    </button>
                  </div>
                ) : (
                  <span className="checklist-text" style={{ flex: 1 }}>
                    {pt}
                  </span>
                )}
                <div style={{ display: 'flex', gap: 2 }}>
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    title="编辑卡点"
                    onClick={() => {
                      setEditingIdx(idx);
                      setEditStuckVal(pt);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    title="删除卡点"
                    onClick={() => removeStuck(idx)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            value={newStuck}
            onChange={(e) => setNewStuck(e.target.value)}
            placeholder="添加预计会卡住的真实问题，按 Enter 加入..."
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addStuckPoint();
              }
            }}
          />
          <button type="button" className="btn" onClick={addStuckPoint}>
            <Plus size={14} /> 添加
          </button>
        </div>
      </div>

      <details className="card soft" style={{ padding: '12px 16px' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5, color: 'var(--green-d)' }}>
          对照检查：我的理由是「弱理由」还是「强理由」？
        </summary>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10, fontSize: 13 }}>
          <div className="muted">
            <b>弱理由（容易忘）</b>
            <div>· 学 Excel / 学编程 / 学设计</div>
          </div>
          <div style={{ color: 'var(--green-d)' }}>
            <b>强理由（带日期+真实事）</b>
            <div>· 周五前用它理清本月账单 / 给家里小店做个网页</div>
          </div>
        </div>
      </details>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn primary"
          disabled={saving}
          onClick={() => persist(stuckPoints, stuckDone, true)}
        >
          {savedFlag ? <Check size={15} /> : <Save size={15} />}
          {savedFlag ? '已扎根保存' : saving ? '保存中...' : '保存根目标'}
        </button>
        <button type="button" className="btn" onClick={onGoNext}>
          下一步：02 土壤（泛读探索）→
        </button>
      </div>
    </div>
  );
};
