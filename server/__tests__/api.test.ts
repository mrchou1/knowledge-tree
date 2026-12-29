import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  createDatabase,
  getDb,
  recoverInterruptedGenerationJobs,
  setDbForTesting,
} from '../db/client.js';
import { createApp } from '../index.js';
import {
  extractJsonObject,
  extractTreeActions,
  inferCognitiveLevelFromPrompt,
  verifyAndFixQuizAnswerIndex,
} from '../ai/structured.js';
import {
  completeWithSearch,
  detectOpenAISearchStrategy,
  readSSELines,
  type AISettingsInternal,
} from '../ai/providers.js';
import {
  chunkParsedDoc,
  cleanExtractedTitle,
  extractMainHtmlContent,
  extractSmartHtmlTitle,
  isPlaceholderOrBareTitle,
  parseHtmlBuffer,
  parseMobiOrAzw3Buffer,
  parseUploadedFile,
} from '../sources/parser.js';
import {
  buildAllBodyBatches,
  buildBodyTocWithWeights,
  classifyBodyAndNoiseChunks,
  verifyQuoteAgainstChunks,
} from '../sources/analyzer.js';
import {
  generateLessonById,
  generateNodeSyllabusById,
  normalizeLessonGlossary,
} from '../routes/lessons.js';
import {
  __setGenerationJobExecutorsForTests,
  waitForTreeGenerationJobIdle,
} from '../services/generationJobs.js';
import {
  computeNodeSyllabusBudget,
  computeSourceSizingBudget,
  computeTopicSizingBudget,
  inferSourceScale,
  inferTopicScale,
} from '../ai/sizing.js';
import {
  isLikelyInlineMath,
  sanitizeLatexExpr,
  sanitizeMermaidCode,
  splitTextWithGlossary,
  tokenizeInlineMarkdown,
} from '../../src/utils/markdownHelpers.js';
import {
  findTextQuoteMatch,
  resolveNonOverlappingQuoteMatches,
} from '../../shared/textQuote.js';
import type { Hono } from 'hono';

let app: Hono;

