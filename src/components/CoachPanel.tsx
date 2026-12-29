import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCheck,
  GitMerge,
  Leaf,
  Maximize2,
  MessageCircleQuestion,
  Minimize2,
  PanelRightClose,
  Plus,
  Scissors,
  Send,
  Settings,
  Sparkles,
  Target,
  Trash2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  STAGES,
  type AISettingsPublic,
  type ChatMessage,
  type NodeLesson,
  type NodeType,
  type StageKey,
  type TreeActionSuggestion,
  type TreeDetail,
  type TreeNode,
} from '../../shared/types';
import { api, streamCoachChat } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { useToast } from './Toast';

interface CoachPanelProps {
  detail: TreeDetail;
  stage: StageKey;
  focusNode: TreeNode | null;
  activeLesson?: NodeLesson | null;
  settings: AISettingsPublic | null;
  wideMode: boolean;
  className?: string;
  onToggleWide: () => void;
  onCollapse?: () => void;
  onClearFocusNode: () => void;
  pendingPrompt?: string | null;
  onConsumePendingPrompt?: () => void;
  onDetailChange: (detail: TreeDetail) => void;
  onOpenSettings: () => void;
}

const STAGE_STARTERS: Record<StageKey, string[]> = {
  roots: [
    '我想学这个主题，但总是半途而废。请一次问我 1 个问题（共 5 个），再推荐 3 个两周能完成的小项目。',
    '根据我填好的小项目，按“我会先后卡在哪里”的顺序列出学习卡点。',
  ],
  soil: [
    '给我一个和当前主题跨界相关的陌生概念（200字以内），含一个惊讶事实和与我已有知识的连接。',
    '换一个完全不同领域的跨界切入点！',
  ],
  trunk: [
    '请提炼撑起这个主题的 3–5 个树干核心概念（12岁能听懂 + 生活例子），不要给细节，并一次考我一个问题。',
    '就我已有的树干概念出 1 道生活场景题考我，等我回答再给点评。',
  ],
  branches: [
    '把这个主题拆成 3–6 个可学分枝（标明依附哪个树干），按项目目标急需度排序并附带今日可执行微任务。',
    '检查我当前分枝顺序是否合理，有没有漏掉关键依赖？',
  ],
  sun: [
    '推荐 1–2 本初学者口碑最好的经典入门书，并告诉我为什么先读它们。',
    '我要和一位领域行家聊 20 分钟：先列聊前预习清单，再写 7 个书本答不了的真问题和好回答特征。',
  ],
  leaves: [
    '我将贴一段笔记给你，请把每条细节对应到我现有的树干/分枝上，告诉我哪些该挂上、哪些现在该忽略。',
    '不给我看笔记，就我已挂载的本周重点细节一次考我 1 题！',
  ],
  pruning: [
    '扮演严厉但公正的老师审视我当前的树干理解：不要表扬我，从最大错误或过度自信处开刀，并告诉我怎么自己验证它。',
    '我修正了一处理解，请再次拷问我这次是否更扎实。',
  ],
};

function normTitle(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s\-_—:：,，.。()（）【】[\]《》"'`]+/g, '');
}

const ACTION_TO_NODE_TYPE: Partial<Record<TreeActionSuggestion['kind'], NodeType>> = {
  add_trunk: 'trunk',
  add_branch: 'branch',
  add_sun_book: 'sun_book',
  add_sun_expert: 'sun_expert',
  add_leaf: 'leaf',
};

