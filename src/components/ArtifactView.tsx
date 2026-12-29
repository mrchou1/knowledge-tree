import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  FileEdit,
  Plus,
  Save,
  Scissors,
  Sparkles,
} from 'lucide-react';
import type { TreeDetail } from '../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { useToast } from './Toast';

interface ArtifactViewProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onSendToPruning: (draftText: string) => void;
}

export const ArtifactView: React.FC<ArtifactViewProps> = ({
  detail,
  onDetailChange,
  onSendToPruning,
}) => {
  const { tree, nodes } = detail;
  const trunks = nodes.filter((n) => n.nodeType === 'trunk');
  const branches = nodes.filter((n) => n.nodeType === 'branch');
  const leaves = nodes.filter((n) => n.nodeType === 'leaf');
  const completedWork = nodes.flatMap((n) =>
    n.tasks
      .filter((t) => t.workNotes?.trim() || t.done)
      .map((t) => ({ nodeTitle: n.title, task: t })),
  );

  const buildStarterSkeleton = () =>
    [
      `# ${tree.title} · 项目成品草稿`,
      '',
      `> **交付目标**：${tree.rootProject || tree.rootGoal || '（待补充项目目标）'}`,
      `> **截止日期**：${tree.rootDeadline || '未设定'}`,
      '',
      '## 一、底层核心框架（来自树干）',
      ...trunks.map((t, i) => `${i + 1}. **${t.title}**：${t.summary}`),
      '',
      '## 二、核心模块与实操细则',
      ...branches.map((b, i) => `### ${i + 1}. ${b.title}\n${b.summary}\n`),
      '',
      '## 三、关键细节与踩坑备忘',
      ...leaves.map((l) => `- **${l.title}**：${l.summary}`),
    ].join('\n');

  const [draft, setDraft] = useState(tree.artifactDraft || '');
  const [previewMode, setPreviewMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const { notify } = useToast();

  useEffect(() => {
    setDraft(tree.artifactDraft || '');
  }, [tree.id, tree.artifactDraft]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.updateTree(tree.id, { artifactDraft: draft });
      onDetailChange(updated);
      notify('💾 项目成品草稿已保存');
    } finally {
      setSaving(false);
    }
  };

  const insertBlock = (block: string) => {
    setDraft((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${block}` : block));
    setPreviewMode(false);
    notify('+ 已插入到左侧成品草稿');
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(draft);
    } catch {
      // ignore
    }
    setCopied(true);
    notify('📋 已复制成品草稿，可直接发微信请朋友挑刺');
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="artifact-grid">
      {/* Left: Deliverable Editor / Preview */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 22 }}>项目成品汇总页（Deliverable）</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              {tree.rootProject || '把每天在树干、微任务和叶子里的沉淀拼装成一份可交付的真实作品。'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn sm"
              onClick={() => setPreviewMode((v) => !v)}
            >
              {previewMode ? <FileEdit size={13} /> : <Eye size={13} />}
              {previewMode ? '返回编辑' : '排版预览'}
            </button>
            {!draft.trim() && (
              <button
                type="button"
                className="btn sm"
                onClick={() => setDraft(buildStarterSkeleton())}
              >
                <Sparkles size={13} /> 从本树一键生成成品骨架
              </button>
            )}
          </div>
        </div>

        {previewMode ? (
          <div
            className="card soft"
            style={{ minHeight: 420, padding: '18px 22px' }}
          >
            {draft.trim() ? (
              <MarkdownView text={draft} />
            ) : (
              <p className="muted">还没有内容，切回编辑模式或点击“从本树一键生成成品骨架”。</p>
            )}
          </div>
        ) : (
          <textarea
            className="textarea"
            style={{ minHeight: 420, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13.5, lineHeight: 1.7 }}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="在这里持续拼装你的最终交付作品（Markdown 格式），也可以点右侧任意微任务实操记录或叶子一键插入..."
          />
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn primary" disabled={saving} onClick={handleSave}>
              <Save size={14} /> {saving ? '保存中...' : '保存成品草稿'}
            </button>
            <button type="button" className="btn" disabled={!draft.trim()} onClick={handleCopy}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? '已复制' : '复制全文'}
            </button>
          </div>
          <button
            type="button"
            className="btn danger"
            disabled={!draft.trim()}
            onClick={async () => {
              await handleSave();
              onSendToPruning(draft);
            }}
          >
            <Scissors size={14} /> 送入「07 修剪」接受红队无情审稿 →
          </button>
        </div>
      </div>

      {/* Right: One-click Material Assembler */}
      <aside className="card soft" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h3 style={{ fontSize: 17 }}>一键拼装素材库</h3>
          <p className="muted" style={{ fontSize: 12.5 }}>
            把本树已有沉淀直接插入左侧成品草稿，告别从零写文档。
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="outline-title">实操工作纸记录（{completedWork.length}）</div>
          {completedWork.length === 0 ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              在分枝学习室里点「开干 (20m)」写下实操笔记后，会自动汇集在这里。
            </div>
          ) : (
            completedWork.map(({ nodeTitle, task }) => (
              <div key={task.id} className="card" style={{ padding: '8px 10px', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>{task.text}</div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    {nodeTitle}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() =>
                    insertBlock(`### ${nodeTitle} · ${task.text}\n${task.workNotes || task.reflection || ''}`)
                  }
                >
                  <Plus size={12} /> 插入
                </button>
              </div>
            ))
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="outline-title">已挂载细节叶子（{leaves.length}）</div>
          {leaves.length === 0 ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              暂无挂载叶子。
            </div>
          ) : (
            leaves.map((l) => (
              <div key={l.id} className="card" style={{ padding: '8px 10px', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  🍃 {l.title}
                </span>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => insertBlock(`- **${l.title}**：${l.summary}${l.example ? `（${l.example}）` : ''}`)}
                >
                  <Plus size={12} /> 插入
                </button>
              </div>
            ))
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="outline-title">树干原理（{trunks.length}）</div>
          {trunks.map((t) => (
            <div key={t.id} className="card" style={{ padding: '8px 10px', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                🪵 {t.title}
              </span>
              <button
                type="button"
                className="btn sm"
                onClick={() => insertBlock(`### 核心原理：${t.title}\n${t.summary}\n${t.example ? `> 案例：${t.example}` : ''}`)}
              >
                <Plus size={12} /> 插入
              </button>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
};
