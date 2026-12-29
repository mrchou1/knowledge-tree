import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import type { TreeGenerationJobController } from '../hooks/useTreeGenerationJob';

interface GenerationJobBannerProps {
  controller: TreeGenerationJobController;
  compact?: boolean;
  onOpenExport?: () => void;
}

export const GenerationJobBanner: React.FC<GenerationJobBannerProps> = ({
  controller,
  compact = false,
  onOpenExport,
}) => {
  const { job, coverage, busyAction, dismissedJobId, pauseJob, resumeJob, cancelJob, dismissBanner } =
    controller;
  const [showFailures, setShowFailures] = useState(false);

  if (!job) return null;

  const isRunning = job.status === 'queued' || job.status === 'running';
  const isPaused = job.status === 'paused';
  const isPartial = job.status === 'completed_with_errors' || job.status === 'failed';
  const isCompleted = job.status === 'completed';
  const isCancelled = job.status === 'cancelled';

  // Hide dismissed non-running banners; also hide stale cancelled/completed banners older than 12h unless dismissed not set
  if (!isRunning && dismissedJobId === job.id) return null;
  if (isCancelled) return null;

  const cov = coverage ?? {
    totalStudyNodes: job.totalNodes,
    outlinedNodes: job.outlinedNodes,
    missingSyllabusNodes: Math.max(0, job.totalNodes - job.outlinedNodes),
    totalLessons: job.totalLessons,
    generatedLessons: job.completedLessons,
    outlinedLessons: Math.max(0, job.totalLessons - job.completedLessons),
  };

  // Compute progress percentage across syllabus + lessons (or syllabus only for outline_all)
  let pct = 0;
  let progressLabel = '';
  if (job.mode === 'outline_all') {
    const total = Math.max(1, cov.totalStudyNodes);
    pct = Math.min(100, Math.round((cov.outlinedNodes / total) * 100));
    progressLabel = `目录 ${cov.outlinedNodes}/${cov.totalStudyNodes} 节点（共 ${cov.totalLessons} 节大纲）`;
  } else {
    const syllabusDone = cov.outlinedNodes;
    const syllabusTotal = Math.max(1, cov.totalStudyNodes);
    if (job.phase === 'syllabus' && cov.missingSyllabusNodes > 0) {
      pct = Math.min(25, Math.round((syllabusDone / syllabusTotal) * 25));
      progressLabel = `正在补齐课程目录 ${syllabusDone}/${cov.totalStudyNodes} 节点`;
    } else {
      const lessonTotal = Math.max(1, cov.totalLessons);
      const lessonPct = Math.round((cov.generatedLessons / lessonTotal) * 100);
      pct = isCompleted ? 100 : Math.min(99, Math.max(job.phase === 'lessons' ? 8 : 0, lessonPct));
      progressLabel = `微课正文 ${cov.generatedLessons}/${cov.totalLessons} 节`;
      if (cov.missingSyllabusNodes > 0) {
        progressLabel += `（待排目录 ${cov.missingSyllabusNodes} 节点）`;
      }
    }
  }

  const activeText =
    job.activeItems.length > 0
      ? job.activeItems
          .map((it) =>
            it.stage === 'syllabus'
              ? `排目录：${it.nodeTitle}`
              : `精讲：${it.lessonTitle || it.nodeTitle}`,
          )
          .join(' · ')
      : '';

  const checkpointText = job.lastCheckpoint
    ? job.lastCheckpoint.lessonTitle
      ? `${job.lastCheckpoint.nodeTitle} · 《${job.lastCheckpoint.lessonTitle}》`
      : job.lastCheckpoint.nodeTitle
    : '';

  const toneClass = isPartial
    ? 'is-warn'
    : isPaused
      ? 'is-paused'
      : isCompleted
        ? 'is-done'
        : 'is-running';

  return (
    <div
      className={`kt-gen-banner ${toneClass}${compact ? ' compact' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="kt-gen-banner-row">
        <div className="kt-gen-banner-main">
          {isRunning ? (
            <Loader2 size={15} className="spin" color="var(--green)" style={{ flex: 'none' }} />
          ) : isCompleted ? (
            <CheckCircle2 size={15} color="var(--green)" style={{ flex: 'none' }} />
          ) : isPaused ? (
            <Pause size={15} color="var(--gold-d)" style={{ flex: 'none' }} />
          ) : (
            <AlertTriangle size={15} color="var(--brick)" style={{ flex: 'none' }} />
          )}

          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="kt-gen-banner-title" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>
                {isRunning
                  ? job.mode === 'outline_all'
                    ? `后台补齐完整目录（并发 ${job.concurrency}）· ${progressLabel}`
                    : `后台预备全套课程（并发 ${job.concurrency}）· ${progressLabel}`
                  : isPaused
                    ? `全量预备已暂停 · ${progressLabel}`
                    : isCompleted
                      ? job.mode === 'outline_all'
                        ? `完整课程目录已就绪（共 ${cov.totalLessons} 节微课）`
                        : `全套 ${cov.generatedLessons} 节微课已全部就绪`
                      : `批量生成结束 · ${progressLabel}`}
              </span>
              {job.failedCount > 0 && (
                <span
                  className="badge"
                  style={{
                    fontSize: 11,
                    padding: '1px 7px',
                    background: '#FBE9E7',
                    color: 'var(--brick)',
                    borderColor: '#E5B9B3',
                  }}
                >
                  ⚠️ {job.failedCount} 项失败
                </span>
              )}
            </div>

            {isRunning && (activeText || job.errorMessage) && (
              <div className="kt-gen-banner-sub">
                {job.errorMessage || `当前进行：${activeText}`}
              </div>
            )}

            {isPaused && (
              <div className="kt-gen-banner-sub">
                {job.errorMessage || '已保留当前进度，随时可一键续跑'}
                {checkpointText ? ` · 断点：${checkpointText}` : ''}
              </div>
            )}

            {isPartial && (
              <div className="kt-gen-banner-sub">
                {job.errorMessage || '部分目录或课时调用失败，其余内容均已保存'}
              </div>
            )}
          </div>
        </div>

        <div className="kt-gen-banner-actions">
          {(isRunning || isPaused) && job.failures.length > 0 && (
            <button
              type="button"
              className="btn sm"
              style={{ color: 'var(--brick)', borderColor: '#E5B9B3' }}
              onClick={() => setShowFailures((v) => !v)}
            >
              {showFailures ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              失败明细 ({job.failures.length})
            </button>
          )}

          {isRunning && (
            <>
              <button
                type="button"
                className="btn sm"
                disabled={busyAction !== null}
                onClick={pauseJob}
              >
                <Pause size={12} /> 暂停
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={busyAction !== null}
                onClick={cancelJob}
              >
                <Square size={11} /> 取消
              </button>
            </>
          )}

          {isPaused && (
            <>
              <button
                type="button"
                className="btn primary sm"
                disabled={busyAction !== null}
                onClick={() => resumeJob()}
              >
                <Play size={12} /> 继续生成
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={busyAction !== null}
                onClick={cancelJob}
              >
                结束
              </button>
              <button
                type="button"
                className="btn ghost icon-only sm"
                title="收起提示"
                onClick={dismissBanner}
              >
                <X size={13} />
              </button>
            </>
          )}

          {isPartial && (
            <>
              {job.failures.length > 0 && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => setShowFailures((v) => !v)}
                >
                  {showFailures ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  失败明细 ({job.failures.length})
                </button>
              )}
              <button
                type="button"
                className="btn primary sm"
                disabled={busyAction !== null}
                onClick={() => resumeJob({ retryOnly: job.failures.length > 0 })}
              >
                <RotateCcw size={12} />{' '}
                {job.failures.length > 0 ? `仅重试失败项 (${job.failures.length})` : '重新继续'}
              </button>
              <button
                type="button"
                className="btn ghost icon-only sm"
                title="收起提示"
                onClick={dismissBanner}
              >
                <X size={13} />
              </button>
            </>
          )}

          {isCompleted && (
            <>
              {job.mode === 'full_all' && onOpenExport && (
                <button type="button" className="btn sm" onClick={onOpenExport}>
                  <Download size={12} /> 导出完整离线书
                </button>
              )}
              <button
                type="button"
                className="btn ghost icon-only sm"
                title="收起提示"
                onClick={dismissBanner}
              >
                <X size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {(isRunning || isPaused) && (
        <div className="kt-gen-progress-track" aria-hidden="true">
          <div className="kt-gen-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}

      {showFailures && job.failures.length > 0 && (
        <div className="kt-gen-failures-list">
          {job.failures.map((f) => (
            <div key={f.id} className="kt-gen-failure-item">
              <div style={{ fontWeight: 600, fontSize: 12.2, color: 'var(--ink)' }}>
                {f.stage === 'syllabus' ? '📑 目录编排' : '📖 微课精讲'} · {f.nodeTitle}
                {f.lessonTitle && f.stage === 'lesson' ? ` / 《${f.lessonTitle}》` : ''}
                <span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                  （尝试 {f.attempts} 次）
                </span>
              </div>
              <div style={{ fontSize: 11.8, color: 'var(--brick)', marginTop: 2 }}>{f.error}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
