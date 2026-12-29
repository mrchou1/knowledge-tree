import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  ListChecks,
  Mic,
  MicOff,
  Send,
} from 'lucide-react';
import type { TreeNode } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface VoiceFeynmanProps {
  node: TreeNode;
  onUpdated: (updated: TreeNode) => void;
  onClose: () => void;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const VoiceFeynman: React.FC<VoiceFeynmanProps> = ({ node, onUpdated, onClose }) => {
  const [mode, setMode] = useState<'scaffold' | 'free'>('scaffold');
  const [blindMode, setBlindMode] = useState(true);

  // L1.5 3-line scaffold (zero blank-page friction!)
  const [lineEssence, setLineEssence] = useState('');
  const [lineConsequence, setLineConsequence] = useState('');
  const [lineExample, setLineExample] = useState('');

  // L2 free monologue
  const [transcript, setTranscript] = useState(node.feynmanTranscript || '');
  const [recording, setRecording] = useState(false);
  const [speechError, setSpeechError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [evalResult, setEvalResult] = useState<{
    passed: boolean;
    score: number;
    strengths: string[];
    gaps: string[];
    feedback: string;
    followUpQuestion: string;
    evaluatedBy: 'ai' | 'local';
  } | null>(null);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextRef = useRef('');
  const { notify } = useToast();

  useEffect(() => {
    return () => {
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const combinedText =
    mode === 'scaffold'
      ? [
          lineEssence.trim() ? `一句话本质：${lineEssence.trim()}` : '',
          lineConsequence.trim() ? `缺少或违反它的后果：${lineConsequence.trim()}` : '',
          lineExample.trim() ? `我的真实例子：${lineExample.trim()}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : transcript.trim();

  const toggleSpeech = () => {
    setSpeechError('');
    if (recording) {
      recRef.current?.stop();
      setRecording(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      setSpeechError('当前浏览器不支持原生语音识别，可直接使用三句话盲填或键盘输入。');
      return;
    }

    const rec = new Ctor();
    rec.lang = 'zh-CN';
    rec.continuous = true;
    rec.interimResults = true;
    if (mode === 'scaffold') {
      setMode('free');
      baseTextRef.current = combinedText ? `${combinedText} ` : '';
    } else {
      baseTextRef.current = transcript ? `${transcript} ` : '';
    }

    rec.onresult = (ev) => {
      let spoken = '';
      for (let i = 0; i < ev.results.length; i++) {
        spoken += ev.results[i][0]?.transcript ?? '';
      }
      setTranscript((baseTextRef.current + spoken).trim());
    };
    rec.onerror = (ev) => {
      setSpeechError(
        `语音听写提示：${ev.error === 'not-allowed' ? '请允许浏览器麦克风权限' : ev.error}`,
      );
      setRecording(false);
    };
    rec.onend = () => setRecording(false);

    try {
      rec.start();
      recRef.current = rec;
      setRecording(true);
    } catch {
      setSpeechError('启动麦克风失败，请改用键盘输入。');
    }
  };

  const handleSubmit = async () => {
    if (!combinedText) return;
    if (recording) {
      recRef.current?.stop();
      setRecording(false);
    }
    setSubmitting(true);
    setSpeechError('');
    try {
      const res = await api.evaluateFeynman(node.id, combinedText);
      setEvalResult(res.evaluation);
      setBlindMode(false);
      onUpdated(res.node);
      if (res.evaluation.passed) {
        notify(`🎉 树干「${node.title}」闭卷检验通过！`);
      }
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="feynman-box">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <strong style={{ color: 'var(--green-d)', fontSize: 15 }}>
            闭卷费曼检验：{node.title}
          </strong>
          <div className="muted" style={{ fontSize: 12.5 }}>
            不看笔记提取回忆——卡住的那一行，就是明天最该补的重点。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn sm ${mode === 'scaffold' ? 'primary' : ''}`}
            onClick={() => setMode('scaffold')}
          >
            <ListChecks size={13} /> L1.5 三句话盲填
          </button>
          <button
            type="button"
            className={`btn sm ${mode === 'free' ? 'primary' : ''}`}
            onClick={() => setMode('free')}
          >
            <Mic size={13} /> L2 自由语音/整段
          </button>
          <button type="button" className="btn sm" onClick={() => setBlindMode((v) => !v)}>
            {blindMode ? <Eye size={13} /> : <EyeOff size={13} />}
            {blindMode ? '偷看原卡' : '遮住原卡'}
          </button>
          <button type="button" className="btn sm ghost" onClick={onClose}>
            收起
          </button>
        </div>
      </div>

      {/* Reference card under frosted blur */}
      <div className={`card ${blindMode ? 'blurred-notes' : ''}`} style={{ padding: '10px 14px', fontSize: 13 }}>
        <div>
          <b>原核心说明：</b>
          {node.summary || '（暂无参考说明）'}
        </div>
        {node.example && (
          <div className="muted" style={{ marginTop: 4 }}>
            <b>参考例子：</b>
            {node.example}
          </div>
        )}
      </div>

      {mode === 'scaffold' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="field">
            <label>① 一句话本质（给 12 岁孩子讲，它到底是什么？）</label>
            <input
              className="input"
              value={lineEssence}
              onChange={(e) => setLineEssence(e.target.value)}
              placeholder={`用大白话说：${node.title}其实就是……`}
            />
          </div>
          <div className="field">
            <label>② 如果没有它或违反了它，会出什么问题？</label>
            <input
              className="input"
              value={lineConsequence}
              onChange={(e) => setLineConsequence(e.target.value)}
              placeholder="如果不懂/做错了这一点，实战里最容易……"
            />
          </div>
          <div className="field">
            <label>③ 我自己项目或生活里的一个具体例子</label>
            <input
              className="input"
              value={lineExample}
              onChange={(e) => setLineExample(e.target.value)}
              placeholder="比如在我的项目/日常场景里……"
            />
          </div>
        </div>
      ) : (
        <textarea
          className="textarea"
          rows={4}
          placeholder="合上书，点击下方麦克风大声讲出来，或用自己的话写下完整理解..."
          value={transcript}
          onChange={(e) => setTranscript(e.target.value)}
        />
      )}

      {speechError && <div style={{ fontSize: 12.5, color: 'var(--brick)' }}>{speechError}</div>}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`btn sm ${recording ? 'recording-pulse' : ''}`}
          onClick={toggleSpeech}
        >
          {recording ? <MicOff size={14} /> : <Mic size={14} />}
          {recording ? '正在聆听（点击停止）' : '切语音大声讲'}
        </button>

        <button
          type="button"
          className="btn primary"
          disabled={submitting || !combinedText}
          onClick={handleSubmit}
        >
          <Send size={14} />
          {submitting ? '考官批改中...' : '提交闭卷检验'}
        </button>
      </div>

      {evalResult && (
        <div
          className={`card ${evalResult.passed ? 'green-tint' : 'gold-tint'}`}
          style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '14px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontWeight: 700,
                color: evalResult.passed ? 'var(--green-d)' : 'var(--gold-d)',
              }}
            >
              {evalResult.passed ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
              {evalResult.passed ? '恭喜通过闭卷检验！树干已站稳' : '还有卡壳点，建议消化后再讲一遍'}
            </span>
            <span className="badge">
              {evalResult.evaluatedBy === 'ai' ? 'AI 考官' : '离线初评'} · {evalResult.score} 分
            </span>
          </div>
          <p style={{ fontSize: 13.5 }}>{evalResult.feedback}</p>
          {evalResult.gaps.length > 0 && (
            <div style={{ fontSize: 13, color: 'var(--brick)' }}>
              <b>需要补强的卡点：</b>
              {evalResult.gaps.join('；')}
            </div>
          )}
          {evalResult.followUpQuestion && (
            <div style={{ fontSize: 13, color: 'var(--green-d)' }}>
              <b>追问一步：</b>
              {evalResult.followUpQuestion}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