export const CoachPanel: React.FC<CoachPanelProps> = ({
  detail,
  stage,
  focusNode,
  activeLesson = null,
  settings,
  wideMode,
  className,
  onToggleWide,
  onCollapse,
  onClearFocusNode,
  pendingPrompt,
  onConsumePendingPrompt,
  onDetailChange,
  onOpenSettings,
}) => {
  const [input, setInput] = useState('');
  const [shortTurn, setShortTurn] = useState<boolean>(Boolean(focusNode));
  const [streaming, setStreaming] = useState(false);
  const [streamDraft, setStreamDraft] = useState('');
  const [localMessages, setLocalMessages] = useState<ChatMessage[]>([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [batchApplyingMsgId, setBatchApplyingMsgId] = useState<string | null>(null);
  const [extractingMsgId, setExtractingMsgId] = useState<string | null>(null);
  const [selectedText, setSelectedText] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);
  const { notify } = useToast();

  const stageMeta = STAGES.find((s) => s.key === stage)!;

  useEffect(() => {
    setShortTurn(Boolean(focusNode));
  }, [focusNode?.id]);

  useEffect(() => {
    if (focusNode) {
      setLocalMessages(detail.messages.filter((m) => m.nodeId === focusNode.id));
    } else {
      setLocalMessages(detail.messages.filter((m) => m.stage === stage && !m.nodeId));
    }
    setStreamDraft('');
    setErrorMsg('');
    setSelectedText('');
  }, [detail.messages, stage, focusNode]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [localMessages.length, streamDraft]);

  const handleTextSelect = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !messagesBoxRef.current) {
      setSelectedText('');
      return;
    }
    const anchor = sel.anchorNode;
    if (anchor && !messagesBoxRef.current.contains(anchor)) {
      setSelectedText('');
      return;
    }
    const txt = sel.toString().trim();
    setSelectedText(txt.length >= 6 ? txt.slice(0, 320) : '');
  };

  const captureSelectionAsLeaf = async () => {
    if (!selectedText) return;
    const defaultParent =
      focusNode ?? detail.nodes.find((n) => n.nodeType === 'branch' || n.nodeType === 'trunk') ?? null;
    await api.createNode(detail.tree.id, {
      nodeType: 'leaf',
      title: selectedText.split(/[。！？\n]/)[0].slice(0, 36),
      summary: selectedText,
      parentId: defaultParent?.id ?? null,
      thisWeekFocus: true,
      mastery: 'partial',
    });
    const refreshed = await api.getTree(detail.tree.id);
    onDetailChange(refreshed);
    setSelectedText('');
    window.getSelection()?.removeAllRanges();
    notify(`🍃 已摘为叶子${defaultParent ? `并挂入「${defaultParent.title}」` : ''}`);
  };

  const captureSelectionAsPruning = async () => {
    if (!selectedText) return;
    await api.createPruning(detail.tree.id, {
      nodeId: focusNode?.id ?? null,
      source: 'ai_redteam',
      weaknessSummary: selectedText.slice(0, 120),
      critiqueRaw: selectedText,
      verifyMethod: '结合当前项目实测或查阅一手来源验证该判断',
    });
    const refreshed = await api.getTree(detail.tree.id);
    onDetailChange(refreshed);
    setSelectedText('');
    window.getSelection()?.removeAllRanges();
    notify('✂ 已记入「07 修剪」待验证清单', 'brick');
  };

  const sendMessage = async (textToSend?: string) => {
    const text = (textToSend ?? input).trim();
    if (!text || streaming) return;
    if (!textToSend) setInput('');
    setErrorMsg('');
    setSelectedText('');
    setStreaming(true);
    setStreamDraft('');

    const tempUserId = `tmp_${Date.now()}`;
    const optimisticUser: ChatMessage = {
      id: tempUserId,
      treeId: detail.tree.id,
      stage,
      nodeId: focusNode?.id ?? null,
      role: 'user',
      content: text,
      actions: [],
      quickReplies: [],
      createdAt: new Date().toISOString(),
    };
    setLocalMessages((prev) => [...prev, optimisticUser]);

    let acc = '';
    await streamCoachChat({
      treeId: detail.tree.id,
      stage,
      nodeId: focusNode?.id ?? null,
      lessonId: activeLesson?.id ?? null,
      shortTurn,
      message: text,
      onUserSaved: ({ id, createdAt }) => {
        setLocalMessages((prev) =>
          prev.map((m) => (m.id === tempUserId ? { ...m, id, createdAt } : m)),
        );
      },
      onDelta: (delta) => {
        acc += delta;
        const visible = acc
          .replace(/```tree-action[\s\S]*$/i, '\n\n*（正在整理可一键沉淀的结构化卡片…）*')
          .replace(/```quick-replies[\s\S]*$/i, '');
        setStreamDraft(visible);
      },
      onDone: (assistantMsg) => {
        setStreaming(false);
        setStreamDraft('');
        setLocalMessages((prev) => [...prev, assistantMsg]);
        api.getTree(detail.tree.id).then(onDetailChange).catch(() => {});
      },
      onError: (err) => {
        setStreaming(false);
        setStreamDraft('');
        setErrorMsg(err);
      },
    });
  };

  useEffect(() => {
    if (pendingPrompt && !streaming) {
      onConsumePendingPrompt?.();
      sendMessage(pendingPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPrompt]);

  const handleApplyAction = async (messageId: string, action: TreeActionSuggestion) => {
    setApplyingId(action.id);
    try {
      const updated = await api.applyAction(detail.tree.id, {
        messageId,
        actionId: action.id,
        action,
      });
      onDetailChange(updated);
      notify(`✓ 已沉淀：${action.label}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingId(null);
    }
  };

  const handleApplyBatch = async (messageId: string) => {
    setBatchApplyingMsgId(messageId);
    try {
      const res = await api.applyActionsBatch(detail.tree.id, messageId);
      onDetailChange(res.detail);
      notify(
        `✓ 已一键沉淀 ${res.appliedCount} 项${res.mergedCount > 0 ? `（含智能合并 ${res.mergedCount} 项）` : ''}`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchApplyingMsgId(null);
    }
  };

  const handleExtractMessage = async (msgId: string) => {
    setExtractingMsgId(msgId);
    try {
      const res = await api.extractMessageActions(detail.tree.id, msgId);
      onDetailChange(res.detail);
      notify('✨ 已提炼干货为可沉淀卡片');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExtractingMsgId(null);
    }
  };

  const handleClear = async () => {
    const scopeLabel = focusNode ? `节点「${focusNode.title}」` : `「${stageMeta.name}」阶段`;
    if (!confirm(`清空${scopeLabel}的教练对话记录？`)) return;
    await api.clearChat(detail.tree.id, stage, focusNode?.id ?? null);
    const updated = await api.getTree(detail.tree.id);
    onDetailChange(updated);
  };

  const findExistingMatch = (act: TreeActionSuggestion): TreeNode | null => {
    const nt = ACTION_TO_NODE_TYPE[act.kind];
    if (!nt) return null;
    const rawTitle = typeof act.payload.title === 'string' ? act.payload.title : '';
    if (!rawTitle.trim()) return null;
    const needle = normTitle(rawTitle);
    return detail.nodes.find((n) => n.nodeType === nt && normTitle(n.title) === needle) ?? null;
  };

  const isLocalModel =
    settings?.provider === 'openai_compatible' &&
    (settings.baseUrl.includes('localhost') || settings.baseUrl.includes('127.0.0.1'));
  const needsKey = settings && !settings.hasApiKey && !isLocalModel;

  const starters =
    focusNode && activeLesson
      ? [
          `刚才微课《${activeLesson.title.slice(0, 16)}》里有个概念没听透，换个生活类比再讲一遍`,
          `基于微课《${activeLesson.title.slice(0, 16)}》，结合我的项目出 1 个实战追问考我`,
        ]
      : focusNode
        ? [
            `用 1 个大白话类比点透「${focusNode.title}」，然后出 1 个实战小问题考我`,
            `给「${focusNode.title}」拆 3 个今天 20 分钟内可做的实战微任务（输出 add_task）`,
          ]
        : STAGE_STARTERS[stage];

  const lastAssistantId = [...localMessages].reverse().find((m) => m.role === 'assistant')?.id;

  return (
    <aside
      className={`pane-coach${className ? ` ${className}` : ''}`}
      aria-label="AI 教练副驾驶"
    >
      <div className="coach-head">
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 700,
              fontSize: 13.5,
              color: 'var(--green-d)',
            }}
          >
            <Sparkles size={14} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {focusNode ? `聚焦 · ${focusNode.title}` : `AI 教练 · ${stageMeta.coachRole}`}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            选中任意回复文字可一键摘叶 · 支持批量沉淀
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4, flex: 'none', alignItems: 'center' }}>
          <button
            type="button"
            className={`btn sm ${shortTurn ? 'primary' : ''}`}
            style={{ padding: '3px 8px', fontSize: 11.5 }}
            title="开启后每次回复控制在 250 字以内，1 点拨 + 1 反问，拒绝长篇说教"
            onClick={() => setShortTurn((v) => !v)}
          >
            <Zap size={12} /> {shortTurn ? '短回合' : '深度长文'}
          </button>
          <button
            type="button"
            className="btn ghost icon-only desktop-only"
            title={wideMode ? '恢复标准分栏' : '切换宽屏阅读对话'}
            onClick={onToggleWide}
          >
            {wideMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          {localMessages.length > 0 && (
            <button
              type="button"
              className="btn ghost icon-only"
              title="清空当前对话"
              onClick={handleClear}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            type="button"
            className="btn ghost icon-only"
            title="配置 AI 模型"
            onClick={onOpenSettings}
          >
            <Settings size={14} />
          </button>
          {onCollapse && (
            <button
              type="button"
              className="btn ghost icon-only desktop-only"
              title="收起右侧 AI 教练"
              onClick={onCollapse}
            >
              <PanelRightClose size={14} />
            </button>
          )}
        </div>
      </div>

      {focusNode && (
        <div className="focus-coach-bar" style={{ flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
            <Target size={14} style={{ flex: 'none' }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              专注：{focusNode.title}
              {activeLesson ? ` · 📖 微课《${activeLesson.title}》` : ''}
            </span>
          </span>
          <button
            type="button"
            className="btn ghost sm"
            style={{ padding: '2px 8px', flex: 'none' }}
            onClick={onClearFocusNode}
          >
            <X size={13} /> 返回步骤对话
          </button>
        </div>
      )}

      {needsKey && (
        <div
          style={{
            padding: '8px 14px',
            background: 'var(--gold-l)',
            borderBottom: '1px solid #EBD6A8',
            fontSize: 12,
            color: 'var(--gold-d)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span>尚未配置模型密钥</span>
          <button type="button" className="btn sm" onClick={onOpenSettings}>
            去配置
          </button>
        </div>
      )}

      <div
        ref={messagesBoxRef}
        className="coach-messages"
        onMouseUp={handleTextSelect}
        onKeyUp={handleTextSelect}
      >
        {/* Highlight-to-capture floating bar */}
        {selectedText && (
          <div className="selection-bar">
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 130 }}>
              已选：{selectedText.slice(0, 14)}…
            </span>
            <div style={{ display: 'flex', gap: 5 }}>
              <button type="button" className="btn" onClick={captureSelectionAsLeaf}>
                <Leaf size={12} /> 摘成叶子
              </button>
              <button type="button" className="btn" onClick={captureSelectionAsPruning}>
                <Scissors size={12} /> 记误区
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  sendMessage(`关于你刚才说的「${selectedText.slice(0, 120)}」，请用大白话+小例子展开讲透并考我 1 题。`)
                }
              >
                <MessageCircleQuestion size={12} /> 追问
              </button>
            </div>
          </div>
        )}

        {localMessages.length === 0 && !streamDraft && (
          <div className="card soft" style={{ padding: '14px 16px', fontSize: 13.5 }}>
            <div style={{ fontWeight: 700, color: 'var(--green-d)', marginBottom: 4 }}>
              {focusNode
                ? `节点学习室：${focusNode.title}`
                : `当前步骤：${stageMeta.no} ${stageMeta.name}（${stageMeta.en}）`}
            </div>
            <p className="muted" style={{ marginBottom: 8 }}>
              {focusNode
                ? focusNode.summary || '和教练短回合来回过招，聊透概念并随手把金句摘成叶子。'
                : stageMeta.question}
            </p>
            <p style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              提示：点右上角 <b>⚡短回合</b> 可开启快节奏防说教对练；选中任意回复文字可<b>划词摘叶</b>，多条卡片支持<b>一键批量沉淀</b>与<b>智能合并</b>。
            </p>
          </div>
        )}

        {localMessages.map((m) => {
          const unappliedCount = (m.actions ?? []).filter((a) => !a.applied).length;
          return (
            <div key={m.id} className={`msg ${m.role}`}>
              <div className="msg-bubble">
                {m.role === 'assistant' ? <MarkdownView text={m.content} /> : m.content}
              </div>

              {/* Extract button for long replies without structured actions */}
              {m.role === 'assistant' &&
                (!m.actions || m.actions.length === 0) &&
                m.content.length > 90 && (
                  <div>
                    <button
                      type="button"
                      className="btn ghost sm"
                      style={{ fontSize: 12, padding: '3px 9px' }}
                      disabled={extractingMsgId === m.id}
                      onClick={() => handleExtractMessage(m.id)}
                    >
                      <Wand2 size={12} />
                      {extractingMsgId === m.id ? '提炼干货中...' : '提取本条干货为叶子 / 微任务'}
                    </button>
                  </div>
                )}

              {m.actions && m.actions.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {unappliedCount >= 2 && (
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '2px 2px 0',
                      }}
                    >
                      <span className="muted" style={{ fontSize: 12 }}>
                        教练提炼了 {unappliedCount} 项待沉淀资产
                      </span>
                      <button
                        type="button"
                        className="btn primary sm"
                        disabled={batchApplyingMsgId === m.id}
                        onClick={() => handleApplyBatch(m.id)}
                      >
                        <CheckCheck size={14} />
                        {batchApplyingMsgId === m.id ? '批量沉淀中...' : `一键沉淀全部 (${unappliedCount})`}
                      </button>
                    </div>
                  )}

                  {m.actions.map((act) => {
                    const matched = !act.applied ? findExistingMatch(act) : null;
                    return (
                      <div key={act.id} className={`action-card ${act.applied ? 'applied' : ''}`}>
                        <div style={{ fontSize: 12.5, minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: 'var(--green-d)' }}>{act.label}</div>
                          {typeof act.payload.summary === 'string' && act.payload.summary && (
                            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                              {act.payload.summary.slice(0, 90)}
                              {act.payload.summary.length > 90 ? '…' : ''}
                            </div>
                          )}
                          {matched && (
                            <div style={{ fontSize: 11.5, color: 'var(--gold-d)', marginTop: 2 }}>
                              已存在同名节点，点击将智能合并更新
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`btn sm ${act.applied ? '' : 'primary'}`}
                          disabled={
                            Boolean(act.applied) ||
                            applyingId === act.id ||
                            batchApplyingMsgId === m.id
                          }
                          onClick={() => handleApplyAction(m.id, act)}
                        >
                          {act.applied ? (
                            <>
                              <Check size={13} /> 已沉淀
                            </>
                          ) : applyingId === act.id ? (
                            '写入中...'
                          ) : matched ? (
                            <>
                              <GitMerge size={13} /> 合并更新
                            </>
                          ) : (
                            <>
                              <Plus size={13} /> 沉淀入树
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {m.role === 'assistant' &&
                m.id === lastAssistantId &&
                !streaming &&
                m.quickReplies &&
                m.quickReplies.length > 0 && (
                  <div className="quick-replies">
                    {m.quickReplies.map((qr, qi) => (
                      <button
                        key={qi}
                        type="button"
                        className="quick-reply-btn"
                        onClick={() => sendMessage(qr)}
                      >
                        {qr}
                      </button>
                    ))}
                  </div>
                )}
            </div>
          );
        })}

        {streamDraft && (
          <div className="msg assistant">
            <div className="msg-bubble">
              <MarkdownView text={streamDraft} />
            </div>
          </div>
        )}

        {errorMsg && (
          <div
            className="card brick-tint"
            style={{ padding: '10px 12px', fontSize: 12.5, color: 'var(--brick)' }}
          >
            {errorMsg}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="starter-chips">
        {starters.map((q, idx) => (
          <button
            key={idx}
            type="button"
            className="starter-chip"
            disabled={streaming}
            onClick={() => sendMessage(q)}
          >
            {q.length > 36 ? `${q.slice(0, 36)}…` : q}
          </button>
        ))}
      </div>

      <div className="coach-input-wrap">
        <textarea
          className="textarea"
          style={{ minHeight: 48, maxHeight: 130, padding: '10px 12px', lineHeight: 1.45 }}
          rows={1}
          placeholder={
            focusNode
              ? `围绕「${focusNode.title}」提问（Enter 发送）...`
              : `向「${stageMeta.coachRole}」发问（Enter 发送）...`
          }
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
        />
        <button
          type="button"
          className="btn primary"
          style={{ height: 48, padding: '0 15px', flex: 'none' }}
          disabled={streaming || !input.trim()}
          onClick={() => sendMessage()}
        >
          <Send size={15} />
        </button>
      </div>
    </aside>
  );
};
