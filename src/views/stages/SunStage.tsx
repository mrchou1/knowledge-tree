import React, { useState } from 'react';
import { BookOpen, Check, Copy, Pencil, Plus, Save, Sparkles, Trash2, Users } from 'lucide-react';
import type { TreeDetail, TreeNode } from '../../../shared/types';
import { api } from '../../api/client';

interface SunStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
  onGoNext: () => void;
}

const CLASSIC_QUESTIONS = [
  '初学者在这个领域总会犯什么错？',
  '如果你今天从零开始，会先学什么？',
  '你这个领域里大多数人会搞错什么？',
  '什么事你花了很多年才真正弄懂？',
  '我还应该去找谁聊或读哪一本书？',
];

export const SunStage: React.FC<SunStageProps> = ({
  detail,
  onDetailChange,
  onAskCoach,
  onGoNext,
}) => {
  const books = detail.nodes.filter((n) => n.nodeType === 'sun_book');
  const experts = detail.nodes.filter((n) => n.nodeType === 'sun_expert');

  const [addKind, setAddKind] = useState<'sun_book' | 'sun_expert' | null>(null);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [example, setExample] = useState('');
  const [copiedBrief, setCopiedBrief] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editExample, setEditExample] = useState('');

  const refresh = async () => onDetailChange(await api.getTree(detail.tree.id));

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addKind || !title.trim()) return;
    await api.createNode(detail.tree.id, {
      nodeType: addKind,
      title: title.trim(),
      summary: summary.trim(),
      example: example.trim(),
    });
    await api.updateTree(detail.tree.id, { stageStates: { sun: 'verified' } });
    await refresh();
    setTitle('');
    setSummary('');
    setExample('');
    setAddKind(null);
  };

  const startEdit = (n: TreeNode) => {
    setEditingId(n.id);
    setEditTitle(n.title);
    setEditSummary(n.summary);
    setEditExample(n.example);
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

  const handleCopyBrief = async () => {
    const res = await api.getReviewCard(detail.tree.id, 'sun');
    try {
      await navigator.clipboard.writeText(res.markdown);
    } catch {
      // ignore
    }
    setCopiedBrief(true);
    setTimeout(() => setCopiedBrief(false), 2200);
  };

  const handleDelete = async (id: string) => {
    await api.deleteNode(id);
    await refresh();
  };

  const renderItem = (item: TreeNode, kind: 'book' | 'expert') => {
    if (editingId === item.id) {
      return (
        <div key={item.id} className="card" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input className="input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
          <textarea className="textarea" rows={2} value={editSummary} onChange={(e) => setEditSummary(e.target.value)} />
          <textarea className="textarea" rows={2} value={editExample} onChange={(e) => setEditExample(e.target.value)} />
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn primary sm" onClick={() => saveEdit(item.id)}>
              <Save size={13} /> 保存
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setEditingId(null)}>
              取消
            </button>
          </div>
        </div>
      );
    }
    return (
      <div key={item.id} className="card soft" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
          <strong style={{ fontSize: 14.5 }}>{item.title}</strong>
          <div style={{ display: 'flex', gap: 2 }}>
            <button type="button" className="btn ghost icon-only" title="编辑" onClick={() => startEdit(item)}>
              <Pencil size={13} />
            </button>
            <button type="button" className="btn ghost icon-only" title="删除" onClick={() => handleDelete(item.id)}>
              <Trash2 size={13} />
            </button>
          </div>
        </div>
        {item.summary && <p style={{ fontSize: 13 }}>{item.summary}</p>}
        {item.example && (
          <p
            className={kind === 'expert' ? 'muted' : undefined}
            style={{
              fontSize: 12.5,
              color: kind === 'book' ? 'var(--brick)' : undefined,
              whiteSpace: 'pre-wrap',
            }}
          >
            <b>{kind === 'book' ? '仍未搞懂：' : '请教问题：'}</b>
            {item.example}
          </p>
        )}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        className="card gold-tint"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
      >
        <div>
          <strong style={{ color: 'var(--gold-d)', fontSize: 15 }}>
            先读书，再问人——绝不把行家时间浪费在书本能讲清的事上
          </strong>
          <div style={{ fontSize: 13, color: 'var(--gold-d)' }}>
            当人们看到你先做了功课、带着具体卡点来请教，他们会愿意分享压箱底的经验。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" onClick={handleCopyBrief}>
            {copiedBrief ? <Check size={14} /> : <Copy size={14} />}
            {copiedBrief ? '已复制请教简报' : '一键复制「行家请教简报」'}
          </button>
          <button
            type="button"
            className="btn sm primary"
            onClick={() =>
              onAskCoach(
                `我要围绕「${detail.tree.topic}」向一位业内行家请教 20 分钟。先告诉我我应该已经掌握什么基础，再写出 7 个书本回答不了的问题（从简到深）及好回答的特征，并推荐 1–2 本经典入门书。`,
              )
            }
          >
            <Sparkles size={13} /> AI 准备书单与 7 问
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn sm" onClick={() => setAddKind(addKind === 'sun_book' ? null : 'sun_book')}>
          <Plus size={14} /> 添加经典书单
        </button>
        <button type="button" className="btn sm" onClick={() => setAddKind(addKind === 'sun_expert' ? null : 'sun_expert')}>
          <Plus size={14} /> 添加行家请教计划
        </button>
      </div>

      {addKind && (
        <form className="card" onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ fontSize: 16 }}>
            {addKind === 'sun_book' ? '添加入门经典书/核心资料' : '添加行家请教对象与问题'}
          </h3>
          <div className="field">
            <label>{addKind === 'sun_book' ? '书名与作者' : '行家角色 / 姓名'}</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={addKind === 'sun_book' ? '例如：《盐、脂肪、酸、热量》' : '例如：资深安全架构师 / 主厨朋友'}
            />
          </div>
          <div className="field">
            <label>{addKind === 'sun_book' ? '推荐理由 / 核心收获' : '聊前我已做的功课'}</label>
            <input
              className="input"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          </div>
          <div className="field">
            <label>{addKind === 'sun_book' ? '读完仍未搞懂的卡点' : '准备请教的书本答不了的关键问题'}</label>
            <textarea
              className="textarea"
              rows={2}
              value={example}
              onChange={(e) => setExample(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn primary sm" disabled={!title.trim()}>
              保存
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setAddKind(null)}>
              取消
            </button>
          </div>
        </form>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: 14 }}>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: 'var(--green-d)' }}>
            <BookOpen size={17} /> 第一步：先读书（{books.length}）
          </div>
          {books.length === 0 ? (
            <p className="muted" style={{ fontSize: 13 }}>
              问懂行的人“初学者需要哪本书？”，或点上方让 AI 推荐 1–2 本口碑经典。
            </p>
          ) : (
            books.map((b) => renderItem(b, 'book'))
          )}
        </div>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: 'var(--gold-d)' }}>
            <Users size={17} /> 第二步：再问人（{experts.length}）
          </div>
          {experts.length === 0 ? (
            <p className="muted" style={{ fontSize: 13 }}>
              读完核心资料后，列好 3–7 个真问题，今天就发出请教消息——在你觉得准备好之前。
            </p>
          ) : (
            experts.map((ex) => renderItem(ex, 'expert'))
          )}
        </div>
      </div>

      <details className="card soft" style={{ padding: '12px 16px' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5, color: 'var(--green-d)' }}>
          参考清单：最值得问行家的 5 个高杠杆问题
        </summary>
        <ol style={{ margin: '10px 0 0', paddingLeft: 20, fontSize: 13.5, color: 'var(--muted)' }}>
          {CLASSIC_QUESTIONS.map((q, i) => (
            <li key={i} style={{ marginBottom: 4 }}>
              {q}
            </li>
          ))}
        </ol>
      </details>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn primary" onClick={onGoNext}>
          下一步：06 叶（挂载项目细节）→
        </button>
      </div>
    </div>
  );
};
