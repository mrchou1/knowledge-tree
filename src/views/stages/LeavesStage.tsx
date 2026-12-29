import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Globe,
  Inbox,
  Leaf,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { TreeDetail, TreeNode } from '../../../shared/types';
import { api } from '../../api/client';

interface LeavesStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
  onJumpToTrunk: () => void;
  onOpenInbox: () => void;
  onGoNext: () => void;
}

export const LeavesStage: React.FC<LeavesStageProps> = ({
  detail,
  onDetailChange,
  onAskCoach,
  onJumpToTrunk,
  onOpenInbox,
  onGoNext,
}) => {
  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const mountTargets = [...trunks, ...branches];
  const leaves = detail.nodes.filter((n) => n.nodeType === 'leaf');
  const nodeMap = new Map<string, TreeNode>(detail.nodes.map((n) => [n.id, n]));

  const hasUnverifiedTrunks = trunks.length === 0 || trunks.some((t) => !t.feynmanPassed);
  const [gateDismissed, setGateDismissed] = useState(false);

  // Dense-leaf anti-hoarding check (>15 leaves on a single parent or >=6 unmounted floating leaves)
  const leafCountsByParent = new Map<string, number>();
  let floatingCount = 0;
  leaves.forEach((l) => {
    if (!l.parentId) floatingCount++;
    else leafCountsByParent.set(l.parentId, (leafCountsByParent.get(l.parentId) ?? 0) + 1);
  });
  const denseParentEntry = Array.from(leafCountsByParent.entries()).find(([, cnt]) => cnt > 15);
  const denseParentNode = denseParentEntry ? nodeMap.get(denseParentEntry[0]) : null;

  const [onlyThisWeek, setOnlyThisWeek] = useState(false);
  const [filterParent, setFilterParent] = useState<string>('all');
  const [quizMode, setQuizMode] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [showAddForm, setShowAddForm] = useState(leaves.length === 0);

  // Add leaf form
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [example, setExample] = useState('');
  const [parentId, setParentId] = useState<string>(mountTargets[0]?.id ?? '');
  const [thisWeekFocus, setThisWeekFocus] = useState(true);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editExample, setEditExample] = useState('');
  const [editParentId, setEditParentId] = useState('');

  // Quick URL / raw notes import for AI mount filtering
  const [showImport, setShowImport] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [rawNotes, setRawNotes] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [importErr, setImportErr] = useState('');

  const refresh = async () => onDetailChange(await api.getTree(detail.tree.id));

  const handleAddLeaf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await api.createNode(detail.tree.id, {
      nodeType: 'leaf',
      title: title.trim(),
      summary: summary.trim(),
      example: example.trim(),
      parentId: parentId || null,
      thisWeekFocus,
      mastery: 'partial',
    });
    await api.updateTree(detail.tree.id, { stageStates: { leaves: 'verified' } });
    await refresh();
    setTitle('');
    setSummary('');
    setExample('');
    setShowAddForm(false);
  };

  const startEdit = (leaf: TreeNode) => {
    setEditingId(leaf.id);
    setEditTitle(leaf.title);
    setEditSummary(leaf.summary);
    setEditExample(leaf.example);
    setEditParentId(leaf.parentId ?? '');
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

  const handleFetchUrl = async () => {
    if (!importUrl.trim()) return;
    setFetchingUrl(true);
    setImportErr('');
    try {
      const res = await api.fetchUrl(importUrl.trim());
      setRawNotes(`【来源网页】${res.title} (${res.url})\n\n${res.text.slice(0, 3500)}`);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleSendNotesToAI = () => {
    if (!rawNotes.trim()) return;
    onAskCoach(
      `以下是我在学习「${detail.tree.topic}」时收集的原始笔记/网页内容：\n"""\n${rawNotes.slice(0, 4000)}\n"""\n请严格执行“叶”的原则：\n1. 把里面本周项目真正用得上的细节，分别对应挂载到我现有的树干或分枝上，并输出 add_leaf 沉淀卡片（写明 parentTitle）；\n2. 明确指出哪些内容现在哪儿都挂不上、可以直接忽略跳过。`,
    );
    setShowImport(false);
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const visibleLeaves = leaves.filter((l) => {
    if (onlyThisWeek && !l.thisWeekFocus) return false;
    if (filterParent !== 'all' && (l.parentId ?? 'unmounted') !== filterParent) return false;
    return true;
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {hasUnverifiedTrunks && !gateDismissed && (
        <div className="soft-gate-banner">
          <div>
            <b>柔性守门提示：</b>
            {trunks.length === 0
              ? '你还没有立起这棵树的「树干」核心概念，现在收集细节很容易无处可挂、一周就忘。'
              : '还有树干概念尚未通过闭卷口述验证。建议先稳固树干，细节才能真正留下来。'}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn sm primary" onClick={onJumpToTrunk}>
              先去过一遍树干（2分钟）
            </button>
            <button type="button" className="btn sm" onClick={() => setGateDismissed(true)}>
              我知道了，先解锁记细节
            </button>
          </div>
        </div>
      )}

      {(denseParentNode || floatingCount >= 6) && (
        <div className="soft-gate-banner">
          <span>
            <b>防囤积提醒：</b>
            {denseParentNode
              ? `「${denseParentNode.title}」下已挂载超过 15 片细节叶子，叶子过密容易只收藏不内化——建议先去实操或进入「07 修剪」消化一轮！`
              : `当前有 ${floatingCount} 片未挂靠任何树干/分枝的浮叶，建议删掉本周用不到的噪音，或使用 AI 树形整理归位。`}
          </span>
          <button type="button" className="btn sm" onClick={onGoNext}>
            去 07 修剪消化 →
          </button>
        </div>
      )}

      {/* Toolbar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn primary sm"
            onClick={() => setShowAddForm((v) => !v)}
          >
            <Plus size={14} /> {showAddForm ? '收起表单' : '手动挂一片叶'}
          </button>
          <button
            type="button"
            className={`btn sm ${onlyThisWeek ? 'primary' : ''}`}
            onClick={() => setOnlyThisWeek((v) => !v)}
          >
            <Star size={13} /> {onlyThisWeek ? '仅看本周' : '全部细节'}
          </button>
          <select
            className="select"
            style={{ width: 'auto', padding: '5px 10px', fontSize: 13 }}
            value={filterParent}
            onChange={(e) => setFilterParent(e.target.value)}
          >
            <option value="all">按挂靠筛选：全部 ({leaves.length})</option>
            {mountTargets.map((t) => (
              <option key={t.id} value={t.id}>
                挂在「{t.title}」
              </option>
            ))}
            <option value="unmounted">未挂靠浮叶</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn sm ${quizMode ? 'primary' : ''}`}
            onClick={() => {
              setQuizMode((v) => !v);
              setRevealedIds(new Set());
            }}
          >
            {quizMode ? <Eye size={14} /> : <EyeOff size={14} />}
            {quizMode ? '退出闭卷' : '闭卷抽测'}
          </button>
          <button type="button" className="btn sm" onClick={() => setShowImport((v) => !v)}>
            <Globe size={14} /> 粘贴笔记/网址
          </button>
          <button type="button" className="btn sm" onClick={onOpenInbox}>
            <Inbox size={14} /> 落叶收集箱 (PDF)
          </button>
        </div>
      </div>

      {/* Quick URL / Notes AI Mount Filter */}
      {showImport && (
        <div className="card green-tint" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong style={{ color: 'var(--green-d)', fontSize: 14.5 }}>
            反囤积素材导入：让 AI 帮你过滤“该挂的叶”与“先跳过的噪音”
          </strong>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder="可选：粘贴网页 URL 自动提取正文（如 https://...）"
            />
            <button
              type="button"
              className="btn sm"
              disabled={fetchingUrl || !importUrl.trim()}
              onClick={handleFetchUrl}
            >
              {fetchingUrl ? '抓取中...' : '抓正文'}
            </button>
          </div>
          {importErr && <div style={{ color: 'var(--brick)', fontSize: 12.5 }}>{importErr}</div>}
          <textarea
            className="textarea"
            rows={4}
            value={rawNotes}
            onChange={(e) => setRawNotes(e.target.value)}
            placeholder="或直接粘贴你的读书笔记、收藏摘录、教程片段..."
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn primary sm"
              disabled={!rawNotes.trim()}
              onClick={handleSendNotesToAI}
            >
              <Sparkles size={14} /> 交给 AI 挂载诊断
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setShowImport(false)}>
              收起
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Strict-Mount Add Leaf Form */}
      {showAddForm && (
        <form className="card" onSubmit={handleAddLeaf} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 15 }}>
            <Leaf size={16} color="var(--green)" />
            <span>挂上一片新叶子（先回答：它属于哪个树干或分枝？）</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <div className="field">
              <label>细节标题</label>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：鸡胸肉中心温度 74°C 即熟"
              />
            </div>
            <div className="field">
              <label>挂在哪根树干 / 分枝上？</label>
              <select className="select" value={parentId} onChange={(e) => setParentId(e.target.value)}>
                <option value="">暂不确定（标为浮叶）</option>
                {trunks.length > 0 && (
                  <optgroup label="树干（核心原理）">
                    {trunks.map((t) => (
                      <option key={t.id} value={t.id}>
                        树干：{t.title}
                      </option>
                    ))}
                  </optgroup>
                )}
                {branches.length > 0 && (
                  <optgroup label="分枝（子模块）">
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        分枝：{b.title}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <input
              className="input"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="为什么如此（用自己的话一句话记下）"
            />
            <input
              className="input"
              value={example}
              onChange={(e) => setExample(e.target.value)}
              placeholder="实操参数 / 具体用法（选填）"
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={thisWeekFocus}
                onChange={(e) => setThisWeekFocus(e.target.checked)}
                style={{ accentColor: 'var(--green)' }}
              />
              本周项目急需细节
            </label>
            <button type="submit" className="btn primary sm" disabled={!title.trim()}>
              <Plus size={14} /> 挂上枝头
            </button>
          </div>
        </form>
      )}

      {/* Leaves grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: 12 }}>
        {visibleLeaves.map((leaf) => {
          const parent = leaf.parentId ? nodeMap.get(leaf.parentId) : null;
          const hidden = quizMode && !revealedIds.has(leaf.id);
          return (
            <div key={leaf.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {editingId === leaf.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <input className="input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                  <select className="select" value={editParentId} onChange={(e) => setEditParentId(e.target.value)}>
                    <option value="">暂不确定（浮叶）</option>
                    {mountTargets.map((m) => (
                      <option key={m.id} value={m.id}>
                        挂在：{m.title}
                      </option>
                    ))}
                  </select>
                  <textarea className="textarea" rows={2} value={editSummary} onChange={(e) => setEditSummary(e.target.value)} />
                  <input className="input" value={editExample} onChange={(e) => setEditExample(e.target.value)} placeholder="实操用法" />
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn primary sm" onClick={() => saveEdit(leaf.id)}>
                      <Save size={13} /> 保存
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => setEditingId(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <strong style={{ fontSize: 15 }}>{leaf.title}</strong>
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button type="button" className="btn ghost icon-only" title="编辑" onClick={() => startEdit(leaf)}>
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn ghost icon-only"
                        title="删除"
                        onClick={async () => {
                          await api.deleteNode(leaf.id);
                          await refresh();
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className={`badge ${parent ? 'green' : 'gold'}`}>
                      {parent ? `挂在：${parent.title}` : '浮叶（待确认归属）'}
                    </span>
                    {leaf.thisWeekFocus && <span className="badge">本周项目</span>}
                  </div>
                  <div className={hidden ? 'blurred-notes' : ''}>
                    {leaf.summary && <p style={{ fontSize: 13.5 }}>{leaf.summary}</p>}
                    {leaf.example && (
                      <p className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                        <b>实操：</b>
                        {leaf.example}
                      </p>
                    )}
                  </div>
                  {quizMode && (
                    <button type="button" className="btn sm" onClick={() => toggleReveal(leaf.id)}>
                      {hidden ? '先回想一下，点击核对答案' : '重新遮住'}
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn primary" onClick={onGoNext}>
          下一步：07 修剪（暴露误区并纠偏）→
        </button>
      </div>
    </div>
  );
};
