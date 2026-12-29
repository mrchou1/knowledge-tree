import { Hono } from 'hono';
import { getDb, nowIso } from '../db/client.js';
import { loadTreeDetail } from './trees.js';
import { buildCourseBookHtmlExport, buildCourseExportMeta } from '../export/courseHtml.js';
import type { SeedTemplateFile, TreeDetail, TreeNode } from '../../shared/types.js';

export const exportRoutes = new Hono();

function escHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeFilename(name: string, ext: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'knowledge-tree';
  return `${cleaned}.${ext}`;
}

export function buildMarkdownExport(detail: TreeDetail): string {
  const { tree, nodes, pruningRecords, soilSparks } = detail;
  const trunks = nodes.filter((n) => n.nodeType === 'trunk');
  const branches = nodes.filter((n) => n.nodeType === 'branch');
  const leaves = nodes.filter((n) => n.nodeType === 'leaf');
  const sunBooks = nodes.filter((n) => n.nodeType === 'sun_book');
  const sunExperts = nodes.filter((n) => n.nodeType === 'sun_expert');
  const nodeMap = new Map<string, TreeNode>(nodes.map((n) => [n.id, n]));

  const lines: string[] = [
    '---',
    `title: "${tree.title.replace(/"/g, '\\"')}"`,
    `topic: "${tree.topic.replace(/"/g, '\\"')}"`,
    `deadline: "${tree.rootDeadline}"`,
    `cycle: ${tree.cycleCount}`,
    `exported_at: "${new Date().toISOString()}"`,
    'generator: "知树 · Knowledge Tree"',
    '---',
    '',
    `# ${tree.title}`,
    '',
    '## 01 根 · The Roots（动机与项目锚定）',
    '',
    `- **学习目标**：${tree.rootGoal || '尚未填写'}`,
    `- **截止日期**：${tree.rootDeadline || '未设定'}`,
    `- **绑定实战项目**：${tree.rootProject || '尚未填写'}`,
  ];

  if (tree.rootStuckPoints.length > 0) {
    lines.push('- **预计卡点路线**：');
    tree.rootStuckPoints.forEach((pt, i) => lines.push(`  ${i + 1}. ${pt}`));
  }

  lines.push('', '## 02 土壤 · The Soil（跨界探索与惊讶发现）', '');
  const savedSoil = soilSparks.filter((s) => s.status !== 'skipped');
  if (savedSoil.length === 0) {
    lines.push('_暂未记录土壤发现。_');
  } else {
    for (const s of savedSoil) {
      lines.push(`### ${s.topic}`);
      if (s.summary) lines.push(s.summary);
      if (s.surprisingFact) lines.push(`- **惊讶事实**：${s.surprisingFact}`);
      if (s.connectionNote) lines.push(`- **跨界联想**：${s.connectionNote}`);
      lines.push('');
    }
  }

  lines.push('## 03 树干 · The Trunk（撑起一切的核心概念）', '');
  if (trunks.length === 0) {
    lines.push('_暂未提炼树干概念。_');
  } else {
    trunks.forEach((t, i) => {
      const badge = t.feynmanPassed ? '✅ 已闭卷通过' : '⏳ 待闭卷口述';
      lines.push(`### ${i + 1}. ${t.title}（${badge}）`);
      if (t.summary) lines.push(t.summary);
      if (t.example) lines.push(`- **生活例子**：${t.example}`);
      if (t.feynmanTranscript) lines.push(`- **我的闭卷复述**：${t.feynmanTranscript}`);
      lines.push('');
    });
  }

  lines.push('## 04 枝 · The Branches（模块拆解与学习顺序）', '');
  if (branches.length === 0) {
    lines.push('_暂未拆解分枝。_');
  } else {
    const masteryLabel = { solid: '我会', partial: '会一点', none: '完全不会' };
    branches.forEach((b, i) => {
      lines.push(
        `${i + 1}. **${b.title}** [${masteryLabel[b.mastery]}]${b.thisWeekFocus ? ' ⭐ 本周主攻' : ''}`,
      );
      if (b.summary) lines.push(`   - 作用：${b.summary}`);
      if (b.example) lines.push(`   - 依赖/微任务：${b.example}`);
    });
    lines.push('');
  }

  lines.push('## 05 太阳 · The Sun（经典书单与行家请教）', '');
  if (sunBooks.length === 0 && sunExperts.length === 0) {
    lines.push('_暂未添加书单或行家计划。_');
  } else {
    for (const b of sunBooks) {
      lines.push(`- **经典书**《${b.title}》：${b.summary}`);
      if (b.example) lines.push(`  - 未解卡点：${b.example}`);
    }
    for (const e of sunExperts) {
      lines.push(`- **行家请教**【${e.title}】：${e.summary}`);
      if (e.example) lines.push(`  - 关键问题：${e.example}`);
    }
  }

  lines.push('', '## 06 叶 · The Leaves（挂载在枝上的项目细节）', '');
  if (leaves.length === 0) {
    lines.push('_暂未挂载细节叶子。_');
  } else {
    for (const leaf of leaves) {
      const parent = leaf.parentId ? nodeMap.get(leaf.parentId) : null;
      const mountTag = parent ? `挂在「${parent.title}」` : '待挂载浮叶';
      lines.push(`- **${leaf.title}** _(${mountTag})_`);
      if (leaf.summary) lines.push(`  - ${leaf.summary}`);
      if (leaf.example) lines.push(`  - 实操：${leaf.example}`);
    }
  }

  lines.push('', '## 07 修剪 · The Pruning（错误暴露与认知进化史）', '');
  if (pruningRecords.length === 0) {
    lines.push('_暂未记录修剪日志。_');
  } else {
    pruningRecords.forEach((p, i) => {
      const tag = p.resolved ? '✂️ 已修剪' : '🔴 待修剪';
      const src = p.source === 'human_feedback' ? '外部批评' : 'AI红队';
      lines.push(`### ${i + 1}. ${p.weaknessSummary}（${tag} · ${src}）`);
      if (p.beforeText) lines.push(`- **修剪前以为**：${p.beforeText}`);
      if (p.verifyMethod) lines.push(`- **自证方法**：${p.verifyMethod}`);
      if (p.afterText) lines.push(`- **修剪后新理解**：${p.afterText}`);
      lines.push('');
    });
  }

  return lines.join('\n').trim() + '\n';
}

