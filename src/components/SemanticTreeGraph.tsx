import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpenCheck,
  Leaf,
  Maximize2,
  Plus,
  Scissors,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { StageKey, TreeDetail, TreeNode } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface SemanticTreeGraphProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onFocusNode: (node: TreeNode) => void;
  onJumpStage: (stage: StageKey) => void;
  onOpenOrganize: () => void;
}

type GraphFilter = 'all' | 'focus' | 'unverified' | 'pruning';

interface PositionedNode {
  id: string;
  kind: 'root' | 'trunk' | 'branch' | 'leaf' | 'sun' | 'soil';
  title: string;
  subtitle: string;
  x: number;
  y: number;
  w: number;
  h: number;
  status: 'solid' | 'stale' | 'needs_pruning' | 'neutral';
  highlight: boolean;
  rawNode?: TreeNode;
  stage: StageKey;
}

interface GraphEdge {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  dashed?: boolean;
  tone?: 'green' | 'gold' | 'muted';
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export const SemanticTreeGraph: React.FC<SemanticTreeGraphProps> = ({
  detail,
  onDetailChange,
  onFocusNode,
  onJumpStage,
  onOpenOrganize,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState<GraphFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [quickLeafTitle, setQuickLeafTitle] = useState('');
  const dragStartRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const { notify } = useToast();

  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const unlinkedCount = branches.filter((b) => !b.parentId).length;

  const openPruneNodeIds = useMemo(
    () =>
      new Set(
        detail.pruningRecords.filter((p) => !p.resolved && p.nodeId).map((p) => p.nodeId!),
      ),
    [detail.pruningRecords],
  );

  const { nodes, edges, canvasW, canvasH } = useMemo(() => {
    const tList = detail.nodes.filter((n) => n.nodeType === 'trunk');
    const bList = detail.nodes.filter((n) => n.nodeType === 'branch');
    const leaves = detail.nodes.filter((n) => n.nodeType === 'leaf');
    const suns = detail.nodes.filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert');
    const soils = detail.soilSparks.filter((s) => s.status !== 'skipped').slice(0, 6);

    const maxCols = Math.max(4, tList.length, bList.length, Math.min(leaves.length, 6));
    const W = Math.max(920, maxCols * 185 + 120);
    const H = 760;
    const cx = W / 2;

    const placed: PositionedNode[] = [];
    const links: GraphEdge[] = [];
    const posMap = new Map<string, { x: number; y: number; h: number }>();

    const matchesFilter = (item: {
      nodeType?: string;
      feynmanPassed?: boolean;
      thisWeekFocus?: boolean;
      needsPrune?: boolean;
    }): boolean => {
      if (filter === 'all') return true;
      if (filter === 'focus') return Boolean(item.thisWeekFocus);
      if (filter === 'unverified') return item.nodeType === 'trunk' && !item.feynmanPassed;
      if (filter === 'pruning') return Boolean(item.needsPrune);
      return true;
    };

    suns.forEach((s, i) => {
      const span = Math.min(W - 180, Math.max(240, suns.length * 220));
      const x = suns.length === 1 ? 150 : 120 + (i / (suns.length - 1)) * span;
      placed.push({
        id: s.id,
        kind: 'sun',
        title: s.title,
        subtitle: s.nodeType === 'sun_book' ? '经典书单' : '行家请教',
        x,
        y: 56,
        w: 178,
        h: 48,
        status: 'neutral',
        highlight: filter === 'all',
        rawNode: s,
        stage: 'sun',
      });
    });

    const rootY = 576;
    placed.push({
      id: '__root__',
      kind: 'root',
      title: detail.tree.title,
      subtitle: detail.tree.rootGoal || '点击前往 01 根设定目标',
      x: cx,
      y: rootY,
      w: 320,
      h: 64,
      status: detail.tree.rootGoal ? 'solid' : 'stale',
      highlight: filter === 'all',
      stage: 'roots',
    });

    soils.forEach((sp, i) => {
      const span = Math.min(W - 180, Math.max(200, soils.length * 165));
      const x = soils.length === 1 ? cx : cx - span / 2 + (i / (soils.length - 1)) * span;
      placed.push({
        id: sp.id,
        kind: 'soil',
        title: sp.topic,
        subtitle: sp.surprisingFact || '土壤探索发现',
        x,
        y: 684,
        w: 150,
        h: 44,
        status: 'neutral',
        highlight: filter === 'all',
        stage: 'soil',
      });
      links.push({ fromX: cx, fromY: rootY + 32, toX: x, toY: 662, dashed: true, tone: 'muted' });
    });

    const trunkY = 434;
    tList.forEach((t, i) => {
      const span = Math.min(W - 220, Math.max(220, (tList.length - 1) * 195));
      const x = tList.length === 1 ? cx : cx - span / 2 + (i / (tList.length - 1)) * span;
      const needsPrune = openPruneNodeIds.has(t.id);
      const status = needsPrune ? 'needs_pruning' : t.feynmanPassed ? 'solid' : 'stale';
      placed.push({
        id: t.id,
        kind: 'trunk',
        title: t.title,
        subtitle: t.feynmanPassed ? '✓ 闭卷过关' : '待闭卷验证',
        x,
        y: trunkY,
        w: 168,
        h: 58,
        status,
        highlight: matchesFilter({
          nodeType: 'trunk',
          feynmanPassed: t.feynmanPassed,
          thisWeekFocus: t.thisWeekFocus,
          needsPrune,
        }),
        rawNode: t,
        stage: 'trunk',
      });
      posMap.set(t.id, { x, y: trunkY, h: 58 });
      links.push({ fromX: cx, fromY: rootY - 32, toX: x, toY: trunkY + 29, tone: 'green' });
    });

    const branchY = 296;
    bList.forEach((b, i) => {
      const span = Math.min(W - 180, Math.max(220, (bList.length - 1) * 185));
      const x = bList.length === 1 ? cx : cx - span / 2 + (i / (bList.length - 1)) * span;
      const needsPrune = openPruneNodeIds.has(b.id);
      const status = needsPrune ? 'needs_pruning' : b.mastery === 'solid' ? 'solid' : 'stale';
      const taskDone = b.tasks.filter((tk) => tk.done).length;
      const subtitle =
        b.tasks.length > 0
          ? `任务 ${taskDone}/${b.tasks.length}${b.thisWeekFocus ? ' · 主攻' : ''}`
          : b.thisWeekFocus
            ? '⭐ 本周主攻'
            : b.mastery === 'solid'
              ? '已掌握'
              : b.mastery === 'partial'
                ? '会一点'
                : '待攻克';
      placed.push({
        id: b.id,
        kind: 'branch',
        title: b.title,
        subtitle,
        x,
        y: branchY,
        w: 166,
        h: 56,
        status,
        highlight: matchesFilter({
          nodeType: 'branch',
          thisWeekFocus: b.thisWeekFocus,
          needsPrune,
        }),
        rawNode: b,
        stage: 'branches',
      });
      posMap.set(b.id, { x, y: branchY, h: 56 });

      const parentPos = b.parentId ? posMap.get(b.parentId) : null;
      if (parentPos) {
        links.push({
          fromX: parentPos.x,
          fromY: parentPos.y - parentPos.h / 2,
          toX: x,
          toY: branchY + 28,
          tone: 'green',
        });
      } else {
        links.push({
          fromX: cx,
          fromY: tList.length > 0 ? trunkY - 29 : rootY - 32,
          toX: x,
          toY: branchY + 28,
          dashed: true,
          tone: 'muted',
        });
      }
    });

    leaves.forEach((l, i) => {
      const cols = Math.max(1, leaves.length);
      const span = Math.min(W - 150, Math.max(180, (cols - 1) * 155));
      const x = cols === 1 ? cx : cx - span / 2 + (i / (cols - 1)) * span;
      const y = leaves.length > 5 && i % 2 === 1 ? 196 : 146;
      const needsPrune = openPruneNodeIds.has(l.id);
      placed.push({
        id: l.id,
        kind: 'leaf',
        title: l.title,
        subtitle: l.thisWeekFocus ? '本周项目细节' : '已挂载细节',
        x,
        y,
        w: 146,
        h: 46,
        status: needsPrune ? 'needs_pruning' : l.parentId ? 'solid' : 'stale',
        highlight: matchesFilter({
          nodeType: 'leaf',
          thisWeekFocus: l.thisWeekFocus,
          needsPrune,
        }),
        rawNode: l,
        stage: 'leaves',
      });

      const parentPos = l.parentId ? posMap.get(l.parentId) : null;
      if (parentPos) {
        links.push({
          fromX: parentPos.x,
          fromY: parentPos.y - parentPos.h / 2,
          toX: x,
          toY: y + 23,
          tone: 'green',
        });
      } else {
        links.push({
          fromX: cx,
          fromY: branchY - 28,
          toX: x,
          toY: y + 23,
          dashed: true,
          tone: 'gold',
        });
      }
    });

    return { nodes: placed, edges: links, canvasW: W, canvasH: H };
  }, [detail, filter, openPruneNodeIds]);

  const selected = nodes.find((n) => n.id === selectedId) ?? null;

  const refresh = async () => onDetailChange(await api.getTree(detail.tree.id));

  const handleChangeParent = async (node: TreeNode, newParentId: string) => {
    await api.updateNode(node.id, { parentId: newParentId || null });
    await refresh();
    notify('🔗 已更新节点父子连线');
  };

  const handleQuickAddLeaf = async (e: React.FormEvent, parentNode: TreeNode) => {
    e.preventDefault();
    if (!quickLeafTitle.trim()) return;
    await api.createNode(detail.tree.id, {
      nodeType: 'leaf',
      title: quickLeafTitle.trim(),
      parentId: parentNode.id,
      thisWeekFocus: true,
      mastery: 'partial',
    });
    setQuickLeafTitle('');
    await refresh();
    notify(`🍃 已挂新叶到「${parentNode.title}」`);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-graph-node]')) return;
    setDragging(true);
    dragStartRef.current = { mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging || !dragStartRef.current) return;
    setPan({
      x: dragStartRef.current.px + (e.clientX - dragStartRef.current.mx),
      y: dragStartRef.current.py + (e.clientY - dragStartRef.current.my),
    });
  };

  const onPointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const nodeStyle = (n: PositionedNode) => {
    if (n.kind === 'root') return { fill: '#2E6B3C', stroke: '#1F4A2A', text: '#FFFFFF', sub: '#DDF0E0' };
    if (n.kind === 'sun') return { fill: '#FBF3DF', stroke: '#D9A441', text: '#7A5A16', sub: '#997524' };
    if (n.kind === 'soil') return { fill: '#EFE9DA', stroke: '#C8BEAA', text: '#4B574E', sub: '#768278' };
    if (n.status === 'needs_pruning') return { fill: '#F8E8E4', stroke: '#B5483A', text: '#8C2F24', sub: '#B5483A' };
    if (n.kind === 'trunk') {
      return n.status === 'solid'
        ? { fill: '#E4EEE5', stroke: '#2E6B3C', text: '#1F4A2A', sub: '#2E6B3C' }
        : { fill: '#FFFFFF', stroke: '#D9A441', text: '#1E2621', sub: '#8A6417' };
    }
    if (n.kind === 'branch') {
      return n.status === 'solid'
        ? { fill: '#F0F5EF', stroke: '#3F8C4E', text: '#1F4A2A', sub: '#3F8C4E' }
        : { fill: '#FFFFFF', stroke: '#B8C4BA', text: '#1E2621', sub: '#5F6D63' };
    }
    return { fill: '#F4FAF4', stroke: '#7DBB86', text: '#1F4A2A', sub: '#4C7A54' };
  };

  return (
    <div className="graph-shell">
      <div className="graph-canvas-card">
        <div className="graph-toolbar">
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong style={{ fontSize: 13.5, color: 'var(--green-d)', marginRight: 4 }}>
              活语义知识树图谱
            </strong>
            {(
              [
                ['all', '全景'],
                ['unverified', '待检验树干'],
                ['focus', '本周主攻'],
                ['pruning', '待修剪'],
              ] as Array<[GraphFilter, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn sm ${filter === k ? 'primary' : ''}`}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn sm ${unlinkedCount > 0 ? 'primary' : ''}`}
              onClick={onOpenOrganize}
            >
              <Sparkles size={13} />
              {unlinkedCount > 0 ? `AI 梳理归属与去重 (${unlinkedCount} 悬空)` : 'AI 梳理树形'}
            </button>
            <button
              type="button"
              className="btn ghost icon-only"
              title="缩小"
              onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.15).toFixed(2))))}
            >
              <ZoomOut size={15} />
            </button>
            <span className="muted" style={{ fontSize: 12, minWidth: 40, textAlign: 'center' }}>
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              className="btn ghost icon-only"
              title="放大"
              onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.15).toFixed(2))))}
            >
              <ZoomIn size={15} />
            </button>
            <button
              type="button"
              className="btn ghost icon-only"
              title="重置视野"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
            >
              <Maximize2 size={14} />
            </button>
          </div>
        </div>

        <div
          className="graph-viewport"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
        >
          <svg
            viewBox={`0 0 ${canvasW} ${canvasH}`}
            width="100%"
            height="100%"
            style={{
              minHeight: 540,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: dragging ? 'none' : 'transform 0.14s ease',
            }}
          >
            <rect x="0" y="520" width={canvasW} height={canvasH - 520} fill="rgba(233, 225, 208, 0.52)" />
            <line x1="20" y1="520" x2={canvasW - 20} y2="520" stroke="#9C9584" strokeWidth="1.5" strokeDasharray="6 6" />
            <text x="28" y="510" fill="#7A867C" fontSize="11.5" fontWeight="600">
              地平线以上 · 树干 / 分枝 / 挂载叶子 / 太阳
            </text>
            <text x="28" y="538" fill="#8C7F68" fontSize="11.5" fontWeight="600">
              地平线以下 · 根（目标锚定）与跨界土壤
            </text>

            {edges.map((e, idx) => {
              const midY = (e.fromY + e.toY) / 2;
              const d = `M ${e.fromX} ${e.fromY} C ${e.fromX} ${midY}, ${e.toX} ${midY}, ${e.toX} ${e.toY}`;
              const stroke =
                e.tone === 'green' ? '#6CA175' : e.tone === 'gold' ? '#D9A441' : '#B7B2A3';
              return (
                <path
                  key={idx}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={e.dashed ? 1.5 : 2.2}
                  strokeDasharray={e.dashed ? '5 4' : undefined}
                  opacity={filter === 'all' ? 0.8 : 0.3}
                />
              );
            })}

            {nodes.map((n) => {
              const st = nodeStyle(n);
              const isSel = selectedId === n.id;
              return (
                <g
                  key={n.id}
                  data-graph-node="true"
                  style={{ cursor: 'pointer', opacity: n.highlight ? 1 : 0.24 }}
                  onClick={() => setSelectedId(n.id)}
                >
                  {n.status === 'needs_pruning' && (
                    <rect
                      x={n.x - n.w / 2 - 5}
                      y={n.y - n.h / 2 - 5}
                      width={n.w + 10}
                      height={n.h + 10}
                      rx={14}
                      fill="none"
                      stroke="#B5483A"
                      strokeWidth="2"
                      strokeDasharray="6 4"
                    />
                  )}
                  <rect
                    x={n.x - n.w / 2}
                    y={n.y - n.h / 2}
                    width={n.w}
                    height={n.h}
                    rx={n.kind === 'leaf' ? 18 : 11}
                    fill={st.fill}
                    stroke={isSel ? '#1F4A2A' : st.stroke}
                    strokeWidth={isSel ? 2.8 : 1.5}
                  />
                  <text
                    x={n.x}
                    y={n.y - 4}
                    textAnchor="middle"
                    fill={st.text}
                    fontSize={n.kind === 'root' ? 15 : 13}
                    fontWeight="700"
                  >
                    {truncate(n.title, n.kind === 'root' ? 22 : 11)}
                  </text>
                  <text x={n.x} y={n.y + 15} textAnchor="middle" fill={st.sub} fontSize="11">
                    {truncate(n.subtitle, n.kind === 'root' ? 28 : 14)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Right Live-Editable Inspector Panel */}
      <aside className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, alignSelf: 'start' }}>
        {!selected ? (
          <>
            <h3 style={{ fontSize: 18 }}>活图谱检视台</h3>
            <p className="muted" style={{ fontSize: 13.5 }}>
              点击画布上任何节点，可直接调整父子连线、勾选微任务、随手挂一片新叶子，或直达聚焦学习室。
            </p>
            {unlinkedCount > 0 && (
              <div className="card gold-tint" style={{ padding: '10px 12px', fontSize: 12.5, color: 'var(--gold-d)' }}>
                当前有 <b>{unlinkedCount} 根分枝</b> 尚未连上树干（显示为灰虚线），点击上方「AI 梳理归属与去重」可一键长成真树！
              </div>
            )}
          </>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span className="badge green">
                {selected.kind === 'root'
                  ? '01 根'
                  : selected.kind === 'soil'
                    ? '02 土壤'
                    : selected.kind === 'trunk'
                      ? '03 树干'
                      : selected.kind === 'branch'
                        ? '04 分枝'
                        : selected.kind === 'sun'
                          ? '05 太阳'
                          : '06 叶子'}
              </span>
              {selected.status === 'needs_pruning' && (
                <span className="badge brick">
                  <Scissors size={11} /> 含待修剪误区
                </span>
              )}
            </div>
            <h3 style={{ fontSize: 20 }}>{selected.title}</h3>

            {selected.rawNode ? (
              <>
                <p style={{ fontSize: 13.5 }}>{selected.rawNode.summary || '（暂无详细说明）'}</p>

                {/* Live Parent Re-linking right on the Graph! */}
                {(selected.rawNode.nodeType === 'branch' || selected.rawNode.nodeType === 'leaf') && (
                  <div className="field">
                    <label>
                      {selected.rawNode.nodeType === 'branch' ? '依附哪根树干？' : '挂载在哪个树干/分枝？'}
                    </label>
                    <select
                      className="select"
                      value={selected.rawNode.parentId ?? ''}
                      onChange={(e) => handleChangeParent(selected.rawNode!, e.target.value)}
                    >
                      <option value="">暂未挂靠（虚线）</option>
                      {trunks.map((t) => (
                        <option key={t.id} value={t.id}>
                          树干：{t.title}
                        </option>
                      ))}
                      {selected.rawNode.nodeType === 'leaf' &&
                        branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            分枝：{b.title}
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                {/* Direct micro-task check-off inside Inspector */}
                {selected.rawNode.tasks.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--green-d)' }}>
                      微任务进度（{selected.rawNode.tasks.filter((t) => t.done).length}/
                      {selected.rawNode.tasks.length}）
                    </div>
                    {selected.rawNode.tasks.map((tk) => (
                      <label key={tk.id} className={`checklist-row ${tk.done ? 'done' : ''}`} style={{ padding: '6px 8px', fontSize: 12.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={tk.done}
                          onChange={async () => {
                            const next = selected.rawNode!.tasks.map((t) =>
                              t.id === tk.id ? { ...t, done: !t.done } : t,
                            );
                            await api.updateNode(selected.rawNode!.id, { tasks: next });
                            await refresh();
                          }}
                          style={{ accentColor: 'var(--green)' }}
                        />
                        <span className="checklist-text">{tk.text}</span>
                      </label>
                    ))}
                  </div>
                )}

                {/* Direct inline Add Leaf right from the Graph! */}
                {(selected.rawNode.nodeType === 'trunk' || selected.rawNode.nodeType === 'branch') && (
                  <form
                    onSubmit={(e) => handleQuickAddLeaf(e, selected.rawNode!)}
                    style={{ display: 'flex', gap: 6 }}
                  >
                    <input
                      className="input"
                      style={{ padding: '6px 9px', fontSize: 12.5 }}
                      value={quickLeafTitle}
                      onChange={(e) => setQuickLeafTitle(e.target.value)}
                      placeholder="直接给它挂一片新叶..."
                    />
                    <button type="submit" className="btn sm primary" disabled={!quickLeafTitle.trim()}>
                      <Plus size={13} />
                    </button>
                  </form>
                )}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                  {(selected.rawNode.nodeType === 'trunk' ||
                    selected.rawNode.nodeType === 'branch') && (
                    <button
                      type="button"
                      className="btn primary sm"
                      onClick={() => onFocusNode(selected.rawNode!)}
                    >
                      <BookOpenCheck size={14} /> 进入聚焦学习室
                    </button>
                  )}
                  <button type="button" className="btn sm" onClick={() => onJumpStage(selected.stage)}>
                    <Leaf size={13} /> 去步骤画布 →
                  </button>
                </div>
              </>
            ) : (
              <>
                <p style={{ fontSize: 14 }}>{selected.subtitle}</p>
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => onJumpStage(selected.stage)}
                >
                  前往编辑该部分 →
                </button>
              </>
            )}
          </>
        )}
      </aside>
    </div>
  );
};
