import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Code2, Copy, Eye, Maximize2, Workflow, X } from 'lucide-react';
import { sanitizeMermaidCode } from '../utils/markdownHelpers';

let mermaidLoader: Promise<typeof import('mermaid').default> | null = null;

export function loadMermaid(): Promise<typeof import('mermaid').default> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        fontFamily: '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif',
        themeVariables: {
          primaryColor: '#EBF4EC',
          primaryTextColor: '#1E3A24',
          primaryBorderColor: '#2E6B3C',
          lineColor: '#4B6B52',
          secondaryColor: '#FBF5E6',
          secondaryBorderColor: '#C59A3D',
          secondaryTextColor: '#5B420F',
          tertiaryColor: '#F6F5EF',
          tertiaryBorderColor: '#D5D2C6',
          background: '#FFFFFF',
          mainBkg: '#EBF4EC',
          nodeBorder: '#2E6B3C',
          clusterBkg: '#F9F8F3',
          clusterBorder: '#C7DEC9',
          titleColor: '#1E3A24',
          edgeLabelBackground: '#FFFFFF',
          fontSize: '13.5px',
        },
        flowchart: {
          curve: 'basis',
          padding: 12,
        },
        sequence: {
          useMaxWidth: true,
          mirrorActors: false,
        },
      });
      return mermaid;
    });
  }
  return mermaidLoader;
}

/**
 * Renders a Mermaid diagram string to clean standalone SVG markup (used for offline HTML course exports).
 */
export async function renderMermaidToSvg(code: string, renderId: string): Promise<string | null> {
  const sanitized = sanitizeMermaidCode(code);
  if (!sanitized) return null;
  try {
    const mermaid = await loadMermaid();
    const result = await mermaid.render(renderId, sanitized);
    return result.svg || null;
  } catch {
    document.getElementById(`d${renderId}`)?.remove();
    document.getElementById(renderId)?.remove();
    return null;
  }
}

interface MermaidBlockProps {
  code: string;
}

export const MermaidBlock: React.FC<MermaidBlockProps> = ({ code }) => {
  const reactId = useId();
  const safeUid = useMemo(() => reactId.replace(/[^a-zA-Z0-9]/g, ''), [reactId]);
  const renderCountRef = useRef(0);

  const [svgHtml, setSvgHtml] = useState<string>('');
  const [renderFailed, setRenderFailed] = useState(false);
  const [rendering, setRendering] = useState(true);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const sanitized = useMemo(() => sanitizeMermaidCode(code), [code]);

  useEffect(() => {
    if (!sanitized) {
      setSvgHtml('');
      setRenderFailed(true);
      setRendering(false);
      return;
    }

    let cancelled = false;
    setRendering(true);

    // Debounce slightly so live streaming tokens in CoachPanel do not thrash Mermaid
    const timer = window.setTimeout(async () => {
      const renderId = `ktmmd_${safeUid}_${++renderCountRef.current}`;
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        const result = await mermaid.render(renderId, sanitized);
        if (cancelled) return;
        setSvgHtml(result.svg);
        setRenderFailed(false);
      } catch {
        // Clean up any temporary error SVG Mermaid may attach to document.body
        document.getElementById(`d${renderId}`)?.remove();
        document.getElementById(renderId)?.remove();
        if (!cancelled) {
          setRenderFailed(true);
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    }, 110);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sanitized, safeUid]);

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomed(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomed]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="md-mermaid-card">
      <div className="md-mermaid-head">
        <span className="md-mermaid-label">
          <Workflow size={13} color="var(--green)" />
          <span>{renderFailed ? '结构图源码' : '逻辑图解'}</span>
        </span>
        <div className="md-mermaid-actions">
          {!renderFailed && svgHtml && (
            <>
              <button
                type="button"
                className="md-mini-btn"
                title={showSource ? '切换回图形视图' : '查看 Mermaid 源码'}
                onClick={() => setShowSource((v) => !v)}
              >
                {showSource ? <Eye size={12} /> : <Code2 size={12} />}
                <span>{showSource ? '图解' : '源码'}</span>
              </button>
              <button
                type="button"
                className="md-mini-btn"
                title="放大全屏查看"
                onClick={() => setZoomed(true)}
              >
                <Maximize2 size={12} />
                <span>放大</span>
              </button>
            </>
          )}
          <button type="button" className="md-mini-btn" onClick={handleCopy}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {showSource || renderFailed ? (
        <pre className="md-mermaid-source">
          <code>{code}</code>
        </pre>
      ) : rendering && !svgHtml ? (
        <div className="md-mermaid-loading">正在绘制结构图解…</div>
      ) : (
        <div
          className="md-mermaid-canvas"
          // Security: mermaid initialized with securityLevel: 'strict'
          dangerouslySetInnerHTML={{ __html: svgHtml }}
        />
      )}

      {zoomed &&
        svgHtml &&
        createPortal(
          <div className="modal-backdrop" onClick={() => setZoomed(false)}>
            <div
              className="md-mermaid-lightbox"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="md-mermaid-head">
                <span className="md-mermaid-label">
                  <Workflow size={14} color="var(--green)" />
                  <span>逻辑图解 · 放大视图</span>
                </span>
                <button
                  type="button"
                  className="btn ghost icon-only"
                  title="关闭放大视图 (Esc)"
                  onClick={() => setZoomed(false)}
                >
                  <X size={17} />
                </button>
              </div>
              <div
                className="md-mermaid-lightbox-body"
                dangerouslySetInnerHTML={{ __html: svgHtml }}
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
