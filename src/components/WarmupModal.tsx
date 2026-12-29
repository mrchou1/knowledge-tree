import React, { useState } from 'react';
import { Check, Droplets, Eye, EyeOff, Sun, X } from 'lucide-react';
import type { TreeDetail } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface WarmupModalProps {
  detail: TreeDetail;
  daysSinceActive: number;
  onDetailChange: (d: TreeDetail) => void;
  onClose: () => void;
}

export const WarmupModal: React.FC<WarmupModalProps> = ({
  detail,
  daysSinceActive,
  onDetailChange,
  onClose,
}) => {
  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk').slice(0, 4);
  const nextStuckIdx = detail.tree.rootStuckPoints.findIndex((_, i) => !detail.tree.rootStuckDone[i]);
  const nextStuck = nextStuckIdx >= 0 ? detail.tree.rootStuckPoints[nextStuckIdx] : '';
  const focusBranch =
    detail.nodes.find((n) => n.nodeType === 'branch' && n.thisWeekFocus) ??
    detail.nodes.find((n) => n.nodeType === 'branch');

  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const { notify } = useToast();

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleFinish = async () => {
    setSubmitting(true);
    try {
      const updated = await api.finishWarmup(detail.tree.id, Array.from(checkedIds));
      onDetailChange(updated);
      notify(
        checkedIds.size > 0
          ? `💧 复温完成！已为 ${checkedIds.size} 个核心概念浇水并推后复习周期`
          : '☀ 已找回手感，欢迎继续生长这棵树！',
      );
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--gold-d)' }}>
              <Sun size={20} color="var(--gold)" /> 90 秒温和复温 · 找回手感
            </h3>
            <div className="muted" style={{ fontSize: 13 }}>
              {daysSinceActive >= 3
                ? `距离上次照顾《${detail.tree.title}》已过去 ${daysSinceActive} 天——无需任何愧疚，瞄一眼树干立刻续上！`
                : `给《${detail.tree.title}》的核心树干做一次 90 秒间隔回忆浇水。`}
            </div>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {(nextStuck || focusBranch) && (
          <div className="card gold-tint" style={{ padding: '10px 14px', fontSize: 13 }}>
            <b style={{ color: 'var(--gold-d)' }}>上次停下的坐标：</b>
            {nextStuck ? (
              <span>待攻克卡点「{nextStuck}」</span>
            ) : (
              <span>主攻分枝「{focusBranch?.title}」</span>
            )}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--green-d)' }}>
            看标题先在心里默想 5 秒原理，再点开核对并勾选“还记得”：
          </div>
          {trunks.length === 0 ? (
            <div className="card soft muted" style={{ fontSize: 13 }}>
              这棵树还没有树干概念，直接点下方进入工作台立起 3–5 根树干吧！
            </div>
          ) : (
            trunks.map((t) => {
              const revealed = revealedIds.has(t.id);
              const checked = checkedIds.has(t.id);
              const isDue = Boolean(t.nextReviewAt && Date.parse(t.nextReviewAt) <= Date.now());
              return (
                <div
                  key={t.id}
                  className={`card ${checked ? 'green-tint' : 'soft'}`}
                  style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 15.5 }}>{t.title}</strong>
                      {isDue && (
                        <span className="badge gold">
                          <Droplets size={11} /> 复习到期
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="btn sm" onClick={() => toggleReveal(t.id)}>
                        {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                        {revealed ? '收起提示' : '核对原理'}
                      </button>
                      <button
                        type="button"
                        className={`btn sm ${checked ? 'primary' : ''}`}
                        onClick={() => toggleCheck(t.id)}
                      >
                        <Check size={13} /> {checked ? '已记牢' : '我还记得'}
                      </button>
                    </div>
                  </div>
                  {revealed && (
                    <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                      <div>{t.summary}</div>
                      {t.example && (
                        <div style={{ marginTop: 4 }}>
                          <b>例子：</b>
                          {t.example}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            间隔重复节奏：3 天 → 10 天 → 30 天 → 60 天
          </span>
          <button
            type="button"
            className="btn primary"
            disabled={submitting}
            onClick={handleFinish}
          >
            <Droplets size={15} />
            {submitting ? '更新状态中...' : '找回手感，继续生长 →'}
          </button>
        </div>
      </div>
    </div>
  );
};
