import React, { useEffect, useState } from 'react';
import { Link2, Plus, Scissors, Sparkles, Trash2 } from 'lucide-react';
import type { ForestData } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from '../components/Toast';

interface ForestMapViewProps {
  mode: 'map' | 'timeline';
  onOpenTree: (treeId: string, focusNodeId?: string | null) => void;
}

export const ForestMapView: React.FC<ForestMapViewProps> = ({ mode, onOpenTree }) => {
  const [forest, setForest] = useState<ForestData | null>(null);
  const [loading, setLoading] = useState(true);
  const [discovering, setDiscovering] = useState(false);
  const [showAddLink, setShowAddLink] = useState(false);
  const [srcNodeId, setSrcNodeId] = useState('');
  const [dstNodeId, setDstNodeId] = useState('');
  const [metaphor, setMetaphor] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const { notify } = useToast();

  const load = async () => {
    const data = await api.getForest();
    setForest(data);
    setLoading(false);
  };

  useEffect(() => {
    load().catch((err) => {
      setErrMsg(err instanceof Error ? err.message : String(err));
      setLoading(false);
    });
  }, []);

  const handleDiscover = async () => {
    setDiscovering(true);
    setErrMsg('');
    try {
      const res = await api.discoverForestLinks();
      setForest(res.forest);
      if (res.message) {
        notify(res.message, 'gold');
      } else if (res.addedCount > 0) {
        notify(`🌱 在地下土壤层新发现了 ${res.addedCount} 条跨树隐喻连接！`);
      } else {
        notify('当前树干间的跨界连接已经梳理完毕', 'gold');
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscovering(false);
    }
  };

  const handleManualLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!srcNodeId || !dstNodeId || !metaphor.trim()) return;
    setErrMsg('');
    try {
      const updated = await api.createForestLink({
        sourceNodeId: srcNodeId,
        targetNodeId: dstNodeId,
        metaphorNote: metaphor.trim(),
      });
      setForest(updated);
      setMetaphor('');
      setShowAddLink(false);
      notify('🔗 已在地下土壤建立跨树隐喻连接');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  if (loading || !forest) {
    return <div className="muted" style={{ padding: 28, textAlign: 'center' }}>正在铺开个人知识森林...</div>;
  }

  // Mode B: Global Pruning Evolution Timeline
  if (mode === 'timeline') {
    const resolved = forest.pruningTimeline.filter((p) => p.resolved);
    const open = forest.pruningTimeline.filter((p) => !p.resolved);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div className="card green-tint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <strong style={{ color: 'var(--green-d)', fontSize: 16 }}>
              全局认知修剪进化史（已修剪 {resolved.length} 处 · 待修剪 {open.length} 处）
            </strong>
            <div className="muted" style={{ fontSize: 13 }}>
              记录每一次“曾经深信不疑 → 被外部反馈或红队击穿 → 升级成更锋利认知”的里程碑。
            </div>
          </div>
        </div>

        {forest.pruningTimeline.length === 0 ? (
          <div className="card soft muted" style={{ textAlign: 'center', padding: 32 }}>
            还没有跨树修剪记录。去任意一棵树的「07 修剪」发起一次 AI 红队拷问吧！
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {forest.pruningTimeline.map((item) => (
              <article
                key={item.id}
                className={`card ${item.resolved ? '' : 'brick-tint'}`}
                style={{
                  borderLeft: item.resolved ? '4px solid var(--green)' : undefined,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className={`badge ${item.resolved ? 'green' : 'brick'}`}>
                      <Scissors size={11} /> {item.resolved ? '已修剪进化' : '待修剪'}
                    </span>
                    <button
                      type="button"
                      className="btn ghost sm"
                      style={{
                        padding: '2px 8px',
                        fontWeight: 700,
                        whiteSpace: 'normal',
                        textAlign: 'left',
                        maxWidth: '100%',
                        overflowWrap: 'anywhere',
                      }}
                      onClick={() => onOpenTree(item.treeId)}
                    >
                      《{item.treeTitle}》{item.nodeTitle ? ` · ${item.nodeTitle}` : ''}
                    </button>
                  </div>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {(item.resolvedAt || item.createdAt).slice(0, 10)} ·{' '}
                    {item.source === 'human_feedback' ? '外部真实批评' : 'AI 红队审稿'}
                  </span>
                </div>

                <strong style={{ fontSize: 16 }}>{item.weaknessSummary}</strong>

                {item.beforeText && (
                  <div className="muted" style={{ fontSize: 13, textDecoration: item.resolved ? 'line-through' : undefined }}>
                    <b>曾经以为：</b>
                    {item.beforeText}
                  </div>
                )}

                {item.afterText && (
                  <div style={{ background: 'var(--green-xl)', color: 'var(--green-d)', padding: '9px 12px', borderRadius: 9, fontSize: 13.5 }}>
                    <b>修剪后新认知：</b>
                    {item.afterText}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Mode A: Cross-Tree Underground Soil Semantic Map
  const allTrunks = forest.trees.flatMap((t) =>
    t.trunks.map((tr) => ({ ...tr, treeId: t.tree.id, treeTitle: t.tree.title })),
  );

  // Build clean multi-tree SVG coordinates with guaranteed zero overlap between trees or 5-trunk rows
  const treeCount = Math.max(1, forest.trees.length);
  const colPitch = 420;
  const svgW = Math.max(980, treeCount * colPitch);
  const svgH = 440;
  const horizonY = 268;
  const nodePos = new Map<string, { x: number; y: number }>();

  const treeLayouts = forest.trees.map((item, idx) => {
    const cx = (svgW / treeCount) * (idx + 0.5);
    const trunkCoords = item.trunks.slice(0, 5).map((tr, ti) => {
      const cols = Math.min(5, item.trunks.length);
      const span = Math.min(240, Math.max(96, (cols - 1) * 60));
      const x = cols === 1 ? cx : cx - span / 2 + (ti / (cols - 1)) * span;
      const y = ti % 2 === 0 ? 142 : 204;
      nodePos.set(tr.id, { x, y });
      return { tr, x, y };
    });
    return { item, cx, trunkCoords };
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card green-tint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <strong style={{ color: 'var(--green-d)', fontSize: 15.5 }}>
            地下土壤跨树图谱（{forest.trees.length} 棵树 · {forest.links.length} 条跨界隐喻连接）
          </strong>
          <div className="muted" style={{ fontSize: 13 }}>
            多棵树共享同一片地下土壤：只连接高价值的「树干」，发现不同领域之间的第一性原理同构规律。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" onClick={() => setShowAddLink((v) => !v)}>
            <Plus size={13} /> 手动建立跨树连线
          </button>
          <button
            type="button"
            className="btn primary sm"
            disabled={discovering}
            onClick={handleDiscover}
          >
            <Sparkles size={13} />
            {discovering ? 'AI 扫描跨界同构中...' : 'AI 发现跨树隐喻连接'}
          </button>
        </div>
      </div>

      {errMsg && (
        <div className="card brick-tint" style={{ color: 'var(--brick)', padding: '10px 14px', fontSize: 13 }}>
          {errMsg}
        </div>
      )}

      {showAddLink && (
        <form className="card" onSubmit={handleManualLink} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ fontSize: 16 }}>手动连接两棵不同树的树干概念</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <select className="select" value={srcNodeId} onChange={(e) => setSrcNodeId(e.target.value)}>
              <option value="">选择树 A 的树干...</option>
              {allTrunks.map((t) => (
                <option key={t.id} value={t.id}>
                  《{t.treeTitle}》→ {t.title}
                </option>
              ))}
            </select>
            <select className="select" value={dstNodeId} onChange={(e) => setDstNodeId(e.target.value)}>
              <option value="">选择树 B 的树干...</option>
              {allTrunks.map((t) => (
                <option key={t.id} value={t.id}>
                  《{t.treeTitle}》→ {t.title}
                </option>
              ))}
            </select>
          </div>
          <input
            className="input"
            value={metaphor}
            onChange={(e) => setMetaphor(e.target.value)}
            placeholder="写下这两个跨领域概念共享的底层原理/隐喻..."
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn primary sm" disabled={!srcNodeId || !dstNodeId || !metaphor.trim()}>
              <Link2 size={13} /> 保存跨树连接
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setShowAddLink(false)}>
              取消
            </button>
          </div>
        </form>
      )}

      {/* Multi-Tree Underground Soil SVG */}
      <div className="card" style={{ padding: 12, overflowX: 'auto' }}>
        <svg viewBox={`0 0 ${svgW} ${svgH}`} width="100%" style={{ minWidth: 680, display: 'block' }}>
          {/* Sky & Underground Soil */}
          <rect x="0" y="0" width={svgW} height={horizonY} fill="#FAF9F3" rx="10" />
          <rect x="0" y={horizonY} width={svgW} height={svgH - horizonY} fill="#EAE2D1" rx="10" />
          <line x1="16" y1={horizonY} x2={svgW - 16} y2={horizonY} stroke="#424D45" strokeWidth="2" />
          <text x="24" y={horizonY + 22} fill="#7B715C" fontSize="12" fontWeight="700">
            地下共享土壤层 · 跨树语义隐喻通道
          </text>

          {/* Trees above ground */}
          {treeLayouts.map(({ item, cx, trunkCoords }) => (
            <g key={item.tree.id}>
              {/* Stylized canopy aura */}
              <ellipse cx={cx} cy="166" rx="146" ry="88" fill="rgba(46, 107, 60, 0.08)" stroke="#C6DCC8" strokeWidth="1.2" />
              {/* Main trunk stem */}
              <path
                d={`M ${cx - 12} ${horizonY} L ${cx - 6} 214 L ${cx + 6} 214 L ${cx + 12} ${horizonY} Z`}
                fill="#2E6B3C"
              />
              {/* Tree Title pill */}
              <g style={{ cursor: 'pointer' }} onClick={() => onOpenTree(item.tree.id)}>
                <rect x={cx - 94} y="30" width="188" height="34" rx="17" fill="#2E6B3C" />
                <text x={cx} y="52" textAnchor="middle" fill="#fff" fontSize="13" fontWeight="700">
                  {item.tree.title.slice(0, 13)}
                </text>
              </g>

              {/* Trunk nodes inside canopy */}
              {trunkCoords.map(({ tr, x, y }) => (
                <g
                  key={tr.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onOpenTree(item.tree.id, tr.id)}
                >
                  <line x1={cx} y1={horizonY} x2={x} y2={y + 14} stroke="#5B8F65" strokeWidth="1.6" opacity="0.6" />
                  <rect
                    x={x - 52}
                    y={y - 15}
                    width="104"
                    height="30"
                    rx="9"
                    fill={tr.feynmanPassed ? '#E4EEE5' : '#FFFFFF'}
                    stroke={tr.feynmanPassed ? '#2E6B3C' : '#D9A441'}
                    strokeWidth="1.5"
                  />
                  <text x={x} y={y + 4} textAnchor="middle" fill="#1E2621" fontSize="11.5" fontWeight="600">
                    {tr.title.slice(0, 7)}
                  </text>
                </g>
              ))}
            </g>
          ))}

          {/* Golden underground cross-tree metaphor curves */}
          {forest.links.map((lk, idx) => {
            const p1 = nodePos.get(lk.sourceNodeId);
            const p2 = nodePos.get(lk.targetNodeId);
            if (!p1 || !p2) return null;
            const depthY = horizonY + 55 + (idx % 3) * 34;
            const d = `M ${p1.x} ${p1.y + 15} C ${p1.x} ${depthY}, ${p2.x} ${depthY}, ${p2.x} ${p2.y + 15}`;
            return (
              <g key={lk.id}>
                <path
                  d={d}
                  fill="none"
                  stroke="#C98A1E"
                  strokeWidth="2.6"
                  strokeDasharray="6 4"
                />
                <circle cx={(p1.x + p2.x) / 2} cy={depthY - 12} r="5" fill="#D9A441" />
              </g>
            );
          })}
        </svg>
      </div>

      {/* Cross-tree metaphor insight cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 12 }}>
        {forest.links.length === 0 ? (
          <div className="card soft muted" style={{ fontSize: 13.5 }}>
            暂无跨树隐喻连线。点击右上角「AI 发现跨树隐喻连接」，让 AI 替你在地下土壤挖掘跨领域底层同构规律！
          </div>
        ) : (
          forest.links.map((lk) => (
            <div key={lk.id} className="card gold-tint" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--gold-d)' }}>
                  《{lk.sourceTreeTitle}》{lk.sourceNodeTitle} ↔ 《{lk.targetTreeTitle}》{lk.targetNodeTitle}
                </div>
                <button
                  type="button"
                  className="btn ghost icon-only"
                  onClick={async () => {
                    const updated = await api.deleteForestLink(lk.id);
                    setForest(updated);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <p style={{ fontSize: 13.5 }}>{lk.metaphorNote}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
