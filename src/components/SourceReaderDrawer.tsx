import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  FileText,
  Leaf,
  MessageCircleQuestion,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { SourceChunk, TreeSourceMeta } from '../../shared/types';
import { api } from '../api/client';
import type { TreeNotebookController } from '../hooks/useTreeNotebook';
import { useScopedTextHighlights } from '../utils/textHighlight';
import { SelectionPopover } from './SelectionPopover';
import { useToast } from './Toast';

interface SourceReaderDrawerProps {
  treeId: string;
  sources: TreeSourceMeta[];
  focusNodeId?: string | null;
  focusNodeTitle?: string | null;
  highlightChunkIds?: string[];
  notebook?: TreeNotebookController;
  onAskCoach?: (prompt: string) => void;
  onHarvestExcerpt?: (title: string, content: string, sourceRef: string) => Promise<void>;
  onClose: () => void;
}

export const SourceReaderDrawer: React.FC<SourceReaderDrawerProps> = ({
  treeId,
  sources,
  focusNodeId = null,
  focusNodeTitle = null,
  highlightChunkIds = [],
  notebook,
  onAskCoach,
  onHarvestExcerpt,
  onClose,
}) => {
  const { notify } = useToast();
  const hasHighlight = highlightChunkIds.length > 0;
  const [mode, setMode] = useState<'cited' | 'relevant' | 'all'>(
    hasHighlight ? 'cited' : focusNodeId ? 'relevant' : 'all',
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [chunks, setChunks] = useState<SourceChunk[]>([]);
  const [loading, setLoading] = useState(true);
  const chunksContainerRef = useRef<HTMLDivElement | null>(null);

  const highlightKey = highlightChunkIds.join(',');
  const chunkHighlights = useMemo(
    () => (notebook?.highlights ?? []).filter((h) => h.targetType === 'source_chunk'),
    [notebook?.highlights],
  );
  const chunksSig = useMemo(() => chunks.map((c) => c.id).join(','), [chunks]);

  useScopedTextHighlights(chunksContainerRef, chunkHighlights, `${chunksSig}:${loading}`);

  const loadChunks = async (
    nextMode = mode,
    nextSourceId = selectedSourceId,
    nextQuery = query,
  ) => {
    setLoading(true);
    try {
      const data = await api.getSourceChunks(treeId, {
        ...(nextQuery.trim() ? { q: nextQuery.trim() } : {}),
        ...(!nextQuery.trim() && nextMode === 'cited' && highlightChunkIds.length > 0
          ? { ids: highlightChunkIds }
          : {}),
        ...(!nextQuery.trim() && nextMode === 'relevant' && focusNodeId
          ? { nodeId: focusNodeId }
          : {}),
        ...(!nextQuery.trim() && nextMode === 'all' && nextSourceId !== 'all'
          ? { sourceId: nextSourceId }
          : {}),
        limit: 40,
      });
      setChunks(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const initialMode = highlightChunkIds.length > 0 ? 'cited' : focusNodeId ? 'relevant' : 'all';
    setMode(initialMode);
    loadChunks(initialMode, 'all', '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treeId, focusNodeId, highlightKey]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    loadChunks(mode, selectedSourceId, query);
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-panel right"
        style={{ width: 'min(520px, 95vw)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <FileText size={16} color="var(--green)" style={{ flex: 'none' }} />
            <strong style={{ fontSize: 14.5, color: 'var(--green-d)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              原文对照与检索（{sources.length} 份资料）
            </strong>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        {/* Filter & Search Bar */}
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--line-soft)',
            background: 'var(--bg2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {highlightChunkIds.length > 0 && (
              <button
                type="button"
                className={`btn sm ${mode === 'cited' && !query ? 'primary' : ''}`}
                onClick={() => {
                  setMode('cited');
                  setQuery('');
                  loadChunks('cited', 'all', '');
                }}
              >
                📍 本处精准引用（{highlightChunkIds.length}）
              </button>
            )}
            {focusNodeId && (
              <button
                type="button"
                className={`btn sm ${mode === 'relevant' && !query ? 'primary' : ''}`}
                onClick={() => {
                  setMode('relevant');
                  setQuery('');
                  loadChunks('relevant', 'all', '');
                }}
              >
                <Sparkles size={12} /> 关联「{focusNodeTitle?.slice(0, 12) || '当前论点'}」
              </button>
            )}
            <button
              type="button"
              className={`btn sm ${mode === 'all' && selectedSourceId === 'all' && !query ? 'primary' : ''}`}
              onClick={() => {
                setMode('all');
                setSelectedSourceId('all');
                setQuery('');
                loadChunks('all', 'all', '');
              }}
            >
              <BookOpen size={12} /> 全部章节
            </button>
            {sources.length >= 2 &&
              sources.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`btn sm ${mode === 'all' && selectedSourceId === s.id && !query ? 'primary' : ''}`}
                  onClick={() => {
                    setMode('all');
                    setSelectedSourceId(s.id);
                    setQuery('');
                    loadChunks('all', s.id, '');
                  }}
                >
                  <span style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.title}
                  </span>
                </button>
              ))}
          </div>

          <form onSubmit={handleSearch} style={{ display: 'flex', gap: 6 }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <input
                className="input"
                style={{ fontSize: 13, padding: '6px 10px' }}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜原文关键词、案例、概念或章节名..."
              />
            </div>
            <button type="submit" className="btn sm primary">
              <Search size={13} /> 搜原文
            </button>
          </form>
        </div>

        {/* Verbatim Source Chunks */}
        <div
          ref={chunksContainerRef}
          className="drawer-body"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          {loading ? (
            <div className="muted" style={{ textAlign: 'center', padding: 28, fontSize: 13.5 }}>
              正在调取原文段落…
            </div>
          ) : chunks.length === 0 ? (
            <div className="card soft muted" style={{ textAlign: 'center', padding: 24, fontSize: 13.5 }}>
              未找到匹配的原文段落，换个关键词试试。
            </div>
          ) : (
            chunks.map((ch) => {
              const refLabel = `《${ch.sourceTitle}》${ch.chapterTitle} (${ch.locationLabel})`;
              const isHighlighted = highlightChunkIds.includes(ch.id);
              return (
                <div
                  key={ch.id}
                  className={`card ${isHighlighted ? 'green-tint' : 'soft'}`}
                  style={{
                    padding: '12px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    ...(isHighlighted ? { borderColor: 'var(--green)', borderWidth: 1.5 } : {}),
                  }}
                >
                  <div
                    data-no-highlight="true"
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                      {isHighlighted && (
                        <span className="badge green" style={{ fontSize: 11 }}>
                          📍 精准定位
                        </span>
                      )}
                      <span className="badge green" style={{ fontSize: 11 }}>
                        {ch.sourceTitle.slice(0, 20)}
                      </span>
                      <span className="badge" style={{ fontSize: 11 }}>
                        {ch.chapterTitle.slice(0, 24)} · {ch.locationLabel}
                      </span>
                    </div>
                  </div>
                  <div
                    key={ch.id}
                    data-kt-hl-type="source_chunk"
                    data-kt-hl-id={ch.id}
                    data-kt-hl-label={refLabel}
                    style={{
                      fontSize: 13.3,
                      lineHeight: 1.72,
                      color: 'var(--ink)',
                      whiteSpace: 'pre-wrap',
                      maxHeight: 280,
                      overflowY: 'auto',
                    }}
                  >
                    {ch.content}
                  </div>
                  <div
                    data-no-highlight="true"
                    style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}
                  >
                    {onAskCoach && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ fontSize: 12 }}
                        onClick={() => {
                          onAskCoach(
                            `请结合原文这段内容给我用大白话讲透它的真正含义（${refLabel}）：\n"""\n${ch.content.slice(0, 600)}\n"""`,
                          );
                          onClose();
                        }}
                      >
                        <MessageCircleQuestion size={12} /> 让私教解读这段
                      </button>
                    )}
                    {onHarvestExcerpt && (
                      <button
                        type="button"
                        className="btn sm"
                        style={{ fontSize: 12 }}
                        onClick={async () => {
                          await onHarvestExcerpt(
                            `${ch.chapterTitle.slice(0, 26)}`,
                            ch.content.slice(0, 220),
                            refLabel,
                          );
                          notify('🍃 已将该段原文精华摘为叶子');
                        }}
                      >
                        <Leaf size={12} /> 摘为叶子
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <SelectionPopover
          containerRef={chunksContainerRef}
          defaultTargetType="source_chunk"
          highlights={chunkHighlights}
          noteTitleById={notebook?.noteTitleById}
          onSaveToNote={
            notebook
              ? async (anchor) => {
                  const res = await notebook.appendQuoteAndHighlight({
                    targetType: 'source_chunk',
                    targetId: anchor.targetId || chunks[0]?.id || treeId,
                    targetLabel: anchor.targetLabel || '原文摘录',
                    quoteText: anchor.quoteText,
                    prefixCtx: anchor.prefixCtx,
                    suffixCtx: anchor.suffixCtx,
                    openPanel: false,
                  });
                  if (res) {
                    notify(`📝 已记入《${res.note.title}》并高亮原文`);
                  }
                }
              : undefined
          }
          onAskCoach={
            onAskCoach
              ? (anchor) => {
                  onAskCoach(
                    `请结合原文这段摘录给我用大白话讲透它的真正含义（${anchor.targetLabel || '原文对照'}）：\n"""\n${anchor.quoteText.slice(0, 500)}\n"""`,
                  );
                  onClose();
                }
              : undefined
          }
          onHarvestLeaf={
            onHarvestExcerpt
              ? async (anchor) => {
                  const title = anchor.quoteText.split(/[。！？\n]/)[0].slice(0, 32) || '原文摘录';
                  await onHarvestExcerpt(
                    title,
                    anchor.quoteText.slice(0, 300),
                    anchor.targetLabel || '原文对照',
                  );
                  notify('🍃 已将所选原文摘为叶子');
                }
              : undefined
          }
          onLocateHighlight={
            notebook
              ? (hl) => {
                  onClose();
                  notebook.locateHighlightInNote(hl);
                }
              : undefined
          }
          onRemoveHighlight={
            notebook
              ? async (hl) => {
                  await notebook.removeHighlight(hl.id);
                  notify('已取消该处正文高亮（笔记内容保留）');
                }
              : undefined
          }
        />
      </aside>
    </div>
  );
};