export function buildReviewCardMarkdown(detail: TreeDetail, type: 'pruning' | 'sun'): string {
  const { tree, nodes } = detail;
  const trunks = nodes.filter((n) => n.nodeType === 'trunk');
  const branches = nodes.filter((n) => n.nodeType === 'branch');
  const books = nodes.filter((n) => n.nodeType === 'sun_book');

  if (type === 'sun') {
    return [
      `# 请教简报：关于「${tree.topic}」的几个具体问题`,
      '',
      `你好！我最近在系统学习 **${tree.topic}**，目标是在 **${tree.rootDeadline || '近期'}** 前完成：${tree.rootProject || tree.rootGoal || '一个真实小项目'}。`,
      '',
      '为了不浪费你的时间，我已经先完成了基础功课：',
      books.length > 0
        ? `- **已读/在读入门资料**：${books.map((b) => b.title).join('、')}`
        : '- **已梳理核心原理框架**：',
      ...trunks.map((t) => `  - ${t.title}：${t.summary.slice(0, 80)}`),
      '',
      '目前实战中真正卡住、书里没讲透的 3 个具体问题，方便的话非常希望能听听你的指点：',
      ...(tree.rootStuckPoints.length > 0
        ? tree.rootStuckPoints.slice(0, 3).map((q, i) => `${i + 1}. ${q}`)
        : [
            '1. 初学者在这个领域最常踩、但书里很少提的坑是什么？',
            '2. 如果你今天为了实现我这个小项目重新开始，最先会攻克哪一环？',
            '3. 我上面对核心概念的理解里，有没有哪句在真实实战里其实是不对的？',
          ]),
      '',
      '非常感谢你的时间，哪怕只回复一句最关键的提醒也对我帮助巨大！',
    ].join('\n');
  }

  return [
    `# 求修剪评审单：${tree.title}`,
    '',
    `我正在用“知识树七步法”学习 **${tree.topic}**，项目目标：${tree.rootProject || tree.rootGoal || '持续打磨理解'}。`,
    '',
    '## 我目前总结的核心理解（树干）',
    ...(trunks.length > 0
      ? trunks.map((t, i) => `${i + 1}. **${t.title}**：${t.summary}`)
      : ['（请在此贴入你的一页纸理解或项目成果）']),
    '',
    ...(branches.length > 0
      ? ['## 我的模块拆解', ...branches.map((b, i) => `${i + 1}. ${b.title} — ${b.summary}`), '']
      : []),
    '---',
    '🙏 **请帮我狠狠“修剪”一下（千万别客气，真诚批评价值千金）**：',
    '1. 你觉得里面**最弱或最有问题**的部分是哪一处？',
    '2. 如果你是作者，你会**直接删掉或重写**哪一段？',
    '3. 看完上面这些话，**你实际理解到的意思**是什么（帮我验证我有没有讲清楚）？',
  ].join('\n');
}

