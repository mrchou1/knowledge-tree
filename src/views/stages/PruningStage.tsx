import React, { useState } from 'react';
import {
  Check,
  Copy,
  MessageSquareWarning,
  RotateCw,
  Scissors,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { PruningRecord, StageKey, TreeDetail } from '../../../shared/types';
import { api } from '../../api/client';

interface PruningStageProps {
  detail: TreeDetail;
  onDetailChange: (d: TreeDetail) => void;
  onAskCoach: (prompt: string) => void;
}

export const PruningStage: React.FC<PruningStageProps> = ({
  detail,
  onDetailChange,
  onAskCoach,
}) => {
  const [artifactText, setArtifactText] = useState('');
  const [humanFeedback, setHumanFeedback] = useState('');
  const [parsingFeedback, setParsingFeedback] = useState(false);
  const [parseNotice, setParseNotice] = useState('');
  const [copiedCard, setCopiedCard] = useState(false);

  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [afterDraft, setAfterDraft] = useState('');

  const openRecords = detail.pruningRecords.filter((p) => !p.resolved);
  const resolvedRecords = detail.pruningRecords.filter((p) => p.resolved);
  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');

  // Detect weakest target for Day 8+ cycle
  const unverifiedTrunk = trunks.find((t) => !t.feynmanPassed);
  const weakBranch = branches.find((b) => b.mastery === 'none') ?? branches.find((b) => b.mastery === 'partial');
  const recommendedStage: StageKey = unverifiedTrunk ? 'trunk' : weakBranch ? 'branches' : 'leaves';
  const recommendedHint = unverifiedTrunk
    ? `树干「${unverifiedTrunk.title}」尚未通过闭卷复述`
    : weakBranch
      ? `分枝「${weakBranch.title}」掌握度最弱`
      : '继续围绕本周实战项目深化细节';

  const handleAskRedTeam = () => {
    const content =
      artifactText.trim() ||
      trunks.map((t) => `- ${t.title}：${t.summary}`).join('\n');
    onAskCoach(
      `以下是我对「${detail.tree.topic}」的理解或成果展示：\n"""\n${content}\n"""\n扮演一位严格但公正的老师。找出哪里错了、哪里缺失了、哪里我说得过于自信。不要表扬我。从最大的错误开始，告诉我如何自己去验证它，并输出 add_pruning 沉淀卡片。`,
    );
  };

  const handleCopyReviewCard = async () => {
    const res = await api.getReviewCard(detail.tree.id, 'pruning');
    try {
      await navigator.clipboard.writeText(res.markdown);
    } catch {
      // ignore
    }
    setCopiedCard(true);
    setTimeout(() => setCopiedCard(false), 2200);
  };

  const handleParseFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!humanFeedback.trim()) return;
    setParsingFeedback(true);
    setParseNotice('');
    try {
      const res = await api.parseHumanFeedback(detail.tree.id, {
        beforeText: artifactText.trim(),
        critiqueRaw: humanFeedback.trim(),
      });
      onDetailChange(res.detail);
      setHumanFeedback('');
      setParseNotice(
        `已成功提炼 ${res.createdCount} 条待修剪项（${res.usedAI ? 'AI 智能拆解' : '离线归档'}），请在下方向自己验证并修正！`,
      );
    } finally {
      setParsingFeedback(false);
    }
  };

  const handleResolve = async (rec: PruningRecord) => {
    if (!afterDraft.trim()) return;
    await api.updatePruning(rec.id, {
      afterText: afterDraft.trim(),
      resolved: true,
    });
    await api.updateTree(detail.tree.id, { stageStates: { pruning: 'verified' } });
    onDetailChange(await api.getTree(detail.tree.id));
    setResolvingId(null);
    setAfterDraft('');
  };

  const handleStartNewCycle = async () => {
    const updated = await api.startNewCycle(detail.tree.id, recommendedStage);
    onDetailChange(updated);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Step 7A: Submit artifact for AI Red Team */}
      <div className="card brick-tint" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--brick)', fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Scissors size={16} /> 展示一个真实的东西，然后主动索取批评
          </strong>
          <button type="button" className="btn sm" onClick={handleCopyReviewCard}>
            {copiedCard ? <Check size={14} /> : <Copy size={14} />}
            {copiedCard ? '已复制求修剪卡（去发微信）' : '复制「求修剪评审卡」发朋友'}
          </button>
        </div>
        <p style={{ fontSize: 13, color: 'var(--brick)' }}>
          没人能纠正你脑子里的想法。粘贴你的一页纸理解、项目总结或代码，先让 AI 红队无情挑刺，再发给懂行朋友。
        </p>
        <textarea
          className="textarea"
          rows={3}
          value={artifactText}
          onChange={(e) => setArtifactText(e.target.value)}
          placeholder="用你自己的话写下当前成果/理解（留空则直接审视你现有的树干总结）..."
        />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn danger sm" onClick={handleAskRedTeam}>
            <Sparkles size={14} /> 发起 AI 红队无情评审（禁表扬）
          </button>
        </div>
      </div>

      {/* Step 7B: Paste WeChat / human critique back into loop */}
      <form className="card" onSubmit={handleParseFeedback} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
          <MessageSquareWarning size={17} color="var(--brick)" />
          <span>外部批评回流箱（把微信好友 / 行家回复粘进来）</span>
        </div>
        <p className="muted" style={{ fontSize: 13 }}>
          别问“你喜欢吗？”，要问“最弱的部分是什么？你会删掉什么？”。把对方的真实吐槽原话粘贴进来，系统自动拆成待修剪项。
        </p>
        <textarea
          className="textarea"
          rows={3}
          value={humanFeedback}
          onChange={(e) => setHumanFeedback(e.target.value)}
          placeholder="粘贴朋友或行家给你的真实反馈/批评原话..."
        />
        {parseNotice && (
          <div style={{ fontSize: 13, color: 'var(--green-d)', fontWeight: 600 }}>{parseNotice}</div>
        )}
        <div>
          <button type="submit" className="btn primary sm" disabled={parsingFeedback || !humanFeedback.trim()}>
            <Scissors size={14} />
            {parsingFeedback ? '正在拆解批评...' : '拆解为待修剪项'}
          </button>
        </div>
      </form>

      {/* Open Pruning Queue */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 style={{ fontSize: 18 }}>
          待修剪清单 <span className="badge brick">{openRecords.length}</span>
        </h3>
        {openRecords.length === 0 ? (
          <div className="card soft muted" style={{ fontSize: 13.5 }}>
            当前没有待修剪的漏洞！可以发起一轮新的 AI 红队审查，或请朋友看一眼你的真实作品。
          </div>
        ) : (
          openRecords.map((rec) => (
            <div key={rec.id} className="card brick-tint" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <strong style={{ fontSize: 15.5, color: 'var(--brick)' }}>{rec.weaknessSummary}</strong>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className="badge brick">
                    {rec.source === 'human_feedback' ? '外部批评' : 'AI红队'}
                  </span>
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    onClick={async () => {
                      await api.deletePruning(rec.id);
                      onDetailChange(await api.getTree(detail.tree.id));
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {rec.beforeText && (
                <div style={{ fontSize: 13 }}>
                  <b>修剪前以为：</b>
                  {rec.beforeText}
                </div>
              )}
              {rec.critiqueRaw && rec.critiqueRaw !== rec.weaknessSummary && (
                <div className="muted" style={{ fontSize: 13 }}>
                  <b>批评原文：</b>
                  {rec.critiqueRaw}
                </div>
              )}
              {rec.verifyMethod && (
                <div style={{ fontSize: 13, color: 'var(--green-d)' }}>
                  <b>自证验证法：</b>
                  {rec.verifyMethod}
                </div>
              )}

              {resolvingId === rec.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                  <textarea
                    className="textarea"
                    rows={2}
                    value={afterDraft}
                    onChange={(e) => setAfterDraft(e.target.value)}
                    placeholder="验证完毕！用你自己的话写下修剪后的新理解（再展示一次）..."
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn primary sm"
                      disabled={!afterDraft.trim()}
                      onClick={() => handleResolve(rec)}
                    >
                      <Check size={14} /> 确认完成修剪
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => setResolvingId(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <button
                    type="button"
                    className="btn primary sm"
                    onClick={() => {
                      setResolvingId(rec.id);
                      setAfterDraft('');
                    }}
                  >
                    <Scissors size={13} /> 我已验证，写下修正后的新理解
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Resolved Pruning Evolution History */}
      {resolvedRecords.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ fontSize: 18 }}>
            认知修剪进化史 <span className="badge green">{resolvedRecords.length}</span>
          </h3>
          {resolvedRecords.map((rec) => (
            <div
              key={rec.id}
              className="card"
              style={{ borderLeft: '4px solid var(--green)', display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontSize: 15 }}>{rec.weaknessSummary}</strong>
                <span className="badge green">✂ 已修剪</span>
              </div>
              {rec.beforeText && (
                <div className="muted" style={{ fontSize: 13, textDecoration: 'line-through' }}>
                  修剪前：{rec.beforeText}
                </div>
              )}
              <div
                style={{
                  background: 'var(--green-xl)',
                  color: 'var(--green-d)',
                  padding: '8px 12px',
                  borderRadius: 8,
                  fontSize: 13.5,
                }}
              >
                <b>修剪后新理解：</b>
                {rec.afterText}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Day 8+ Loop Card */}
      <div
        className="card green-tint"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}
      >
        <div>
          <strong style={{ color: 'var(--green-d)', fontSize: 15 }}>
            第 8 天起循环成长（当前第 {detail.tree.cycleCount} 轮）
          </strong>
          <div className="muted" style={{ fontSize: 13 }}>
            系统检测到目前最薄弱环节：<b>{recommendedHint}</b>。回到最弱处，重复第 3–7 步！
          </div>
        </div>
        <button type="button" className="btn primary" onClick={handleStartNewCycle}>
          <RotateCw size={15} /> 开启第 {detail.tree.cycleCount + 1} 轮循环 →
        </button>
      </div>
    </div>
  );
};
