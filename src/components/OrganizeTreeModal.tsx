import React, { useEffect, useState } from 'react';
import { CheckCircle2, GitMerge, Link2, Sparkles, X } from 'lucide-react';
import type { OrganizeProposal, TreeDetail } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface OrganizeTreeModalProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onClose: () => void;
}

export const OrganizeTreeModal: React.FC<OrganizeTreeModalProps> = ({
  detail,
  onDetailChange,
  onClose,
}) => {
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [proposal, setProposal] = useState<OrganizeProposal | null>(null);
  const [selectedMerges, setSelectedMerges] = useState<Set<string>>(new Set());
  const [selectedRelinks, setSelectedRelinks] = useState<Record<string, { checked: boolean; parentId: string }>>({});
  const [error, setError] = useState('');
  const { notify } = useToast();

  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');

  useEffect(() => {
    let cancelled = false;
    api
      .organizePreview(detail.tree.id)
      .then((res) => {
        if (cancelled) return;
        setProposal(res);
        setSelectedMerges(new Set(res.duplicates.map((d) => d.dropId)));
        const map: Record<string, { checked: boolean; parentId: string }> = {};
        res.relinks.forEach((r) => {
          map[r.nodeId] = { checked: true, parentId: r.suggestedParentId };
        });
        setSelectedRelinks(map);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detail.tree.id]);

  const handleApply = async () => {
    if (!proposal) return;
    setApplying(true);
    try {
      const merges = proposal.duplicates
        .filter((d) => selectedMerges.has(d.dropId))
        .map((d) => ({ keepId: d.keepId, dropId: d.dropId }));
      const relinks = Object.entries(selectedRelinks)
        .filter(([, v]) => v.checked && v.parentId)
        .map(([nodeId, v]) => ({ nodeId, parentId: v.parentId }));

      const res = await api.organizeApply(detail.tree.id, { merges, relinks });
      onDetailChange(res.detail);
      notify(`✨ 树形整理完成：合并 ${res.mergedCount} 处重复，梳理 ${res.relinkedCount} 个父子归属`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const totalChecked =
    selectedMerges.size + Object.values(selectedRelinks).filter((v) => v.checked).length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 660 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={18} color="var(--green)" /> AI 树形整理师
            </h3>
            <div className="muted" style={{ fontSize: 13 }}>
              自动检测历史重复节点，并为悬空分枝与浮叶匹配最佳父子血缘关系
            </div>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {error && (
          <div className="card brick-tint" style={{ color: 'var(--brick)', padding: '10px 12px', fontSize: 13 }}>
            {error}
          </div>
        )}

        {loading ? (
          <div className="card soft muted" style={{ textAlign: 'center', padding: '28px 16px' }}>
            正在扫描树干、分枝与叶子结构，为你生成整理方案...
          </div>
        ) : proposal && proposal.duplicates.length === 0 && proposal.relinks.length === 0 ? (
          <div className="card green-tint" style={{ textAlign: 'center', padding: '24px 16px' }}>
            <CheckCircle2 size={24} color="var(--green)" style={{ marginBottom: 6 }} />
            <div style={{ fontWeight: 700, color: 'var(--green-d)' }}>
              这棵树结构非常干净！没有重复节点或悬空分枝。
            </div>
          </div>
        ) : (
          proposal && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {proposal.duplicates.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--brick)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <GitMerge size={15} /> 检测到 {proposal.duplicates.length} 处重复节点（无损合并）
                  </div>
                  {proposal.duplicates.map((dup) => (
                    <label
                      key={dup.dropId}
                      className="checklist-row"
                      style={{ cursor: 'pointer', alignItems: 'flex-start' }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedMerges.has(dup.dropId)}
                        onChange={(e) => {
                          setSelectedMerges((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(dup.dropId);
                            else next.delete(dup.dropId);
                            return next;
                          });
                        }}
                        style={{ accentColor: 'var(--green)', width: 16, height: 16, marginTop: 3 }}
                      />
                      <div style={{ flex: 1, fontSize: 13.5 }}>
                        <b>合并重复节点「{dup.title}」</b>
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          {dup.reason}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}

              {proposal.relinks.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Link2 size={15} /> 悬空分枝 / 浮叶归属建议（{proposal.relinks.length} 项）
                    <span className="badge">{proposal.usedAI ? 'AI 语义匹配' : '本地关键词匹配'}</span>
                  </div>
                  {proposal.relinks.map((r) => {
                    const state = selectedRelinks[r.nodeId] ?? {
                      checked: true,
                      parentId: r.suggestedParentId,
                    };
                    const pool = r.nodeType === 'branch' ? trunks : [...trunks, ...branches];
                    return (
                      <div key={r.nodeId} className="checklist-row" style={{ flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', flexWrap: 'wrap' }}>
                          <input
                            type="checkbox"
                            checked={state.checked}
                            onChange={(e) =>
                              setSelectedRelinks((prev) => ({
                                ...prev,
                                [r.nodeId]: { ...state, checked: e.target.checked },
                              }))
                            }
                            style={{ accentColor: 'var(--green)', width: 16, height: 16 }}
                          />
                          <strong style={{ fontSize: 13.5 }}>{r.nodeTitle}</strong>
                          <span className="muted" style={{ fontSize: 12.5 }}>
                            → 挂到
                          </span>
                          <select
                            className="select"
                            style={{ width: 'auto', padding: '4px 9px', fontSize: 12.5 }}
                            value={state.parentId}
                            onChange={(e) =>
                              setSelectedRelinks((prev) => ({
                                ...prev,
                                [r.nodeId]: { ...state, parentId: e.target.value },
                              }))
                            }
                          >
                            {pool.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.nodeType === 'trunk' ? '树干：' : '分枝：'}
                                {p.title}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="muted" style={{ fontSize: 12, paddingLeft: 24 }}>
                          {r.reason}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={loading || applying || totalChecked === 0}
            onClick={handleApply}
          >
            <Sparkles size={14} />
            {applying ? '整理中...' : `确认执行 (${totalChecked} 项)`}
          </button>
        </div>
      </div>
    </div>
  );
};