export function buildStandaloneHtmlExport(detail: TreeDetail): string {
  const { tree, nodes, pruningRecords, soilSparks } = detail;
  const trunks = nodes.filter((n) => n.nodeType === 'trunk');
  const branches = nodes.filter((n) => n.nodeType === 'branch');
  const leaves = nodes.filter((n) => n.nodeType === 'leaf');
  const sunItems = nodes.filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert');
  const openPrunings = pruningRecords.filter((p) => !p.resolved);
  const nodeMap = new Map<string, TreeNode>(nodes.map((n) => [n.id, n]));

  const payloadJson = JSON.stringify({
    title: tree.title,
    topic: tree.topic,
    rootGoal: tree.rootGoal,
    trunks: trunks.length,
    trunksVerified: trunks.filter((t) => t.feynmanPassed).length,
    branches: branches.length,
    leaves: leaves.length,
    sunItems: sunItems.length,
    openPrunings: openPrunings.length,
    soilCount: soilSparks.filter((s) => s.status !== 'skipped').length,
  }).replace(/</g, '\\u003c');

  const trunkCards = trunks
    .map(
      (t) => `<article class="card">
        <div class="card-head"><h3>${escHtml(t.title)}</h3><span class="badge ${t.feynmanPassed ? 'ok' : 'warn'}">${t.feynmanPassed ? '✓ 已闭卷通过' : '待闭卷检验'}</span></div>
        <p>${escHtml(t.summary)}</p>
        ${t.example ? `<p class="muted"><b>生活例子：</b>${escHtml(t.example)}</p>` : ''}
        ${t.feynmanTranscript ? `<details><summary>我的闭卷口述记录</summary><p>${escHtml(t.feynmanTranscript)}</p></details>` : ''}
      </article>`,
    )
    .join('');

  const branchCards = branches
    .map((b, i) => {
      const mLabel = b.mastery === 'solid' ? '我会' : b.mastery === 'partial' ? '会一点' : '完全不会';
      return `<article class="card">
        <div class="card-head"><h3>${i + 1}. ${escHtml(b.title)}</h3><span class="badge ${b.mastery === 'solid' ? 'ok' : ''}">${mLabel}${b.thisWeekFocus ? ' · 本周主攻' : ''}</span></div>
        <p>${escHtml(b.summary)}</p>
        ${b.example ? `<p class="muted">${escHtml(b.example)}</p>` : ''}
      </article>`;
    })
    .join('');

  const leafRows = leaves
    .map((l) => {
      const p = l.parentId ? nodeMap.get(l.parentId) : null;
      return `<tr><td><b>${escHtml(l.title)}</b><div class="muted small">${escHtml(l.summary)}</div></td><td><span class="badge ok">${escHtml(p ? p.title : '待挂载')}</span></td></tr>`;
    })
    .join('');

  const pruneCards = pruningRecords
    .map(
      (p) => `<article class="card ${p.resolved ? 'resolved' : 'open-prune'}">
        <div class="card-head"><h3>${escHtml(p.weaknessSummary)}</h3><span class="badge ${p.resolved ? 'ok' : 'danger'}">${p.resolved ? '✂ 已修剪' : '待修剪'}</span></div>
        ${p.beforeText ? `<p class="muted"><b>修剪前以为：</b>${escHtml(p.beforeText)}</p>` : ''}
        ${p.verifyMethod ? `<p class="muted"><b>自证方法：</b>${escHtml(p.verifyMethod)}</p>` : ''}
        ${p.afterText ? `<p class="after"><b>修剪后新理解：</b>${escHtml(p.afterText)}</p>` : ''}
      </article>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(tree.title)} · 知识树导出页</title>
<style>
:root{--bg:#F6F5EF;--paper:#fff;--ink:#1E2621;--muted:#5F6D63;--line:#DCD9CB;--green:#2E6B3C;--green-d:#1F4A2A;--green-l:#E4EEE5;--gold:#D9A441;--gold-l:#FBF3DF;--brick:#B5483A;--brick-l:#F8E8E4;--serif:"Noto Serif SC","Songti SC","STSong",Georgia,serif;--sans:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--sans);line-height:1.75;font-size:16px}
.wrap{max-width:1000px;margin:0 auto;padding:0 22px}
header.hero{padding:48px 0 36px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#FCFBF7,var(--bg))}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:36px;align-items:center}
.eyebrow{font-size:12px;letter-spacing:.18em;color:var(--green);font-weight:700;margin:0 0 10px}
h1,h2,h3{font-family:var(--serif);margin:0;line-height:1.3}
h1{font-size:clamp(28px,4vw,42px);margin-bottom:16px}
.goal{background:var(--paper);border:1px solid var(--line);border-left:4px solid var(--green);border-radius:10px;padding:16px 20px;margin:16px 0}
.meta{font-size:14px;color:var(--muted);display:flex;gap:16px;flex-wrap:wrap}
.tree-box{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:12px;box-shadow:0 8px 24px rgba(30,38,33,.06)}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.chip{border:1px solid var(--line);background:var(--paper);border-radius:999px;padding:4px 12px;font-size:13px;cursor:pointer;color:var(--muted)}
.chip.on,.chip:hover{background:var(--green);border-color:var(--green);color:#fff}
section{padding:40px 0;border-bottom:1px solid var(--line)}
section h2{font-size:26px;margin-bottom:18px;display:flex;align-items:baseline;gap:10px}
section h2 small{font-size:14px;color:var(--muted);font-family:var(--sans);font-weight:400}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:18px 20px}
.card.open-prune{border-style:dashed;border-color:var(--brick);background:var(--brick-l)}
.card.resolved{border-left:3px solid var(--green)}
.card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px}
.card h3{font-size:18px}
.badge{font-size:12px;padding:2px 9px;border-radius:999px;background:var(--bg);color:var(--muted);border:1px solid var(--line);white-space:nowrap}
.badge.ok{background:var(--green-l);color:var(--green-d);border-color:#BFD8C2}
.badge.warn{background:var(--gold-l);color:#7A5A16;border-color:#EBD6A8}
.badge.danger{background:var(--brick-l);color:var(--brick);border-color:#E4B5AE}
.muted{color:var(--muted)}
.small{font-size:14px}
.after{color:var(--green-d);background:var(--green-l);padding:10px 12px;border-radius:8px;margin-top:10px}
table{width:100%;border-collapse:collapse;background:var(--paper);border:1px solid var(--line);border-radius:12px;overflow:hidden}
th,td{padding:12px 16px;text-align:left;border-top:1px solid var(--line);vertical-align:top}
th{border-top:none;background:#FAF9F3;color:var(--green-d);font-size:14px}
details{margin-top:10px;font-size:14px;color:var(--muted)}
details summary{cursor:pointer;color:var(--green-d);font-weight:600}
footer{padding:28px 0 40px;font-size:13px;color:var(--muted);text-align:center}
.tree-svg .part{transition:opacity .25s}
.tree-svg[data-hl] .part{opacity:.2}
.tree-svg[data-hl="roots"] .p-roots,.tree-svg[data-hl="soil"] .p-soil,.tree-svg[data-hl="trunk"] .p-trunk,.tree-svg[data-hl="branches"] .p-branches,.tree-svg[data-hl="sun"] .p-sun,.tree-svg[data-hl="leaves"] .p-leaves,.tree-svg[data-hl="pruning"] .p-pruning{opacity:1}
@media(max-width:780px){.hero-grid{grid-template-columns:1fr}}
</style>
</head>
<body>
<header class="hero">
  <div class="wrap hero-grid">
    <div>
      <p class="eyebrow">知树 · 知识树七步法个人学习档案（第 ${tree.cycleCount} 轮循环）</p>
      <h1>${escHtml(tree.title)}</h1>
      <div class="goal">
        <b>根 · 我为什么学：</b>${escHtml(tree.rootGoal || '尚未设定明确目标')}
        ${tree.rootProject ? `<div class="muted small" style="margin-top:6px"><b>实战项目：</b>${escHtml(tree.rootProject)}</div>` : ''}
      </div>
      <div class="meta">
        <span>主题：${escHtml(tree.topic)}</span>
        ${tree.rootDeadline ? `<span>截止日：${escHtml(tree.rootDeadline)}</span>` : ''}
        <span>树干 ${trunks.length} · 分枝 ${branches.length} · 叶子 ${leaves.length} · 已修剪 ${pruningRecords.filter((p) => p.resolved).length}</span>
      </div>
    </div>
    <div>
      <div class="tree-box" id="svgHost"></div>
      <div class="chips" id="chips">
        <button class="chip" data-p="roots">根</button>
        <button class="chip" data-p="soil">土壤</button>
        <button class="chip" data-p="trunk">树干 (${trunks.length})</button>
        <button class="chip" data-p="branches">枝 (${branches.length})</button>
        <button class="chip" data-p="sun">太阳 (${sunItems.length})</button>
        <button class="chip" data-p="leaves">叶 (${leaves.length})</button>
        <button class="chip" data-p="pruning">修剪 (${pruningRecords.length})</button>
      </div>
    </div>
  </div>
</header>
<main class="wrap">
  <section id="sec-trunk"><h2>03 树干 <small>撑起一切的核心原理</small></h2><div class="grid">${trunkCards || '<p class="muted">暂无树干概念</p>'}</div></section>
  <section id="sec-branches"><h2>04 枝 <small>可逐个攻克的模块拆解</small></h2><div class="grid">${branchCards || '<p class="muted">暂无分枝模块</p>'}</div></section>
  <section id="sec-leaves"><h2>06 叶 <small>每个细节都明确挂在枝上</small></h2>${leaves.length ? `<table><thead><tr><th>细节与实操</th><th>挂载归属</th></tr></thead><tbody>${leafRows}</tbody></table>` : '<p class="muted">暂无挂载细节</p>'}</section>
  <section id="sec-pruning"><h2>07 修剪 <small>被暴露并修正的认知进化史</small></h2><div class="grid">${pruneCards || '<p class="muted">暂无修剪日志</p>'}</div></section>
</main>
<footer>由 <b>知树 · Knowledge Tree</b> 本地导出 · 单文件无外部依赖，可离线永久保存与分享</footer>
<script>
(function(){
  var data=${payloadJson};
  function rng(a){return function(){var t=a+=0x6D2B79F5;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296;};}
  var r=rng(19),leaves='',leafCount=Math.min(90,Math.max(8,data.leaves*10));
  var centers=[[150,86],[210,74],[260,64],[316,74],[370,88],[260,112]];
  for(var i=0;i<leafCount;i++){var c=centers[i%centers.length],x=c[0]+(r()-0.5)*76,y=c[1]+(r()-0.5)*50,rot=Math.round(r()*180),cls=['#3F8C4E','#5CA867','#7DBB86','#A6CFAA'][i%4];leaves+='<ellipse fill="'+cls+'" cx="'+x.toFixed(1)+'" cy="'+y.toFixed(1)+'" rx="8.5" ry="3.8" transform="rotate('+rot+' '+x.toFixed(1)+' '+y.toFixed(1)+')"/>';}
  var rays='';for(var j=0;j<12;j++){var a=j*Math.PI/6;rays+='<line x1="'+(74+Math.cos(a)*34)+'" y1="'+(62+Math.sin(a)*34)+'" x2="'+(74+Math.cos(a)*46)+'" y2="'+(62+Math.sin(a)*46)+'" stroke="#D9A441" stroke-width="2.2" stroke-linecap="round"/>';}
  var svg='<svg class="tree-svg" viewBox="0 0 520 440" width="100%" xmlns="http://www.w3.org/2000/svg">'
    +'<rect class="part p-soil" x="30" y="290" width="460" height="135" rx="8" fill="#E9E1D0"/>'
    +'<g class="part p-sun" opacity="'+(data.sunItems>0?'1':'0.35')+'"><circle cx="74" cy="62" r="24" fill="#D9A441"/>'+rays+'</g>'
    +'<g class="part p-branches" stroke="#2A332E" stroke-linecap="round"><line x1="260" y1="196" x2="180" y2="128" stroke-width="10"/><line x1="260" y1="196" x2="340" y2="128" stroke-width="10"/><line x1="260" y1="192" x2="260" y2="98" stroke-width="9"/><line x1="180" y1="128" x2="144" y2="86" stroke-width="5"/><line x1="340" y1="128" x2="374" y2="86" stroke-width="5"/></g>'
    +'<g class="part p-trunk"><path d="M228 290 L241 190 L279 190 L292 290 Z" fill="'+(data.trunksVerified>0?'#2E6B3C':'#2A332E')+'"/></g>'
    +'<g class="part p-roots" stroke="#2A332E" stroke-linecap="round"><line x1="260" y1="290" x2="196" y2="352" stroke-width="8"/><line x1="260" y1="290" x2="324" y2="352" stroke-width="8"/><line x1="260" y1="290" x2="260" y2="386" stroke-width="7"/></g>'
    +'<g class="part p-leaves">'+leaves+'</g>'
    +'<line x1="30" y1="290" x2="490" y2="290" stroke="#2A332E" stroke-width="2"/>'
    +'<g class="part p-pruning" opacity="'+(data.openPrunings>0?'1':'0.25')+'"><ellipse cx="360" cy="82" rx="58" ry="42" fill="rgba(181,72,58,.08)" stroke="#B5483A" stroke-width="2" stroke-dasharray="6 4"/><text x="360" y="28" text-anchor="middle" fill="#B5483A" font-size="13" font-weight="600">✂ 修剪区</text></g>'
    +'</svg>';
  document.getElementById('svgHost').innerHTML=svg;
  var el=document.querySelector('.tree-svg');
  document.querySelectorAll('#chips .chip').forEach(function(btn){
    btn.addEventListener('mouseenter',function(){el.dataset.hl=btn.dataset.p;btn.classList.add('on');});
    btn.addEventListener('mouseleave',function(){delete el.dataset.hl;btn.classList.remove('on');});
    btn.addEventListener('click',function(){var target=document.getElementById('sec-'+btn.dataset.p);if(target)target.scrollIntoView({behavior:'smooth'});});
  });
})();
</script>
</body>
</html>`;
}

exportRoutes.get('/trees/:id/export/markdown', (c) => {
  const { db } = getDb();
  const detail = loadTreeDetail(db, c.req.param('id'));
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  const md = buildMarkdownExport(detail);
  const filename = encodeURIComponent(safeFilename(detail.tree.title, 'md'));
  return new Response(md, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    },
  });
});

