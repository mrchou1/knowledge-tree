import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Check,
  FileText,
  Globe,
  Leaf,
  Mic,
  MicOff,
  Sparkles,
  Sprout,
  Trash2,
  Upload,
} from 'lucide-react';
import type { LeafInboxItem, TreeSummary } from '../../shared/types';
import { api } from '../api/client';

interface InboxViewProps {
  trees: TreeSummary[];
  defaultTreeId?: string | null;
  onBack: () => void;
  onChanged: () => Promise<void>;
}

export const InboxView: React.FC<InboxViewProps> = ({
  trees,
  defaultTreeId = null,
  onBack,
  onChanged,
}) => {
  const [items, setItems] = useState<LeafInboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'pending' | 'processed' | 'archived'>('pending');
  const [targetTreeId, setTargetTreeId] = useState<string>(defaultTreeId ?? trees[0]?.tree.id ?? '');

  // Capture inputs
  const [urlInput, setUrlInput] = useState('');
  const [textTitle, setTextTitle] = useState('');
  const [textBody, setTextBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [diagnosingId, setDiagnosingId] = useState<string | null>(null);
  const [applyingSugId, setApplyingSugId] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const speechRecRef = useRef<{ stop: () => void } | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const toggleVoiceNote = async () => {
    setErrorMsg('');
    if (recording) {
      speechRecRef.current?.stop();
      if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
        mediaRecRef.current.stop();
      }
      setRecording(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: ((ev: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: ((ev: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;

    if (Ctor) {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      const base = textBody ? `${textBody} ` : '';
      rec.onresult = (ev) => {
        let spoken = '';
        for (let i = 0; i < ev.results.length; i++) {
          spoken += ev.results[i][0]?.transcript ?? '';
        }
        setTextBody((base + spoken).trim());
      };
      rec.onerror = (ev) => {
        setErrorMsg(`语音速记提示：${ev.error === 'not-allowed' ? '请允许麦克风权限' : ev.error}`);
        setRecording(false);
      };
      rec.onend = () => setRecording(false);
      try {
        rec.start();
        speechRecRef.current = rec;
        setRecording(true);
        return;
      } catch {
        // fall through to MediaRecorder + Whisper
      }
    }

    // Fallback: record audio and send to configured Whisper endpoint (/api/transcribe)
    if (navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream);
        chunksRef.current = [];
        mr.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunksRef.current.push(ev.data);
        };
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' });
          setTranscribing(true);
          try {
            const res = await api.transcribeAudio(blob);
            if (res.text) setTextBody((prev) => (prev ? `${prev}\n${res.text}` : res.text));
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          } finally {
            setTranscribing(false);
          }
        };
        mr.start();
        mediaRecRef.current = mr;
        setRecording(true);
      } catch {
        setErrorMsg('无法访问麦克风，请检查浏览器权限或直接输入文字。');
      }
    } else {
      setErrorMsg('当前浏览器不支持语音录制，请直接粘贴或输入文字。');
    }
  };

  const loadInbox = async () => {
    const list = await api.listInbox();
    setItems(list);
    setLoading(false);
  };

  useEffect(() => {
    loadInbox().catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setLoading(false);
    });
  }, []);

  const handleAddUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const created = await api.addInboxUrl({ url: urlInput.trim(), treeId: targetTreeId || null });
      setUrlInput('');
      setItems((prev) => [created, ...prev]);
      setTab('pending');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!textBody.trim() || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const created = await api.addInboxText({
        title: textTitle.trim() || undefined,
        content: textBody.trim(),
        treeId: targetTreeId || null,
      });
      setTextTitle('');
      setTextBody('');
      setItems((prev) => [created, ...prev]);
      setTab('pending');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePdfFile = async (file: File | undefined) => {
    if (!file || busy) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setErrorMsg('目前拖拽上传支持 .pdf 文件，其他纯文本可直接粘贴下方文本框。');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const created = await api.uploadInboxPdf(file, targetTreeId || null);
      setItems((prev) => [created, ...prev]);
      setTab('pending');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDiagnose = async (id: string) => {
    setDiagnosingId(id);
    setErrorMsg('');
    try {
      const res = await api.diagnoseInbox(id);
      setItems((prev) => prev.map((it) => (it.id === id ? res.item : it)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDiagnosingId(null);
    }
  };

  const handleApplySug = async (itemId: string, sugId: string, overrideTreeId?: string) => {
    setApplyingSugId(sugId);
    setErrorMsg('');
    try {
      const updated = await api.applyInboxItem(itemId, {
        suggestionId: sugId,
        ...(overrideTreeId ? { overrideTreeId } : {}),
      });
      setItems((prev) => prev.map((it) => (it.id === itemId ? updated : it)));
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingSugId(null);
    }
  };

  const filtered = items.filter((it) => it.status === tab);
  const pendingCount = items.filter((it) => it.status === 'pending').length;

  return (
    <main className="page-wrap">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 18, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="btn sm" onClick={onBack}>
            <ArrowLeft size={14} /> 返回
          </button>
          <div>
            <h1 style={{ fontSize: 26 }}>落叶收集箱 · 反囤积挂载台</h1>
            <p className="muted" style={{ fontSize: 13 }}>
              丢入 PDF、网页链接或读书笔记——AI 对照你的知识森林做三分类裁决：挂上树枝 / 转入土壤 / 果断忽略。
            </p>
          </div>
        </div>

        <div className="field" style={{ minWidth: 220 }}>
          <label>优先对照哪棵知识树（可选）</label>
          <select className="select" value={targetTreeId} onChange={(e) => setTargetTreeId(e.target.value)}>
            <option value="">自动匹配全部知识森林</option>
            {trees.map((t) => (
              <option key={t.tree.id} value={t.tree.id}>
                {t.tree.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      {errorMsg && (
        <div className="card brick-tint" style={{ color: 'var(--brick)', padding: '10px 14px', marginBottom: 14, fontSize: 13 }}>
          {errorMsg}
        </div>
      )}

      {/* Multi-Source Capture Panel */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 14, marginBottom: 24 }}>
        {/* PDF + URL */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            className={`inbox-dropzone ${dragOver ? 'drag-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              handlePdfFile(e.dataTransfer.files?.[0]);
            }}
          >
            <Upload size={22} color="var(--green)" />
            <strong style={{ color: 'var(--green-d)', fontSize: 14.5 }}>
              拖拽 PDF 论文 / 报告到这里，或点击选择文件
            </strong>
            <span className="muted" style={{ fontSize: 12 }}>
              本地直接解析文本（≤15MB），不上传第三方中转服务器
            </span>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: 'none' }}
              onChange={(e) => {
                handlePdfFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? '解析处理中...' : '选择 PDF 文件'}
            </button>
          </div>

          <form onSubmit={handleAddUrl} style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="粘贴网页 URL（如文档、博客、标准条目）..."
            />
            <button type="submit" className="btn sm" disabled={busy || !urlInput.trim()}>
              <Globe size={14} /> 抓取
            </button>
          </form>
        </div>

        {/* Text / Notes quick dump */}
        <form className="card" onSubmit={handleAddText} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 14.5 }}>
              <FileText size={16} color="var(--green)" /> 随手粘贴笔记 / 语音速记灵感
            </div>
            <button
              type="button"
              className={`btn sm ${recording ? 'recording-pulse' : ''}`}
              disabled={transcribing}
              onClick={toggleVoiceNote}
            >
              {recording ? <MicOff size={13} /> : <Mic size={13} />}
              {transcribing ? 'Whisper 转写中...' : recording ? '停止语音速记' : '语音速记'}
            </button>
          </div>
          <input
            className="input"
            value={textTitle}
            onChange={(e) => setTextTitle(e.target.value)}
            placeholder="简短标题（选填，留空自动取首行）"
          />
          <textarea
            className="textarea"
            rows={4}
            value={textBody}
            onChange={(e) => setTextBody(e.target.value)}
            placeholder="把微信看到的干货、读书摘录或会议灵感直接丢进来..."
          />
          <div>
            <button type="submit" className="btn primary sm" disabled={busy || !textBody.trim()}>
              收入收集箱
            </button>
          </div>
        </form>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button
          type="button"
          className={`btn sm ${tab === 'pending' ? 'primary' : ''}`}
          onClick={() => setTab('pending')}
        >
          待诊断 / 待处理 ({pendingCount})
        </button>
        <button
          type="button"
          className={`btn sm ${tab === 'processed' ? 'primary' : ''}`}
          onClick={() => setTab('processed')}
        >
          已挂载处理 ({items.filter((i) => i.status === 'processed').length})
        </button>
        <button
          type="button"
          className={`btn sm ${tab === 'archived' ? 'primary' : ''}`}
          onClick={() => setTab('archived')}
        >
          已忽略归档 ({items.filter((i) => i.status === 'archived').length})
        </button>
      </div>

      {loading ? (
        <div className="muted">加载中...</div>
      ) : filtered.length === 0 ? (
        <div className="card soft muted" style={{ textAlign: 'center', padding: '32px 20px' }}>
          这里很清爽，没有积压的落叶！
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {filtered.map((item) => {
            const d = item.diagnosis;
            const verdictBadge =
              d?.verdict === 'mount'
                ? { cls: 'green', text: '🟢 建议挂叶（高相关）' }
                : d?.verdict === 'soil'
                  ? { cls: 'gold', text: '🟡 建议转入土壤（非当下主线）' }
                  : d?.verdict === 'ignore'
                    ? { cls: 'brick', text: '⚪ 建议果断忽略归档' }
                    : null;

            return (
              <article key={item.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="badge">
                      {item.sourceType === 'pdf' ? 'PDF' : item.sourceType === 'url' ? '网页' : '笔记'}
                    </span>
                    <h3 style={{ fontSize: 18 }}>{item.title}</h3>
                    {verdictBadge && <span className={`badge ${verdictBadge.cls}`}>{verdictBadge.text}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn primary sm"
                      disabled={diagnosingId === item.id}
                      onClick={() => handleDiagnose(item.id)}
                    >
                      <Sparkles size={13} />
                      {diagnosingId === item.id ? 'AI 挂载诊断中...' : d ? '重新诊断' : 'AI 挂载诊断'}
                    </button>
                    {item.status !== 'archived' && (
                      <button
                        type="button"
                        className="btn sm"
                        title="归档忽略"
                        onClick={async () => {
                          const upd = await api.updateInbox(item.id, 'archived');
                          setItems((prev) => prev.map((x) => (x.id === item.id ? upd : x)));
                          await onChanged();
                        }}
                      >
                        <Archive size={13} /> 忽略
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn ghost icon-only"
                      onClick={async () => {
                        await api.deleteInbox(item.id);
                        setItems((prev) => prev.filter((x) => x.id !== item.id));
                        await onChanged();
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {item.sourceRef && (
                  <div className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                    来源：{item.sourceRef}
                  </div>
                )}

                <details>
                  <summary style={{ cursor: 'pointer', fontSize: 13, color: 'var(--muted)' }}>
                    查看提取的原文摘要（共 {item.rawContent.length} 字）
                  </summary>
                  <p
                    className="muted"
                    style={{
                      fontSize: 13,
                      marginTop: 8,
                      whiteSpace: 'pre-wrap',
                      maxHeight: 220,
                      overflowY: 'auto',
                      background: 'var(--bg2)',
                      padding: 12,
                      borderRadius: 10,
                    }}
                  >
                    {item.rawContent.slice(0, 2000)}
                    {item.rawContent.length > 2000 ? '\n…（已截断预览）' : ''}
                  </p>
                </details>

                {d && (
                  <div className="card green-tint" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ fontSize: 13.5 }}>
                      <b style={{ color: 'var(--green-d)' }}>AI 裁决理由：</b>
                      {d.reason}
                    </div>

                    {d.suggestedItems.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {d.suggestedItems.map((sug) => (
                          <div
                            key={sug.id}
                            className={`action-card ${sug.applied ? 'applied' : ''}`}
                            style={{ background: 'var(--paper)' }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: 13.5 }}>{sug.title}</strong>
                                {sug.kind === 'leaf' ? (
                                  <span className="badge green">
                                    挂入：《{sug.targetTreeTitle || '知识树'}》
                                    {sug.parentNodeTitle ? ` → ${sug.parentNodeTitle}` : ''}
                                  </span>
                                ) : (
                                  <span className="badge gold">收入跨界土壤库</span>
                                )}
                              </div>
                              <p className="muted" style={{ fontSize: 12.5, marginTop: 3 }}>
                                {sug.summary}
                              </p>
                            </div>
                            <button
                              type="button"
                              className={`btn sm ${sug.applied ? '' : 'primary'}`}
                              disabled={Boolean(sug.applied) || applyingSugId === sug.id}
                              onClick={() =>
                                handleApplySug(
                                  item.id,
                                  sug.id,
                                  sug.targetTreeId || targetTreeId || trees[0]?.tree.id,
                                )
                              }
                            >
                              {sug.applied ? (
                                <>
                                  <Check size={13} /> 已入库
                                </>
                              ) : sug.kind === 'soil' ? (
                                <>
                                  <Sprout size={13} /> 收入土壤
                                </>
                              ) : (
                                <>
                                  <Leaf size={13} /> 一键挂叶
                                </>
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
};
