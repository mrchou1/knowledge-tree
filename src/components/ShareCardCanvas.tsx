import React, { useMemo, useState } from 'react';
import { Download, Image as ImageIcon } from 'lucide-react';
import type { TreeDetail } from '../../shared/types';
import { useToast } from './Toast';

interface ShareCardCanvasProps {
  detail: TreeDetail;
}

type CardTemplate = 'overview' | 'pruning_diff' | 'critique_ask' | 'sun_brief';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  let cur = '';
  let units = 0;
  for (const ch of clean) {
    const w = /[\x00-\x7f]/.test(ch) ? 0.56 : 1;
    if (units + w > maxChars) {
      lines.push(cur);
      if (lines.length >= maxLines) {
        lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + '…';
        return lines;
      }
      cur = ch;
      units = w;
    } else {
      cur += ch;
      units += w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function renderLines(
  lines: string[],
  x: number,
  startY: number,
  lineHeight: number,
  fill: string,
  fontSize: number,
  fontWeight = '400',
): string {
  return lines
    .map(
      (ln, idx) =>
        `<text x="${x}" y="${startY + idx * lineHeight}" fill="${fill}" font-size="${fontSize}" font-weight="${fontWeight}" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">${esc(ln)}</text>`,
    )
    .join('');
}

function buildMiniTreeGraphic(x: number, y: number, leafCount: number): string {
  const n = Math.min(28, Math.max(8, leafCount * 4));
  let leaves = '';
  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 2;
    const r = 18 + (i % 3) * 11;
    const lx = x + Math.cos(angle) * r * 1.15;
    const ly = y - 48 + Math.sin(angle) * r * 0.78;
    const fills = ['#3F8C4E', '#5CA867', '#7DBB86', '#2E6B3C'];
    leaves += `<ellipse cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" rx="7" ry="3.2" fill="${fills[i % 4]}" transform="rotate(${(i * 37) % 180} ${lx.toFixed(1)} ${ly.toFixed(1)})"/>`;
  }
  return `<g>
    <rect x="${x - 58}" y="${y}" width="116" height="22" rx="6" fill="#E9E1D0"/>
    <line x1="${x - 54}" y1="${y}" x2="${x + 54}" y2="${y}" stroke="#2A332E" stroke-width="1.6"/>
    <path d="M${x - 7} ${y} L${x - 3.5} ${y - 34} L${x + 3.5} ${y - 34} L${x + 7} ${y} Z" fill="#2E6B3C"/>
    <line x1="${x}" y1="${y - 26}" x2="${x - 24}" y2="${y - 46}" stroke="#2A332E" stroke-width="3.5" stroke-linecap="round"/>
    <line x1="${x}" y1="${y - 26}" x2="${x + 24}" y2="${y - 46}" stroke="#2A332E" stroke-width="3.5" stroke-linecap="round"/>
    <line x1="${x}" y1="${y - 30}" x2="${x}" y2="${y - 54}" stroke="#2A332E" stroke-width="3" stroke-linecap="round"/>
    <line x1="${x}" y1="${y}" x2="${x - 18}" y2="${y + 15}" stroke="#5F6D63" stroke-width="2" stroke-linecap="round"/>
    <line x1="${x}" y1="${y}" x2="${x + 18}" y2="${y + 15}" stroke="#5F6D63" stroke-width="2" stroke-linecap="round"/>
    <circle cx="${x - 42}" cy="${y - 74}" r="9" fill="#D9A441"/>
    ${leaves}
  </g>`;
}

function buildShareSvg(detail: TreeDetail, tpl: CardTemplate): { svg: string; width: number; height: number } {
  const { tree, nodes, pruningRecords } = detail;
  const trunks = nodes.filter((n) => n.nodeType === 'trunk');
  const branches = nodes.filter((n) => n.nodeType === 'branch');
  const leaves = nodes.filter((n) => n.nodeType === 'leaf');
  const books = nodes.filter((n) => n.nodeType === 'sun_book');
  const W = 720;

  let body = '';
  let H = 860;

  if (tpl === 'overview') {
    const goalLines = wrapText(tree.rootGoal || `持续用七步法构建「${tree.topic}」知识树`, 24, 3);
    let y = 268;
    const trunkBlocks = trunks.slice(0, 5).map((t, i) => {
      const sumLines = wrapText(t.summary || '核心底层原理', 33, 2);
      const bh = 44 + sumLines.length * 22;
      const card = `<g>
        <rect x="44" y="${y}" width="632" height="${bh}" rx="12" fill="#FFFFFF" stroke="#DCD9CB" stroke-width="1.2"/>
        <circle cx="68" cy="${y + 24}" r="7" fill="${t.feynmanPassed ? '#2E6B3C' : '#D9A441'}"/>
        <text x="86" y="${y + 29}" fill="#1E2621" font-size="17" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">${i + 1}. ${esc(t.title.slice(0, 26))}</text>
        <text x="656" y="${y + 28}" text-anchor="end" fill="${t.feynmanPassed ? '#2E6B3C' : '#8A6417'}" font-size="12" font-weight="600" font-family="-apple-system,'PingFang SC',sans-serif">${t.feynmanPassed ? '✓ 闭卷过关' : '生长中'}</text>
        ${renderLines(sumLines, 86, y + 52, 22, '#5F6D63', 14)}
      </g>`;
      y += bh + 12;
      return card;
    });
    H = Math.max(760, y + 120);
    body = `
      <text x="44" y="64" fill="#2E6B3C" font-size="13" font-weight="700" letter-spacing="3" font-family="-apple-system,'PingFang SC',sans-serif">知树 · 知识树成长全景卡（第 ${tree.cycleCount} 轮）</text>
      <text x="44" y="114" fill="#1E2621" font-size="34" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">${esc(tree.title.slice(0, 16))}</text>
      ${renderLines(goalLines, 44, 150, 25, '#5F6D63', 15)}
      ${buildMiniTreeGraphic(596, 178, leaves.length)}
      <line x1="44" y1="226" x2="676" y2="226" stroke="#DCD9CB" stroke-width="1.2"/>
      <text x="44" y="252" fill="#1F4A2A" font-size="15" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">撑起一切的核心树干（${trunks.length}）</text>
      ${trunkBlocks.join('') || '<text x="44" y="294" fill="#5F6D63" font-size="15">尚未立起树干核心概念</text>'}
      <rect x="44" y="${H - 96}" width="632" height="48" rx="10" fill="#E4EEE5"/>
      <text x="64" y="${H - 66}" fill="#1F4A2A" font-size="14" font-weight="700" font-family="-apple-system,'PingFang SC',sans-serif">树干 ${trunks.length} · 分枝 ${branches.length} · 挂载叶子 ${leaves.length} · 已修剪 ${pruningRecords.filter((p) => p.resolved).length} 处</text>
    `;
  } else if (tpl === 'pruning_diff') {
    const items = pruningRecords.slice(0, 3);
    let y = 166;
    const blocks = items.map((p) => {
      const beforeLines = wrapText(p.beforeText || p.weaknessSummary, 33, 2);
      const afterLines = wrapText(
        p.afterText || `验证动作：${p.verifyMethod || '正在验证修正中'}`,
        33,
        3,
      );
      const bh = 74 + beforeLines.length * 22 + afterLines.length * 22;
      const card = `<g>
        <rect x="44" y="${y}" width="632" height="${bh}" rx="14" fill="#FFFFFF" stroke="#DCD9CB" stroke-width="1.2"/>
        <text x="64" y="${y + 30}" fill="#B5483A" font-size="13" font-weight="700" font-family="-apple-system,'PingFang SC',sans-serif">✕ 曾经以为（修剪前）</text>
        ${renderLines(beforeLines, 64, y + 54, 22, '#7E5A55', 14)}
        <rect x="60" y="${y + 48 + beforeLines.length * 22}" width="600" height="${20 + afterLines.length * 22}" rx="9" fill="#F0F5EF"/>
        <text x="74" y="${y + 68 + beforeLines.length * 22}" fill="#1F4A2A" font-size="13" font-weight="700" font-family="-apple-system,'PingFang SC',sans-serif">✓ 剪掉错误后的新认知</text>
        ${renderLines(afterLines, 74, y + 90 + beforeLines.length * 22, 22, '#1E2621', 14, '600')}
      </g>`;
      y += bh + 16;
      return card;
    });
    H = Math.max(660, y + 84);
    body = `
      <text x="44" y="64" fill="#B5483A" font-size="13" font-weight="700" letter-spacing="3" font-family="-apple-system,'PingFang SC',sans-serif">✂ 认知修剪进化对比卡 · 每次试着少错一点</text>
      <text x="44" y="114" fill="#1E2621" font-size="32" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">${esc(tree.title.slice(0, 18))}</text>
      <line x1="44" y1="138" x2="676" y2="138" stroke="#DCD9CB" stroke-width="1.2"/>
      ${blocks.join('') || '<text x="44" y="210" fill="#5F6D63" font-size="16">去「07 修剪」完成第一条认知纠偏后，即可生成前后对比卡。</text>'}
    `;
  } else if (tpl === 'critique_ask') {
    let y = 210;
    const summaryRows = trunks.slice(0, 5).map((t, i) => {
      const lns = wrapText(`${i + 1}. ${t.title}：${t.summary}`, 34, 2);
      const out = renderLines(lns, 64, y, 24, '#1E2621', 15);
      y += lns.length * 24 + 10;
      return out;
    });
    const askY = Math.max(430, y + 20);
    H = askY + 250;
    body = `
      <text x="44" y="64" fill="#B5483A" font-size="13" font-weight="700" letter-spacing="3" font-family="-apple-system,'PingFang SC',sans-serif">🙏 求修剪评审卡 · 真诚批评价值千金</text>
      <text x="44" y="112" fill="#1E2621" font-size="30" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">请帮我挑刺：《${esc(tree.title.slice(0, 14))}》</text>
      ${renderLines(wrapText(`项目目标：${tree.rootProject || tree.rootGoal || tree.topic}`, 36, 2), 44, 148, 22, '#5F6D63', 14)}
      <rect x="44" y="182" width="632" height="${Math.max(180, y - 165)}" rx="14" fill="#FFFFFF" stroke="#DCD9CB" stroke-width="1.2"/>
      ${summaryRows.join('') || '<text x="64" y="220" fill="#5F6D63" font-size="15">（当前正在梳理核心理解，欢迎直接给出你对该主题最关键的提醒）</text>'}
      <rect x="44" y="${askY}" width="632" height="184" rx="14" fill="#F8E8E4" stroke="#B5483A" stroke-width="1.6" stroke-dasharray="7 5"/>
      <text x="64" y="${askY + 34}" fill="#B5483A" font-size="16" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">请直接回复我这 4 个问题（千万别客气！）：</text>
      <text x="64" y="${askY + 68}" fill="#1E2621" font-size="14.5" font-family="-apple-system,'PingFang SC',sans-serif">1. 你觉得里面「最弱或有误」的部分是哪一处？</text>
      <text x="64" y="${askY + 98}" fill="#1E2621" font-size="14.5" font-family="-apple-system,'PingFang SC',sans-serif">2. 如果是你来写/来做，你会「直接删掉」哪部分？</text>
      <text x="64" y="${askY + 128}" fill="#1E2621" font-size="14.5" font-family="-apple-system,'PingFang SC',sans-serif">3. 有没有哪一点是我说得过于自信、实战里其实行不通的？</text>
      <text x="64" y="${askY + 158}" fill="#1E2621" font-size="14.5" font-family="-apple-system,'PingFang SC',sans-serif">4. 看完上面，你实际理解到的意思是什么？</text>
    `;
  } else {
    // sun_brief
    const stuck =
      tree.rootStuckPoints.length > 0
        ? tree.rootStuckPoints.slice(0, 3)
        : [
            '初学者在这个领域最常踩、但书里很少提的坑是什么？',
            '如果你今天为了实现我这个项目重新开始，最先会攻克哪一环？',
            '我已掌握的核心理解里，有没有哪句在真实实战里其实是错的？',
          ];
    let y = 320;
    const qBlocks = stuck.map((q, i) => {
      const lns = wrapText(`${i + 1}. ${q}`, 34, 2);
      const out = renderLines(lns, 64, y, 24, '#1E2621', 15, '600');
      y += lns.length * 24 + 14;
      return out;
    });
    H = Math.max(680, y + 110);
    body = `
      <text x="44" y="64" fill="#8A6417" font-size="13" font-weight="700" letter-spacing="3" font-family="-apple-system,'PingFang SC',sans-serif">☀ 行家请教一页简报 · 已先做功课，不浪费您的时间</text>
      <text x="44" y="112" fill="#1E2621" font-size="30" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">关于「${esc(tree.topic.slice(0, 16))}」的 3 个请教</text>
      <rect x="44" y="138" width="632" height="122" rx="14" fill="#FBF3DF" stroke="#EBD6A8" stroke-width="1.2"/>
      <text x="64" y="168" fill="#7A5A16" font-size="14" font-weight="700" font-family="-apple-system,'PingFang SC',sans-serif">我已做完的基础功课</text>
      ${renderLines(wrapText(`目标：${tree.rootGoal || tree.rootProject || tree.topic}`, 35, 1), 64, 196, 22, '#1E2621', 14)}
      ${renderLines(wrapText(`已读参考：${books.map((b) => b.title).join('、') || '已梳理基础核心原理框架'}`, 35, 1), 64, 222, 22, '#5F6D63', 13.5)}
      ${renderLines(wrapText(`已掌握树干：${trunks.map((t) => t.title).join(' / ') || '构建中'}`, 35, 1), 64, 246, 22, '#2E6B3C', 13.5)}
      <text x="44" y="294" fill="#1F4A2A" font-size="15.5" font-weight="700" font-family="Georgia,'Noto Serif SC',serif">书里没讲透、最想听您指点的具体卡点：</text>
      ${qBlocks.join('')}
    `;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="#F6F5EF"/>
    <rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="18" fill="#FAF9F3" stroke="#DCD9CB" stroke-width="1.5"/>
    ${body}
    <text x="44" y="${H - 28}" fill="#7C897F" font-size="12" font-family="-apple-system,'PingFang SC',sans-serif">知树 · Knowledge Tree · 马斯克知识树七步法本地学习系统</text>
    <text x="${W - 44}" y="${H - 28}" text-anchor="end" fill="#7C897F" font-size="12" font-family="-apple-system,'PingFang SC',sans-serif">${new Date().toISOString().slice(0, 10)}</text>
  </svg>`;

  return { svg, width: W, height: H };
}

export const ShareCardCanvas: React.FC<ShareCardCanvasProps> = ({ detail }) => {
  const [tpl, setTpl] = useState<CardTemplate>('overview');
  const [exporting, setExporting] = useState(false);
  const { notify } = useToast();

  const { svg, width, height } = useMemo(() => buildShareSvg(detail, tpl), [detail, tpl]);

  const downloadSvg = () => {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.tree.title}-${tpl}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    notify('✓ 已下载矢量 SVG 卡片');
  };

  const downloadPng = async () => {
    setExporting(true);
    try {
      const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('渲染图片失败'));
        img.src = url;
      });
      const scale = 2; // Retina 2x sharp PNG
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 不可用');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);

      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = `${detail.tree.title}-${tpl}.png`;
      a.click();
      notify('🖼 已导出 2x 高清 PNG 长图，可直接发微信或小红书');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出 PNG 失败', 'brick');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {(
          [
            ['overview', '成长全景树卡'],
            ['pruning_diff', '认知修剪对比卡'],
            ['critique_ask', '求修剪评审图'],
            ['sun_brief', '行家请教简报图'],
          ] as Array<[CardTemplate, string]>
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`btn sm ${tpl === k ? 'primary' : ''}`}
            onClick={() => setTpl(k)}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        style={{
          border: '1px solid var(--line)',
          borderRadius: 12,
          overflow: 'hidden',
          background: '#F6F5EF',
          maxHeight: 370,
          overflowY: 'auto',
        }}
        dangerouslySetInnerHTML={{ __html: svg.replace('<svg ', '<svg style="width:100%;height:auto;display:block" ') }}
      />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn primary sm" disabled={exporting} onClick={downloadPng}>
          <ImageIcon size={14} /> {exporting ? '生成高清图中...' : '下载 2x 高清 PNG'}
        </button>
        <button type="button" className="btn sm" onClick={downloadSvg}>
          <Download size={14} /> 下载矢量 SVG
        </button>
      </div>
    </div>
  );
};