describe('Knowledge Tree API & Domain Flows', () => {
  before(() => {
    const ctx = createDatabase(':memory:');
    setDbForTesting(ctx);
    app = createApp();
  });

  after(() => {
    setDbForTesting(null);
  });

  it('boots cleanly and seeds the demo cooking knowledge tree', async () => {
    const health = await app.request('/api/health');
    assert.equal(health.status, 200);
    const healthJson = (await health.json()) as { ok: boolean };
    assert.equal(healthJson.ok, true);

    const res = await app.request('/api/trees');
    assert.equal(res.status, 200);
    const list = (await res.json()) as Array<{
      tree: { id: string; title: string };
      counts: { trunks: number; branches: number; leaves: number; openPrunings: number };
    }>;
    assert.equal(list.length, 1);
    assert.equal(list[0].tree.id, 'tree_demo_cooking');
    assert.equal(list[0].counts.trunks, 3);
    assert.equal(list[0].counts.branches, 4);
    assert.equal(list[0].counts.leaves, 4);
    assert.equal(list[0].counts.openPrunings, 1);
  });

  it('supports full seven-step lifecycle: create tree, trunk Feynman check, branch reorder, leaf mount, pruning & cycle', async () => {
    // 1. Create tree
    const createRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: 'Python 自动化',
        rootGoal: '我学 Python，是为了能在两周内自动汇总家庭月度账单',
        rootDeadline: '2027-01-15',
        rootProject: '一键清洗微信与支付宝账单 CSV 并生成月报',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { tree: { id: string } };
    const treeId = created.tree.id;

    // 2. Add a trunk concept and pass offline Feynman check
    const trunkRes = await app.request(`/api/trees/${treeId}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeType: 'trunk',
        title: '数据结构与表格映射',
        summary: '账单本质是行与列组成的二维表格，先统一字段格式再按类别汇总求和。',
        example: '把支付宝和微信账单映射为统一的日期、金额、分类三列。',
      }),
    });
    assert.equal(trunkRes.status, 201);
    const trunk = (await trunkRes.json()) as { id: string };

    const feynmanRes = await app.request(`/api/nodes/${trunk.id}/feynman`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript:
          '账单其实就是二维表格，先统一日期金额分类这些字段格式，然后再按类别分组汇总求和，这样不管微信还是支付宝都能一起统计。',
      }),
    });
    assert.equal(feynmanRes.status, 200);
    const feynmanData = (await feynmanRes.json()) as {
      node: { feynmanPassed: boolean };
      evaluation: { passed: boolean };
    };
    assert.equal(feynmanData.evaluation.passed, true);
    assert.equal(feynmanData.node.feynmanPassed, true);

    // 3. Apply structured AI action (add_leaf resolving parentTitle!)
    const rawAiText = `很棒，这是你项目本周最需要的细节：\n\`\`\`tree-action\n{"kind":"add_leaf","label":"挂载叶子","payload":{"title":"用 utf-8-sig 读取中文 CSV","summary":"避免 Excel 导出的 BOM 头导致首列乱码","parentTitle":"数据结构与表格映射","thisWeekFocus":true}}\n\`\`\``;
    const extracted = extractTreeActions(rawAiText);
    assert.equal(extracted.actions.length, 1);
    assert.equal(extracted.cleanContent.includes('tree-action'), false);

    const applyRes = await app.request(`/api/trees/${treeId}/apply-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: extracted.actions[0] }),
    });
    assert.equal(applyRes.status, 200);
    const afterApply = (await applyRes.json()) as {
      nodes: Array<{ nodeType: string; title: string; parentId: string | null }>;
    };
    const leaf = afterApply.nodes.find((n) => n.nodeType === 'leaf');
    assert.ok(leaf);
    assert.equal(leaf.parentId, trunk.id);

    // 4. Parse external human critique and resolve it
    const parseRes = await app.request(`/api/trees/${treeId}/pruning/parse-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        beforeText: '直接按字符串比较日期即可排序',
        critiqueRaw: '朋友吐槽：微信账单里的日期格式和支付宝不一样，直接按字符串排会把 2026-1-9 排错，应该先转标准日期对象！',
      }),
    });
    assert.equal(parseRes.status, 200);
    const parsed = (await parseRes.json()) as {
      createdCount: number;
      detail: { pruningRecords: Array<{ id: string; resolved: boolean }> };
    };
    assert.equal(parsed.createdCount, 1);
    const recId = parsed.detail.pruningRecords[0].id;

    const resolveRes = await app.request(`/api/pruning/${recId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        afterText: '先用 datetime.strptime 统一解析为标准日期对象，再做排序和按月分组。',
        resolved: true,
      }),
    });
    assert.equal(resolveRes.status, 200);
    const resolved = (await resolveRes.json()) as { resolved: boolean; resolvedAt: string | null };
    assert.equal(resolved.resolved, true);
    assert.ok(resolved.resolvedAt);

    // 5. Start Day 8+ cycle 2
    const cycleRes = await app.request(`/api/trees/${treeId}/cycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetStage: 'branches' }),
    });
    assert.equal(cycleRes.status, 200);
    const cycled = (await cycleRes.json()) as { tree: { cycleCount: number; currentStage: string } };
    assert.equal(cycled.tree.cycleCount, 2);
    assert.equal(cycled.tree.currentStage, 'branches');
  });

  it('sprouts a soil spark into a new tree', async () => {
    const soilRes = await app.request('/api/soil', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: '博弈论入门',
        surprisingFact: '纳什均衡往往不是全局最优解',
      }),
    });
    assert.equal(soilRes.status, 201);
    const spark = (await soilRes.json()) as { id: string };

    const sproutRes = await app.request(`/api/soil/${spark.id}/sprout`, { method: 'POST' });
    assert.equal(sproutRes.status, 201);
    const sprouted = (await sproutRes.json()) as { tree: { title: string } };
    assert.equal(sprouted.tree.title, '博弈论入门');
  });

  it('exports valid Markdown, review cards, and standalone offline HTML', async () => {
    const mdRes = await app.request('/api/trees/tree_demo_cooking/export/markdown');
    assert.equal(mdRes.status, 200);
    const md = await mdRes.text();
    assert.ok(md.includes('烹饪的第一性原理'));
    assert.ok(md.includes('热的作用'));
    assert.ok(md.includes('修剪'));

    const htmlRes = await app.request('/api/trees/tree_demo_cooking/export/html?preview=1');
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('烹饪的第一性原理'));
    assert.ok(html.includes('tree-svg'));
    assert.equal(html.includes('https://cdn.'), false);

    const cardRes = await app.request('/api/trees/tree_demo_cooking/export/review-card?type=pruning');
    assert.equal(cardRes.status, 200);
    const card = (await cardRes.json()) as { markdown: string };
    assert.ok(card.markdown.includes('最弱'));
  });

  it('masks API keys in public settings and blocks private SSRF hosts in fetch-url', async () => {
    const saveRes = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai_compatible',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'mock-test-api-key-987654321',
        model: 'deepseek-chat',
      }),
    });
    assert.equal(saveRes.status, 200);
    const pub = (await saveRes.json()) as { hasApiKey: boolean; apiKeyMasked: string };
    assert.equal(pub.hasApiKey, true);
    assert.equal(pub.apiKeyMasked.includes('test-api-key'), false);
    assert.ok(pub.apiKeyMasked.endsWith('4321'));

    const ssrfRes = await app.request('/api/fetch-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:3721/api/settings' }),
    });
    assert.equal(ssrfRes.status, 400);
  });

  it('supports V1.2 smart dedup/merge, quick scenario quiz, micro-task to leaf, and Leaf Inbox diagnosis', async () => {
    // 1. Smart dedup/merge on duplicate branch name
    const dupAct = {
      id: 'act_dup_1',
      kind: 'add_branch' as const,
      label: '更新分枝',
      payload: {
        title: '锅具预热与控温',
        summary: '补充：不锈钢锅需水珠滚跳后再下油。',
        tasks: ['做一次不锈钢锅水滴莱顿弗罗斯特效应实测'],
      },
    };
    const mergeRes = await app.request('/api/trees/tree_demo_cooking/apply-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: dupAct }),
    });
    assert.equal(mergeRes.status, 200);
    const mergedDetail = (await mergeRes.json()) as {
      nodes: Array<{ id: string; nodeType: string; title: string; tasks: Array<{ id: string; text: string }> }>;
    };
    const sameBranches = mergedDetail.nodes.filter(
      (n) => n.nodeType === 'branch' && n.title === '锅具预热与控温',
    );
    assert.equal(sameBranches.length, 1);
    assert.ok(sameBranches[0].tasks.length >= 1);

    // 2. Convert micro-task directly into a mounted Leaf
    const taskId = sameBranches[0].tasks[0].id;
    const toLeafRes = await app.request(`/api/nodes/${sameBranches[0].id}/tasks/${taskId}/to-leaf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reflection: '水珠变成一颗颗跳跃的小银球时锅温刚好过 190°C，立刻擦干倒油不粘锅' }),
    });
    assert.equal(toLeafRes.status, 201);
    const toLeafJson = (await toLeafRes.json()) as { leafId: string; detail: { nodes: Array<{ id: string; parentId: string | null }> } };
    const newLeaf = toLeafJson.detail.nodes.find((n) => n.id === toLeafJson.leafId);
    assert.ok(newLeaf);
    assert.equal(newLeaf.parentId, sameBranches[0].id);

    // 3. L1 Quick Scenario Quiz generation + answering
    const quizRes = await app.request('/api/nodes/node_trunk_doneness/quiz', { method: 'POST' });
    assert.equal(quizRes.status, 200);
    const quizData = (await quizRes.json()) as { quiz: { id: string; answerIndex: number; options: string[] } };
    assert.ok(quizData.quiz.options.length >= 2);

    const ansRes = await app.request(
      `/api/nodes/node_trunk_doneness/quiz/${quizData.quiz.id}/answer`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIndex: quizData.quiz.answerIndex }),
      },
    );
    assert.equal(ansRes.status, 200);
    const ansData = (await ansRes.json()) as { passed: boolean };
    assert.equal(ansData.passed, true);

    // 4. Leaf Inbox: add text -> diagnose -> apply to tree
    const inbCreate = await app.request('/api/inbox/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '家庭烹饪铸铁锅开锅技巧',
        content: '在家庭烹饪中使用铸铁锅控温时，涂极薄一层高烟点油烘烤形成聚合物保护层即可防粘。',
      }),
    });
    assert.equal(inbCreate.status, 201);
    const inbItem = (await inbCreate.json()) as { id: string };

    const diagRes = await app.request(`/api/inbox/${inbItem.id}/diagnose`, { method: 'POST' });
    assert.equal(diagRes.status, 200);
    const diagJson = (await diagRes.json()) as {
      item: { diagnosis: { verdict: string; suggestedItems: Array<{ id: string }> } };
    };
    assert.ok(diagJson.item.diagnosis.suggestedItems.length >= 1);

    const applyInbRes = await app.request(`/api/inbox/${inbItem.id}/apply-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suggestionId: diagJson.item.diagnosis.suggestedItems[0].id }),
    });
    assert.equal(applyInbRes.status, 200);
    const appliedInb = (await applyInbRes.json()) as { status: string };
    assert.equal(appliedInb.status, 'processed');

    // 5. Quick-replies block extraction
    const parsedQr = extractTreeActions(
      '你更想先做哪一个？\n```quick-replies\n["先做项目 A", "先做项目 B"]\n```',
      'roots',
    );
    assert.deepEqual(parsedQr.quickReplies, ['先做项目 A', '先做项目 B']);
    assert.equal(parsedQr.cleanContent.includes('quick-replies'), false);
  });

  it('supports V2.0 Tree Organizer (dedup + relink), Artifact Draft, Global Search, and Cross-Tree Forest Links', async () => {
    // Create a duplicate unlinked branch to test Organizer
    const dupRes = await app.request('/api/trees/tree_demo_cooking/nodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeType: 'branch',
        title: '备菜动线（Mise en Place）',
        summary: '补充的重复分枝说明',
      }),
    });
    assert.equal(dupRes.status, 201);

    const previewRes = await app.request('/api/trees/tree_demo_cooking/organize/preview', {
      method: 'POST',
    });
    assert.equal(previewRes.status, 200);
    const proposal = (await previewRes.json()) as {
      duplicates: Array<{ keepId: string; dropId: string }>;
      relinks: Array<{ nodeId: string; suggestedParentId: string }>;
    };
    assert.ok(proposal.duplicates.length >= 1);
    assert.ok(proposal.relinks.length >= 1);

    const applyOrgRes = await app.request('/api/trees/tree_demo_cooking/organize/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merges: proposal.duplicates.map((d) => ({ keepId: d.keepId, dropId: d.dropId })),
        relinks: proposal.relinks.map((r) => ({ nodeId: r.nodeId, parentId: r.suggestedParentId })),
      }),
    });
    assert.equal(applyOrgRes.status, 200);
    const appliedOrg = (await applyOrgRes.json()) as { mergedCount: number; relinkedCount: number };
    assert.ok(appliedOrg.mergedCount >= 1);
    assert.ok(appliedOrg.relinkedCount >= 1);

    // Save Project Artifact Draft
    const artRes = await app.request('/api/trees/tree_demo_cooking', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artifactDraft: '# 三菜晚餐实战交付清单\n- 牛排擦干再下锅' }),
    });
    assert.equal(artRes.status, 200);
    const artDetail = (await artRes.json()) as { tree: { artifactDraft: string } };
    assert.ok(artDetail.tree.artifactDraft.includes('三菜晚餐实战交付清单'));

    // Global Search & Forest Cross-Tree Links
    const searchRes = await app.request('/api/search?q=' + encodeURIComponent('热的作用'));
    assert.equal(searchRes.status, 200);
    const searchItems = (await searchRes.json()) as Array<{ title: string }>;
    assert.ok(searchItems.some((s) => s.title === '热的作用'));

    const forestRes = await app.request('/api/forest');
    assert.equal(forestRes.status, 200);
    const forest = (await forestRes.json()) as {
      trees: Array<{ tree: { id: string }; trunks: Array<{ id: string }> }>;
      pruningTimeline: Array<{ id: string }>;
    };
    assert.ok(forest.trees.length >= 2);
    assert.ok(forest.pruningTimeline.length >= 2);

    // Discover cross-tree link across two trees with trunks
    const discRes = await app.request('/api/forest/discover-links', { method: 'POST' });
    assert.equal(discRes.status, 200);
    const discJson = (await discRes.json()) as { forest: { links: Array<{ id: string }> } };
    assert.ok(discJson.forest.links.length >= 1);
  });

  it('supports V2.5 3/10/30-day SR ladder, warmup completion, seed template export/import, and safe JSON backup/restore', async () => {
    // 1. Spaced repetition ladder: 3 -> 10 -> 30 days
    const r1 = await app.request('/api/nodes/node_trunk_heat/review-done', { method: 'POST' });
    assert.equal(r1.status, 200);
    assert.equal(((await r1.json()) as { intervalDays: number }).intervalDays, 3);

    const r2 = await app.request('/api/nodes/node_trunk_heat/review-done', { method: 'POST' });
    assert.equal(((await r2.json()) as { intervalDays: number }).intervalDays, 10);

    const r3 = await app.request('/api/nodes/node_trunk_heat/review-done', { method: 'POST' });
    assert.equal(((await r3.json()) as { intervalDays: number }).intervalDays, 30);

    // 2. 90-sec warmup endpoint
    const warmRes = await app.request('/api/trees/tree_demo_cooking/warmup-done', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewedNodeIds: ['node_trunk_salt'] }),
    });
    assert.equal(warmRes.status, 200);

    // 3. Seed export -> Seed import plants a clean new tree with trunks, branches, books
    const seedRes = await app.request('/api/trees/tree_demo_cooking/export/seed');
    assert.equal(seedRes.status, 200);
    const seedJson = (await seedRes.json()) as {
      format: string;
      trunks: unknown[];
      branches: unknown[];
      books: unknown[];
    };
    assert.equal(seedJson.format, 'knowledge-tree-seed-v1');
    assert.ok(seedJson.trunks.length >= 3);
    assert.ok(seedJson.books.length >= 1);

    const impSeedRes = await app.request('/api/trees/import-seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(seedJson),
    });
    assert.equal(impSeedRes.status, 201);
    const planted = (await impSeedRes.json()) as { tree: { title: string }; nodes: unknown[] };
    assert.ok(planted.tree.title.includes('树种导入'));
    assert.ok(planted.nodes.length >= 5);

    // 4. Full JSON backup excludes secrets & restores cleanly via merge
    const bakRes = await app.request('/api/backup/export');
    assert.equal(bakRes.status, 200);
    const bakText = await bakRes.text();
    assert.equal(bakText.includes('mock-test-api-key'), false);
    const bakJson = JSON.parse(bakText) as Record<string, unknown>;

    const restoreRes = await app.request('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...bakJson, mode: 'merge' }),
    });
    assert.equal(restoreRes.status, 200);
    const restored = (await restoreRes.json()) as { ok: boolean; importedTrees: number };
    assert.equal(restored.ok, true);
    assert.ok(restored.importedTrees >= 2);
  });

  it('supports V3.0 search strategy detection, search API key masking, and interactive micro-course lifecycle', async () => {
    // 1. Verify DeepSeek / Bailian / Sonar / OpenAI search strategy detection
    assert.equal(
      detectOpenAISearchStrategy('https://api.deepseek.com/v1', 'deepseek-flash', 'auto'),
      'deepseek_web_search',
    );
    assert.equal(
      detectOpenAISearchStrategy('https://api.deepseek.com', 'deepseek-v4-pro', 'auto'),
      'deepseek_web_search',
    );
    assert.equal(
      detectOpenAISearchStrategy(
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
        'qwen-plus',
        'auto',
      ),
      'enable_search',
    );
    assert.equal(
      detectOpenAISearchStrategy('https://api.perplexity.ai', 'sonar', 'auto'),
      'model_builtin',
    );
    assert.equal(
      detectOpenAISearchStrategy('https://api.openai.com/v1', 'gpt-4o-search-preview', 'auto'),
      'openai_web_search',
    );
    assert.equal(
      detectOpenAISearchStrategy('https://api.openai.com/v1', 'gpt-4o-mini', 'auto'),
      'none',
    );

    // 2. Verify V3.0 settings persistence & searchApiKey masking
    const setRes = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultLessonLevel: 'beginner',
        webSearchEnabled: true,
        searchMode: 'auto',
        searchApiProvider: 'bocha',
        searchApiKey: 'mock-search-token-xyz9876',
      }),
    });
    assert.equal(setRes.status, 200);
    const pub = (await setRes.json()) as {
      defaultLessonLevel: string;
      searchApiProvider: string;
      hasSearchApiKey: boolean;
      searchApiKeyMasked: string;
    };
    assert.equal(pub.defaultLessonLevel, 'beginner');
    assert.equal(pub.searchApiProvider, 'bocha');
    assert.equal(pub.hasSearchApiKey, true);
    assert.equal(pub.searchApiKeyMasked.includes('search-token'), false);
    assert.ok(pub.searchApiKeyMasked.endsWith('9876'));

    // Clear dummy apiKey in test DB so micro-course routes exercise deterministic offline path
    getDb().db.prepare("DELETE FROM settings WHERE key = 'apiKey'").run();

    // 3. Generate 3-5 lesson syllabus
    const sylRes = await app.request('/api/nodes/node_trunk_heat/lessons/syllabus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    assert.equal(sylRes.status, 201);
    const syl = (await sylRes.json()) as {
      lessons: Array<{ id: string; title: string; status: string; level: string }>;
    };
    assert.ok(syl.lessons.length >= 3);
    assert.equal(syl.lessons[0].status, 'outlined');
    assert.equal(syl.lessons[0].level, 'beginner');

    const firstId = syl.lessons[0].id;

    // 4. Generate full lesson content with check quiz & takeaway leaves
    const genRes = await app.request(`/api/lessons/${firstId}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    assert.equal(genRes.status, 200);
    const gen = (await genRes.json()) as {
      lesson: {
        id: string;
        status: string;
        contentMd: string;
        checkQuiz: { answerIndex: number; options: string[] } | null;
        takeawayLeaves: Array<{ id: string; title: string; harvestedLeafId?: string | null }>;
      };
    };
    assert.equal(gen.lesson.status, 'generated');
    assert.ok(gen.lesson.contentMd.length > 40);
    assert.ok(gen.lesson.checkQuiz && gen.lesson.checkQuiz.options.length >= 2);
    assert.ok(gen.lesson.takeawayLeaves.length >= 1);

    // 5. Answer check quiz -> marks lesson completed
    const ansRes = await app.request(`/api/lessons/${firstId}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIndex: gen.lesson.checkQuiz!.answerIndex }),
    });
    assert.equal(ansRes.status, 200);
    const ans = (await ansRes.json()) as { passed: boolean; lesson: { status: string } };
    assert.equal(ans.passed, true);
    assert.equal(ans.lesson.status, 'completed');

    // 6. Harvest takeaway card directly into a mounted Leaf on node_trunk_heat
    const takeawayId = gen.lesson.takeawayLeaves[0].id;
    const harvRes = await app.request(`/api/lessons/${firstId}/harvest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ takeawayId }),
    });
    assert.equal(harvRes.status, 201);
    const harv = (await harvRes.json()) as {
      leafId: string;
      lesson: { takeawayLeaves: Array<{ id: string; harvestedLeafId: string | null }> };
      detail: { nodes: Array<{ id: string; nodeType: string; parentId: string | null }> };
    };
    const harvestedLeaf = harv.detail.nodes.find((n) => n.id === harv.leafId);
    assert.ok(harvestedLeaf);
    assert.equal(harvestedLeaf.nodeType, 'leaf');
    assert.equal(harvestedLeaf.parentId, 'node_trunk_heat');
    assert.equal(harv.lesson.takeawayLeaves[0].harvestedLeafId, harv.leafId);

    // 7. Manual add & delete lesson + backup includes node_lessons without leaking searchApiKey
    const addRes = await app.request('/api/nodes/node_trunk_heat/lessons', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '美拉德反应温度实操', goal: '掌握 140-170°C 控温' }),
    });
    assert.equal(addRes.status, 201);
    const added = (await addRes.json()) as { id: string };

    const bakRes2 = await app.request('/api/backup/export');
    const bakText2 = await bakRes2.text();
    assert.equal(bakText2.includes('mock-search-token'), false);
    assert.ok(bakText2.includes('美拉德反应温度实操'));

    const delRes = await app.request(`/api/lessons/${added.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });

  it('supports V3.5 first-principles one-click blueprint preview, selective apply, leaf/pruning blank guard, and idempotency', async () => {
    // Create a brand new empty tree with only topic + goal
    const createRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: 'Rust 内存安全',
        rootGoal: '两周内用 Rust 写出一个零内存泄漏的命令行日志分析器',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { tree: { id: string } };
    const treeId = created.tree.id;

    // 1. Preview first-principles blueprint (offline deterministic path)
    const prevRes = await app.request(`/api/trees/${treeId}/blueprint/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    assert.equal(prevRes.status, 200);
    const plan = (await prevRes.json()) as {
      rationale: string;
      suggestedProject: string;
      stuckPoints: Array<{ id: string; text: string; selected: boolean }>;
      soilSparks: Array<{ id: string; topic: string; selected: boolean }>;
      trunks: Array<{ id: string; title: string; selected: boolean }>;
      branches: Array<{ id: string; title: string; parentTrunkTitle: string; selected: boolean }>;
      sunBooks: Array<{ id: string; title: string; selected: boolean }>;
      sunExperts: Array<{ id: string; title: string; selected: boolean }>;
      firstTrunkSyllabus: Array<{ id: string; title: string; selected: boolean }>;
    };
    assert.ok(plan.rationale.length > 10);
    assert.ok(plan.stuckPoints.length >= 3);
    assert.ok(plan.trunks.length >= 3);
    assert.ok(plan.branches.length >= 3);
    assert.ok(plan.firstTrunkSyllabus.length >= 3);

    // User unchecks the last trunk before applying
    plan.trunks[plan.trunks.length - 1].selected = false;

    // 2. Apply selected blueprint items
    const applyRes = await app.request(`/api/trees/${treeId}/blueprint/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan, level: 'beginner' }),
    });
    assert.equal(applyRes.status, 200);
    const applied = (await applyRes.json()) as {
      firstTrunkId: string | null;
      stats: { trunks: number; branches: number; lessons: number; stuckPoints: number };
      detail: {
        tree: { rootStuckPoints: string[]; rootProject: string };
        nodes: Array<{
          id: string;
          nodeType: string;
          parentId: string | null;
          mastery: string;
          feynmanPassed: boolean;
        }>;
        pruningRecords: unknown[];
      };
    };

    assert.ok(applied.firstTrunkId);
    assert.equal(applied.stats.trunks, plan.trunks.length - 1);
    assert.ok(applied.detail.tree.rootProject.length > 0);
    assert.equal(applied.detail.tree.rootStuckPoints.length, plan.stuckPoints.length);

    const trunks = applied.detail.nodes.filter((n) => n.nodeType === 'trunk');
    const branches = applied.detail.nodes.filter((n) => n.nodeType === 'branch');
    const leaves = applied.detail.nodes.filter((n) => n.nodeType === 'leaf');
    const trunkIds = new Set(trunks.map((t) => t.id));

    // All trunks start strictly unverified & none mastery
    assert.ok(trunks.every((t) => t.mastery === 'none' && !t.feynmanPassed));
    // Every branch is cleanly attached to a real trunk (zero orphans)
    assert.ok(branches.every((b) => b.parentId !== null && trunkIds.has(b.parentId)));
    // 06 Leaves and 07 Pruning intentionally remain completely blank!
    assert.equal(leaves.length, 0);
    assert.equal(applied.detail.pruningRecords.length, 0);

    // First trunk already has pre-outlined micro-course lessons ready to learn
    const lesRes = await app.request(`/api/nodes/${applied.firstTrunkId}/lessons`);
    assert.equal(lesRes.status, 200);
    const lessons = (await lesRes.json()) as Array<{ status: string }>;
    assert.equal(lessons.length, plan.firstTrunkSyllabus.length);
    assert.ok(lessons.every((l) => l.status === 'outlined'));

    // 3. Re-applying same plan is non-destructive and creates 0 duplicates
    const applyRes2 = await app.request(`/api/trees/${treeId}/blueprint/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan, level: 'beginner' }),
    });
    assert.equal(applyRes2.status, 200);
    const applied2 = (await applyRes2.json()) as {
      stats: { trunks: number; branches: number; lessons: number; stuckPoints: number };
    };
    assert.equal(applied2.stats.trunks, 0);
    assert.equal(applied2.stats.branches, 0);
    assert.equal(applied2.stats.lessons, 0);
    assert.equal(applied2.stats.stuckPoints, 0);
  });

  it('supports V4.0 one-sentence quickstart directly to generated Lesson 1, silent wrong-answer auto-pruning, and Study Pulse', async () => {
    // 1. One-sentence quickstart (offline deterministic path)
    const qsRes = await app.request('/api/study/quickstart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        prompt: '两周内掌握分布式一致性与 Raft 共识算法',
        level: 'beginner',
        useWebSearch: false,
      }),
    });
    assert.equal(qsRes.status, 201);
    const qs = (await qsRes.json()) as {
      detail: {
        tree: { id: string; title: string; rootGoal: string };
        nodes: Array<{ nodeType: string }>;
        pruningRecords: unknown[];
      };
      firstTrunkId: string | null;
      firstLessonId: string | null;
    };
    assert.ok(qs.firstTrunkId);
    assert.ok(qs.firstLessonId);
    assert.ok(qs.detail.tree.title.includes('分布式一致性'));
    assert.equal(qs.detail.nodes.filter((n) => n.nodeType === 'leaf').length, 0);
    assert.equal(qs.detail.pruningRecords.length, 0);

    // Lesson 1 must ALREADY be generated and ready to read immediately!
    const lesListRes = await app.request(`/api/nodes/${qs.firstTrunkId}/lessons`);
    const lesList = (await lesListRes.json()) as Array<{
      id: string;
      status: string;
      contentMd: string;
      checkQuiz: { answerIndex: number; options: string[] } | null;
    }>;
    const lesson1 = lesList.find((l) => l.id === qs.firstLessonId);
    assert.ok(lesson1);
    assert.equal(lesson1.status, 'generated');
    assert.ok(lesson1.contentMd.length > 40);
    assert.ok(lesson1.checkQuiz);

    // 2. Answer Lesson 1 quiz WRONGLY -> silently creates an open 07 Pruning item!
    const wrongIdx = (lesson1.checkQuiz.answerIndex + 1) % lesson1.checkQuiz.options.length;
    const ansRes = await app.request(`/api/lessons/${lesson1.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIndex: wrongIdx }),
    });
    assert.equal(ansRes.status, 200);
    const ans = (await ansRes.json()) as { passed: boolean; autoPruned: boolean };
    assert.equal(ans.passed, false);
    assert.equal(ans.autoPruned, true);

    const treeAfterWrong = (await (
      await app.request(`/api/trees/${qs.detail.tree.id}`)
    ).json()) as { pruningRecords: Array<{ resolved: boolean; nodeId: string | null }> };
    assert.equal(treeAfterWrong.pruningRecords.length, 1);
    assert.equal(treeAfterWrong.pruningRecords[0].resolved, false);
    assert.equal(treeAfterWrong.pruningRecords[0].nodeId, qs.firstTrunkId);

    // 3. Study Pulse returns 28-day footprint, resume target, and nodeLessonProgress
    const pulseRes = await app.request('/api/study/pulse');
    assert.equal(pulseRes.status, 200);
    const pulse = (await pulseRes.json()) as {
      resume: { treeId: string; nodeId: string; lessonId: string | null } | null;
      days28: Array<{ date: string; count: number }>;
      activeDaysThisWeek: number;
      nodeLessonProgress: Record<string, { completed: number; total: number }>;
    };
    assert.ok(pulse.resume);
    assert.equal(pulse.resume.treeId, qs.detail.tree.id);
    assert.equal(pulse.days28.length, 28);
    assert.ok(pulse.activeDaysThisWeek >= 1);
    assert.ok(pulse.nodeLessonProgress[qs.firstTrunkId]);
    assert.equal(pulse.nodeLessonProgress[qs.firstTrunkId].completed, 1);
  });

  it('supports V4.5 multi-document Source Tree (EPUB + Markdown merge), Digest, Chunk retrieval, and MOBI DRM guard', async () => {
    // 1. Craft a real valid in-memory EPUB using JSZip
    const zip = new JSZip();
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    );
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>第一性原理思维简史</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    );
    zip.file(
      'OEBPS/nav.xhtml',
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="ch1.xhtml">第一章：类比思维的陷阱</a></li><li><a href="ch2.xhtml">第二章：拆解到物理底线</a></li></ol></nav></body></html>`,
    );
    zip.file(
      'OEBPS/ch1.xhtml',
      `<html><body><h1>第一章：类比思维的陷阱</h1><p>大多数人做决策依赖类比思维，因为模仿别人成本最低。然而在技术范式迁移时，旧类比会锁死想象力边界。</p></body></html>`,
    );
    zip.file(
      'OEBPS/ch2.xhtml',
      `<html><body><h1>第二章：拆解到物理底线</h1><p>第一性原理要求把问题一路拆解到不可再约简的基本事实，例如电池组成本本质上是钴镍铝碳的原材料市场价，从而推翻行业惯性报价。</p></body></html>`,
    );
    const epubBuf = await zip.generateAsync({ type: 'nodebuffer' });

    const mdText = `# 补充实战笔记：工程成本估算\n\n在实际研发落地中，除了原材料底线价，还必须同时核算制造良率、测试周期与供应链波动边界。`;

    // 2. Upload BOTH EPUB + Markdown together to create ONE unified multi-doc Source Tree!
    const fd = new FormData();
    fd.append('files', new File([epubBuf], 'first-principles.epub', { type: 'application/epub+zip' }));
    fd.append('files', new File([Buffer.from(mdText, 'utf-8')], 'engineering-notes.md', { type: 'text/markdown' }));
    fd.append('readingGoal', '对比理解第一性原理在理论和工程落地中的异同');

    const res = await app.request('/api/sources/create-tree', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: fd,
    });
    assert.equal(res.status, 201);
    const created = (await res.json()) as {
      detail: {
        tree: {
          id: string;
          treeKind: string;
          sourceDigest: {
            oneSentenceThesis: string;
            coreTheses: Array<{ title: string; linkedNodeId?: string | null }>;
            crossSourceInsights: Array<{ dimension: string; synthesis: string }>;
          } | null;
        };
        sources: Array<{ id: string; title: string; format: string; chapterCount: number }>;
        nodes: Array<{ id: string; nodeType: string }>;
      };
    };

    assert.equal(created.detail.tree.treeKind, 'source');
    assert.equal(created.detail.sources.length, 2);
    assert.equal(created.detail.sources[0].format, 'epub');
    assert.equal(created.detail.sources[0].title, '第一性原理思维简史');
    assert.equal(created.detail.sources[0].chapterCount, 2);
    assert.equal(created.detail.sources[1].format, 'md');

    const digest = created.detail.tree.sourceDigest;
    assert.ok(digest);
    assert.ok(digest.oneSentenceThesis.length > 5);
    assert.ok(digest.coreTheses.length >= 2);
    assert.ok(digest.coreTheses[0].linkedNodeId);
    assert.ok(digest.crossSourceInsights.length >= 1);

    // 3. Retrieve matching verbatim chunks by keyword & by nodeId
    const qRes = await app.request(
      `/api/trees/${created.detail.tree.id}/sources/chunks?q=${encodeURIComponent('原材料市场价')}`,
    );
    assert.equal(qRes.status, 200);
    const qChunks = (await qRes.json()) as Array<{ content: string; chapterTitle: string }>;
    assert.ok(qChunks.length >= 1);
    assert.ok(qChunks[0].content.includes('原材料市场价'));

    const nRes = await app.request(
      `/api/trees/${created.detail.tree.id}/sources/chunks?nodeId=${encodeURIComponent(digest.coreTheses[0].linkedNodeId!)}`,
    );
    assert.equal(nRes.status, 200);
    const nChunks = (await nRes.json()) as Array<{ id: string }>;
    assert.ok(nChunks.length >= 1);

    // 4. Verify MOBI/AZW3 DRM detection throws clear honest error
    const fakeDrmMobi = Buffer.alloc(160);
    fakeDrmMobi.writeUInt16BE(2, 76); // numRecords = 2
    fakeDrmMobi.writeUInt32BE(100, 78); // record 0 offset
    fakeDrmMobi.writeUInt32BE(140, 86); // record 1 offset
    fakeDrmMobi.writeUInt16BE(2, 100); // compression = 2
    fakeDrmMobi.writeUInt16BE(1, 108); // textRecordCount = 1
    fakeDrmMobi.writeUInt16BE(2, 112); // encryptionType = 2 (Kindle DRM!)
    await assert.rejects(
      () => parseMobiOrAzw3Buffer(fakeDrmMobi, '加密电子书', 'mobi', 'drm.mobi'),
      /DRM/,
    );

    // 5. Verify local .html / .htm file parsing preserves <title> and heading sections
    const sampleHtml = `<!DOCTYPE html><html><head><title>知识树七步法精要</title><style>body{color:red}</style></head><body><main><h1>01 根</h1><p>明确学习目的与两周小项目是大脑留存知识的前提。</p><h2>03 树干</h2><p>先吃透三到五个核心第一性原理概念再挂细节叶子。</p></main></body></html>`;
    const parsedHtml = await parseUploadedFile('guide.html', Buffer.from(sampleHtml, 'utf-8'));
    assert.equal(parsedHtml.format, 'html');
    assert.equal(parsedHtml.title, '知识树七步法精要');
    assert.equal(parsedHtml.sections.length, 2);
    assert.equal(parsedHtml.sections[0].chapterTitle, '01 根');
    assert.equal(parsedHtml.sections[1].chapterTitle, '03 树干');

    // 6. Verify backup export includes tree_sources & source_chunks
    const bakRes = await app.request('/api/backup/export');
    const bakText = await bakRes.text();
    assert.ok(bakText.includes('第一性原理思维简史'));
    assert.ok(bakText.includes('原材料市场价'));
  });

  it('supports V5.0 3-tier cognitive model, node override, 30s calibration, quiz consistency repair, and quote verification', async () => {
    // 1. Prompt cognitive level inference
    assert.equal(inferCognitiveLevelFromPrompt('完全零基础学财务报表'), 'novice');
    assert.equal(inferCognitiveLevelFromPrompt('用过 RAG 但不成体系，想系统梳理踩坑排查'), 'intermediate');
    assert.equal(inferCognitiveLevelFromPrompt('从源码和论文视角深研分布式一致性极端边界与 trade-off'), 'expert');

    // 2. Quiz answerIndex self-consistency repair
    const opts = ['靠增加重试次数掩盖延迟', '通过租约与任期号防止脑裂双主', '把所有节点同步写入改为异步广播'];
    const repaired = verifyAndFixQuizAnswerIndex(
      opts,
      0, // drifted wrong index!
      '通过租约与任期号防止脑裂双主',
      '正确答案应为选项 B',
    );
    assert.equal(repaired, 1);

    // 3. Verbatim quote verification distinguishes real source quotes from paraphrases
    const sampleChunks = [
      {
        id: 'chk_test_1',
        sourceId: 'src_1',
        treeId: 'tree_x',
        sourceTitle: '架构笔记',
        chunkIndex: 0,
        chapterTitle: '第一章：边界',
        locationLabel: '第 1 节',
        content: '任何没有显式超时边界的同步调用，在尾部延迟放大时都会演变为级联雪崩。',
        summary: '',
      },
    ];
    const okCheck = verifyQuoteAgainstChunks(
      '任何没有显式超时边界的同步调用，在尾部延迟放大时都会演变为级联雪崩',
      sampleChunks,
      sampleChunks[0],
    );
    assert.equal(okCheck.verifiedVerbatim, true);
    assert.equal(okCheck.chunkId, 'chk_test_1');

    const fakeCheck = verifyQuoteAgainstChunks(
      '微服务最重要的原则就是保持高可用与优雅降级',
      sampleChunks,
      sampleChunks[0],
    );
    assert.equal(fakeCheck.verifiedVerbatim, false);

    // 4. Tree-level & Node-level cognitive level + 30s 3-question Calibration API
    const createRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: '多智能体协作架构',
        cognitiveLevel: 'expert',
        priorKnowledgeNote: '已有 5 年后端分布式经验，跳过基础概念',
        rootGoal: '两周内完成多智能体状态一致性的边界压测基准',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      tree: { id: string; cognitiveLevel: string; priorKnowledgeNote: string };
    };
    assert.equal(created.tree.cognitiveLevel, 'expert');
    assert.ok(created.tree.priorKnowledgeNote.includes('分布式'));

    // Generate 3 calibration questions
    const qRes = await app.request('/api/study/calibrate/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ treeId: created.tree.id }),
    });
    assert.equal(qRes.status, 200);
    const qJson = (await qRes.json()) as {
      questions: Array<{ id: string; tier: string; answerIndex: number; conceptTag: string }>;
    };
    assert.equal(qJson.questions.length, 3);

    // Evaluate: pass Q1 (novice), skip Q2 & Q3 -> should calibrate as intermediate & persist on tree
    const evalRes = await app.request('/api/study/calibrate/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        treeId: created.tree.id,
        questions: qJson.questions,
        answers: [qJson.questions[0].answerIndex, null, null],
      }),
    });
    assert.equal(evalRes.status, 200);
    const evalJson = (await evalRes.json()) as {
      result: { recommendedLevel: string; knownSummary: string[]; focusGaps: string[] };
      detail: { tree: { cognitiveLevel: string; calibration: { recommendedLevel: string } | null } };
    };
    assert.equal(evalJson.result.recommendedLevel, 'intermediate');
    assert.equal(evalJson.result.knownSummary.length, 1);
    assert.equal(evalJson.result.focusGaps.length, 2);
    assert.equal(evalJson.detail.tree.cognitiveLevel, 'intermediate');
    assert.equal(evalJson.detail.tree.calibration?.recommendedLevel, 'intermediate');

    // Node-level cognitive override + generated lesson includes tldr!
    const bpPrev = await app.request(`/api/trees/${created.tree.id}/blueprint/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cognitiveLevel: 'expert', useWebSearch: false }),
    });
    assert.equal(bpPrev.status, 200);
    const bpPlan = (await bpPrev.json()) as Record<string, unknown>;

    const bpApp = await app.request(`/api/trees/${created.tree.id}/blueprint/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: bpPlan, cognitiveLevel: 'expert' }),
    });
    assert.equal(bpApp.status, 200);
    const applied = (await bpApp.json()) as {
      firstTrunkId: string;
      firstLessonId: string;
      detail: { tree: { cognitiveLevel: string } };
    };
    assert.equal(applied.detail.tree.cognitiveLevel, 'expert');

    // Override first trunk specifically to novice
    const ovRes = await app.request(`/api/nodes/${applied.firstTrunkId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cognitiveOverride: 'novice' }),
    });
    assert.equal(ovRes.status, 200);
    const ovNode = (await ovRes.json()) as { cognitiveOverride: string | null };
    assert.equal(ovNode.cognitiveOverride, 'novice');

    // Generate lesson 1 with beginner -> returns tldr & analogyBoundary
    const genRes = await app.request(`/api/lessons/${applied.firstLessonId}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    assert.equal(genRes.status, 200);
    const genJson = (await genRes.json()) as {
      lesson: { tldr: string; analogyBoundary: string; verifyHints: string[] };
    };
    assert.ok(genJson.lesson.tldr.length > 5);
    assert.ok(genJson.lesson.analogyBoundary.length > 5);
    assert.ok(genJson.lesson.verifyHints.length >= 1);

    // Source chunks lookup by explicit ids works
    const trees = (await (await app.request('/api/trees')).json()) as Array<{
      tree: { id: string; treeKind: string; sourceDigest: { coreTheses: Array<{ chunkIds?: string[] }> } | null };
    }>;
    const srcTree = trees.find((t) => t.tree.treeKind === 'source');
    assert.ok(srcTree?.tree.sourceDigest?.coreTheses[0]?.chunkIds?.length);
    const firstChunkId = srcTree!.tree.sourceDigest!.coreTheses[0].chunkIds![0];
    const byIdRes = await app.request(
      `/api/trees/${srcTree!.tree.id}/sources/chunks?ids=${encodeURIComponent(firstChunkId)}`,
    );
    assert.equal(byIdRes.status, 200);
    const byIds = (await byIdRes.json()) as Array<{ id: string }>;
    assert.equal(byIds.length, 1);
    assert.equal(byIds[0].id, firstChunkId);

    // Backup export + merge import preserves V5.0 cognitive fields cleanly
    const bakV5 = await app.request('/api/backup/export');
    assert.equal(bakV5.status, 200);
    const bakV5Text = await bakV5.text();
    assert.ok(bakV5Text.includes('多智能体协作架构'));
    assert.ok(bakV5Text.includes('prior_knowledge_note'));
    assert.ok(bakV5Text.includes('cognitive_override'));
    const bakV5Json = JSON.parse(bakV5Text) as Record<string, unknown>;
    const impV5 = await app.request('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...bakV5Json, mode: 'merge' }),
    });
    assert.equal(impV5.status, 200);

    // 5. Fault-tolerant JSON repair for unescaped ASCII quotes in Chinese LLM output + read-time lesson healing
    const brokenDeepSeekJson = `{
  "tldr": "三种形态只改变私钥放在哪，不改变签名意图由谁产生；防绕过的终点是物理在场与独立流程。",
  "contentMd": "加密机的价值不在"钥匙锁在盒子里"，而在授权能不能在设备侧独立完成 [C2]。\\n\\n| 形态 | 私钥位置 |\\n| --- | --- |\\n| 前置机+U盾 | 硬件介质内 |\\n\\n它们只确认"请求来自合法接口"。",
  "analogyBoundary": "",
  "projectExample": "检查 ERP 到加密机之间是否存在"免审直签"通道。",
  "misconception": "以为上了"硬件U盾"就能防住内部篡改。",
  "verifyHints": ["银企直联签名规范"],
  "citedChunkTags": ["C1", "C2"],
  "checkQuiz": {
    "scenario": "攻击者控住 ERP 后台后改写付款脚本，哪种方式最容易被绕过？",
    "options": ["单靠"软证书+自动调用"且无独立审批", "人工独立设备复核", "物理拔除 U 盾并人工放行"],
    "correctOptionText": "单靠"软证书+自动调用"且无独立审批",
    "answerIndex": 0,
    "explanation": "接口调用方本身已被控，仅校验签名无法区分真实意图。"
  },
  "takeawayLeaves": [
    { "title": "验签只证通路不证意愿", "summary": "防绕过依赖独立审批链而非私钥载体" }
  ]
}`;
    const repairedJson = extractJsonObject<{
      tldr: string;
      contentMd: string;
      projectExample: string;
      checkQuiz: { options: string[]; answerIndex: number };
      takeawayLeaves: Array<{ title: string }>;
    }>(brokenDeepSeekJson);
    assert.ok(repairedJson);
    assert.ok(repairedJson.tldr.includes('物理在场'));
    assert.ok(repairedJson.contentMd.includes('"钥匙锁在盒子里"'));
    assert.ok(repairedJson.contentMd.includes('"请求来自合法接口"'));
    assert.ok(repairedJson.contentMd.includes('\n\n| 形态 | 私钥位置 |'));
    assert.equal(repairedJson.checkQuiz.options.length, 3);
    assert.equal(repairedJson.takeawayLeaves[0].title, '验签只证通路不证意愿');

    // Verify read-time self-healing on a lesson row whose content_md accidentally stored raw JSON!
    getDb()
      .db.prepare(
        "UPDATE node_lessons SET tldr = '', content_md = ?, check_quiz_json = 'null', takeaway_leaves_json = '[]' WHERE id = ?",
      )
      .run(brokenDeepSeekJson, applied.firstLessonId);
    const healedListRes = await app.request(`/api/nodes/${applied.firstTrunkId}/lessons`);
    assert.equal(healedListRes.status, 200);
    const healedList = (await healedListRes.json()) as Array<{
      id: string;
      tldr: string;
      contentMd: string;
      checkQuiz: { scenario: string } | null;
      takeawayLeaves: Array<{ id: string; title: string }>;
    }>;
    const healedLesson = healedList.find((l) => l.id === applied.firstLessonId);
    assert.ok(healedLesson);
    assert.ok(healedLesson.tldr.includes('物理在场'));
    assert.equal(healedLesson.contentMd.startsWith('{'), false);
    assert.ok(healedLesson.contentMd.includes('加密机的价值不在"钥匙锁在盒子里"'));
    assert.ok(healedLesson.checkQuiz?.scenario.includes('ERP'));
    assert.equal(healedLesson.takeawayLeaves.length, 1);

    // 6. Smart title extraction, site-suffix stripping, quality gate, and bare-domain healing
    assert.equal(cleanExtractedTitle('深度解析 AI 安全架构 - 知乎'), '深度解析 AI 安全架构');
    assert.equal(cleanExtractedTitle('银企直联防绕过实践_微信公众平台'), '银企直联防绕过实践');
    assert.equal(isPlaceholderOrBareTitle('mp.weixin.qq.com'), true);
    assert.equal(isPlaceholderOrBareTitle('微信公众平台'), true);
    assert.equal(isPlaceholderOrBareTitle('粘贴的精读正文'), true);
    assert.equal(isPlaceholderOrBareTitle('document1'), true);
    assert.equal(isPlaceholderOrBareTitle('FDE工作手册'), false);

    // WeChat HTML where <title> is empty/generic but #activity-name holds the real article title
    const wxHtml = `<html><head><title>微信公众平台</title></head><body><h1 class="rich_media_title" id="activity-name">银企直联防绕过边界拆解</h1><article><p>正文内容非常丰富，用于验证标题抽取。</p></article></body></html>`;
    const wxTitle = extractSmartHtmlTitle(wxHtml, 'mp.weixin.qq.com');
    assert.equal(wxTitle.title, '银企直联防绕过边界拆解');
    assert.equal(wxTitle.titleConfidence, 'high');

    // Bare domain fallback marks titleConfidence = 'low' so AI suggestedTreeTitle replaces it
    const bareHtml = `<html><head><title></title></head><body><p>没有标题的正文内容</p></body></html>`;
    const bareTitle = extractSmartHtmlTitle(bareHtml, 'mp.weixin.qq.com');
    assert.equal(bareTitle.titleConfidence, 'low');

    // Pasted raw text without readingGoal leaves rootGoal empty (no ugly placeholder boilerplate!)
    const pasteRes = await app.request('/api/sources/create-tree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        rawText:
          '分布式系统容错设计备忘\n\n在跨机房部署中，超时边界与幂等键设计决定了重试风暴是否会引发级联雪崩，需要提前做压测演练。',
      }),
    });
    assert.equal(pasteRes.status, 201);
    const pasteCreated = (await pasteRes.json()) as {
      detail: { tree: { title: string; rootGoal: string } };
    };
    assert.equal(pasteCreated.detail.tree.title, '分布式系统容错设计备忘');
    assert.equal(pasteCreated.detail.tree.rootGoal, '');
  });

  it('supports V5.2 Mermaid sanitization, KaTeX currency guard, first-occurrence Glossary, and Red-Team Lesson Audit -> 07 Pruning', async () => {
    // 1. Health check bumped to 5.2.0
    const healthRes = await app.request('/api/health');
    const health = (await healthRes.json()) as { version: string };
    assert.equal(health.version, '5.2.0');

    // 2. Mermaid auto-sanitizer handles unquoted Chinese parentheses/colons & broken newline edges
    const rawMmd = `flowchart LR
  A[用户请求 (HTTP)] --> B{是否超时: >3s?}
  B -->|成功 (200)|
      C["返回结果"]
  C --> D[[内部子流程]]；`;
    const cleanMmd = sanitizeMermaidCode(rawMmd);
    assert.ok(cleanMmd.includes('A["用户请求 (HTTP)"]'));
    assert.ok(cleanMmd.includes('B{"是否超时: >3s?"}'));
    assert.ok(cleanMmd.includes('B -->|"成功 (200)"| C["返回结果"]'));
    assert.ok(cleanMmd.includes('D[[内部子流程]];'));

    // 2b. LaTeX control-char repair recovers JSON-corrupted \times, \\\times, \frac, \beta, \rho, \neq
    assert.equal(sanitizeLatexExpr('N_k = N_0 \\\times 0.2^k'), 'N_k = N_0 \\times 0.2^k');
    assert.equal(sanitizeLatexExpr('h_n = 2 \times 1.5^{n-1}'), 'h_n = 2 \\times 1.5^{n-1}');
    assert.equal(sanitizeLatexExpr('\frac{1}{\rho + \beta} \neq 0'), '\\frac{1}{\\rho + \\beta} \\neq 0');

    // 3. Inline KaTeX math guard vs currency false positives
    assert.equal(isLikelyInlineMath('O(n \\log n)'), true);
    assert.equal(isLikelyInlineMath('E = mc^2'), true);
    assert.equal(isLikelyInlineMath('\\alpha + \\beta = 1'), true);
    assert.equal(isLikelyInlineMath('1'), true);
    assert.equal(isLikelyInlineMath('0'), true);
    assert.equal(isLikelyInlineMath('50 涨到 '), false);
    assert.equal(isLikelyInlineMath('50 涨到 100'), false);
    assert.equal(isLikelyInlineMath('100 USD'), false);
    assert.equal(isLikelyInlineMath('50 to 100'), false);

    const mathTokens = tokenizeInlineMarkdown(
      '单价从 $50 涨到 $100，但当 $\\rho$ 趋近 $1$ 时复杂度是 $O(n \\log n)$ 且满足 \\(a^2 + b^2 = c^2\\) [C1]。',
    );
    const mathSegments = mathTokens.filter((t) => t.type === 'math');
    assert.equal(mathSegments.length, 4);
    assert.equal(mathSegments[0].value, '\\rho');
    assert.equal(mathSegments[1].value, '1');
    assert.equal(mathSegments[2].value, 'O(n \\log n)');
    assert.equal(mathSegments[3].value, 'a^2 + b^2 = c^2');
    assert.ok(mathTokens.some((t) => t.type === 'text' && t.value.includes('$50 涨到 $100')));
    assert.ok(mathTokens.some((t) => t.type === 'cite' && t.nums[0] === 1));

    // Guard $50-$100 currency range
    const rangeTokens = tokenizeInlineMarkdown('预算区间在 $50-$100 左右，Escaped \\$x\\$ 也不渲染。');
    assert.equal(rangeTokens.filter((t) => t.type === 'math').length, 0);

    // 4. First-occurrence-only Glossary matching with longest-first & ASCII word boundaries
    const glossaryTerms = [
      { term: '索引', plain: '加速查找的目录结构' },
      { term: '倒排索引', plain: '按关键词反查文档位置的索引表' },
      { term: 'AI', plain: '人工智能系统' },
      { term: 'RAG', plain: '检索增强生成' },
    ];
    const used = new Set<string>();
    const chunks1 = splitTextWithGlossary(
      '发送 email 时不会触发 AI，但 RAG 和倒排索引会同时提升检索，再次提到 RAG 和倒排索引时不重复标红。',
      glossaryTerms,
      used,
    );
    const matchedTerms = chunks1.filter((c) => c.type === 'term').map((c) => c.matchedText);
    assert.deepEqual(matchedTerms, ['AI', 'RAG', '倒排索引']);
    // Second pass with same `used` set yields zero duplicates
    const chunks2 = splitTextWithGlossary('再次出现 RAG 和 AI 以及倒排索引。', glossaryTerms, used);
    assert.equal(chunks2.filter((c) => c.type === 'term').length, 0);

    // L3 expert strictly suppresses glossary terms
    assert.equal(normalizeLessonGlossary(glossaryTerms, 'advanced', '倒排索引 RAG').length, 0);
    assert.ok(normalizeLessonGlossary(glossaryTerms, 'beginner', '倒排索引 RAG').length >= 2);

    // 5. End-to-end lesson generation (with Mermaid, :::think, glossary) + Red-Team Audit + One-Click 07 Pruning
    const treeRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: '分布式缓存架构',
        cognitiveLevel: 'novice',
        rootGoal: '两周内吃透缓存雪崩与穿透防线',
      }),
    });
    assert.equal(treeRes.status, 201);
    const treeJson = (await treeRes.json()) as { tree: { id: string } };
    const treeId = treeJson.tree.id;

    const nodeRes = await app.request(`/api/trees/${treeId}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeType: 'trunk',
        title: '缓存击穿与互斥锁',
        summary: '热点 Key 过期瞬间大量请求穿透到数据库。',
      }),
    });
    assert.equal(nodeRes.status, 201);
    const node = (await nodeRes.json()) as { id: string };

    const lesCreate = await app.request(`/api/nodes/${node.id}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '热点 Key 过期的连锁反应', goal: '看清击穿路径' }),
    });
    assert.equal(lesCreate.status, 201);
    const les = (await lesCreate.json()) as { id: string };

    // Generate lesson (offline deterministic path includes mermaid, :::think, and L1 glossary!)
    const genRes = await app.request(`/api/lessons/${les.id}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    assert.equal(genRes.status, 200);
    const genData = (await genRes.json()) as {
      lesson: {
        contentMd: string;
        glossary: Array<{ term: string; plain: string }>;
        redTeamAudit: unknown;
      };
    };
    assert.ok(genData.lesson.contentMd.includes('```mermaid'));
    assert.ok(genData.lesson.contentMd.includes(':::think'));
    assert.ok(genData.lesson.glossary.length >= 2);
    assert.equal(genData.lesson.redTeamAudit, null);

    // Inject an unqualified absolute claim + analogy without boundary to test offline Red-Team heuristic detection
    getDb()
      .db.prepare(
        "UPDATE node_lessons SET content_md = ?, analogy_boundary = '' WHERE id = ?",
      )
      .run(
        '加上互斥锁就像门口排单队，可以 100% 彻底杜绝任何数据库雪崩风险。',
        les.id,
      );

    // Run Red-Team Audit
    const rtRes = await app.request(`/api/lessons/${les.id}/redteam`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    assert.equal(rtRes.status, 200);
    const rtJson = (await rtRes.json()) as {
      cached: boolean;
      audit: {
        verdict: string;
        confidenceScore: number;
        issues: Array<{ id: string; severity: string; category: string; prunedRecordId?: string | null }>;
      };
    };
    assert.equal(rtJson.cached, false);
    assert.equal(rtJson.audit.verdict, 'caution');
    assert.ok(rtJson.audit.issues.length >= 2);
    assert.ok(rtJson.audit.issues.some((i) => i.category === 'hidden_assumption'));
    assert.ok(rtJson.audit.issues.some((i) => i.category === 'oversimplification'));

    // Cached lookup with force: false returns cached=true without re-running
    const rtCachedRes = await app.request(`/api/lessons/${les.id}/redteam`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: false }),
    });
    assert.equal(rtCachedRes.status, 200);
    const rtCached = (await rtCachedRes.json()) as { cached: boolean };
    assert.equal(rtCached.cached, true);

    // One-click send first Red-Team issue to 07 Pruning (and verify idempotency)
    const firstIssueId = rtJson.audit.issues[0].id;
    const pruneRes = await app.request(`/api/lessons/${les.id}/redteam/${firstIssueId}/prune`, {
      method: 'POST',
    });
    assert.equal(pruneRes.status, 201);
    const pruneData = (await pruneRes.json()) as {
      record: { id: string; nodeId: string | null; source: string; resolved: boolean };
      lesson: { redTeamAudit: { issues: Array<{ id: string; prunedRecordId: string | null }> } };
      detail: { pruningRecords: Array<{ id: string }> };
    };
    assert.equal(pruneData.record.nodeId, node.id);
    assert.equal(pruneData.record.source, 'ai_redteam');
    assert.equal(pruneData.record.resolved, false);
    assert.equal(pruneData.lesson.redTeamAudit.issues[0].prunedRecordId, pruneData.record.id);
    assert.ok(pruneData.detail.pruningRecords.some((p) => p.id === pruneData.record.id));

    // Repeat call is idempotent (same record ID, no duplicate)
    const pruneRes2 = await app.request(`/api/lessons/${les.id}/redteam/${firstIssueId}/prune`, {
      method: 'POST',
    });
    assert.equal(pruneRes2.status, 200);
    const pruneData2 = (await pruneRes2.json()) as {
      record: { id: string };
      detail: { pruningRecords: Array<{ id: string }> };
    };
    assert.equal(pruneData2.record.id, pruneData.record.id);
    assert.equal(pruneData2.detail.pruningRecords.length, 1);

    // Backup export + merge restore preserves glossary_json & redteam_audit_json
    const bakV52 = await app.request('/api/backup/export');
    const bakV52Text = await bakV52.text();
    assert.ok(bakV52Text.includes('glossary_json'));
    assert.ok(bakV52Text.includes('redteam_audit_json'));
    const impV52 = await app.request('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(JSON.parse(bakV52Text) as Record<string, unknown>), mode: 'merge' }),
    });
    assert.equal(impV52.status, 200);

    // Regenerating lesson cleanly clears stale redTeamAudit & suppresses glossary in expert mode
    const regenExpert = await app.request(`/api/lessons/${les.id}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'advanced', useWebSearch: false }),
    });
    assert.equal(regenExpert.status, 200);
    const regenJson = (await regenExpert.json()) as {
      lesson: { glossary: unknown[]; redTeamAudit: unknown };
    };
    assert.equal(regenJson.lesson.glossary.length, 0);
    assert.equal(regenJson.lesson.redTeamAudit, null);
  });

  it('supports Adaptive Tree & Syllabus Sizing across content scales, 3 study paces, and trunk vs branch differentiation', async () => {
    // 1. Scale inference: short article vs standard report vs thick book; micro vs standard vs large topic
    assert.equal(inferSourceScale({ totalChars: 1800, sourceCount: 1, chapterCount: 2 }), 'micro');
    assert.equal(inferSourceScale({ totalChars: 12000, sourceCount: 1, chapterCount: 6 }), 'standard');
    assert.equal(inferSourceScale({ totalChars: 65000, sourceCount: 1, chapterCount: 14 }), 'large');
    assert.equal(inferSourceScale({ totalChars: 8000, sourceCount: 3, chapterCount: 4 }), 'large');
    assert.equal(inferSourceScale({ totalChars: 218000, sourceCount: 1, chapterCount: 21 }), 'xlarge');

    assert.equal(inferTopicScale('CORS 跨域排查与修复'), 'micro');
    assert.equal(inferTopicScale('财务报表核心指标分析'), 'standard');
    assert.equal(inferTopicScale('分布式系统完整架构体系'), 'large');

    // 2. Source sizing budgets adapt to scale + pace + cognitive level (expert tightens lessons)
    const microAuto = computeSourceSizingBudget({
      totalChars: 2000,
      sourceCount: 1,
      chapterCount: 2,
      cognitiveLevel: 'novice',
      pace: 'auto',
    });
    assert.deepEqual(microAuto.trunkRange, [1, 3]);
    assert.deepEqual(microAuto.branchRange, [0, 2]);
    assert.deepEqual(microAuto.trunkLessonRange, [1, 2]);
    assert.deepEqual(microAuto.branchLessonRange, [1, 1]);

    const microCompact = computeSourceSizingBudget({
      totalChars: 1600,
      sourceCount: 1,
      chapterCount: 1,
      cognitiveLevel: 'intermediate',
      pace: 'compact',
    });
    assert.deepEqual(microCompact.trunkRange, [1, 2]);
    assert.deepEqual(microCompact.branchRange, [0, 1]);
    assert.deepEqual(microCompact.trunkLessonRange, [1, 1]);

    const largeDeep = computeSourceSizingBudget({
      totalChars: 65000,
      sourceCount: 1,
      chapterCount: 14,
      cognitiveLevel: 'expert',
      pace: 'deep',
    });
    assert.deepEqual(largeDeep.trunkRange, [4, 7]);
    assert.deepEqual(largeDeep.branchRange, [3, 5]);
    assert.deepEqual(largeDeep.trunkLessonRange, [2, 4]);

    const xlargeAuto = computeSourceSizingBudget({
      totalChars: 218000,
      sourceCount: 1,
      chapterCount: 21,
      cognitiveLevel: 'novice',
      pace: 'auto',
    });
    assert.equal(xlargeAuto.scale, 'xlarge');
    assert.deepEqual(xlargeAuto.trunkRange, [4, 7]);

    const xlargeDeep = computeSourceSizingBudget({
      totalChars: 218000,
      sourceCount: 1,
      chapterCount: 21,
      cognitiveLevel: 'expert',
      pace: 'deep',
    });
    assert.equal(xlargeDeep.scale, 'xlarge');
    assert.deepEqual(xlargeDeep.trunkRange, [6, 9]);

    const standardExpertAuto = computeSourceSizingBudget({
      totalChars: 15000,
      sourceCount: 1,
      chapterCount: 6,
      cognitiveLevel: 'expert',
      pace: 'auto',
    });
    assert.deepEqual(standardExpertAuto.trunkLessonRange, [2, 2]); // tightened from [2,3] for expert!

    // 3. Topic sizing budgets adapt to topic scope + pace
    const topicMicroCompact = computeTopicSizingBudget({
      topic: 'JWT 鉴权原理与避坑',
      pace: 'compact',
      cognitiveLevel: 'intermediate',
    });
    assert.equal(topicMicroCompact.scale, 'micro');
    assert.deepEqual(topicMicroCompact.trunkRange, [1, 2]);
    assert.deepEqual(topicMicroCompact.branchRange, [0, 1]);

    const topicLargeDeep = computeTopicSizingBudget({
      topic: '操作系统源码深研与完整架构体系',
      pace: 'deep',
      cognitiveLevel: 'expert',
    });
    assert.equal(topicLargeDeep.scale, 'large');
    assert.deepEqual(topicLargeDeep.trunkRange, [4, 7]);
    assert.deepEqual(topicLargeDeep.trunkLessonRange, [3, 4]);

    // 4. End-to-end short pasted article with compact pace -> <= 2 trunks, 0 branches, 1 lesson, sizingNote & studyPace persisted
    const shortRes = await app.request('/api/sources/create-tree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        rawText:
          '为什么短文不需要硬凑五根树干\n\n一篇两千字的观点文章往往只有一个核心命题和两条论据支撑。强行拆出五个树干只会制造重复车轱辘话，让读者徒增认知负担。',
        studyPace: 'compact',
        cognitiveLevel: 'intermediate',
      }),
    });
    assert.equal(shortRes.status, 201);
    const shortJson = (await shortRes.json()) as {
      detail: {
        tree: {
          id: string;
          studyPace: string;
          sourceDigest: { sizingNote?: string; studyPace?: string; coreTheses: Array<{ linkedNodeId?: string | null }> } | null;
        };
        nodes: Array<{ id: string; nodeType: string }>;
      };
    };
    assert.equal(shortJson.detail.tree.studyPace, 'compact');
    assert.equal(shortJson.detail.tree.sourceDigest?.studyPace, 'compact');
    assert.ok((shortJson.detail.tree.sourceDigest?.sizingNote ?? '').length > 5);
    const shortTrunks = shortJson.detail.nodes.filter((n) => n.nodeType === 'trunk');
    const shortBranches = shortJson.detail.nodes.filter((n) => n.nodeType === 'branch');
    assert.ok(shortTrunks.length >= 1 && shortTrunks.length <= 2);
    assert.equal(shortBranches.length, 0);

    const shortLesRes = await app.request(`/api/nodes/${shortTrunks[0].id}/lessons`);
    const shortLessons = (await shortLesRes.json()) as Array<{ id: string }>;
    assert.equal(shortLessons.length, 1);

    // 5. Blueprint preview with compact pace respects compact caps & returns sizingNote, and persists studyPace on apply
    const tCreate = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: 'CORS 跨域排查',
        cognitiveLevel: 'intermediate',
        studyPace: 'compact',
      }),
    });
    assert.equal(tCreate.status, 201);
    const tCreated = (await tCreate.json()) as { tree: { id: string; studyPace: string } };
    assert.equal(tCreated.tree.studyPace, 'compact');

    const bpPrevRes = await app.request(`/api/trees/${tCreated.tree.id}/blueprint/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studyPace: 'compact', useWebSearch: false }),
    });
    assert.equal(bpPrevRes.status, 200);
    const bpPlan = (await bpPrevRes.json()) as {
      studyPace?: string;
      sizingNote?: string;
      trunks: unknown[];
      branches: unknown[];
      firstTrunkSyllabus: unknown[];
    };
    assert.equal(bpPlan.studyPace, 'compact');
    assert.ok((bpPlan.sizingNote ?? '').length > 5);
    assert.ok(bpPlan.trunks.length <= 2);
    assert.ok(bpPlan.branches.length <= 1);
    assert.ok(bpPlan.firstTrunkSyllabus.length <= 2);

    // 6. Trunk vs Branch syllabus differentiation: branch gets lighter syllabus (<= 2 lessons) than trunk on deep/auto tree
    const stdTreeRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: '系统架构权衡实战',
        cognitiveLevel: 'novice',
        studyPace: 'auto',
      }),
    });
    const stdTree = ((await stdTreeRes.json()) as { tree: { id: string } }).tree;
    const trunkRes = await app.request(`/api/trees/${stdTree.id}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeType: 'trunk', title: '一致性与可用性边界', summary: '核心概念模型' }),
    });
    const trunkNode = (await trunkRes.json()) as { id: string };
    const branchRes = await app.request(`/api/trees/${stdTree.id}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeType: 'branch',
        parentId: trunkNode.id,
        title: '生产超时降级演练',
        summary: '实战执行分枝',
      }),
    });
    const branchNode = (await branchRes.json()) as { id: string };

    const trunkSylRes = await app.request(`/api/nodes/${trunkNode.id}/lessons/syllabus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    const trunkSyl = (await trunkSylRes.json()) as { lessons: unknown[] };
    const branchSylRes = await app.request(`/api/nodes/${branchNode.id}/lessons/syllabus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'beginner', useWebSearch: false }),
    });
    const branchSyl = (await branchSylRes.json()) as { lessons: unknown[] };

    assert.equal(trunkSyl.lessons.length, 3);
    assert.ok(branchSyl.lessons.length >= 1 && branchSyl.lessons.length <= 2);
    assert.ok(branchSyl.lessons.length < trunkSyl.lessons.length);

    // Direct helper check for computeNodeSyllabusBudget
    const fullDetail = (await (await app.request(`/api/trees/${stdTree.id}`)).json()) as {
      tree: Parameters<typeof computeNodeSyllabusBudget>[0]['tree'];
      nodes: Array<Parameters<typeof computeNodeSyllabusBudget>[0]['node']>;
    };
    const bNodeFull = fullDetail.nodes.find((n) => n.id === branchNode.id)!;
    const tNodeFull = fullDetail.nodes.find((n) => n.id === trunkNode.id)!;
    const bBudget = computeNodeSyllabusBudget({ tree: fullDetail.tree, node: bNodeFull, level: 'beginner' });
    const tBudget = computeNodeSyllabusBudget({ tree: fullDetail.tree, node: tNodeFull, level: 'beginner' });
    assert.equal(bBudget.isBranch, true);
    assert.equal(tBudget.isBranch, false);
    assert.ok(bBudget.lessonRange[1] < tBudget.lessonRange[1]);

    // 7. Backup export & merge import preserves study_pace
    const bakRes = await app.request('/api/backup/export');
    const bakText = await bakRes.text();
    assert.ok(bakText.includes('"study_pace":"compact"') || bakText.includes('"study_pace": "compact"'));
    const impRes = await app.request('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(JSON.parse(bakText) as Record<string, unknown>), mode: 'merge' }),
    });
    assert.equal(impRes.status, 200);
  });

  it('supports 100% Full-Body Coverage across arbitrary HTML pages, lossless chunking, boilerplate filtering, full TOC weights, unlimited batching, and safe SSE reanalyze', async () => {
    // 1. General-purpose HTML extractor preserves ALL sibling <article> blocks & strips <nav>/<aside>/<footer>
    const multiArticleHtml = `<!DOCTYPE html><html><head><title>Distributed Consensus Guide - TechBlog</title></head><body>
      <nav>Home | Docs | Pricing | Sign In</nav>
      <aside>Subscribe to our newsletter for weekly promos!</aside>
      <article><h1>Part 1: Raft Leader Election</h1><p>${'Raft elects a single leader using randomized election timeouts and term numbers. '.repeat(8)}</p></article>
      <article><h2>Part 2: Log Replication Safety</h2><p>${'Leaders append commands and replicate entries until a quorum acknowledges commitment. '.repeat(8)}</p></article>
      <footer>Copyright 2026 TechBlog Inc. All rights reserved.</footer>
    </body></html>`;
    const parsedMulti = parseHtmlBuffer(Buffer.from(multiArticleHtml, 'utf-8'), 'raft.html', 'raft.html');
    const joinedMulti = parsedMulti.sections.map((s) => `${s.chapterTitle}\n${s.text}`).join('\n');
    assert.ok(joinedMulti.includes('Part 1: Raft Leader Election'));
    assert.ok(joinedMulti.includes('Part 2: Log Replication Safety'));
    assert.equal(joinedMulti.includes('Subscribe to our newsletter'), false);
    assert.equal(joinedMulti.includes('Pricing | Sign In'), false);

    // 2. HTML recall guard prevents picking a tiny teaser <article> when main body lives in a plain <div>
    const teaserGuardHtml = `<!DOCTYPE html><html><body>
      <article><p>${'Short sidebar teaser card only about two hundred characters long. '.repeat(4)}</p></article>
      <div class="custom-layout-wrapper">
        <h1>Deep Engineering Treatise</h1>
        <p>${'This is the real full-length essay body that lives in a custom wrapper without standard semantic class names. '.repeat(22)}</p>
      </div>
    </body></html>`;
    const extractedTeaser = extractMainHtmlContent(teaserGuardHtml);
    assert.ok(extractedTeaser.includes('Deep Engineering Treatise'));
    assert.ok(extractedTeaser.includes('real full-length essay body'));

    // 3. Lossless chunking: 650,000-char book (exceeding old 240-chunk cliff!) keeps 100% of chapters from Ch1 to final chapter
    const hugeSections = Array.from({ length: 65 }, (_, i) => ({
      chapterTitle: `第 ${i + 1} 章 核心机制`,
      locationLabel: `第 ${i + 1} 章`,
      text: `CHAPTER_${i + 1}_START ` + '系统架构权衡与边界条件分析正文段落。'.repeat(550) + ` CHAPTER_${i + 1}_END`,
    }));
    const hugeDoc = {
      title: '超长技术巨著',
      titleConfidence: 'high' as const,
      format: 'epub' as const,
      sourceRef: 'huge.epub',
      sections: hugeSections,
      totalChars: hugeSections.reduce((s, x) => s + x.text.length, 0),
    };
    assert.ok(hugeDoc.totalChars > 600_000);
    const hugeChunks = chunkParsedDoc(hugeDoc);
    assert.ok(hugeChunks.some((c) => c.content.includes('CHAPTER_1_START')));
    assert.ok(hugeChunks.some((c) => c.content.includes('CHAPTER_65_END')));
    const preservedChars = hugeChunks.reduce((s, c) => s + c.content.length, 0);
    assert.ok(preservedChars >= hugeDoc.totalChars * 0.99);

    // 4. Boilerplate filtering isolates publisher ISBN ads / TOC / copyright while keeping 100% of real body chapters
    const syntheticBookChunks = [
      {
        id: 'chk_meta_1',
        sourceId: 'src_book',
        treeId: 'tree_book',
        sourceTitle: '创新与企业家精神',
        chunkIndex: 0,
        chapterTitle: '第 1 章',
        locationLabel: '第 1 章',
        content: 'ISBN：978-7-111-28065-1 本书纸版由机械工业出版社出版，版权所有。',
        summary: '',
      },
      {
        id: 'chk_meta_2',
        sourceId: 'src_book',
        treeId: 'tree_book',
        sourceTitle: '创新与企业家精神',
        chunkIndex: 1,
        chapterTitle: '目录',
        locationLabel: '目录',
        content: '目录 目录 引言 第一章 第二章 第三章',
        summary: '',
      },
      {
        id: 'chk_meta_3',
        sourceId: 'src_book',
        treeId: 'tree_book',
        sourceTitle: '创新与企业家精神',
        chunkIndex: 2,
        chapterTitle: '关于作者',
        locationLabel: '关于作者',
        content: '彼得·德鲁克，现代管理学之父。',
        summary: '',
      },
      ...Array.from({ length: 21 }, (_, i) => ({
        id: `chk_body_${i + 1}`,
        sourceId: 'src_book',
        treeId: 'tree_book',
        sourceTitle: '创新与企业家精神',
        chunkIndex: i + 3,
        chapterTitle: i === 0 ? '引言 企业家经济' : i === 20 ? '结论 企业家社会' : `第${i}章 核心正文`,
        locationLabel: `第 ${i + 4} 章`,
        content: `这是第 ${i + 1} 个核心正文章节的实质论证内容。`.repeat(160),
        summary: '',
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `chk_ad_${i + 1}`,
        sourceId: 'src_book',
        treeId: 'tree_book',
        sourceTitle: '创新与企业家精神',
        chunkIndex: i + 24,
        chapterTitle: `第 ${i + 34} 章`,
        locationLabel: `第 ${i + 34} 章`,
        content: `无标题文档 管理经典系列（珍藏版） 978-7-111-280${String(i).padStart(2, '0')}-1 本书收录了相关短文简介。`,
        summary: '',
      })),
    ];

    const { bodyItems, noiseItems } = classifyBodyAndNoiseChunks(syntheticBookChunks);
    assert.equal(bodyItems.length, 21);
    assert.equal(noiseItems.length, 23);
    assert.ok(bodyItems.some((x) => x.chunk.chapterTitle === '引言 企业家经济'));
    assert.ok(bodyItems.some((x) => x.chunk.chapterTitle === '第17章 核心正文'));
    assert.ok(bodyItems.some((x) => x.chunk.chapterTitle === '结论 企业家社会'));

    // 5. Complete TOC with percentage weights covers Chapter 1 through Conclusion (never truncated at Chapter 3!)
    const { tocText, bodyChapterCount } = buildBodyTocWithWeights(bodyItems, [
      {
        id: 'src_book',
        treeId: 'tree_book',
        title: '创新与企业家精神',
        format: 'epub',
        sourceRef: 'drucker.epub',
        charCount: 247000,
        chapterCount: 44,
        outlineSummary: '',
        chunkCount: 44,
        createdAt: '',
      },
    ]);
    assert.equal(bodyChapterCount, 21);
    assert.ok(tocText.includes('引言 企业家经济'));
    assert.ok(tocText.includes('第17章 核心正文'));
    assert.ok(tocText.includes('结论 企业家社会'));
    assert.ok(tocText.includes('%'));

    // 6. Unlimited 100% Full-Coverage Batching: even a 1,000,000-char book (300 chunks) drops ZERO chunks!
    const millionItems = Array.from({ length: 300 }, (_, i) => ({
      tag: `C${i + 1}`,
      chunk: {
        id: `chk_m_${i + 1}`,
        sourceId: 'src_m',
        treeId: 'tree_m',
        sourceTitle: '百万字大百科',
        chunkIndex: i,
        chapterTitle: `第 ${Math.floor(i / 5) + 1} 章`,
        locationLabel: `第 ${i + 1} 节`,
        content: '系统性知识论证段落内容。'.repeat(280), // ~3360 chars each => ~1,008,000 chars total
        summary: '',
      },
    }));
    const batched = buildAllBodyBatches(millionItems, 16000);
    assert.equal(batched.coveredCount, 300);
    assert.equal(batched.totalBodyCount, 300);
    assert.ok(batched.batches.length >= 60);
    assert.equal(batched.batches[0].items[0].tag, 'C1');
    const lastBatch = batched.batches[batched.batches.length - 1];
    assert.equal(lastBatch.items[lastBatch.items.length - 1].tag, 'C300');

    // 7. Reanalyze SSE streaming + safe untouched skeleton cleanup (preserves studied nodes!)
    const reTreeRes = await app.request('/api/sources/create-tree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        rawText:
          '第一性原理与复盘机制\n\n第一部分：拆分最小假设。不要照搬行业惯例，拆到底层物理与经济约束。\n\n第二部分：建立反馈闭环。每次实践后对照预测误差做修剪，把错误沉淀成规则。',
        studyPace: 'auto',
      }),
    });
    assert.equal(reTreeRes.status, 201);
    const reTree = (await reTreeRes.json()) as {
      detail: { tree: { id: string }; nodes: Array<{ id: string; nodeType: string; title: string }> };
    };
    const reTreeId = reTree.detail.tree.id;

    // Add one studied trunk (must be preserved!) and one untouched extra trunk (must be cleaned on reanalyze!)
    const studiedRes = await app.request(`/api/trees/${reTreeId}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeType: 'trunk',
        title: '用户已学透的自定义树干',
        summary: '已掌握',
        mastery: 'solid',
      }),
    });
    const studiedNode = (await studiedRes.json()) as { id: string };
    const staleRes = await app.request(`/api/trees/${reTreeId}/nodes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeType: 'trunk',
        title: '旧版残留未学树干',
        summary: '未触碰',
      }),
    });
    const staleNode = (await staleRes.json()) as { id: string };

    // Call /reanalyze via SSE stream
    const sseRes = await app.request(`/api/trees/${reTreeId}/sources/reanalyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ studyPace: 'compact', cognitiveLevel: 'expert' }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('event: done'));

    const afterRe = (await (await app.request(`/api/trees/${reTreeId}`)).json()) as {
      tree: { studyPace: string; sourceDigest: { coverageNote?: string } | null };
      nodes: Array<{ id: string; nodeType: string }>;
    };
    assert.equal(afterRe.tree.studyPace, 'compact');
    assert.ok(afterRe.tree.sourceDigest?.coverageNote?.includes('100%'));
    assert.ok(afterRe.nodes.some((n) => n.id === studiedNode.id)); // studied node 100% protected!
    assert.equal(afterRe.nodes.some((n) => n.id === staleNode.id), false); // untouched stale node cleanly replaced!
  });

  it('supports full-tree course outline API and standalone offline Course Book HTML export', async () => {
    const { getDb, nowIso } = await import('../db/client.js');
    const { db } = getDb();

    // Create a source tree with 2 trunks (1 generated lesson + 1 outlined ungenerated lesson + 1 empty trunk)
    const createRes = await app.request('/api/sources/create-tree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        rawText:
          '分布式系统容错基础\n\n第一章 幂等性设计\n在网络重试场景下，每个写请求必须携带唯一幂等键，防止重复扣款。\n\n第二章 熔断与限流\n下游超时持续上升时通过滑动窗口快速熔断保护上游。',
        studyPace: 'auto',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      detail: {
        tree: { id: string };
        nodes: Array<{ id: string; nodeType: string; title: string }>;
        sources: Array<{ id: string }>;
      };
    };
    const treeId = created.detail.tree.id;
    const trunks = created.detail.nodes.filter((n) => n.nodeType === 'trunk');
    assert.ok(trunks.length >= 1);
    const trunk1 = trunks[0];

    const chunkRow = db
      .prepare('SELECT id FROM source_chunks WHERE tree_id = ? ORDER BY chunk_index ASC LIMIT 1')
      .get(treeId) as { id: string };
    assert.ok(chunkRow?.id);

    const now = nowIso();
    // Insert 1 generated lesson (with Mermaid, KaTeX, :::think, Glossary, Citation, PLUS quiz & redteam that MUST be excluded!)
    const generatedLessonId = 'les_exp_gen_1';
    db.prepare(
      `INSERT INTO node_lessons (
        id, tree_id, node_id, sort_order, title, goal, level, tldr, content_md,
        analogy_boundary, misconception, project_example, verify_hints_json,
        check_quiz_json, takeaway_leaves_json, glossary_json, redteam_audit_json,
        citations_json, source_chunk_ids_json, used_web_search, search_note, status, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, ?, 'beginner', ?, ?, ?, ?, ?, '[]', ?, '[]', ?, ?, '[]', ?, 0, '', 'generated', ?, ?)`,
    ).run(
      generatedLessonId,
      treeId,
      trunk1.id,
      '幂等键与超时重试边界',
      '掌握为什么重试必须配合幂等键',
      '网络超时不等于失败，幂等键让重试安全可重入。',
      [
        '在真实网络里，超时只说明没收到回包 [C1]。这里的核心概念是幂等键。',
        '',
        '$$P_{dup} = 1 - (1 - p)^k$$ [C1]',
        '',
        '```mermaid',
        'flowchart LR',
        '  A["客户端请求"] --> B["网关幂等表"]',
        '  B --> C["下游扣款"]',
        '```',
        '',
        ':::think 如果客户端收不到响应直接重试，会发生什么？',
        '若服务端没有按幂等键去重，同一笔订单会被连续扣款两次。',
        ':::',
      ].join('\n'),
      '类比银行回执仅用于理解去重语义，真实实现还需考虑状态机与租约过期。',
      '以为只靠前端防抖按钮就能防重复提交，实际网络抖动重传会绕过前端。',
      '在支付回调接口用 `idempotency_key` 做唯一索引约束。',
      JSON.stringify({
        scenario: 'SECRET_QUIZ_SCENARIO_SHOULD_NOT_APPEAR',
        options: ['QUIZ_OPT_A', 'QUIZ_OPT_B'],
        answerIndex: 0,
        explanation: 'SECRET_QUIZ_EXPLANATION',
      }),
      JSON.stringify([
        {
          term: '幂等键',
          plain: '给每次业务意图贴上的唯一身份证号，重发多少次只生效一次。',
          analogy: '就像快递单号，重复扫码也不会寄出两件货。',
        },
      ]),
      JSON.stringify({
        verdict: 'caution',
        confidenceScore: 82,
        summary: 'SECRET_REDTEAM_SUMMARY_SHOULD_NOT_APPEAR',
        strengths: [],
        issues: [
          {
            id: 'rt_1',
            severity: 'medium',
            category: 'boundary',
            quote: '',
            issue: 'SECRET_REDTEAM_ISSUE_SHOULD_NOT_APPEAR',
            correction: '',
            verifyMethod: '',
          },
        ],
        auditedAt: now,
        auditedBy: 'ai',
      }),
      JSON.stringify([chunkRow.id]),
      now,
      now,
    );

    // Insert 1 ungenerated outlined lesson (MUST be excluded from offline HTML!)
    db.prepare(
      `INSERT INTO node_lessons (
        id, tree_id, node_id, sort_order, title, goal, level, content_md, status, created_at, updated_at
      ) VALUES (?, ?, ?, 2, 'UNGENERATED_OUTLINE_LESSON_TITLE', '待生成大纲', 'beginner', '', 'outlined', ?, ?)`,
    ).run('les_exp_out_2', treeId, trunk1.id, now, now);

    // 1. Verify /course-outline returns accurate metadata for all lessons
    const outlineRes = await app.request(`/api/trees/${treeId}/course-outline`);
    assert.equal(outlineRes.status, 200);
    const outlineJson = (await outlineRes.json()) as {
      generatedCount: number;
      totalCount: number;
      lessonsByNode: Record<string, Array<{ id: string; hasContent: boolean }>>;
    };
    assert.equal(outlineJson.generatedCount, 1);
    assert.ok(outlineJson.totalCount >= 2);
    const t1Lessons = outlineJson.lessonsByNode[trunk1.id];
    assert.equal(t1Lessons.find((l) => l.id === generatedLessonId)?.hasContent, true);
    assert.equal(t1Lessons.find((l) => l.id === 'les_exp_out_2')?.hasContent, false);

    // 2. Verify /export/course-meta detects the generated lesson and its Mermaid block
    const metaRes = await app.request(`/api/trees/${treeId}/export/course-meta`);
    assert.equal(metaRes.status, 200);
    const metaJson = (await metaRes.json()) as {
      generatedLessonCount: number;
      totalLessonCount: number;
      mermaidBlocks: Array<{ key: string; code: string }>;
    };
    assert.equal(metaJson.generatedLessonCount, 1);
    assert.equal(metaJson.totalLessonCount, outlineJson.totalCount);
    assert.equal(metaJson.mermaidBlocks.length, 1);
    const mKey = metaJson.mermaidBlocks[0].key;

    // 3. Verify POST /export/course-html embeds sanitized SVG, offline KaTeX MathML, :::think, glossary, source chunk,
    //    and strictly EXCLUDES ungenerated outline, checkQuiz, and redTeamAudit!
    const maliciousSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40" onload="alert(1)"><script>evil()</script><rect width="100" height="40" fill="#EBF4EC"/><text x="10" y="24">OK_DIAGRAM</text></svg>';
    const htmlRes = await app.request(`/api/trees/${treeId}/export/course-html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mermaidSvgs: { [mKey]: maliciousSvg } }),
    });
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();

    assert.ok(html.includes('幂等键与超时重试边界'));
    assert.ok(html.includes('<math')); // offline KaTeX MathML
    assert.ok(html.includes('OK_DIAGRAM')); // embedded pre-rendered Mermaid SVG
    assert.equal(html.includes('evil()'), false); // <script> stripped
    assert.equal(html.includes('onload='), false); // inline event handler stripped
    assert.ok(html.includes('class="think-card"')); // :::think active recall fold card
    assert.ok(html.includes('class="gloss-term"')); // L1/L2 offline glossary tooltip
    assert.ok(html.includes(`data-chunk-id="${chunkRow.id}"`)); // offline [C1] source citation
    assert.ok(html.includes('防止重复扣款')); // embedded referenced source chunk text

    // Strictly excluded content checks!
    assert.equal(html.includes('UNGENERATED_OUTLINE_LESSON_TITLE'), false);
    assert.equal(html.includes('SECRET_QUIZ_SCENARIO_SHOULD_NOT_APPEAR'), false);
    assert.equal(html.includes('SECRET_QUIZ_EXPLANATION'), false);
    assert.equal(html.includes('SECRET_REDTEAM_SUMMARY_SHOULD_NOT_APPEAR'), false);
    assert.equal(html.includes('SECRET_REDTEAM_ISSUE_SHOULD_NOT_APPEAR'), false);
  });

  it('supports V5.3 Stage B Markdown Notebook CRUD, Text Quote Anchor matching, note_highlights, backup round-trip, and excludes notes from offline Course HTML', async () => {
    // 1. Pure Text Quote Anchor matcher unit tests
    const sampleDoc =
      '第一段提出幂等键保证重试安全。第二段再次提到幂等键用于支付去重。第三段总结：\n  超时   不等于失败。';
    // Disambiguate second occurrence of '幂等键' via prefix/suffix context
    const m2 = findTextQuoteMatch(sampleDoc, '幂等键', '第二段再次提到', '用于支付去重');
    assert.ok(m2);
    assert.equal(sampleDoc.slice(m2.start, m2.end), '幂等键');
    assert.equal(m2.start, sampleDoc.lastIndexOf('幂等键'));

    // Whitespace-normalized fallback across line break / extra spaces
    const mWs = findTextQuoteMatch(sampleDoc, '超时 不等于失败', '第三段总结：', '。');
    assert.ok(mWs);
    assert.equal(sampleDoc.slice(mWs.start, mWs.end), '超时   不等于失败');

    // Non-overlapping resolver drops overlapping shorter span
    const resolved = resolveNonOverlappingQuoteMatches(sampleDoc, [
      { id: 'h1', quoteText: '幂等键保证重试安全', prefixCtx: '第一段提出' },
      { id: 'h2', quoteText: '幂等键', prefixCtx: '第一段提出' },
      { id: 'h3', quoteText: '幂等键用于支付去重', prefixCtx: '第二段再次提到' },
    ]);
    assert.deepEqual(
      resolved.map((r) => r.id),
      ['h1', 'h3'],
    );

    // 2. Create a fresh test tree & verify default 《学习笔记》 auto-creation
    const treeRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: '笔记本系统验证树',
        rootGoal: '验证多篇 Markdown 笔记与划词高亮',
      }),
    });
    assert.equal(treeRes.status, 201);
    const createdTree = (await treeRes.json()) as { tree: { id: string } };
    const treeId = createdTree.tree.id;

    const list1Res = await app.request(`/api/trees/${treeId}/notes`);
    assert.equal(list1Res.status, 200);
    const list1 = (await list1Res.json()) as Array<{
      id: string;
      title: string;
      contentMd: string;
    }>;
    assert.equal(list1.length, 1);
    assert.equal(list1[0].title, '学习笔记');
    const note1Id = list1[0].id;

    // 3. Create 2nd note, rename & edit contentMd, export single note as .md
    const createNote2Res = await app.request(`/api/trees/${treeId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '踩坑复盘', contentMd: '## 初始记录\n' }),
    });
    assert.equal(createNote2Res.status, 201);
    const note2 = (await createNote2Res.json()) as { id: string; title: string };
    assert.equal(note2.title, '踩坑复盘');

    const secretNoteContent =
      '# 我的私密学习笔记\n\n> 幂等键保证重试安全\n\nSECRET_PRIVATE_NOTE_MUST_NOT_LEAK_TO_COURSE_HTML\n';
    const patchNote1Res = await app.request(`/api/notes/${note1Id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '第一性原理手记', contentMd: secretNoteContent }),
    });
    assert.equal(patchNote1Res.status, 200);
    const patchedNote1 = (await patchNote1Res.json()) as { title: string; contentMd: string };
    assert.equal(patchedNote1.title, '第一性原理手记');
    assert.equal(patchedNote1.contentMd, secretNoteContent);

    const exportMdRes = await app.request(`/api/notes/${note1Id}/export/markdown`);
    assert.equal(exportMdRes.status, 200);
    assert.ok((exportMdRes.headers.get('content-type') ?? '').includes('text/markdown'));
    assert.ok((exportMdRes.headers.get('content-disposition') ?? '').includes('.md'));
    const exportedMd = await exportMdRes.text();
    assert.ok(exportedMd.includes('SECRET_PRIVATE_NOTE_MUST_NOT_LEAK_TO_COURSE_HTML'));

    // 4. Create highlights, verify deduplication, filtering, and note-deletion SET NULL behavior
    const hl1Res = await app.request(`/api/trees/${treeId}/highlights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: note1Id,
        targetType: 'lesson',
        targetId: 'les_demo_hl',
        targetLabel: '微课《幂等键边界》',
        quoteText: '幂等键保证重试安全',
        prefixCtx: '第一段提出',
        suffixCtx: '。第二段',
      }),
    });
    assert.equal(hl1Res.status, 201);
    const hl1 = (await hl1Res.json()) as { id: string; noteId: string | null };
    assert.equal(hl1.noteId, note1Id);

    // Duplicate exact quote + context returns existing highlight instead of duplicating
    const hlDupRes = await app.request(`/api/trees/${treeId}/highlights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: note1Id,
        targetType: 'lesson',
        targetId: 'les_demo_hl',
        targetLabel: '微课《幂等键边界》',
        quoteText: '幂等键保证重试安全',
        prefixCtx: '第一段提出',
        suffixCtx: '。第二段',
      }),
    });
    assert.equal(hlDupRes.status, 200);
    const hlDup = (await hlDupRes.json()) as { id: string };
    assert.equal(hlDup.id, hl1.id);

    // Second highlight on digest linked to note2
    const hl2Res = await app.request(`/api/trees/${treeId}/highlights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: note2.id,
        targetType: 'digest',
        targetId: treeId,
        targetLabel: '核心观点总览',
        quoteText: '超时不等于失败',
      }),
    });
    assert.equal(hl2Res.status, 201);
    const hl2 = (await hl2Res.json()) as { id: string };

    // Filter by targetType=lesson returns only hl1
    const filteredHlRes = await app.request(
      `/api/trees/${treeId}/highlights?targetType=lesson&targetId=les_demo_hl`,
    );
    assert.equal(filteredHlRes.status, 200);
    const filteredHls = (await filteredHlRes.json()) as Array<{ id: string }>;
    assert.equal(filteredHls.length, 1);
    assert.equal(filteredHls[0].id, hl1.id);

    // Deleting note2 leaves hl2 intact with noteId=null (ON DELETE SET NULL)
    const delNote2Res = await app.request(`/api/notes/${note2.id}`, { method: 'DELETE' });
    assert.equal(delNote2Res.status, 200);
    const allHlAfterDelNote2 = (await (
      await app.request(`/api/trees/${treeId}/highlights`)
    ).json()) as Array<{ id: string; noteId: string | null }>;
    assert.equal(allHlAfterDelNote2.find((h) => h.id === hl2.id)?.noteId, null);

    // Delete hl2 explicitly
    const delHl2Res = await app.request(`/api/highlights/${hl2.id}`, { method: 'DELETE' });
    assert.equal(delHl2Res.status, 200);

    // 5. Verify offline Course Book HTML export strictly excludes tree_notes
    const courseHtmlRes = await app.request(`/api/trees/${treeId}/export/course-html`);
    assert.equal(courseHtmlRes.status, 200);
    const courseHtml = await courseHtmlRes.text();
    assert.equal(courseHtml.includes('SECRET_PRIVATE_NOTE_MUST_NOT_LEAK_TO_COURSE_HTML'), false);
    assert.equal(courseHtml.includes('第一性原理手记'), false);

    // 6. Backup JSON export/import round-trip preserves tree_notes & note_highlights
    const bakRes = await app.request('/api/backup/export');
    assert.equal(bakRes.status, 200);
    const bakJson = (await bakRes.json()) as {
      tables: {
        tree_notes: Array<{ id: string; title: string }>;
        note_highlights: Array<{ id: string; quote_text: string }>;
        settings?: unknown;
      };
    };
    assert.equal(bakJson.tables.settings, undefined);
    assert.ok(bakJson.tables.tree_notes.some((n) => n.id === note1Id && n.title === '第一性原理手记'));
    assert.ok(
      bakJson.tables.note_highlights.some((h) => h.id === hl1.id && h.quote_text === '幂等键保证重试安全'),
    );

    // Wipe note1 & hl1 via SQL, then restore via /api/backup/import (merge)
    const { db } = getDb();
    db.prepare('DELETE FROM note_highlights WHERE id = ?').run(hl1.id);
    db.prepare('DELETE FROM tree_notes WHERE id = ?').run(note1Id);

    const impRes = await app.request('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...bakJson, mode: 'merge' }),
    });
    assert.equal(impRes.status, 200);

    const restoredNotes = (await (
      await app.request(`/api/trees/${treeId}/notes`)
    ).json()) as Array<{ id: string; title: string; contentMd: string }>;
    assert.ok(restoredNotes.some((n) => n.id === note1Id && n.contentMd === secretNoteContent));
    const restoredHls = (await (
      await app.request(`/api/trees/${treeId}/highlights`)
    ).json()) as Array<{ id: string; noteId: string | null }>;
    assert.ok(restoredHls.some((h) => h.id === hl1.id && h.noteId === note1Id));
  });

  it('supports V5.4 3-tier generation modes, persistent generation_jobs with concurrency=2, sequential per-node lessons, pause/resume, failure retryOnly, restart recovery & dedup lock', async () => {
    const { db } = getDb();

    // 1. Create a tree with 2 trunks + 1 branch (no lessons yet)
    const createRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: '共识算法与副本状态机',
        title: '共识算法批量生成测试树',
        cognitiveLevel: 'intermediate',
        studyPace: 'compact',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { tree: { id: string } };
    const treeId = created.tree.id;

    const addNode = async (nodeType: 'trunk' | 'branch', title: string, parentId?: string) => {
      const r = await app.request(`/api/trees/${treeId}/nodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeType, title, summary: `${title} 核心机制`, parentId }),
      });
      assert.equal(r.status, 201);
      return ((await r.json()) as { id: string }).id;
    };

    const trunk1Id = await addNode('trunk', '日志复制与安全性质');
    const trunk2Id = await addNode('trunk', '选主超时与任期单调性');
    const branch1Id = await addNode('branch', '网络分区下的脑裂演练', trunk1Id);

    // Initial export course-meta shows missing syllabus nodes
    const metaBefore = (await (
      await app.request(`/api/trees/${treeId}/export/course-meta`)
    ).json()) as {
      generatedLessonCount: number;
      outlinedLessonCount: number;
      missingSyllabusNodeCount: number;
      totalStudyNodeCount: number;
    };
    assert.equal(metaBefore.totalStudyNodeCount, 3);
    assert.equal(metaBefore.missingSyllabusNodeCount, 3);
    assert.equal(metaBefore.generatedLessonCount, 0);

    // 2. Startup recovery test: orphan 'running' job recovers cleanly to 'paused' preserving checkpoint
    const orphanJobId = 'gjob_orphan_restart';
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO generation_jobs (
        id, tree_id, mode, status, phase, concurrency,
        total_nodes, outlined_nodes, total_lessons, completed_lessons,
        failed_count, skipped_count, failures_json, checkpoint_json, error_message,
        created_at, started_at, updated_at
      ) VALUES (?, ?, 'full_all', 'running', 'lessons', 2, 3, 1, 2, 1, 0, 0, '[]', ?, '', ?, ?, ?)`,
    ).run(
      orphanJobId,
      treeId,
      JSON.stringify({
        phase: 'lessons',
        nodeId: trunk1Id,
        nodeTitle: '日志复制与安全性质',
        lessonId: null,
        lessonTitle: '断点测试课时',
        updatedAt: now,
      }),
      now,
      now,
      now,
    );
    const recoveredCount = recoverInterruptedGenerationJobs(db);
    assert.ok(recoveredCount >= 1);
    const recoveredStatus = (await (
      await app.request(`/api/trees/${treeId}/generation-job`)
    ).json()) as {
      job: { id: string; status: string; errorMessage: string; lastCheckpoint: { lessonTitle: string } | null };
    };
    assert.equal(recoveredStatus.job.id, orphanJobId);
    assert.equal(recoveredStatus.job.status, 'paused');
    assert.ok(recoveredStatus.job.errorMessage.includes('重启'));
    assert.equal(recoveredStatus.job.lastCheckpoint?.lessonTitle, '断点测试课时');

    // Clean up synthetic orphan row before real job runs
    db.prepare('DELETE FROM generation_jobs WHERE id = ?').run(orphanJobId);

    // 3. Mode 'outline_all': builds syllabi for all 3 nodes without generating lesson bodies
    const outlineJobRes = await app.request(`/api/trees/${treeId}/generation-jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'outline_all', concurrency: 2 }),
    });
    assert.equal(outlineJobRes.status, 201);
    await waitForTreeGenerationJobIdle(treeId);

    const afterOutline = (await (
      await app.request(`/api/trees/${treeId}/generation-job`)
    ).json()) as {
      job: { status: string; mode: string; failedCount: number };
      coverage: {
        totalStudyNodes: number;
        outlinedNodes: number;
        missingSyllabusNodes: number;
        totalLessons: number;
        generatedLessons: number;
        outlinedLessons: number;
      };
    };
    assert.equal(afterOutline.job.mode, 'outline_all');
    assert.equal(afterOutline.job.status, 'completed');
    assert.equal(afterOutline.job.failedCount, 0);
    assert.equal(afterOutline.coverage.outlinedNodes, 3);
    assert.equal(afterOutline.coverage.missingSyllabusNodes, 0);
    assert.ok(afterOutline.coverage.totalLessons >= 3);
    assert.equal(afterOutline.coverage.generatedLessons, 0);
    assert.equal(afterOutline.coverage.outlinedLessons, afterOutline.coverage.totalLessons);

    // Add a second outlined lesson on trunk1 to explicitly verify strict sequential order within same node
    const extraLesRes = await app.request(`/api/nodes/${trunk1Id}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '日志冲突回滚与提交点推进', goal: '验证同节点串行顺序' }),
    });
    assert.equal(extraLesRes.status, 201);

    const trunk1Lessons = (await (
      await app.request(`/api/nodes/${trunk1Id}/lessons`)
    ).json()) as Array<{ id: string; sortOrder: number }>;
    assert.ok(trunk1Lessons.length >= 2);
    const trunk2Lessons = (await (
      await app.request(`/api/nodes/${trunk2Id}/lessons`)
    ).json()) as Array<{ id: string; sortOrder: number }>;
    const failTargetLessonId = trunk2Lessons[0].id;

    // 4. Mode 'full_all' with concurrency=2, sequential per-node verification & failure injection + retryOnly
    const perNodeOrder: Record<string, number[]> = {};
    const generatedLessonCalls: string[] = [];
    let activeNow = 0;
    let maxObservedConcurrency = 0;
    let shouldFailTarget = true;

    try {
      __setGenerationJobExecutorsForTests({
        retryDelayMs: 5,
        maxRetries: 1,
        generateSyllabus: (d, nid, o) => generateNodeSyllabusById(d, nid, o),
        generateLesson: async (d, lid, o) => {
          activeNow += 1;
          maxObservedConcurrency = Math.max(maxObservedConcurrency, activeNow);
          try {
            await new Promise((r) => setTimeout(r, 12));
            generatedLessonCalls.push(lid);
            if (shouldFailTarget && lid === failTargetLessonId) {
              throw new Error('模拟上游 429 限流错误');
            }
            const res = await generateLessonById(d, lid, o);
            const arr = perNodeOrder[res.lesson.nodeId] ?? [];
            arr.push(res.lesson.sortOrder);
            perNodeOrder[res.lesson.nodeId] = arr;
            return res;
          } finally {
            activeNow -= 1;
          }
        },
      });

      const fullJobRes = await app.request(`/api/trees/${treeId}/generation-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'full_all', concurrency: 2 }),
      });
      assert.equal(fullJobRes.status, 201);
      const { job: startedFullJob } = (await fullJobRes.json()) as { job: { id: string } };
      await waitForTreeGenerationJobIdle(treeId);

      // Verify concurrency cap <= 2 and strict sequential sortOrder within trunk1
      assert.ok(maxObservedConcurrency <= 2);
      assert.ok(maxObservedConcurrency >= 2, 'should run multiple nodes concurrently');
      const t1Orders = perNodeOrder[trunk1Id] ?? [];
      assert.ok(t1Orders.length >= 2);
      for (let i = 1; i < t1Orders.length; i++) {
        assert.ok(t1Orders[i] > t1Orders[i - 1], 'lessons inside same node must execute sequentially');
      }

      const afterPartial = (await (
        await app.request(`/api/trees/${treeId}/generation-job`)
      ).json()) as {
        job: {
          id: string;
          status: string;
          failedCount: number;
          failures: Array<{ lessonId: string | null; error: string; attempts: number }>;
          lastCheckpoint: { nodeId: string | null } | null;
        };
        coverage: { outlinedLessons: number; generatedLessons: number; totalLessons: number };
      };
      assert.equal(afterPartial.job.status, 'completed_with_errors');
      assert.equal(afterPartial.job.failedCount, 1);
      assert.equal(afterPartial.job.failures[0].lessonId, failTargetLessonId);
      assert.equal(afterPartial.job.failures[0].attempts, 2);
      assert.ok(afterPartial.job.failures[0].error.includes('429'));
      assert.ok(afterPartial.job.lastCheckpoint?.nodeId);
      assert.equal(afterPartial.coverage.outlinedLessons, 1);

      // Now clear fault and call resume with retryOnly: true -> ONLY the failed lesson runs!
      shouldFailTarget = false;
      const callsBeforeRetry = generatedLessonCalls.length;
      const retryRes = await app.request(
        `/api/trees/${treeId}/generation-jobs/${startedFullJob.id}/resume`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retryOnly: true }),
        },
      );
      assert.equal(retryRes.status, 200);
      await waitForTreeGenerationJobIdle(treeId);

      const retriedCalls = generatedLessonCalls.slice(callsBeforeRetry);
      assert.deepEqual(retriedCalls, [failTargetLessonId]);

      const afterRetry = (await (
        await app.request(`/api/trees/${treeId}/generation-job`)
      ).json()) as {
        job: { status: string; failedCount: number; failures: unknown[] };
        coverage: { outlinedLessons: number; generatedLessons: number; totalLessons: number };
      };
      assert.equal(afterRetry.job.status, 'completed');
      assert.equal(afterRetry.job.failedCount, 0);
      assert.equal(afterRetry.job.failures.length, 0);
      assert.equal(afterRetry.coverage.outlinedLessons, 0);
      assert.equal(afterRetry.coverage.generatedLessons, afterRetry.coverage.totalLessons);

      // Verify course-meta now reflects 0 remaining work and HTML does not leak generation_jobs
      const metaAfter = (await (
        await app.request(`/api/trees/${treeId}/export/course-meta`)
      ).json()) as {
        generatedLessonCount: number;
        outlinedLessonCount: number;
        missingSyllabusNodeCount: number;
      };
      assert.equal(metaAfter.outlinedLessonCount, 0);
      assert.equal(metaAfter.missingSyllabusNodeCount, 0);
      assert.equal(metaAfter.generatedLessonCount, afterRetry.coverage.totalLessons);

      // 5. Pause & Resume idempotency test on a fresh tree
      const pTreeRes = await app.request('/api/trees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: '暂停恢复测试', title: '暂停恢复测试树' }),
      });
      const pTreeId = ((await pTreeRes.json()) as { tree: { id: string } }).tree.id;
      const pNodeRes = await app.request(`/api/trees/${pTreeId}/nodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeType: 'trunk', title: '单节点多课时暂停验证' }),
      });
      const pNodeId = ((await pNodeRes.json()) as { id: string }).id;
      for (const t of ['课时一', '课时二', '课时三']) {
        await app.request(`/api/nodes/${pNodeId}/lessons`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: t }),
        });
      }

      const pauseExecIds: string[] = [];
      let pausedTriggered = false;
      let pauseJobId = '';
      __setGenerationJobExecutorsForTests({
        retryDelayMs: 5,
        maxRetries: 0,
        generateSyllabus: (d, nid, o) => generateNodeSyllabusById(d, nid, o),
        generateLesson: async (d, lid, o) => {
          await new Promise((r) => setTimeout(r, 12));
          pauseExecIds.push(lid);
          const res = await generateLessonById(d, lid, o);
          if (!pausedTriggered) {
            pausedTriggered = true;
            const latestRow = d
              .prepare('SELECT id FROM generation_jobs WHERE tree_id = ? ORDER BY created_at DESC LIMIT 1')
              .get(pTreeId) as { id: string } | undefined;
            const targetId = pauseJobId || latestRow?.id || '';
            if (targetId) {
              await app.request(`/api/trees/${pTreeId}/generation-jobs/${targetId}/pause`, {
                method: 'POST',
              });
            }
          }
          return res;
        },
      });

      const startPRes = await app.request(`/api/trees/${pTreeId}/generation-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'full_all', concurrency: 1 }),
      });
      pauseJobId = ((await startPRes.json()) as { job: { id: string } }).job.id;
      await waitForTreeGenerationJobIdle(pTreeId);

      const pausedState = (await (
        await app.request(`/api/trees/${pTreeId}/generation-job`)
      ).json()) as {
        job: { status: string; lastCheckpoint: { lessonTitle: string } | null };
        coverage: { generatedLessons: number; outlinedLessons: number };
      };
      assert.equal(pausedState.job.status, 'paused');
      assert.equal(pausedState.coverage.generatedLessons, 1);
      assert.equal(pausedState.coverage.outlinedLessons, 2);
      assert.equal(pausedState.job.lastCheckpoint?.lessonTitle, '课时一');

      // Resume from checkpoint -> only generates remaining 2 lessons (total calls === 3, zero duplicates)
      const resumePRes = await app.request(
        `/api/trees/${pTreeId}/generation-jobs/${pauseJobId}/resume`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      assert.equal(resumePRes.status, 200);
      await waitForTreeGenerationJobIdle(pTreeId);
      assert.equal(pauseExecIds.length, 3);
      assert.equal(new Set(pauseExecIds).size, 3);
    } finally {
      __setGenerationJobExecutorsForTests(null);
    }

    // 6. In-flight deduplication lock: concurrent calls on same lessonId share one generation write
    const [dedupA, dedupB] = await Promise.all([
      app.request(`/api/lessons/${branch1Id ? trunk1Lessons[0].id : failTargetLessonId}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useWebSearch: false }),
      }),
      app.request(`/api/lessons/${branch1Id ? trunk1Lessons[0].id : failTargetLessonId}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useWebSearch: false }),
      }),
    ]);
    assert.equal(dedupA.status, 200);
    assert.equal(dedupB.status, 200);
    const dedupJsonA = (await dedupA.json()) as { lesson: { updatedAt: string } };
    const dedupJsonB = (await dedupB.json()) as { lesson: { updatedAt: string } };
    assert.equal(dedupJsonA.lesson.updatedAt, dedupJsonB.lesson.updatedAt);

    // 7. End-to-end creation triggers: sources/create-tree (outline_all) & study/quickstart (full_all)
    const srcCreateRes = await app.request('/api/sources/create-tree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '批量精读触发测试',
        rawText:
          '第一性原理要求回到物理边界与基础约束。对于软件工程来说，数据一致性、延迟预算与失败恢复构成了系统的三大支柱。拆解复杂架构时，应先界定不变式，再评估不同取舍方案的隐性代价，而不是机械套用行业流行模板。',
        studyPace: 'compact',
        generationMode: 'outline_all',
      }),
    });
    assert.equal(srcCreateRes.status, 201);
    const srcCreated = (await srcCreateRes.json()) as {
      detail: { tree: { id: string } };
      generationJob: { id: string; mode: string } | null;
    };
    assert.ok(srcCreated.generationJob);
    assert.equal(srcCreated.generationJob.mode, 'outline_all');
    await waitForTreeGenerationJobIdle(srcCreated.detail.tree.id);
    const srcJobDone = (await (
      await app.request(`/api/trees/${srcCreated.detail.tree.id}/generation-job`)
    ).json()) as { job: { status: string }; coverage: { missingSyllabusNodes: number } };
    assert.equal(srcJobDone.job.status, 'completed');
    assert.equal(srcJobDone.coverage.missingSyllabusNodes, 0);

    const qsCreateRes = await app.request('/api/study/quickstart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '半小时快速搞懂 CORS 跨域机制与预检请求',
        studyPace: 'compact',
        generationMode: 'full_all',
        useWebSearch: false,
      }),
    });
    assert.equal(qsCreateRes.status, 201);
    const qsCreated = (await qsCreateRes.json()) as {
      detail: { tree: { id: string } };
      generationJob: { id: string; mode: string } | null;
    };
    assert.ok(qsCreated.generationJob);
    assert.equal(qsCreated.generationJob.mode, 'full_all');
    await waitForTreeGenerationJobIdle(qsCreated.detail.tree.id);
    const qsJobDone = (await (
      await app.request(`/api/trees/${qsCreated.detail.tree.id}/generation-job`)
    ).json()) as {
      job: { status: string };
      coverage: { missingSyllabusNodes: number; outlinedLessons: number; generatedLessons: number };
    };
    assert.equal(qsJobDone.job.status, 'completed');
    assert.equal(qsJobDone.coverage.missingSyllabusNodes, 0);
    assert.equal(qsJobDone.coverage.outlinedLessons, 0);
    assert.ok(qsJobDone.coverage.generatedLessons >= 1);
  });

  it('aborts hung SSE streams via idleTimeoutMs, recovers hung batch lessons via Watchdog timeout, and immediately aborts on cancel', async () => {
    // 1. Direct readSSELines idle timeout test on a stalled ReadableStream that emits 1 chunk then hangs forever
    let abortedReason = '';
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"hello":"world"}\n\n'));
        // Never closes -> simulates half-open upstream TCP connection!
      },
    });
    const received: string[] = [];
    await assert.rejects(
      () =>
        readSSELines(stalledStream, (d) => received.push(d), {
          idleTimeoutMs: 35,
          onTimeoutAbort: (reason) => {
            abortedReason = reason;
          },
        }),
      /空闲断流|无响应/,
    );
    assert.deepEqual(received, ['{"hello":"world"}']);
    assert.ok(abortedReason.includes('无响应'));

    // 1b. SSE ": keep-alive" comment lines must NOT reset firstDataTimeoutMs (prevents DeepSeek queue heartbeat trap!)
    let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
    const keepAliveOnlyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode(': keep-alive\n\n'));
        keepAliveTimer = setInterval(() => {
          try {
            controller.enqueue(enc.encode(': keep-alive\n\n'));
          } catch {
            if (keepAliveTimer) clearInterval(keepAliveTimer);
          }
        }, 12);
      },
      cancel() {
        if (keepAliveTimer) clearInterval(keepAliveTimer);
      },
    });
    let firstDataAbortReason = '';
    try {
      await assert.rejects(
        () =>
          readSSELines(keepAliveOnlyStream, () => {}, {
            firstDataTimeoutMs: 45,
            idleTimeoutMs: 35,
            onTimeoutAbort: (reason) => {
              firstDataAbortReason = reason;
            },
          }),
        /首字超时|无响应/,
      );
      assert.ok(firstDataAbortReason.includes('首字超时'));
    } finally {
      if (keepAliveTimer) clearInterval(keepAliveTimer);
    }

    // 2. Generation job Watchdog timeout isolates a hung lesson so healthy lessons still finish
    const tRes = await app.request('/api/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: '超时隔离验证', title: '超时隔离验证树' }),
    });
    const treeId = ((await tRes.json()) as { tree: { id: string } }).tree.id;

    const addNode = async (title: string) => {
      const r = await app.request(`/api/trees/${treeId}/nodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeType: 'trunk', title }),
      });
      return ((await r.json()) as { id: string }).id;
    };
    const n1 = await addNode('卡死节点');
    const n2 = await addNode('健康节点');

    const l1 = ((await (
      await app.request(`/api/nodes/${n1}/lessons`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '会挂死的课时' }),
      })
    ).json()) as { id: string }).id;
    const l2 = ((await (
      await app.request(`/api/nodes/${n2}/lessons`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '正常完成的课时' }),
      })
    ).json()) as { id: string }).id;

    let hungSignalAbortedCount = 0;
    try {
      __setGenerationJobExecutorsForTests({
        retryDelayMs: 5,
        maxRetries: 1,
        lessonTimeoutMs: 40,
        generateSyllabus: (d, nid, o) => generateNodeSyllabusById(d, nid, o),
        generateLesson: async (d, lid, o) => {
          if (lid === l1) {
            return await new Promise((_, reject) => {
              o.signal?.addEventListener(
                'abort',
                () => {
                  hungSignalAbortedCount += 1;
                  reject(new Error('模拟挂死请求已收到中止信号'));
                },
                { once: true },
              );
            });
          }
          return generateLessonById(d, lid, o);
        },
      });

      const startRes = await app.request(`/api/trees/${treeId}/generation-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'full_all', concurrency: 2 }),
      });
      assert.equal(startRes.status, 201);
      await waitForTreeGenerationJobIdle(treeId);

      const status = (await (
        await app.request(`/api/trees/${treeId}/generation-job`)
      ).json()) as {
        job: { status: string; failedCount: number; failures: Array<{ lessonId: string; error: string }> };
        coverage: { generatedLessons: number; outlinedLessons: number };
      };
      assert.equal(status.job.status, 'completed_with_errors');
      assert.equal(status.job.failedCount, 1);
      assert.equal(status.job.failures[0].lessonId, l1);
      assert.equal(hungSignalAbortedCount, 2); // initial + 1 retry both received abort signal!
      assert.equal(status.coverage.generatedLessons, 1); // l2 completed cleanly despite l1 hanging!
      assert.equal(status.coverage.outlinedLessons, 1);

      // 3. Cancel immediately aborts a hung lesson without waiting for lessonTimeoutMs (10s)
      let cancelAbortSeen = false;
      __setGenerationJobExecutorsForTests({
        retryDelayMs: 5,
        maxRetries: 0,
        lessonTimeoutMs: 10_000,
        generateSyllabus: (d, nid, o) => generateNodeSyllabusById(d, nid, o),
        generateLesson: async (_d, _lid, o) =>
          await new Promise((_, reject) => {
            o.signal?.addEventListener(
              'abort',
              () => {
                cancelAbortSeen = true;
                reject(new Error('canceled'));
              },
              { once: true },
            );
          }),
      });

      const job2Res = await app.request(`/api/trees/${treeId}/generation-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'full_all', concurrency: 2 }),
      });
      const job2Id = ((await job2Res.json()) as { job: { id: string } }).job.id;
      await new Promise((r) => setTimeout(r, 15));

      const t0 = Date.now();
      const cancelRes = await app.request(`/api/trees/${treeId}/generation-jobs/${job2Id}/cancel`, {
        method: 'POST',
      });
      assert.equal(cancelRes.status, 200);
      await waitForTreeGenerationJobIdle(treeId);
      const elapsed = Date.now() - t0;

      assert.equal(cancelAbortSeen, true);
      assert.ok(elapsed < 1000, `cancel should abort immediately, took ${elapsed}ms`);
      const afterCancel = (await (
        await app.request(`/api/trees/${treeId}/generation-job`)
      ).json()) as { job: { status: string } };
      assert.equal(afterCancel.job.status, 'cancelled');
    } finally {
      __setGenerationJobExecutorsForTests(null);
    }
  });

  it('supports DeepSeek native deepseek_web_search SSE, DeepSeek Search API key reuse, DashScope sources, search bug fixes, and /api/settings/test-search', async () => {
    const origFetch = globalThis.fetch;
    const capturedCalls: Array<{ url: string; body: Record<string, unknown> | null }> = [];

    const makeSseResponse = (chunks: string[]) => {
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const ch of chunks) controller.enqueue(enc.encode(ch));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const baseSettings: AISettingsInternal = {
      provider: 'openai_compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'mock-deepseek-key-1234',
      model: 'deepseek-flash',
      pruningModel: '',
      whisperBaseUrl: '',
      whisperApiKey: '',
      whisperModel: 'whisper-1',
      userProfile: '',
      webSearchEnabled: false, // deliberately false to verify single-call override works!
      searchMode: 'auto',
      nativeSearchStyle: 'auto',
      searchModel: 'custom-native-model',
      searchApiProvider: 'none',
      searchApiKey: '',
      defaultLessonLevel: 'beginner',
    };

    try {
      // 1. DeepSeek native SSE web search with keep-alive, flat annotations, and server_tool_calls sources
      // Also verifies webSearchEnabled: false does NOT block explicit useWebSearch: true!
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
        capturedCalls.push({ url, body });

        if (url.includes('/v1/tools/search')) {
          return new Response(
            JSON.stringify({
              type: 'text',
              results: [
                {
                  title: 'DeepSeek Search API 文档',
                  url: 'https://api-docs.deepseek.com/guides/search_api',
                  summary: 'DeepSeek 官方独立搜索接口，支持文本与图片检索。',
                  rerank_score: 2.6,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url.includes('dashscope.aliyuncs.com')) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '百炼联网精讲内容' } }],
              search_info: {
                search_results: [
                  { title: '阿里云百炼文档', url: 'https://help.aliyun.com/zh/model-studio/' },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (body && Array.isArray(body.tools)) {
          const isNoSearchPrompt = JSON.stringify(body.messages).includes('NO_SEARCH_TRIGGER');
          if (isNoSearchPrompt) {
            return makeSseResponse([
              'data: {"choices":[{"delta":{"content":"基础概念无需联网"}}]}\n\n',
              'data: [DONE]\n\n',
            ]);
          }
          return makeSseResponse([
            ': keep-alive\n\n',
            'data: {"choices":[{"delta":{"content":"DeepSeek V4.1 支持原生联网"}}]}\n\n',
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content: '与引用输出。',
                    annotations: [
                      {
                        url: 'https://api-docs.deepseek.com/guides/web_tools',
                        title: 'Web Tools | DeepSeek API Docs',
                        start_index: 0,
                        end_index: 20,
                      },
                    ],
                    server_tool_calls: [
                      {
                        step: 1,
                        calls: [
                          {
                            type: 'deepseek_web_search',
                            kind: 'search',
                            sources: [
                              {
                                url: 'https://api-docs.deepseek.com/guides/web_tools',
                                title: 'Web Tools | DeepSeek API Docs',
                              },
                              {
                                url: 'https://api-docs.deepseek.com/quick_start/pricing',
                                title: 'Models & Pricing',
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }

        // Standard completeOnce streaming response
        return makeSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: `模型:${String(body?.model)}` } }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      }) as typeof fetch;

      // 1a. Explicit useWebSearch=true works even when settings.webSearchEnabled=false, and uses searchModel
      const dsRes = await completeWithSearch({
        settings: baseSettings,
        useWebSearch: true,
        searchQuery: 'DeepSeek Web Tools',
        systemPrompt: 'sys',
        userPrompt: '查询 DeepSeek 联网文档',
      });
      assert.equal(dsRes.usedWebSearch, true);
      assert.equal(dsRes.text, 'DeepSeek V4.1 支持原生联网与引用输出。');
      assert.equal(dsRes.citations.length, 2);
      assert.equal(dsRes.citations[0].url, 'https://api-docs.deepseek.com/guides/web_tools');
      assert.equal(dsRes.citations[1].url, 'https://api-docs.deepseek.com/quick_start/pricing');
      assert.ok(dsRes.searchNote.includes('DeepSeek 原生联网'));
      assert.equal(capturedCalls[0].body?.stream, true);
      assert.equal(capturedCalls[0].body?.model, 'custom-native-model');
      assert.deepEqual(capturedCalls[0].body?.tools, [
        { type: 'deepseek_web_search', name: 'deepseek_web_search' },
      ]);

      // 1b. Honest usedWebSearch=false when DeepSeek model decides no search was needed
      const noSearchRes = await completeWithSearch({
        settings: { ...baseSettings, searchModel: '' },
        useWebSearch: true,
        searchQuery: '1+1',
        systemPrompt: 'sys',
        userPrompt: 'NO_SEARCH_TRIGGER',
      });
      assert.equal(noSearchRes.usedWebSearch, false);
      assert.equal(noSearchRes.citations.length, 0);
      assert.ok(noSearchRes.searchNote.includes('无需额外联网检索'));

      // 2. When useWebSearch=false OR searchMode='off', searchModel must NOT override main settings.model
      const offCallRes = await completeWithSearch({
        settings: baseSettings,
        useWebSearch: false,
        searchQuery: 'ignored',
        systemPrompt: 'sys',
        userPrompt: '离线讲义',
      });
      assert.equal(offCallRes.usedWebSearch, false);
      assert.equal(offCallRes.text, '模型:deepseek-flash');

      const globalOffRes = await completeWithSearch({
        settings: { ...baseSettings, webSearchEnabled: true, searchMode: 'off' },
        useWebSearch: true,
        searchQuery: 'ignored',
        systemPrompt: 'sys',
        userPrompt: '全局关闭',
      });
      assert.equal(globalOffRes.usedWebSearch, false);
      assert.equal(globalOffRes.text, '模型:deepseek-flash');
      assert.ok(globalOffRes.searchNote.includes('全局关闭'));

      // 3. DashScope enable_search sends search_options.enable_source=true and extracts search_info citations
      capturedCalls.length = 0;
      const dashRes = await completeWithSearch({
        settings: {
          ...baseSettings,
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          model: 'qwen-plus',
          searchModel: '',
        },
        useWebSearch: true,
        searchQuery: '百炼联网',
        systemPrompt: 'sys',
        userPrompt: '百炼最新模型',
      });
      assert.equal(dashRes.usedWebSearch, true);
      assert.equal(dashRes.citations.length, 1);
      assert.equal(dashRes.citations[0].url, 'https://help.aliyun.com/zh/model-studio/');
      assert.equal(capturedCalls[0].body?.enable_search, true);
      assert.deepEqual(capturedCalls[0].body?.search_options, { enable_source: true });

      // 4. DeepSeek Search API with empty searchApiKey automatically reuses main DeepSeek apiKey & uses main model
      capturedCalls.length = 0;
      const dsSearchApiRes = await completeWithSearch({
        settings: {
          ...baseSettings,
          searchMode: 'search_api',
          searchApiProvider: 'deepseek',
          searchApiKey: '',
        },
        useWebSearch: true,
        searchQuery: 'DeepSeek Search API',
        systemPrompt: 'sys',
        userPrompt: '介绍 DeepSeek Search API',
      });
      assert.equal(dsSearchApiRes.usedWebSearch, true);
      assert.equal(dsSearchApiRes.citations.length, 1);
      assert.equal(dsSearchApiRes.citations[0].url, 'https://api-docs.deepseek.com/guides/search_api');
      assert.equal(dsSearchApiRes.text, '模型:deepseek-flash'); // uses main model, NOT searchModel!
      assert.ok(capturedCalls[0].url.includes('/v1/tools/search'));

      // 5. /api/settings/test-search endpoint + __CLEAR__ for searchApiKey
      await app.request('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'mock-deepseek-live-9999',
          model: 'deepseek-flash',
          searchMode: 'off',
          searchApiProvider: 'bocha',
          searchApiKey: 'mock-bocha-key-8888',
        }),
      });
      const testOffRes = await app.request('/api/settings/test-search', { method: 'POST' });
      assert.equal(testOffRes.status, 400);
      const testOffBody = (await testOffRes.json()) as { ok: boolean; error: string };
      assert.equal(testOffBody.ok, false);
      assert.ok(testOffBody.error.includes('全局关闭'));

      // Clear searchApiKey via __CLEAR__ and test DeepSeek native search via /api/settings/test-search
      const clearRes = await app.request('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          searchMode: 'auto',
          searchApiProvider: 'none',
          searchApiKey: '__CLEAR__',
          searchModel: '',
        }),
      });
      assert.equal(clearRes.status, 200);
      const clearedPub = (await clearRes.json()) as { hasSearchApiKey: boolean };
      assert.equal(clearedPub.hasSearchApiKey, false);

      const testNativeRes = await app.request('/api/settings/test-search', { method: 'POST' });
      assert.equal(testNativeRes.status, 200);
      const testNativeBody = (await testNativeRes.json()) as {
        ok: boolean;
        usedWebSearch: boolean;
        citationCount: number;
        strategyLabel: string;
      };
      assert.equal(testNativeBody.ok, true);
      assert.equal(testNativeBody.usedWebSearch, true);
      assert.equal(testNativeBody.citationCount, 2);
      assert.ok(testNativeBody.strategyLabel.includes('DeepSeek'));
    } finally {
      globalThis.fetch = origFetch;
      // Restore offline test state (no apiKey)
      getDb().db.prepare("DELETE FROM settings WHERE key IN ('apiKey', 'searchApiKey')").run();
    }
  });
});