exportRoutes.get('/trees/:id/export/html', (c) => {
  const { db } = getDb();
  const detail = loadTreeDetail(db, c.req.param('id'));
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  const html = buildStandaloneHtmlExport(detail);
  const filename = encodeURIComponent(safeFilename(detail.tree.title, 'html'));
  const inline = c.req.query('preview') === '1';
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ...(inline ? {} : { 'Content-Disposition': `attachment; filename*=UTF-8''${filename}` }),
    },
  });
});

exportRoutes.get('/trees/:id/export/course-meta', (c) => {
  const { db } = getDb();
  const meta = buildCourseExportMeta(db, c.req.param('id'));
  if (!meta) return c.json({ error: '找不到该知识树' }, 404);
  return c.json(meta);
});

exportRoutes.get('/trees/:id/export/course-html', (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  const html = buildCourseBookHtmlExport(db, treeId);
  if (!html) return c.json({ error: '导出失败' }, 500);
  const filename = encodeURIComponent(safeFilename(`${detail.tree.title}-离线课程书`, 'html'));
  const inline = c.req.query('preview') === '1';
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ...(inline ? {} : { 'Content-Disposition': `attachment; filename*=UTF-8''${filename}` }),
    },
  });
});

exportRoutes.post('/trees/:id/export/course-html', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as {
    mermaidSvgs?: Record<string, string>;
  };
  const mermaidSvgs =
    body && typeof body.mermaidSvgs === 'object' && body.mermaidSvgs !== null
      ? body.mermaidSvgs
      : {};
  const html = buildCourseBookHtmlExport(db, treeId, mermaidSvgs);
  if (!html) return c.json({ error: '导出失败' }, 500);
  const filename = encodeURIComponent(safeFilename(`${detail.tree.title}-离线课程书`, 'html'));
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    },
  });
});

