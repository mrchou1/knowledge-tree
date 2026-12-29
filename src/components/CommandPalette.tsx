import React, { useEffect, useRef, useState } from 'react';
import { Inbox, Leaf, Scissors, Search, Sprout, Trees, X } from 'lucide-react';
import type { SearchResultItem } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface CommandPaletteProps {
  open: boolean;
  activeTreeId?: string | null;
  onClose: () => void;
  onSelectTree: (treeId: string, focusNodeId?: string | null) => void;
  onOpenInbox: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  activeTreeId,
  onClose,
  onSelectTree,
  onOpenInbox,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { notify } = useToast();

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      api
        .searchAll(query)
        .then((list) => {
          if (!cancelled) setResults(list);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 110);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  if (!open) return null;

  const handleQuickInbox = async () => {
    if (!query.trim() || capturing) return;
    setCapturing(true);
    try {
      await api.addInboxText({
        content: query.trim(),
        treeId: activeTreeId ?? null,
      });
      notify('📥 已随手收入「落叶收集箱」');
      onClose();
    } finally {
      setCapturing(false);
    }
  };

  const kindLabel = (item: SearchResultItem) => {
    if (item.kind === 'tree') return '知识树';
    if (item.kind === 'pruning') return '修剪';
    if (item.kind === 'soil') return '土壤';
    if (item.nodeType === 'trunk') return '树干';
    if (item.nodeType === 'branch') return '分枝';
    if (item.nodeType === 'leaf') return '叶子';
    return '太阳';
  };

  const kindIcon = (item: SearchResultItem) => {
    if (item.kind === 'tree') return <Trees size={15} color="var(--green)" />;
    if (item.kind === 'pruning') return <Scissors size={15} color="var(--brick)" />;
    if (item.kind === 'soil') return <Sprout size={15} color="var(--gold-d)" />;
    return <Leaf size={15} color="var(--green)" />;
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="cmd-palette" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-input-row">
          <Search size={17} color="var(--muted)" />
          <input
            ref={inputRef}
            className="cmd-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="跨全森林秒搜知识树、树干、分枝、叶子… 或输入灵感直接丢进收集箱"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
            }}
          />
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="cmd-list">
          {query.trim().length >= 2 && (
            <button
              type="button"
              className="cmd-item highlight"
              disabled={capturing}
              onClick={handleQuickInbox}
            >
              <Inbox size={15} color="var(--green-d)" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--green-d)' }}>
                  把「{query.trim().slice(0, 32)}」随手丢进落叶收集箱
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  零打断记录，稍后由 AI 自动诊断挂载
                </div>
              </div>
              <span className="badge green">速记</span>
            </button>
          )}

          {loading && results.length === 0 ? (
            <div className="muted" style={{ padding: 18, textAlign: 'center', fontSize: 13 }}>
              搜索中...
            </div>
          ) : results.length === 0 ? (
            <div className="muted" style={{ padding: 18, textAlign: 'center', fontSize: 13 }}>
              没有找到匹配节点，按上方按钮可直接把它记为新落叶灵感
            </div>
          ) : (
            results.map((item) => (
              <button
                key={`${item.kind}-${item.id}`}
                type="button"
                className="cmd-item"
                onClick={() => {
                  if (item.treeId) {
                    const focusId =
                      item.kind === 'node' &&
                      (item.nodeType === 'trunk' || item.nodeType === 'branch')
                        ? item.id
                        : null;
                    onSelectTree(item.treeId, focusId);
                  } else {
                    onOpenInbox();
                  }
                  onClose();
                }}
              >
                {kindIcon(item)}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.title}
                    </strong>
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      · {item.treeTitle}
                    </span>
                  </div>
                  {item.snippet && (
                    <div
                      className="muted"
                      style={{
                        fontSize: 12,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.snippet}
                    </div>
                  )}
                </div>
                <span className="badge">{kindLabel(item)}</span>
              </button>
            ))
          )}
        </div>

        <div className="cmd-footer">
          <span>快捷键：⌘K / Ctrl+K 随时呼出 · Esc 关闭</span>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              onOpenInbox();
              onClose();
            }}
          >
            <Inbox size={13} /> 打开落叶收集箱
          </button>
        </div>
      </div>
    </div>
  );
};
