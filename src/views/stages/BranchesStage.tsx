import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpenCheck,
  Brain,
  Check,
  Leaf,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { MasteryLevel, NodeTask, TreeDetail, TreeNode } from '../../../shared/types';
import { api } from '../../api/client';
import { useToast } from '../../components/Toast';

interface BranchesStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
  onFocusNode: (node: TreeNode) => void;
  onGoNext: () => void;
}

const MASTERY_OPTS: Array<{ value: MasteryLevel; label: string }> = [
  { value: 'none', label: '完全不会' },
  { value: 'partial', label: '会一点' },
  { value: 'solid', label: '我会' },
];

export const BranchesStage: React.FC<BranchesStageProps> = ({
  detail,
  onDetailChange,
  onAskCoach,
  onFocusNode,
  onGoNext,
}) => {
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [example, setExample] = useState('');
  const [parentId, setParentId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editExample, setEditExample] = useState('');
  const [editParentId, setEditParentId] = useState('');
  const [genTaskBranchId, setGenTaskBranchId] = useState<string | null>(null);

  // Closed-book structure recall test (Step 4 deliverable!)
  const [recallMode, setRecallMode] = useState(false);
  const [recallInput, setRecallInput] = useState('');
  const [recallChecked, setRecallChecked] = useState<{ hitIds: Set<string>; missedIds: Set<string> } | null>(null);
  const { notify } = useToast();

  const checkStructureRecall = () => {
    const clean = recallInput.toLowerCase().replace(/\s+/g, '');
    const hitIds = new Set<string>();
    const missedIds = new Set<string>();
    branches.forEach((b) => {
      const key = b.title.toLowerCase().replace(/[\s()（）\-_]/g, '');
      const probe = key.slice(0, Math.min(4, key.length));
      if (probe && clean.includes(probe)) hitIds.add(b.id);
      else missedIds.add(b.id);
    });
    setRecallChecked({ hitIds, missedIds });
    notify(`🧠 结构默写核对完成：记住 ${hitIds.size} / ${branches.length} 根分枝`);
  };

  const refresh = async () => {
    onDetailChange(await api.getTree(detail.tree.id));
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await api.createNode(detail.tree.id, {
        nodeType: 'branch',
        title: title.trim(),
        summary: summary.trim(),
        example: example.trim(),
        parentId: parentId || null,
        mastery: 'none',
        thisWeekFocus: branches.length === 0,
      });
      await api.updateTree(detail.tree.id, { stageStates: { branches: 'verified' } });
      await refresh();
      setTitle('');
      setSummary('');
      setExample('');
      setParentId('');
      setShowAdd(false);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (b: TreeNode) => {
    setEditingId(b.id);
    setEditTitle(b.title);
    setEditSummary(b.summary);
    setEditExample(b.example);
    setEditParentId(b.parentId ?? '');
  };

  const saveEdit = async (id: string) => {
    if (!editTitle.trim()) return;
    await api.updateNode(id, {
      title: editTitle.trim(),
      summary: editSummary.trim(),
      example: editExample.trim(),
      parentId: editParentId || null,
    });
    setEditingId(null);
    await refresh();
  };

  const setMastery = async (node: TreeNode, mastery: MasteryLevel) => {
    await api.updateNode(node.id, { mastery });
    await refresh();
  };

  const toggleFocus = async (node: TreeNode) => {
    await api.updateNode(node.id, { thisWeekFocus: !node.thisWeekFocus });
    await refresh();
  };

  const toggleTask = async (branch: TreeNode, task: NodeTask) => {
    const nextTasks = branch.tasks.map((t) =>
      t.id === task.id ? { ...t, done: !t.done } : t,
    );
    await api.updateNode(branch.id, { tasks: nextTasks });
    await refresh();
  };

  const handleGenerateTasks = async (branchId: string) => {
    setGenTaskBranchId(branchId);
    try {
      await api.generateTasks(branchId);
      await refresh();
    } finally {
      setGenTaskBranchId(null);
    }
  };

  const move = async (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= branches.length) return;
    const copy = [...branches];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    const updated = await api.reorderNodes(
      detail.tree.id,
      copy.map((b) => b.id),
    );
    onDetailChange(updated);
  };

  const handleDelete = async (id: string) => {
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
            把大主题拆成 3–6 个分枝，并为当前主攻分枝拆出可执行微任务
          </strong>
          <div className="muted" style={{ fontSize: 13 }}>
            点「微课学习室」即可让 AI 讲师系统精讲、配合 20 分钟实战微任务，一键把精华挂成「叶子」。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {branches.length > 0 && (
            <button
              type="button"
              className={`btn sm ${recallMode ? 'primary' : ''}`}
              onClick={() => {
                setRecallMode((v) => !v);
                setRecallChecked(null);
              }}
            >
              <Brain size={13} /> {recallMode ? '退出默写' : '闭卷默写结构'}
            </button>
          )}
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              onAskCoach(
                `请把「${detail.tree.topic}」拆成 3–6 个可学分枝（结合目标：${detail.tree.rootGoal || '完成实践项目'}），每个标明依附哪根已有树干（parentTitle）并附带 1–2 个今天能落地的微任务（tasks），输出 add_branch 沉淀卡片。`,
              )
            }
          >
            <Sparkles size={13} /> AI 拆解并排序
          </button>
          <button type="button" className="btn primary sm" onClick={() => setShowAdd((v) => !v)}>
            <Plus size={14} /> 添加分枝
          </button>
        </div>
      </div>

      {showAdd && (
        <form className="card" onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ fontSize: 16 }}>新增分枝模块</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            <div className="field">
              <label>分枝名称</label>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：锅具控温 / 攻击面地图 / 故事结构"
              />
            </div>
            <div className="field">
              <label>依附树干（可选）</label>
              <select className="select" value={parentId} onChange={(e) => setParentId(e.target.value)}>
                <option value="">不限定</option>
                {trunks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label>它的作用是什么</label>
            <input
              className="input"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="一句话说明为什么需要学会这一块..."
            />
          </div>
          <div className="field">
            <label>依赖关系 / 切入点</label>
            <input
              className="input"
              value={example}
              onChange={(e) => setExample(e.target.value)}
              placeholder="例如：依赖树干「权限边界」"
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn primary sm" disabled={saving || !title.trim()}>
              保存分枝
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setShowAdd(false)}>
              取消
            </button>
          </div>
        </form>
      )}

      {recallMode && (
        <div className="feynman-box">
          <div>
            <strong style={{ color: 'var(--green-d)', fontSize: 15 }}>
              闭卷凭记忆默写结构（下方分枝列表已模糊遮罩）
            </strong>
            <div className="muted" style={{ fontSize: 12.5 }}>
              不看下面卡片，凭记忆写出「{detail.tree.topic}」拆出来的 {branches.length} 个核心部分及先后顺序：
            </div>
          </div>
          <textarea
            className="textarea"
            rows={4}
            value={recallInput}
            onChange={(e) => setRecallInput(e.target.value)}
            placeholder="例如：1. 攻击面地图  2. 智能体运行解剖  3. ..."
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn primary sm"
              disabled={!recallInput.trim()}
              onClick={checkStructureRecall}
            >
              核对结构记忆
            </button>
            {recallChecked && (
              <span className="badge green">
                记住 {recallChecked.hitIds.size} / {branches.length}（漏记的标为黄色提示）
              </span>
            )}
          </div>
        </div>
      )}

      <div
        className={recallMode && !recallChecked ? 'blurred-notes' : undefined}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {branches.map((b, idx) => {
          const parentTrunk = trunks.find((t) => t.id === b.parentId);
          const doneTasks = b.tasks.filter((t) => t.done).length;
          return (
            <div
              key={b.id}
              className="card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                borderLeft: b.thisWeekFocus ? '4px solid var(--green)' : undefined,
              }}
            >
              {editingId === b.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
                    <input
                      className="input"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="分枝标题"
                    />
                    <select
                      className="select"
                      value={editParentId}
                      onChange={(e) => setEditParentId(e.target.value)}
                    >
                      <option value="">依附树干：暂未关联</option>
                      {trunks.map((t) => (
                        <option key={t.id} value={t.id}>
                          依附树干：{t.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    className="textarea"
                    rows={2}
                    value={editSummary}
                    onChange={(e) => setEditSummary(e.target.value)}
                    placeholder="分枝作用"
                  />
                  <input
                    className="input"
                    value={editExample}
                    onChange={(e) => setEditExample(e.target.value)}
                    placeholder="依赖 / 切入说明"
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn primary sm" onClick={() => saveEdit(b.id)}>
                      <Save size={13} /> 保存修改
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => setEditingId(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="badge">#{idx + 1}</span>
                      <h3 style={{ fontSize: 18 }}>{b.title}</h3>
                      {recallChecked && (
                        <span className={`badge ${recallChecked.hitIds.has(b.id) ? 'green' : 'gold'}`}>
                          {recallChecked.hitIds.has(b.id) ? '✓ 默写命中' : '漏记需强化'}
                        </span>
                      )}
                      {parentTrunk ? (
                        <span className="badge green">依附：{parentTrunk.title}</span>
                      ) : (
                        <span className="badge">未连树干</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => onFocusNode(b)}
                      >
                        <BookOpenCheck size={13} /> 微课学习室
                      </button>
                      <button
                        type="button"
                        className={`btn sm ${b.thisWeekFocus ? 'primary' : ''}`}
                        onClick={() => toggleFocus(b)}
                      >
                        <Star size={13} /> {b.thisWeekFocus ? '本周主攻' : '主攻'}
                      </button>
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        title="编辑分枝"
                        onClick={() => startEdit(b)}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        disabled={idx === 0}
                        title="上移优先级"
                        onClick={() => move(idx, -1)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        disabled={idx === branches.length - 1}
                        title="下移优先级"
                        onClick={() => move(idx, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        title="删除分枝"
                        onClick={() => handleDelete(b.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {b.summary && <p style={{ fontSize: 14 }}>{b.summary}</p>}
                  {b.example && (
                    <p className="muted" style={{ fontSize: 13 }}>
                      <b>依赖 / 切入：</b>
                      {b.example}
                    </p>
                  )}

                  {/* Inline Actionable Checklist right inside Branch card */}
                  {b.tasks.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--green-d)' }}>
                        今日可执行微任务（{doneTasks}/{b.tasks.length}）
                      </div>
                      {b.tasks.map((task) => (
                        <div key={task.id} className={`checklist-row ${task.done ? 'done' : ''}`} style={{ padding: '7px 10px' }}>
                          <input
                            type="checkbox"
                            checked={task.done}
                            onChange={() => toggleTask(b, task)}
                            style={{ accentColor: 'var(--green)', width: 16, height: 16, marginTop: 2, cursor: 'pointer' }}
                          />
                          <span className="checklist-text" style={{ flex: 1, fontSize: 13 }}>
                            {task.text}
                          </span>
                          {task.convertedLeafId ? (
                            <span className="badge green">
                              <Check size={11} /> 已转叶
                            </span>
                          ) : (
                            task.done && (
                              <button
                                type="button"
                                className="btn sm"
                                style={{ padding: '2px 8px', fontSize: 12 }}
                                onClick={async () => {
                                  const res = await api.taskToLeaf(b.id, task.id, { title: task.text.slice(0, 50) });
                                  onDetailChange(res.detail);
                                }}
                              >
                                <Leaf size={12} /> 转叶子
                              </button>
                            )
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        掌握度：
                      </span>
                      {MASTERY_OPTS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`btn sm ${b.mastery === opt.value ? 'primary' : ''}`}
                          onClick={() => setMastery(b, opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={genTaskBranchId === b.id}
                      onClick={() => handleGenerateTasks(b.id)}
                    >
                      <Sparkles size={13} />
                      {genTaskBranchId === b.id ? '拆解微任务中...' : '生成可执行微任务（直接入清单）'}
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn primary" onClick={onGoNext}>
          下一步：05 太阳（书单与行家请教）→
        </button>
      </div>
    </div>
  );
};
