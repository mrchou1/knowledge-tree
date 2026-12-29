import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { sanitizeLatexExpr } from '../utils/markdownHelpers';

type KatexModule = typeof import('katex').default;

let cachedKatex: KatexModule | null = null;
let katexLoader: Promise<KatexModule> | null = null;

function loadKatex(): Promise<KatexModule> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  if (!katexLoader) {
    katexLoader = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      cachedKatex = mod.default;
      return cachedKatex;
    });
  }
  return katexLoader;
}

function useKatexModule(): KatexModule | null {
  const [mod, setMod] = useState<KatexModule | null>(() => cachedKatex);
  useEffect(() => {
    if (mod) return;
    let cancelled = false;
    loadKatex()
      .then((k) => {
        if (!cancelled) setMod(k);
      })
      .catch(() => {
        // graceful plain fallback
      });
    return () => {
      cancelled = true;
    };
  }, [mod]);
  return mod;
}

export const MathInline: React.FC<{ expr: string }> = ({ expr }) => {
  const katex = useKatexModule();
  const cleanExpr = sanitizeLatexExpr(expr);
  if (!katex) {
    return <code className="md-math-fallback">{cleanExpr}</code>;
  }
  const html = katex.renderToString(cleanExpr, {
    displayMode: false,
    throwOnError: false,
    strict: false,
    trust: false,
  });
  return (
    <span
      className="md-math-inline"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

export const MathDisplay: React.FC<{ expr: string; trailing?: React.ReactNode }> = ({
  expr,
  trailing,
}) => {
  const katex = useKatexModule();
  const [copied, setCopied] = useState(false);
  const cleanExpr = sanitizeLatexExpr(expr);

  const html = katex
    ? katex.renderToString(cleanExpr, {
        displayMode: true,
        throwOnError: false,
        strict: false,
        trust: false,
      })
    : '';

  return (
    <div className="md-math-block">
      <button
        type="button"
        className="md-math-copy"
        title="复制 LaTeX 公式源码"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(cleanExpr);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          } catch {
            // ignore
          }
        }}
      >
        {copied ? <Check size={11} /> : <Copy size={11} />}
        <span>{copied ? '已复制' : 'LaTeX'}</span>
      </button>
      {html ? (
        <div
          className="md-math-block-inner"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="md-math-fallback-block">
          <code>{cleanExpr}</code>
        </pre>
      )}
      {trailing && <div className="md-math-trailing">{trailing}</div>}
    </div>
  );
};