exportRoutes.get('/trees/:id/export/review-card', (c) => {
  const { db } = getDb();
  const detail = loadTreeDetail(db, c.req.param('id'));
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  const type = c.req.query('type') === 'sun' ? 'sun' : 'pruning';
  return c.json({
    type,
    markdown: buildReviewCardMarkdown(detail, type),
  });
});

exportRoutes.get('/trees/:id/export/seed', (c) => {
  const { db } = getDb();
  const detail = loadTreeDetail(db, c.req.param('id'));
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  const nodeMap = new Map(detail.nodes.map((n) => [n.id, n]));
  const seed: SeedTemplateFile = {
    format: 'knowledge-tree-seed-v1',
    exportedAt: nowIso(),
    title: detail.tree.title,
    topic: detail.tree.topic,
    rootGoalHint: detail.tree.rootGoal || `围绕「${detail.tree.topic}」设定一个两周真实小项目`,
    trunks: detail.nodes
      .filter((n) => n.nodeType === 'trunk')
      .map((t) => ({ title: t.title, summary: t.summary, example: t.example })),
    branches: detail.nodes
      .filter((n) => n.nodeType === 'branch')
      .map((b) => ({
        title: b.title,
        summary: b.summary,
        parentTitle: b.parentId ? nodeMap.get(b.parentId)?.title : undefined,
      })),
    books: detail.nodes
      .filter((n) => n.nodeType === 'sun_book')
      .map((bk) => ({ title: bk.title, summary: bk.summary })),
  };

  const filename = encodeURIComponent(safeFilename(`${detail.tree.title}.seed`, 'json'));
  return new Response(JSON.stringify(seed, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    },
  });
});

