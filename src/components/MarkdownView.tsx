import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  MessageCircleQuestion,
  Sparkles,
} from 'lucide-react';
import type { LessonGlossaryTerm } from '../../shared/types';
import {
  splitTextWithGlossary,
  tokenizeInlineMarkdown,
} from '../utils/markdownHelpers';
import { MermaidBlock } from './MermaidBlock';
import { MathDisplay, MathInline } from './MathBlock';

export interface MarkdownViewProps {
  text: string;
  onCiteChunk?: (chunkNumber: number) => void;
  glossary?: LessonGlossaryTerm[];
  enableGlossary?: boolean;
  onAskTerm?: (term: LessonGlossaryTerm) => void;
}

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);
  return (
    <pre className="md-pre">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <span className="md-lang" style={{ marginBottom: 0 }}>{lang || 'code'}</span>
        <button
          type="button"
          className="md-copy-btn"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            } catch {
              // ignore
            }
          }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <code>{code}</code>
    </pre>
  );
};

interface GlossaryInlineTermProps {
  matchedText: string;
  entry: LessonGlossaryTerm;
  onAskTerm?: (term: LessonGlossaryTerm) => void;
}

const GlossaryInlineTerm: React.FC<GlossaryInlineTermProps> = ({
  matchedText,
  entry,
  onAskTerm,
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; above: boolean }>({
    top: 0,
    left: 0,
    above: true,
  });

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cardWidth = Math.min(300, window.innerWidth - 24);
    const estHeight = 148;
    const above = rect.top > estHeight + 16;
    const rawLeft = rect.left + rect.width / 2 - cardWidth / 2;
    const clampedLeft = Math.max(12, Math.min(window.innerWidth - cardWidth - 12, rawLeft));
    const top = above ? rect.top - 10 : rect.bottom + 10;
    setCoords({ top, left: clampedLeft, above });
  };

  const openCard = (pin = false) => {
    clearCloseTimer();
    updatePosition();
    setOpen(true);
    if (pin) setPinned(true);
  };

  const scheduleClose = () => {
    if (pinned) return;
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 180);
  };

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || cardRef.current?.contains(target)) return;
      setOpen(false);
      setPinned(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
      }
    };
    const handleReposition = () => updatePosition();

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleReposition, true);
    window.addEventListener('resize', handleReposition);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleReposition, true);
      window.removeEventListener('resize', handleReposition);
    };
  }, [open]);

  useEffect(() => () => clearCloseTimer(), []);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`glossary-term ${open ? 'active' : ''}`}
        aria-expanded={open}
        title={`术语白话卡：${entry.plain}`}
        onMouseEnter={() => openCard(false)}
        onMouseLeave={scheduleClose}
        onFocus={() => openCard(false)}
        onBlur={scheduleClose}
        onClick={(e) => {
          e.stopPropagation();
          if (open && pinned) {
            setOpen(false);
            setPinned(false);
          } else {
            openCard(true);
          }
        }}
      >
        {matchedText}
      </button>

      {open &&
        createPortal(
          <div
            ref={cardRef}
            className={`glossary-popover ${coords.above ? 'above' : 'below'}`}
            style={{
              top: coords.top,
              left: coords.left,
            }}
            role="tooltip"
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleClose}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="glossary-popover-head">
              <strong className="glossary-popover-title">{entry.term}</strong>
              <span className="glossary-popover-badge">
                <Sparkles size={10} /> 白话速解
              </span>
            </div>
            <p className="glossary-popover-plain">{entry.plain}</p>
            {entry.analogy && (
              <p className="glossary-popover-analogy">
                <span>类比：</span>
                {entry.analogy}
              </p>
            )}
            {onAskTerm && (
              <div className="glossary-popover-foot">
                <button
                  type="button"
                  className="glossary-ask-btn"
                  onClick={() => {
                    setOpen(false);
                    setPinned(false);
                    onAskTerm(entry);
                  }}
                >
                  <MessageCircleQuestion size={12} /> 问私教展开讲 →
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
};

interface ThinkRecallBlockProps {
  prompt: string;
  body: string;
  onCiteChunk?: (chunkNumber: number) => void;
  glossary?: LessonGlossaryTerm[];
  enableGlossary?: boolean;
  onAskTerm?: (term: LessonGlossaryTerm) => void;
}

const ThinkRecallBlock: React.FC<ThinkRecallBlockProps> = ({
  prompt,
  body,
  onCiteChunk,
  glossary,
  enableGlossary,
  onAskTerm,
}) => {
  const [revealed, setRevealed] = useState(false);

  return (
    <div className={`md-think-card ${revealed ? 'open' : ''}`}>
      <div className="md-think-head">
        <div className="md-think-meta">
          <span className="md-think-tag">
            <Brain size={12} /> 先想 3 秒
          </span>
          <span className="md-think-prompt">
            {prompt || '先合上思路停顿 3 秒：如果是你，会怎么判断这一步？'}
          </span>
        </div>
        <button
          type="button"
          className={`btn sm ${revealed ? 'ghost' : 'primary'}`}
          style={{ flex: 'none' }}
          onClick={() => setRevealed((v) => !v)}
        >
          {revealed ? (
            <>
              收起思路 <ChevronUp size={13} />
            </>
          ) : (
            <>
              想好了，揭晓 <ChevronDown size={13} />
            </>
          )}
        </button>
      </div>
      {revealed && (
        <div className="md-think-body">
          <MarkdownView
            text={body}
            onCiteChunk={onCiteChunk}
            glossary={glossary}
            enableGlossary={enableGlossary}
            onAskTerm={onAskTerm}
          />
        </div>
      )}
    </div>
  );
};

interface InlineRenderContext {
  onCiteChunk?: (chunkNumber: number) => void;
  glossary: LessonGlossaryTerm[];
  allowGlossary: boolean;
  usedTerms: Set<string>;
  onAskTerm?: (term: LessonGlossaryTerm) => void;
}

function renderGlossaryText(
  text: string,
  keyPrefix: string,
  ctx: InlineRenderContext,
): React.ReactNode {
  if (!ctx.allowGlossary || ctx.glossary.length === 0) return text;
  const parts = splitTextWithGlossary(text, ctx.glossary, ctx.usedTerms);
  if (parts.length === 1 && parts[0].type === 'text') return text;
  return parts.map((part, pi) =>
    part.type === 'text' ? (
      <React.Fragment key={`${keyPrefix}-gt-${pi}`}>{part.value}</React.Fragment>
    ) : (
      <GlossaryInlineTerm
        key={`${keyPrefix}-term-${pi}`}
        matchedText={part.matchedText}
        entry={part.entry}
        onAskTerm={ctx.onAskTerm}
      />
    ),
  );
}

function renderInline(
  line: string,
  keyPrefix: string,
  ctx: InlineRenderContext,
): React.ReactNode[] {
  const segments = tokenizeInlineMarkdown(line);
  const nodes: React.ReactNode[] = [];

  segments.forEach((seg, idx) => {
    const k = `${keyPrefix}-${idx}`;
    switch (seg.type) {
      case 'text':
        nodes.push(
          <React.Fragment key={k}>{renderGlossaryText(seg.value, k, ctx)}</React.Fragment>,
        );
        break;
      case 'code':
        nodes.push(<code key={k}>{seg.value}</code>);
        break;
      case 'math':
        nodes.push(<MathInline key={k} expr={seg.value} />);
        break;
      case 'bold':
        nodes.push(
          <strong key={k}>{renderGlossaryText(seg.value, `${k}-b`, ctx)}</strong>,
        );
        break;
      case 'italic':
        nodes.push(<em key={k}>{renderGlossaryText(seg.value, `${k}-i`, ctx)}</em>);
        break;
      case 'link':
        nodes.push(
          <a key={k} href={seg.href} target="_blank" rel="noreferrer">
            {seg.label}
          </a>,
        );
        break;
      case 'cite':
        if (ctx.onCiteChunk) {
          seg.nums.forEach((n, ni) => {
            nodes.push(
              <button
                key={`${k}-c-${ni}`}
                type="button"
                className="inline-cite-pill"
                title={`点击对照第 ${n} 段原文依据`}
                onClick={(e) => {
                  e.stopPropagation();
                  ctx.onCiteChunk!(n);
                }}
              >
                原文{n}
              </button>,
            );
          });
        }
        break;
    }
  });

  return nodes;
}

export const MarkdownView: React.FC<MarkdownViewProps> = React.memo(
  ({
    text,
    onCiteChunk,
    glossary = [],
    enableGlossary = false,
    onAskTerm,
  }) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  const usedTerms = new Set<string>();
  const baseCtx: InlineRenderContext = {
    onCiteChunk,
    glossary: enableGlossary ? glossary : [],
    allowGlossary: enableGlossary && glossary.length > 0,
    usedTerms,
    onAskTerm,
  };
  const noGlossaryCtx: InlineRenderContext = {
    ...baseCtx,
    allowGlossary: false,
  };

  let i = 0;
  let bIdx = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Fenced code block (```mermaid, ```math/latex, or normal code)
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const langLower = lang.toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      const rawCode = codeLines.join('\n');

      if (langLower === 'mermaid') {
        blocks.push(<MermaidBlock key={`b-${bIdx++}`} code={rawCode} />);
      } else if (langLower === 'math' || langLower === 'latex' || langLower === 'tex') {
        blocks.push(<MathDisplay key={`b-${bIdx++}`} expr={rawCode.trim()} />);
      } else {
        blocks.push(<CodeBlock key={`b-${bIdx++}`} lang={lang} code={rawCode} />);
      }
      continue;
    }

    // 2. Display math block: $$...$$ (supports trailing citations like `$$...$$ [C1]` & bounded multi-line lookahead!)
    if (trimmed.startsWith('$$')) {
      const sameLineClose = trimmed.indexOf('$$', 2);
      if (sameLineClose > 2) {
        const expr = trimmed.slice(2, sameLineClose).trim();
        const trailingRaw = trimmed.slice(sameLineClose + 2).trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          const curIdx = bIdx++;
          blocks.push(
            <MathDisplay
              key={`b-${curIdx}`}
              expr={expr}
              trailing={
                isOnlyCites
                  ? renderInline(trailingRaw, `mt-${curIdx}`, noGlossaryCtx)
                  : undefined
              }
            />,
          );
          if (trailingRaw && !isOnlyCites) {
            const pIdx = bIdx++;
            blocks.push(
              <p key={`b-${pIdx}`} className="md-p">
                {renderInline(trailingRaw, `mp-${pIdx}`, baseCtx)}
              </p>,
            );
          }
          i++;
          continue;
        }
      }

      // Multi-line $$ block: look ahead up to 20 lines to verify a real closing $$ exists
      // so an unclosed $$ NEVER swallows the rest of the article!
      let closeLineIdx = -1;
      for (let k = i + 1; k < Math.min(lines.length, i + 22); k++) {
        const kt = lines[k].trim();
        if (kt.startsWith('```') || kt.startsWith(':::') || /^(#{1,4})\s+/.test(kt)) {
          break;
        }
        if (kt.includes('$$')) {
          closeLineIdx = k;
          break;
        }
      }

      if (closeLineIdx !== -1) {
        const mathLines: string[] = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) mathLines.push(firstRest);
        for (let k = i + 1; k < closeLineIdx; k++) {
          mathLines.push(lines[k]);
        }
        const closeLine = lines[closeLineIdx].trim();
        const closePos = closeLine.indexOf('$$');
        const beforeClose = closeLine.slice(0, closePos).trim();
        const trailingRaw = closeLine.slice(closePos + 2).trim();
        if (beforeClose) mathLines.push(beforeClose);

        const expr = mathLines.join('\n').trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          const curIdx = bIdx++;
          blocks.push(
            <MathDisplay
              key={`b-${curIdx}`}
              expr={expr}
              trailing={
                isOnlyCites
                  ? renderInline(trailingRaw, `mt-${curIdx}`, noGlossaryCtx)
                  : undefined
              }
            />,
          );
          if (trailingRaw && !isOnlyCites) {
            const pIdx = bIdx++;
            blocks.push(
              <p key={`b-${pIdx}`} className="md-p">
                {renderInline(trailingRaw, `mp-${pIdx}`, baseCtx)}
              </p>,
            );
          }
        }
        i = closeLineIdx + 1;
        continue;
      }
      // Fall through safely to paragraph if unclosed $$ has no matching terminator
    }

    if (trimmed.startsWith('\\[')) {
      const sameLineClose = trimmed.indexOf('\\]', 2);
      if (sameLineClose > 2) {
        const expr = trimmed.slice(2, sameLineClose).trim();
        const trailingRaw = trimmed.slice(sameLineClose + 2).trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          const curIdx = bIdx++;
          blocks.push(
            <MathDisplay
              key={`b-${curIdx}`}
              expr={expr}
              trailing={
                isOnlyCites
                  ? renderInline(trailingRaw, `mt-${curIdx}`, noGlossaryCtx)
                  : undefined
              }
            />,
          );
          if (trailingRaw && !isOnlyCites) {
            const pIdx = bIdx++;
            blocks.push(
              <p key={`b-${pIdx}`} className="md-p">
                {renderInline(trailingRaw, `mp-${pIdx}`, baseCtx)}
              </p>,
            );
          }
          i++;
          continue;
        }
      }

      let closeLineIdx = -1;
      for (let k = i + 1; k < Math.min(lines.length, i + 22); k++) {
        const kt = lines[k].trim();
        if (kt.startsWith('```') || kt.startsWith(':::') || /^(#{1,4})\s+/.test(kt)) {
          break;
        }
        if (kt.includes('\\]')) {
          closeLineIdx = k;
          break;
        }
      }

      if (closeLineIdx !== -1) {
        const mathLines: string[] = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) mathLines.push(firstRest);
        for (let k = i + 1; k < closeLineIdx; k++) {
          mathLines.push(lines[k]);
        }
        const closeLine = lines[closeLineIdx].trim();
        const closePos = closeLine.indexOf('\\]');
        const beforeClose = closeLine.slice(0, closePos).trim();
        const trailingRaw = closeLine.slice(closePos + 2).trim();
        if (beforeClose) mathLines.push(beforeClose);

        const expr = mathLines.join('\n').trim();
        const isOnlyCites =
          Boolean(trailingRaw) &&
          /^(?:\[C\d+(?:\s*[,，、]\s*C?\d+)*\]\s*[。.;；]?)+$/i.test(trailingRaw);
        if (expr) {
          const curIdx = bIdx++;
          blocks.push(
            <MathDisplay
              key={`b-${curIdx}`}
              expr={expr}
              trailing={
                isOnlyCites
                  ? renderInline(trailingRaw, `mt-${curIdx}`, noGlossaryCtx)
                  : undefined
              }
            />,
          );
          if (trailingRaw && !isOnlyCites) {
            const pIdx = bIdx++;
            blocks.push(
              <p key={`b-${pIdx}`} className="md-p">
                {renderInline(trailingRaw, `mp-${pIdx}`, baseCtx)}
              </p>,
            );
          }
        }
        i = closeLineIdx + 1;
        continue;
      }
    }

    // 3. Active-Recall Fold Block: :::think <prompt> ... ::: (or :::recall)
    const thinkMatch = trimmed.match(/^:::\s*(?:think|recall)(?:\s+(.*))?$/i);
    if (thinkMatch) {
      const promptText = (thinkMatch[1] ?? '').replace(/^先想\s*3\s*秒[:：]?\s*/, '').trim();
      const bodyLines: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== ':::') {
        bodyLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim() === ':::') i++;
      blocks.push(
        <ThinkRecallBlock
          key={`b-${bIdx++}`}
          prompt={promptText}
          body={bodyLines.join('\n').trim()}
          onCiteChunk={onCiteChunk}
          glossary={glossary}
          enableGlossary={enableGlossary}
          onAskTerm={onAskTerm}
        />,
      );
      continue;
    }

    // 4. Empty line
    if (!trimmed) {
      i++;
      continue;
    }

    // 5. Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`b-${bIdx++}`} className="md-hr" />);
      i++;
      continue;
    }

    // 6. Heading (never highlight glossary inside headings)
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], `h-${bIdx}`, noGlossaryCtx);
      if (level <= 2) blocks.push(<h4 key={`b-${bIdx++}`} className="md-h2">{content}</h4>);
      else blocks.push(<h5 key={`b-${bIdx++}`} className="md-h3">{content}</h5>);
      i++;
      continue;
    }

    // 7. Blockquote (also supports > [!THINK] / > [!RECALL] callout syntax!)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const calloutMatch = quoteLines[0]?.match(/^\[!(?:THINK|RECALL)\]\s*(.*)$/i);
      if (calloutMatch) {
        const promptText = calloutMatch[1].replace(/^先想\s*3\s*秒[:：]?\s*/, '').trim();
        const bodyText = quoteLines.slice(1).join('\n').trim();
        blocks.push(
          <ThinkRecallBlock
            key={`b-${bIdx++}`}
            prompt={promptText}
            body={bodyText}
            onCiteChunk={onCiteChunk}
            glossary={glossary}
            enableGlossary={enableGlossary}
            onAskTerm={onAskTerm}
          />,
        );
      } else {
        blocks.push(
          <blockquote key={`b-${bIdx++}`} className="md-quote">
            {quoteLines.map((ql, qi) => (
              <p key={qi}>{renderInline(ql, `q-${bIdx}-${qi}`, baseCtx)}</p>
            ))}
          </blockquote>,
        );
      }
      continue;
    }

    // 8. Unordered list (supports GFM task list items `- [ ] ` and `- [x] `)
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`b-${bIdx++}`} className="md-list">
          {items.map((it, ii) => {
            const taskMatch = it.match(/^\[([ xX])\]\s+(.*)$/);
            if (taskMatch) {
              const checked = taskMatch[1].toLowerCase() === 'x';
              return (
                <li key={ii} className={`md-task-item ${checked ? 'checked' : ''}`}>
                  <span className={`md-task-box ${checked ? 'checked' : ''}`} aria-hidden="true">
                    {checked ? '✓' : ''}
                  </span>
                  <span>{renderInline(taskMatch[2], `ul-${bIdx}-${ii}`, baseCtx)}</span>
                </li>
              );
            }
            return <li key={ii}>{renderInline(it, `ul-${bIdx}-${ii}`, baseCtx)}</li>;
          })}
        </ul>,
      );
      continue;
    }

    // 9. Ordered list
    if (/^\s*\d+[.)、]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)、]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)、]\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`b-${bIdx++}`} className="md-list">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it, `ol-${bIdx}-${ii}`, baseCtx)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // 10. Simple Markdown Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`b-${bIdx++}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>{renderInline(h, `th-${bIdx}-${hi}`, noGlossaryCtx)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInline(cell, `td-${bIdx}-${ri}-${ci}`, baseCtx)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 11. Paragraph (coalesce contiguous plain lines)
    const paraLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('$$') &&
      !lines[i].trim().startsWith('\\[') &&
      !lines[i].trim().startsWith(':::') &&
      !lines[i].trim().startsWith('>') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)、]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`b-${bIdx++}`} className="md-p">
        {paraLines.map((pl, pi) => (
          <React.Fragment key={pi}>
            {pi > 0 && <br />}
            {renderInline(pl, `p-${bIdx}-${pi}`, baseCtx)}
          </React.Fragment>
        ))}
      </p>,
    );
  }

  return <div className="md-view">{blocks}</div>;
  },
  (prev, next) =>
    prev.text === next.text &&
    prev.enableGlossary === next.enableGlossary &&
    prev.onCiteChunk === next.onCiteChunk &&
    prev.onAskTerm === next.onAskTerm &&
    ((prev.glossary?.length ?? 0) === 0 && (next.glossary?.length ?? 0) === 0
      ? true
      : prev.glossary === next.glossary),
);
