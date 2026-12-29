import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Layers,
  RefreshCw,
  Sparkles,
  Sprout,
  X,
} from 'lucide-react';
import type { CourseExportMeta, TreeDetail } from '../../shared/types';
import { api } from '../api/client';
import type { TreeGenerationJobController } from '../hooks/useTreeGenerationJob';
import { GenerationJobBanner } from './GenerationJobBanner';
import { renderMermaidToSvg } from './MermaidBlock';
import { ShareCardCanvas } from './ShareCardCanvas';

interface ExportModalProps {
  detail: TreeDetail;
  initialTab?: 'files' | 'image';
  generationJob?: TreeGenerationJobController;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  detail,
  initialTab = 'files',
  generationJob,
  onClose,
}) => {
  const [tab, setTab] = useState<'image' | 'files'>(initialTab);
  const [copiedType, setCopiedType] = useState<'pruning' | 'sun' | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [loadingType, setLoadingType] = useState<'pruning' | 'sun' | null>(null);
  const [courseMeta, setCourseMeta] = useState<CourseExportMeta | null>(null);
  const [exportingCourse, setExportingCourse] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .getCourseExportMeta(detail.tree.id)
      .then((m) => {
        if (!cancelled) setCourseMeta(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detail.tree.id, generationJob?.revision]);

  const handleCopyCard = async (type: 'pruning' | 'sun') => {
    setLoadingType(type);
    try {
      const res = await api.getReviewCard(detail.tree.id, type);
      setPreviewText(res.markdown);
      try {
        await navigator.clipboard.writeText(res.markdown);
      } catch {
        // Fallback still shows preview text
      }
      setCopiedType(type);
      setTimeout(() => setCopiedType(null), 2200);
    } finally {
      setLoadingType(null);
    }
  };

  const handleExportCourseBook = async (mode: 'download' | 'preview') => {
    if (exportingCourse) return;
    setExportingCourse(true);
    setExportError('');
    try {
      const meta = courseMeta ?? (await api.getCourseExportMeta(detail.tree.id));
      const mermaidSvgs: Record<string, string> = {};

      if (meta.mermaidBlocks.length > 0) {
        setExportProgress(`正在离线预渲染 ${meta.mermaidBlocks.length} 张逻辑图解…`);
        const runStamp = Date.now().toString(36);
        for (let i = 0; i < meta.mermaidBlocks.length; i++) {
          const item = meta.mermaidBlocks[i];
          setExportProgress(
            `正在离线预渲染逻辑图解（${i + 1}/${meta.mermaidBlocks.length}）…`,
          );
          const svg = await renderMermaidToSvg(item.code, `ktexp_${runStamp}_${i}`);
          if (svg) mermaidSvgs[item.key] = svg;
        }
      }

      setExportProgress('正在打包单文件离线课程 HTML…');
      const { html, filename } = await api.renderCourseBookHtml(detail.tree.id, {
        mermaidSvgs,
      });

      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);

      if (mode === 'preview') {
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      } else {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingCourse(false);
      setExportProgress('');
    }
  };

  const approxKChars = courseMeta
    ? Math.max(1, Math.round(courseMeta.estimatedChars / 100) / 10)
    : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 700 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>导出与离线阅读全家桶</h3>
            <div className="muted" style={{ fontSize: 13 }}>
              零后端依赖 · 支持整树离线课程书 HTML、全景架构页、Markdown、树种与高清长图
            </div>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="ws-mode-tabs" style={{ alignSelf: 'flex-start' }}>
          <button
            type="button"
            className={`ws-mode-btn ${tab === 'files' ? 'active' : ''}`}
            onClick={() => setTab('files')}
          >
            <FileCode2 size={13} /> 离线课程书 / 网页 / Markdown
          </button>
          <button
            type="button"
            className={`ws-mode-btn ${tab === 'image' ? 'active' : ''}`}
            onClick={() => setTab('image')}
          >
            <ImageIcon size={13} /> 高清社交长图 (PNG / SVG)
          </button>
        </div>

        {tab === 'image' ? (
          <ShareCardCanvas detail={detail} />
        ) : (
          <>
            {/* Featured Card: Full Offline Course Book HTML */}
            <div
              className="card green-tint"
              style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '16px 18px' }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    fontWeight: 700,
                    color: 'var(--green-d)',
                    fontSize: 15,
                  }}
                >
                  <BookOpen size={17} /> 完整离线课程书（单文件 HTML）
                </div>
                {courseMeta && (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    <span className="badge green" style={{ fontSize: 11 }}>
                      已生成 {courseMeta.generatedLessonCount} 节微课
                    </span>
                    {courseMeta.mermaidBlocks.length > 0 && (
                      <span className="badge" style={{ fontSize: 11 }}>
                        含 {courseMeta.mermaidBlocks.length} 张逻辑图解
                      </span>
                    )}
                    {approxKChars > 0 && (
                      <span className="badge" style={{ fontSize: 11 }}>
                        约 {approxKChars} 千字
                      </span>
                    )}
                  </div>
                )}
              </div>

              <p className="muted" style={{ fontSize: 12.8, lineHeight: 1.65 }}>
                按课程目录将整棵树<b>所有已生成内容</b>（核心观点总览 + 各树干/分枝已生成微课正文、公式、逻辑图解、术语白话卡与原文溯源）打包为一个彻底离线的单文件 HTML；自动过滤未生成课时、随堂小测与红队体检，带左侧可隐藏目录、搜索、明暗护眼模式与打印排版。
              </p>

              {/* Gap notice + one-click batch completion before exporting offline Course Book */}
              {generationJob &&
                courseMeta &&
                (courseMeta.outlinedLessonCount > 0 ||
                  courseMeta.missingSyllabusNodeCount > 0 ||
                  generationJob.isRunning) && (
                  <div className="kt-export-gap-box">
                    {generationJob.isRunning ? (
                      <GenerationJobBanner controller={generationJob} compact />
                    ) : (
                      <>
                        <div style={{ fontSize: 12.4, color: 'var(--ink-2)', lineHeight: 1.55 }}>
                          当前已生成 <b>{courseMeta.generatedLessonCount}</b> 节微课
                          {courseMeta.outlinedLessonCount > 0
                            ? `，还有 ${courseMeta.outlinedLessonCount} 节未生成`
                            : ''}
                          {courseMeta.missingSyllabusNodeCount > 0
                            ? `，另有 ${courseMeta.missingSyllabusNodeCount} 个模块尚未排课`
                            : ''}
                          。你可以直接导出当前已生成部分，或先一键补齐整本课程后再下载：
                        </div>
                        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn sm"
                            style={{
                              borderColor: '#BDD5BF',
                              background: '#fff',
                              color: 'var(--green-d)',
                            }}
                            disabled={generationJob.busyAction !== null}
                            onClick={() => generationJob.startJob('full_all')}
                          >
                            <Sparkles size={12.5} /> 先一键生成全部剩余课程（并发 2）
                          </button>
                          {courseMeta.missingSyllabusNodeCount > 0 && (
                            <button
                              type="button"
                              className="btn ghost sm"
                              disabled={generationJob.busyAction !== null}
                              onClick={() => generationJob.startJob('outline_all')}
                            >
                              <Layers size={12} /> 仅补齐完整目录
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}

              {exportingCourse && exportProgress && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 12.5,
                    color: 'var(--green-d)',
                  }}
                >
                  <RefreshCw size={13} className="spin" />
                  <span>{exportProgress}</span>
                </div>
              )}

              {exportError && (
                <div style={{ fontSize: 12.5, color: 'var(--brick)' }}>{exportError}</div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={exportingCourse}
                  onClick={() => handleExportCourseBook('download')}
                >
                  <Download size={13} />{' '}
                  {exportingCourse ? '打包中…' : '下载完整离线课程书 (.html)'}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={exportingCourse}
                  onClick={() => handleExportCourseBook('preview')}
                >
                  <ExternalLink size={13} /> 新标签页预览
                </button>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
                gap: 10,
              }}
            >
              <div
                className="card soft"
                style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 14 }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontWeight: 700,
                    color: 'var(--green-d)',
                    fontSize: 14,
                  }}
                >
                  <FileCode2 size={16} /> 全景架构简报 HTML
                </div>
                <p className="muted" style={{ fontSize: 12.5 }}>
                  单页交互式 SVG 树 + 树干/分枝/叶子/修剪史概览。
                </p>
                <div style={{ display: 'flex', gap: 6, marginTop: 'auto' }}>
                  <a className="btn sm" href={`/api/trees/${detail.tree.id}/export/html`} download>
                    <Download size={13} /> 下载
                  </a>
                  <a
                    className="btn sm"
                    href={`/api/trees/${detail.tree.id}/export/html?preview=1`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={13} /> 预览
                  </a>
                </div>
              </div>

              <div
                className="card soft"
                style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 14 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 14 }}>
                  <FileText size={16} /> Markdown 档案
                </div>
                <p className="muted" style={{ fontSize: 12.5 }}>
                  带 YAML 属性的标准 `.md`，方便备份或导入 Obsidian。
                </p>
                <div style={{ marginTop: 'auto' }}>
                  <a className="btn sm" href={`/api/trees/${detail.tree.id}/export/markdown`} download>
                    <Download size={13} /> 下载 .md
                  </a>
                </div>
              </div>

              <div
                className="card gold-tint"
                style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 14 }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontWeight: 700,
                    color: 'var(--gold-d)',
                    fontSize: 14,
                  }}
                >
                  <Sprout size={16} /> 树种模板 (.seed)
                </div>
                <p style={{ fontSize: 12.5, color: 'var(--gold-d)' }}>
                  剥离私人记录，只导出树干框架+分枝+书单给朋友一键种树。
                </p>
                <div style={{ marginTop: 'auto' }}>
                  <a className="btn sm" href={`/api/trees/${detail.tree.id}/export/seed`} download>
                    <Download size={13} /> 导出树种
                  </a>
                </div>
              </div>
            </div>

            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>微信纯文本评审 / 请教卡片</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn sm"
                  disabled={loadingType !== null}
                  onClick={() => handleCopyCard('pruning')}
                >
                  {copiedType === 'pruning' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedType === 'pruning' ? '已复制求修剪卡' : '复制「求修剪评审卡」'}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={loadingType !== null}
                  onClick={() => handleCopyCard('sun')}
                >
                  {copiedType === 'sun' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedType === 'sun' ? '已复制请教简报' : '复制「行家请教简报」'}
                </button>
              </div>
              {previewText && (
                <textarea
                  className="textarea"
                  rows={6}
                  readOnly
                  value={previewText}
                  style={{ fontSize: 12.5, background: 'var(--bg2)' }}
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