exportRoutes.get('/backup/export', (c) => {
  const { db } = getDb();
  const payload = {
    format: 'knowledge-tree-backup-v2',
    exportedAt: nowIso(),
    note: '已自动排除 API Key 等敏感配置，可安全备份与迁移',
    tables: {
      trees: db.prepare('SELECT * FROM trees').all(),
      nodes: db.prepare('SELECT * FROM nodes').all(),
      pruning_records: db.prepare('SELECT * FROM pruning_records').all(),
      soil_sparks: db.prepare('SELECT * FROM soil_sparks').all(),
      chat_messages: db.prepare('SELECT * FROM chat_messages').all(),
      leaf_inbox: db.prepare('SELECT * FROM leaf_inbox').all(),
      cross_tree_links: db.prepare('SELECT * FROM cross_tree_links').all(),
      node_lessons: db.prepare('SELECT * FROM node_lessons').all(),
      tree_sources: db.prepare('SELECT * FROM tree_sources').all(),
      source_chunks: db.prepare('SELECT * FROM source_chunks').all(),
      tree_notes: db.prepare('SELECT * FROM tree_notes').all(),
      note_highlights: db.prepare('SELECT * FROM note_highlights').all(),
    },
  };
  const dateTag = new Date().toISOString().slice(0, 10);
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="knowledge-tree-backup-${dateTag}.json"`,
    },
  });
});

exportRoutes.post('/backup/import', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as {
    mode?: 'merge' | 'replace';
    tables?: Record<string, Array<Record<string, unknown>>>;
  };
  if (!body || !body.tables || !Array.isArray(body.tables.trees)) {
    return c.json({ error: '无效的备份文件格式（缺少 tables.trees）' }, 400);
  }

  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const tables = body.tables;
  let importedTrees = 0;
  let importedNodes = 0;

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    if (mode === 'replace') {
      db.exec(`
        DELETE FROM note_highlights;
        DELETE FROM tree_notes;
        DELETE FROM source_chunks;
        DELETE FROM tree_sources;
        DELETE FROM node_lessons;
        DELETE FROM cross_tree_links;
        DELETE FROM leaf_inbox;
        DELETE FROM chat_messages;
        DELETE FROM soil_sparks;
        DELETE FROM pruning_records;
        DELETE FROM nodes;
        DELETE FROM trees;
      `);
    }

    const upsertTree = db.prepare(
      `INSERT OR REPLACE INTO trees (
        id, title, topic, tree_kind, cognitive_level, study_pace, prior_knowledge_note, calibration_json,
        source_digest_json, source_map_cache_json, root_goal, root_deadline, root_project,
        root_stuck_points_json, root_stuck_done_json, artifact_draft,
        current_stage, stage_states_json, cycle_count, created_at, updated_at, last_active_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.trees ?? []) {
      upsertTree.run(
        String(r.id),
        String(r.title ?? '未命名'),
        String(r.topic ?? r.title ?? ''),
        String(r.tree_kind ?? 'topic'),
        String(r.cognitive_level ?? 'novice'),
        String(r.study_pace ?? 'auto'),
        String(r.prior_knowledge_note ?? ''),
        String(r.calibration_json ?? 'null'),
        String(r.source_digest_json ?? 'null'),
        String(r.source_map_cache_json ?? ''),
        String(r.root_goal ?? ''),
        String(r.root_deadline ?? ''),
        String(r.root_project ?? ''),
        String(r.root_stuck_points_json ?? '[]'),
        String(r.root_stuck_done_json ?? '[]'),
        String(r.artifact_draft ?? ''),
        String(r.current_stage ?? 'roots'),
        String(r.stage_states_json ?? '{}'),
        Number(r.cycle_count ?? 1),
        String(r.created_at ?? nowIso()),
        String(r.updated_at ?? nowIso()),
        String(r.last_active_at ?? nowIso()),
      );
      importedTrees++;
    }

    const upsertNode = db.prepare(
      `INSERT OR REPLACE INTO nodes (
        id, tree_id, parent_id, node_type, title, summary, example,
        mastery, cognitive_override, sort_order, this_week_focus, tasks_json, quiz_history_json,
        feynman_transcript, feynman_feedback, feynman_passed, review_count,
        next_review_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.nodes ?? []) {
      upsertNode.run(
        String(r.id),
        String(r.tree_id),
        r.parent_id ? String(r.parent_id) : null,
        String(r.node_type ?? 'leaf'),
        String(r.title ?? ''),
        String(r.summary ?? ''),
        String(r.example ?? ''),
        String(r.mastery ?? 'none'),
        r.cognitive_override ? String(r.cognitive_override) : null,
        Number(r.sort_order ?? 0),
        Number(r.this_week_focus ?? 0),
        String(r.tasks_json ?? '[]'),
        String(r.quiz_history_json ?? '[]'),
        String(r.feynman_transcript ?? ''),
        String(r.feynman_feedback ?? ''),
        Number(r.feynman_passed ?? 0),
        Number(r.review_count ?? 0),
        r.next_review_at ? String(r.next_review_at) : null,
        String(r.created_at ?? nowIso()),
        String(r.updated_at ?? nowIso()),
      );
      importedNodes++;
    }

    const upsertPrune = db.prepare(
      `INSERT OR REPLACE INTO pruning_records (
        id, tree_id, node_id, source, before_text, critique_raw,
        weakness_summary, verify_method, after_text, resolved, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.pruning_records ?? []) {
      upsertPrune.run(
        String(r.id),
        String(r.tree_id),
        r.node_id ? String(r.node_id) : null,
        String(r.source ?? 'ai_redteam'),
        String(r.before_text ?? ''),
        String(r.critique_raw ?? ''),
        String(r.weakness_summary ?? ''),
        String(r.verify_method ?? ''),
        String(r.after_text ?? ''),
        Number(r.resolved ?? 0),
        String(r.created_at ?? nowIso()),
        r.resolved_at ? String(r.resolved_at) : null,
      );
    }

    const upsertSoil = db.prepare(
      `INSERT OR REPLACE INTO soil_sparks (
        id, tree_id, topic, summary, surprising_fact, connection_note,
        status, sprouted_tree_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.soil_sparks ?? []) {
      upsertSoil.run(
        String(r.id),
        r.tree_id ? String(r.tree_id) : null,
        String(r.topic ?? ''),
        String(r.summary ?? ''),
        String(r.surprising_fact ?? ''),
        String(r.connection_note ?? ''),
        String(r.status ?? 'saved'),
        r.sprouted_tree_id ? String(r.sprouted_tree_id) : null,
        String(r.created_at ?? nowIso()),
      );
    }

    const upsertChat = db.prepare(
      `INSERT OR REPLACE INTO chat_messages (
        id, tree_id, stage, node_id, role, content, actions_json, quick_replies_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.chat_messages ?? []) {
      upsertChat.run(
        String(r.id),
        String(r.tree_id),
        String(r.stage ?? 'roots'),
        r.node_id ? String(r.node_id) : null,
        String(r.role ?? 'user'),
        String(r.content ?? ''),
        String(r.actions_json ?? '[]'),
        String(r.quick_replies_json ?? '[]'),
        String(r.created_at ?? nowIso()),
      );
    }

    const upsertInbox = db.prepare(
      `INSERT OR REPLACE INTO leaf_inbox (
        id, tree_id, source_type, title, source_ref, raw_content, ai_diagnosis_json, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.leaf_inbox ?? []) {
      upsertInbox.run(
        String(r.id),
        r.tree_id ? String(r.tree_id) : null,
        String(r.source_type ?? 'text'),
        String(r.title ?? ''),
        String(r.source_ref ?? ''),
        String(r.raw_content ?? ''),
        String(r.ai_diagnosis_json ?? 'null'),
        String(r.status ?? 'pending'),
        String(r.created_at ?? nowIso()),
      );
    }

    const upsertLink = db.prepare(
      `INSERT OR REPLACE INTO cross_tree_links (
        id, source_tree_id, source_node_id, target_tree_id, target_node_id,
        metaphor_note, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.cross_tree_links ?? []) {
      upsertLink.run(
        String(r.id),
        String(r.source_tree_id),
        String(r.source_node_id),
        String(r.target_tree_id),
        String(r.target_node_id),
        String(r.metaphor_note ?? ''),
        String(r.created_by ?? 'ai'),
        String(r.created_at ?? nowIso()),
      );
    }

    const upsertLesson = db.prepare(
      `INSERT OR REPLACE INTO node_lessons (
        id, tree_id, node_id, sort_order, title, goal, level,
        tldr, content_md, analogy_boundary, misconception, project_example, verify_hints_json,
        check_quiz_json, takeaway_leaves_json, glossary_json, redteam_audit_json,
        citations_json, source_chunk_ids_json,
        used_web_search, search_note, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.node_lessons ?? []) {
      upsertLesson.run(
        String(r.id),
        String(r.tree_id),
        String(r.node_id),
        Number(r.sort_order ?? 0),
        String(r.title ?? ''),
        String(r.goal ?? ''),
        String(r.level ?? 'beginner'),
        String(r.tldr ?? ''),
        String(r.content_md ?? ''),
        String(r.analogy_boundary ?? ''),
        String(r.misconception ?? ''),
        String(r.project_example ?? ''),
        String(r.verify_hints_json ?? '[]'),
        String(r.check_quiz_json ?? 'null'),
        String(r.takeaway_leaves_json ?? '[]'),
        String(r.glossary_json ?? '[]'),
        String(r.redteam_audit_json ?? 'null'),
        String(r.citations_json ?? '[]'),
        String(r.source_chunk_ids_json ?? '[]'),
        Number(r.used_web_search ?? 0),
        String(r.search_note ?? ''),
        String(r.status ?? 'outlined'),
        String(r.created_at ?? nowIso()),
        String(r.updated_at ?? nowIso()),
      );
    }

    const upsertSource = db.prepare(
      `INSERT OR REPLACE INTO tree_sources (
        id, tree_id, title, format, source_ref, char_count, chapter_count, outline_summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.tree_sources ?? []) {
      upsertSource.run(
        String(r.id),
        String(r.tree_id),
        String(r.title ?? ''),
        String(r.format ?? 'text'),
        String(r.source_ref ?? ''),
        Number(r.char_count ?? 0),
        Number(r.chapter_count ?? 0),
        String(r.outline_summary ?? ''),
        String(r.created_at ?? nowIso()),
      );
    }

    const upsertChunk = db.prepare(
      `INSERT OR REPLACE INTO source_chunks (
        id, source_id, tree_id, chunk_index, chapter_title, location_label, content, summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.source_chunks ?? []) {
      upsertChunk.run(
        String(r.id),
        String(r.source_id),
        String(r.tree_id),
        Number(r.chunk_index ?? 0),
        String(r.chapter_title ?? ''),
        String(r.location_label ?? ''),
        String(r.content ?? ''),
        String(r.summary ?? ''),
      );
    }

    const upsertNote = db.prepare(
      `INSERT OR REPLACE INTO tree_notes (
        id, tree_id, title, content_md, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.tree_notes ?? []) {
      upsertNote.run(
        String(r.id),
        String(r.tree_id),
        String(r.title ?? '学习笔记'),
        String(r.content_md ?? ''),
        Number(r.sort_order ?? 0),
        String(r.created_at ?? nowIso()),
        String(r.updated_at ?? nowIso()),
      );
    }

    const upsertHighlight = db.prepare(
      `INSERT OR REPLACE INTO note_highlights (
        id, tree_id, note_id, target_type, target_id, target_label,
        quote_text, prefix_ctx, suffix_ctx, color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of tables.note_highlights ?? []) {
      upsertHighlight.run(
        String(r.id),
        String(r.tree_id),
        r.note_id ? String(r.note_id) : null,
        String(r.target_type ?? 'lesson'),
        String(r.target_id ?? ''),
        String(r.target_label ?? ''),
        String(r.quote_text ?? ''),
        String(r.prefix_ctx ?? ''),
        String(r.suffix_ctx ?? ''),
        String(r.color ?? 'warm_yellow'),
        String(r.created_at ?? nowIso()),
      );
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  return c.json({ ok: true, mode, importedTrees, importedNodes });
});
