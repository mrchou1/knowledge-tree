import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  MessageCircleQuestion,
  RefreshCw,
  Scissors,
  Settings,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  AISettingsPublic,
  LessonRedTeamCategory,
  LessonRedTeamSeverity,
  NodeLesson,
} from '../../shared/types';

interface RedTeamAuditCardProps {
  lesson: NodeLesson;
  settings: AISettingsPublic | null;
  auditing: boolean;
  auditError?: string;
  pruningIssueId: string | null;
  forceExpandedToken?: number;
  onRunAudit: (force: boolean) => void;
  onPruneIssue: (issueId: string) => void;
  onAskCoach: (prompt: string) => void;
  onOpenSettings?: () => void;
}

const SEVERITY_META: Record<LessonRedTeamSeverity, { label: string; cls: string }> = {
  high: { label: '高危硬伤', cls: 'brick' },
  medium: { label: '边界提醒', cls: 'gold' },
  low: { label: '轻微核对', cls: '' },
};

const CATEGORY_LABEL: Record<LessonRedTeamCategory, string> = {
  factual: '事实核查',
  hidden_assumption: '隐含前提',
  formula_code: '公式与代码',
  oversimplification: '类比失真',
  ambiguity: '歧义提醒',
};

export const RedTeamAuditCard: React.FC<RedTeamAuditCardProps> = ({
  lesson,
  settings,
  auditing,
  auditError,
  pruningIssueId,
  forceExpandedToken = 0,
  onRunAudit,
  onPruneIssue,
  onAskCoach,
  onOpenSettings,
}) => {
  const audit = lesson.redTeamAudit;
  const [expanded, setExpanded] = useState<boolean>(
    () => Boolean(audit && audit.verdict !== 'solid'),
  );

  useEffect(() => {
    if (audit) {
      setExpanded(audit.verdict !== 'solid' || audit.issues.length > 0);
    }
  }, [lesson.id, audit?.auditedAt]);

  useEffect(() => {
    if (forceExpandedToken > 0) {
      setExpanded(true);
    }
  }, [forceExpandedToken]);

  if (!audit && !auditing && !auditError) {
    return null;
  }

  const isDedicatedModel =
    Boolean(audit && settings?.pruningModel?.trim()) &&
    audit?.auditedModel === settings?.pruningModel?.trim() &&
    settings?.pruningModel?.trim() !== settings?.model?.trim();

  const toneClass =
    audit?.verdict === 'flawed'
      ? 'flawed'
      : audit?.verdict === 'caution'
        ? 'caution'
        : 'solid';

  return (
    <section className={`redteam-card ${toneClass}`} aria-label="微课红队事实体检">
      <div className="redteam-head">
        <div className="redteam-title-row">
          {auditing ? (
            <ShieldAlert size={16} color="var(--green)" />
          ) : audit?.verdict === 'flawed' ? (
            <ShieldAlert size={16} color="var(--brick)" />
          ) : audit?.verdict === 'caution' ? (
            <AlertTriangle size={16} color="var(--gold-d)" />
          ) : (
            <ShieldCheck size={16} color="var(--green)" />
          )}

          <strong style={{ fontSize: 13.8 }}>
            {auditing
              ? '红队正在逐条审校本节事实、前提与公式…'
              : audit?.verdict === 'flawed'
                ? '红队体检：发现需优先修正的高危问题'
                : audit?.verdict === 'caution'
                  ? `红队体检：主干扎实，有 ${audit.issues.length} 处边界值得留意`
                  : '红队体检通过：逻辑与事实整体扎实'}
          </strong>

          {audit && !auditing && (
            <span
              className={`badge ${
                audit.verdict === 'flawed'
                  ? 'brick'
                  : audit.verdict === 'caution'
                    ? 'gold'
                    : 'green'
              }`}
              style={{ fontSize: 11.5 }}
            >
              严谨度 {audit.confidenceScore} / 100
            </span>
          )}

          {audit && !auditing && (
            <span className="badge" style={{ fontSize: 11 }}>
              {audit.auditedBy === 'local'
                ? '离线启发式体检'
                : isDedicatedModel
                  ? `独立红队模型 · ${audit.auditedModel}`
                  : `审校模型 · ${audit.auditedModel}`}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
          <button
            type="button"
            className="btn ghost sm"
            disabled={auditing}
            title="重新执行红队查错"
            onClick={() => onRunAudit(true)}
          >
            <RefreshCw size={12} /> {auditing ? '体检中...' : '重检'}
          </button>
          {audit && (
            <button
              type="button"
              className="btn ghost icon-only"
              title={expanded ? '收起体检详情' : '展开体检详情'}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          )}
        </div>
      </div>

      {auditError && (
        <div className="redteam-error">
          {auditError}
        </div>
      )}

      {audit && (
        <>
          <p className="redteam-summary">{audit.summary}</p>

          {expanded && (
            <div className="redteam-body">
              {audit.strengths.length > 0 && (
                <div className="redteam-strengths">
                  {audit.strengths.map((st, idx) => (
                    <span key={idx} className="redteam-strength-pill">
                      <CheckCircle2 size={12} color="var(--green)" />
                      <span>{st}</span>
                    </span>
                  ))}
                </div>
              )}

              {audit.issues.length > 0 ? (
                <div className="redteam-issues-list">
                  {audit.issues.map((it) => {
                    const sev = SEVERITY_META[it.severity];
                    const pruned = Boolean(it.prunedRecordId);
                    return (
                      <div key={it.id} className={`redteam-issue sev-${it.severity}`}>
                        <div className="redteam-issue-top">
                          <span className={`badge ${sev.cls}`} style={{ fontSize: 11 }}>
                            {sev.label}
                          </span>
                          <span className="badge" style={{ fontSize: 11 }}>
                            {CATEGORY_LABEL[it.category] ?? it.category}
                          </span>
                        </div>

                        {it.quote && (
                          <div className="redteam-quote">
                            <span>原文断言：</span>「{it.quote}」
                          </div>
                        )}

                        <div className="redteam-issue-text">{it.issue}</div>

                        {it.correction && (
                          <div className="redteam-correction">
                            <strong>纠偏与边界：</strong>
                            <span>{it.correction}</span>
                          </div>
                        )}

                        {it.verifyMethod && (
                          <div className="redteam-verify">
                            <strong>2 分钟自查：</strong>
                            <span>{it.verifyMethod}</span>
                          </div>
                        )}

                        <div className="redteam-issue-actions">
                          <button
                            type="button"
                            className={`btn sm ${pruned ? '' : 'primary'}`}
                            disabled={pruned || pruningIssueId === it.id}
                            onClick={() => onPruneIssue(it.id)}
                          >
                            {pruned ? (
                              <>
                                <Check size={12} /> 已收入 07 修剪
                              </>
                            ) : pruningIssueId === it.id ? (
                              '收入中...'
                            ) : (
                              <>
                                <Scissors size={12} /> 收入 07 修剪
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            className="btn sm"
                            onClick={() =>
                              onAskCoach(
                                `红队体检在微课《${lesson.title}》里指出了一处「${CATEGORY_LABEL[it.category]}」风险：「${it.quote || it.issue}」。问题说明：${it.issue}。请用 1 个具体反例帮我把这条边界彻底讲透，告诉我实战里怎么避坑。`,
                              )
                            }
                          >
                            <MessageCircleQuestion size={12} /> 问私教拆透
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 12.8 }}>
                  本节未发现事实硬伤或明显前提遗漏，可以安心吸收并做下方随堂检核。
                </div>
              )}

              {audit.auditedBy === 'local' && onOpenSettings && (
                <div className="redteam-offline-tip">
                  <span>
                    💡 当前为离线启发式体检；在 AI 设置中配置主力模型或独立红队模型（如 <code>deepseek-reasoner</code>），即可开启深度事实与公式审校。
                  </span>
                  <button type="button" className="btn sm" onClick={onOpenSettings}>
                    <Settings size={12} /> 去配置红队模型
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
};
