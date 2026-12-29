import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { extractText } from 'unpdf';
import type { SourceFormat } from '../../shared/types.js';

const execFileAsync = promisify(execFile);

export interface ParsedSection {
  chapterTitle: string;
  locationLabel: string;
  text: string;
}

export interface ParsedSourceDoc {
  title: string;
  titleConfidence: 'high' | 'low';
  format: SourceFormat;
  sourceRef: string;
  sections: ParsedSection[];
  totalChars: number;
  warning?: string;
}

const GENERIC_PLACEHOLDER_TITLES = new Set([
  '微信公众平台',
  '微信',
  '知乎',
  '知乎专栏',
  '知乎 - 有问题，就会有答案',
  '今日头条',
  '小红书',
  '微博',
  '掘金',
  '稀土掘金',
  '博客园',
  '简书',
  '少数派',
  '首页',
  '主页',
  '登录',
  '验证',
  '环境异常',
  '访问受限',
  '未命名',
  '未命名文档',
  '未命名精读资料',
  '待提炼精读资料',
  '粘贴的精读正文',
  '新建文本文档',
  '新建 Microsoft Word 文档',
  '文档',
  '扫描件',
  'untitled',
  'document',
  'index',
  'home',
  '404',
  '403',
  'not found',
  'access denied',
  'just a moment...',
  'attention required',
]);

/**
 * Strips common web platform suffixes (e.g. " - 知乎", " | 掘金", "_微信公众平台")
 * and redundant copy/version tags from extracted titles.
 */
export function cleanExtractedTitle(raw: string): string {
  let t = cleanPlainText(raw).replace(/\s+/g, ' ').trim();
  // Strip common site suffixes like "文章标题 - 知乎", "文章标题 | 少数派", "文章标题_CSDN博客"
  t = t
    .replace(
      /\s*[-–—|_·]\s*(知乎专栏|知乎|微信公众平台|微信公众号|稀土掘金|掘金|少数派|简书|博客园|CSDN博客|CSDN|36氪|虎嗅网?|人人都是产品经理|InfoQ|Medium|Substack|GitHub|Wikipedia|维基百科|百度百科|思否|SegmentFault|OSCHINA|开源中国|今日头条|小红书|哔哩哔哩|bilibili).*$/i,
      '',
    )
    .replace(/^Microsoft\s+Word\s*[-–—]\s*/i, '')
    .replace(/\.(html?|pdf|docx?|md|markdown|txt|epub|mobi|azw3)$/i, '')
    .trim();
  return t.slice(0, 64).trim();
}

export function cleanFileBaseName(baseName: string): string {
  return cleanExtractedTitle(baseName)
    .replace(/^\d{6,14}[-_\s]+/, '') // leading date/timestamp prefix like 20261227_
    .replace(/\s*\(\d+\)$/, '') // browser duplicate copy suffix like " (1)"
    .replace(/[-_\s]+(?:final|v\d+(?:\.\d+)?|copy|副本|终稿|最新)$/i, '')
    .trim();
}

/**
 * Returns true if a title is a bare domain, URL, generic platform name,
 * machine-generated filename, or internal placeholder that AI should replace.
 */
export function isPlaceholderOrBareTitle(raw: string): boolean {
  const t = raw.trim();
  if (!t) return true;
  const lower = t.toLowerCase();
  if (GENERIC_PLACEHOLDER_TITLES.has(t) || GENERIC_PLACEHOLDER_TITLES.has(lower)) return true;
  // Bare URL or hostname (e.g. mp.weixin.qq.com, https://example.com/foo)
  if (/^https?:\/\//i.test(t)) return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]+)?(\/.*)?$/i.test(t)) return true;
  // Multi-doc auto placeholder ("xxx 等 2 份资料精读")
  if (/等\s*\d+\s*份资料精读$/.test(t)) return true;
  // Pure digits, hex/UUID, or machine-like filenames (IMG_1234, doc1, file_01, download, 1738291042)
  if (/^[\d\s\-_.:/]+$/.test(t)) return true;
  if (/^[0-9a-f]{8,}$/i.test(t)) return true;
  if (/^(?:img|doc|file|pdf|book|note|paper|article|download|export|temp|tmp|scan|untitled|document|新建文档|新建文件|未命名)[-_ ]*\d*$/i.test(t)) {
    return true;
  }
  // Too short (< 2 CJK chars or < 3 ASCII chars)
  const cjkCount = (t.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  if (cjkCount === 0 && t.replace(/[^a-z0-9]/gi, '').length < 3) return true;
  if (cjkCount > 0 && t.replace(/\s/g, '').length < 2) return true;
  return false;
}

function assessTitleConfidence(title: string): 'high' | 'low' {
  return isPlaceholderOrBareTitle(title) ? 'low' : 'high';
}

function extractFirstLineTitleCandidate(text: string): string | null {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^#{1,3}\s+/, '').replace(/[*_`]/g, '').trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const first = cleanExtractedTitle(lines[0]);
  if (first.length < 3 || first.length > 36) return null;
  if (/[。！？；.!?;]$/.test(first)) return null;
  if (/^(?:[-*•\d]+[.)、\s]|https?:\/\/|作者[:：]|来源[:：]|日期[:：]|时间[:：])/i.test(first)) {
    return null;
  }
  if (isPlaceholderOrBareTitle(first)) return null;
  return first;
}

export interface SourceChunkDraft {
  chunkIndex: number;
  chapterTitle: string;
  locationLabel: string;
  content: string;
}

const TARGET_CHUNK_CHARS = 2200;
const HARD_SAFETY_MAX_CHUNKS = 3000;

function computeAdaptiveChunkTarget(totalChars: number): number {
  if (totalChars > 800_000) return 4500;
  if (totalChars > 350_000) return 3200;
  return TARGET_CHUNK_CHARS;
}

/**
 * Removes balanced <tag>...</tag> blocks safely even when nested (e.g. nested <nav>, <aside>, <footer>).
 */
function stripBalancedTags(html: string, tagNames: string[]): string {
  let out = html;
  for (const tag of tagNames) {
    const tokenRe = new RegExp(`<(\\/)?${tag}\\b([^>]*)>`, 'gi');
    let result = '';
    let lastIdx = 0;
    let depth = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(out)) !== null) {
      const isClose = Boolean(m[1]);
      const isSelfClosing = !isClose && /\/\s*$/.test(m[2]);
      if (isSelfClosing) {
        if (depth === 0) {
          result += out.slice(lastIdx, m.index);
          lastIdx = tokenRe.lastIndex;
        }
        continue;
      }
      if (!isClose) {
        if (depth === 0) {
          result += out.slice(lastIdx, m.index);
        }
        depth++;
      } else if (depth > 0) {
        depth--;
        if (depth === 0) {
          lastIdx = tokenRe.lastIndex;
        }
      }
    }
    if (depth === 0) {
      result += out.slice(lastIdx);
    }
    out = result;
  }
  return out;
}

/**
 * Extracts all top-level balanced inner blocks for a given HTML tag (e.g. all <article> or <main> blocks).
 */
function extractBalancedTagBlocks(html: string, tagName: string): string[] {
  const blocks: string[] = [];
  const tokenRe = new RegExp(`<(\\/)?${tagName}\\b([^>]*)>`, 'gi');
  let depth = 0;
  let contentStart = -1;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const isClose = Boolean(m[1]);
    const isSelfClosing = !isClose && /\/\s*$/.test(m[2]);
    if (isSelfClosing) continue;
    if (!isClose) {
      if (depth === 0) contentStart = tokenRe.lastIndex;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && contentStart >= 0) {
        blocks.push(html.slice(contentStart, m.index));
        contentStart = -1;
      }
    }
  }
  return blocks;
}

/**
 * Extracts balanced inner HTML of elements matching a semantic container attribute (works across
 * any website: documentation sites, blogs, Wikipedia, GitHub, Medium/Substack, Zhihu, WeChat, etc.).
 */
function extractBalancedContainerByAttr(html: string, attrRe: RegExp): string[] {
  const blocks: string[] = [];
  const openRe = /<(div|section|article|main)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(html)) !== null) {
    const tagName = m[1].toLowerCase();
    const attrs = m[2];
    if (/\/\s*$/.test(attrs)) continue;
    if (!attrRe.test(attrs)) continue;

    // Scan forward with balanced depth for this specific tagName
    const innerStart = openRe.lastIndex;
    const tagRe = new RegExp(`<(\\/)?${tagName}\\b([^>]*)>`, 'gi');
    tagRe.lastIndex = innerStart;
    let depth = 1;
    let tm: RegExpExecArray | null;
    while ((tm = tagRe.exec(html)) !== null) {
      const isClose = Boolean(tm[1]);
      const isSelf = !isClose && /\/\s*$/.test(tm[2]);
      if (isSelf) continue;
      if (!isClose) depth++;
      else depth--;
      if (depth === 0) {
        blocks.push(html.slice(innerStart, tm.index));
        openRe.lastIndex = tagRe.lastIndex;
        break;
      }
    }
  }
  return blocks;
}

/**
 * General-purpose HTML main-body extractor:
 * Works across arbitrary web pages (blogs, docs, wikis, multi-article pages, newsletters, WeChat,
 * static HTML files) while enforcing a recall guard against the cleaned <body> so real prose is
 * never silently truncated.
 */
export function extractMainHtmlContent(rawHtml: string): string {
  const withoutGlobalNoise = stripBalancedTags(rawHtml, [
    'script',
    'style',
    'noscript',
    'template',
    'svg',
    'canvas',
    'iframe',
    'form',
  ]);

  const bodyBlocks = extractBalancedTagBlocks(withoutGlobalNoise, 'body');
  const bodyHtml = bodyBlocks.length > 0 ? bodyBlocks.join('\n') : withoutGlobalNoise;
  const cleanedBody = stripBalancedTags(bodyHtml, ['nav', 'footer', 'aside']);
  const bodyPlainLen = htmlToPlainText(cleanedBody).length;

  const semanticContainers = extractBalancedContainerByAttr(
    bodyHtml,
    /(?:\bid\s*=\s*["'](?:js_content|mw-content-text|article-content|main-content|content|post-content|doc-content)["']|\brole\s*=\s*["']main["']|\bclass\s*=\s*["'][^"']*\b(?:markdown-body|article-content|article-body|post-content|entry-content|rich_media_content|Post-RichTextContainer|RichContent-inner|prose|doc-content|theme-doc-markdown)\b[^"']*["'])/i,
  );
  const mainBlocks = extractBalancedTagBlocks(bodyHtml, 'main');
  const articleBlocks = extractBalancedTagBlocks(bodyHtml, 'article');

  const candidates: Array<{ html: string; plainLen: number; priority: number }> = [];
  const pushCandidate = (blocks: string[], priority: number) => {
    if (blocks.length === 0) return;
    const joined = stripBalancedTags(blocks.join('\n\n'), ['nav', 'footer', 'aside']);
    const plainLen = htmlToPlainText(joined).length;
    if (plainLen >= 180) {
      candidates.push({ html: joined, plainLen, priority });
    }
  };

  pushCandidate(semanticContainers, 3);
  pushCandidate(mainBlocks, 2);
  pushCandidate(articleBlocks, 1);

  // Recall safety guard: only pick a semantic container if it preserves a real share of page body
  // (avoids picking a tiny teaser <article> card when full prose lives in sibling containers).
  const valid = candidates.filter((c) => bodyPlainLen === 0 || c.plainLen >= bodyPlainLen * 0.35);
  if (valid.length > 0) {
    // Prefer whichever valid container captures the richest body text; break near-ties by semantic priority
    valid.sort((a, b) => {
      const ratio = b.plainLen / Math.max(1, a.plainLen);
      if (ratio > 1.25) return 1;
      if (ratio < 0.8) return -1;
      return b.priority - a.priority;
    });
    return valid[0].html;
  }

  return cleanedBody;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function cleanPlainText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToPlainText(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return cleanPlainText(decodeHtmlEntities(stripped).replace(/[ \t]{2,}/g, ' '));
}

function splitHtmlByHeadings(html: string, fallbackTitle: string): ParsedSection[] {
  const cleaned = stripBalancedTags(html, [
    'script',
    'style',
    'noscript',
    'template',
    'svg',
    'nav',
    'footer',
    'aside',
    'form',
  ]);

  const headingRegex = /<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi;
  const matches: Array<{ title: string; index: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = headingRegex.exec(cleaned)) !== null) {
    const t = cleanPlainText(decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ''))).slice(0, 80);
    if (t) {
      matches.push({ title: t, index: m.index, end: m.index + m[0].length });
    }
  }

  if (matches.length === 0) {
    const text = htmlToPlainText(cleaned);
    return text ? [{ chapterTitle: fallbackTitle, locationLabel: '全文', text }] : [];
  }

  const sections: ParsedSection[] = [];
  if (matches[0].index > 20) {
    const intro = htmlToPlainText(cleaned.slice(0, matches[0].index));
    if (intro.length >= 25) {
      sections.push({ chapterTitle: '导言 / 前言', locationLabel: '前言', text: intro });
    }
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
    const body = htmlToPlainText(cleaned.slice(cur.end, nextStart));
    if (body.length >= 15) {
      sections.push({
        chapterTitle: cur.title,
        locationLabel: `第 ${sections.length + 1} 节`,
        text: body,
      });
    }
  }

  if (sections.length === 0) {
    const text = htmlToPlainText(cleaned);
    return text ? [{ chapterTitle: fallbackTitle, locationLabel: '全文', text }] : [];
  }
  return sections;
}

export function parseMarkdownOrText(
  rawText: string,
  title: string,
  format: 'md' | 'txt' | 'text',
  sourceRef: string,
): ParsedSourceDoc {
  const cleaned = cleanPlainText(rawText);
  if (!cleaned) {
    throw new Error(`文件「${title}」内容为空`);
  }

  const lines = cleaned.split('\n');
  const sections: ParsedSection[] = [];
  let curTitle = title;
  let buf: string[] = [];

  const isHeading = (line: string): string | null => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 90) return null;
    if (format === 'md') {
      const md = trimmed.match(/^#{1,3}\s+(.+)$/);
      if (md) return md[1].replace(/[*_`]/g, '').trim();
    }
    const ch = trimmed.match(
      /^(第[一二三四五六七八九十百千万0-9]+[章节回部篇][\s：:.、-].*|第[一二三四五六七八九十百千万0-9]+[章节回部篇]|Chapter\s+\d+.*|Part\s+[0-9IVX]+.*)$/i,
    );
    if (ch) return ch[1].trim();
    return null;
  };

  const flush = () => {
    const txt = cleanPlainText(buf.join('\n'));
    if (txt.length >= 15) {
      sections.push({
        chapterTitle: curTitle,
        locationLabel: `第 ${sections.length + 1} 节`,
        text: txt,
      });
    }
    buf = [];
  };

  for (const line of lines) {
    const h = isHeading(line);
    if (h) {
      flush();
      curTitle = h.slice(0, 72);
    } else {
      buf.push(line);
    }
  }
  flush();

  if (sections.length === 0) {
    sections.push({ chapterTitle: title, locationLabel: '全文', text: cleaned });
  }

  let finalTitle = cleanFileBaseName(title);
  let titleConfidence = assessTitleConfidence(finalTitle);

  if (format === 'md') {
    const h1 = lines.find((l) => /^#\s+.+/.test(l.trim()));
    if (h1) {
      const h1Clean = cleanExtractedTitle(h1.replace(/^#\s+/, '').replace(/[*_`]/g, ''));
      if (!isPlaceholderOrBareTitle(h1Clean)) {
        finalTitle = h1Clean;
        titleConfidence = 'high';
      }
    }
  } else if (format === 'text' || titleConfidence === 'low') {
    const firstLine = extractFirstLineTitleCandidate(cleaned);
    if (firstLine) {
      finalTitle = firstLine;
      titleConfidence = 'high';
    } else if (format === 'text') {
      finalTitle = '待提炼精读资料';
      titleConfidence = 'low';
    }
  }
  if (!finalTitle) {
    finalTitle = '待提炼精读资料';
    titleConfidence = 'low';
  }

  return {
    title: finalTitle,
    titleConfidence,
    format,
    sourceRef,
    sections,
    totalChars: cleaned.length,
  };
}

export async function parsePdfBuffer(
  buffer: Buffer,
  title: string,
  sourceRef: string,
): Promise<ParsedSourceDoc> {
  const res = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages: string[] = Array.isArray(res.text)
    ? res.text.map((p) => cleanPlainText(String(p ?? '')))
    : [cleanPlainText(String(res.text ?? ''))];

  const nonEmptyPages = pages
    .map((text, idx) => ({ pageNo: idx + 1, text }))
    .filter((p) => p.text.length > 0);

  if (nonEmptyPages.length === 0) {
    throw new Error(
      `PDF「${title}」未提取到可用文字（可能是纯图片扫描件，建议先做 OCR 或粘贴正文）。`,
    );
  }

  // Group pages into balanced ~2200-char sections while preserving exact page range labels
  const sections: ParsedSection[] = [];
  let acc = '';
  let startPage = nonEmptyPages[0].pageNo;
  let endPage = startPage;

  const flush = () => {
    if (!acc.trim()) return;
    const label = startPage === endPage ? `第 ${startPage} 页` : `第 ${startPage}–${endPage} 页`;
    const firstLine = acc
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 4 && l.length <= 50);
    sections.push({
      chapterTitle: firstLine ? `${label} · ${firstLine}` : label,
      locationLabel: label,
      text: cleanPlainText(acc),
    });
    acc = '';
  };

  for (const p of nonEmptyPages) {
    if (acc && acc.length + p.text.length > TARGET_CHUNK_CHARS) {
      flush();
      startPage = p.pageNo;
    }
    if (!acc) startPage = p.pageNo;
    endPage = p.pageNo;
    acc += (acc ? '\n\n' : '') + p.text;
  }
  flush();

  const totalChars = sections.reduce((sum, s) => sum + s.text.length, 0);
  let finalTitle = cleanFileBaseName(title);
  let titleConfidence = assessTitleConfidence(finalTitle);
  if (titleConfidence === 'low') {
    const firstLine = extractFirstLineTitleCandidate(nonEmptyPages[0].text);
    if (firstLine) {
      finalTitle = firstLine;
      titleConfidence = 'high';
    }
  }
  return {
    title: finalTitle || title,
    titleConfidence,
    format: 'pdf',
    sourceRef,
    sections,
    totalChars,
  };
}

export async function parseDocxBuffer(
  buffer: Buffer,
  title: string,
  sourceRef: string,
): Promise<ParsedSourceDoc> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const sections = splitHtmlByHeadings(html, title);
  const totalChars = sections.reduce((sum, s) => sum + s.text.length, 0);
  if (totalChars < 10) {
    throw new Error(`Word 文档「${title}」未提取到有效文字内容。`);
  }
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h1Clean = h1Match
    ? cleanExtractedTitle(decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, '')))
    : '';
  const cleanedName = cleanFileBaseName(title);
  let finalTitle = cleanedName;
  let titleConfidence = assessTitleConfidence(cleanedName);
  if (h1Clean && !isPlaceholderOrBareTitle(h1Clean) && (titleConfidence === 'low' || h1Clean.length <= 40)) {
    finalTitle = titleConfidence === 'high' ? cleanedName : h1Clean;
    titleConfidence = 'high';
  }
  return {
    title: finalTitle || title,
    titleConfidence,
    format: 'docx',
    sourceRef,
    sections,
    totalChars,
  };
}

function resolveZipPath(baseDir: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split('#')[0].split('?')[0]);
  if (!baseDir) return cleanHref.replace(/^\/+/, '');
  return path.posix.normalize(path.posix.join(baseDir, cleanHref)).replace(/^\/+/, '');
}

export async function parseEpubBuffer(
  buffer: Buffer,
  fallbackTitle: string,
  sourceRef: string,
): Promise<ParsedSourceDoc> {
  const zip = await JSZip.loadAsync(buffer);
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) {
    throw new Error(`EPUB「${fallbackTitle}」缺少 container.xml，文件可能已损坏。`);
  }
  const containerXml = await containerFile.async('string');
  const opfMatch = containerXml.match(/full-path=["']([^"']+)["']/i);
  if (!opfMatch) {
    throw new Error(`EPUB「${fallbackTitle}」未找到 OPF 目录文件。`);
  }
  const opfPath = opfMatch[1];
  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath);
  const opfFile = zip.file(opfPath);
  if (!opfFile) {
    throw new Error(`EPUB「${fallbackTitle}」无法读取 OPF 清单：${opfPath}`);
  }
  const opfXml = await opfFile.async('string');

  // Book title
  const dcTitleMatch = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
  const dcClean = dcTitleMatch
    ? cleanExtractedTitle(decodeHtmlEntities(dcTitleMatch[1].replace(/<[^>]+>/g, '')))
    : '';
  const fbClean = cleanFileBaseName(fallbackTitle);
  const bookTitle = !isPlaceholderOrBareTitle(dcClean)
    ? dcClean
    : !isPlaceholderOrBareTitle(fbClean)
      ? fbClean
      : dcClean || fbClean || fallbackTitle;

  // Manifest id -> { href, properties, mediaType }
  const manifest = new Map<string, { href: string; properties: string; mediaType: string }>();
  const itemRegex = /<item\b([^>]+)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRegex.exec(opfXml)) !== null) {
    const attrs = im[1];
    const idM = attrs.match(/\bid=["']([^"']+)["']/i);
    const hrefM = attrs.match(/\bhref=["']([^"']+)["']/i);
    const propM = attrs.match(/\bproperties=["']([^"']+)["']/i);
    const mtM = attrs.match(/\bmedia-type=["']([^"']+)["']/i);
    if (idM && hrefM) {
      manifest.set(idM[1], {
        href: hrefM[1],
        properties: propM?.[1] ?? '',
        mediaType: mtM?.[1] ?? '',
      });
    }
  }

  // Parse TOC (EPUB3 nav or EPUB2 toc.ncx) for real chapter titles
  const tocMap = new Map<string, string>();
  for (const [, entry] of manifest.entries()) {
    if (entry.properties.includes('nav') || entry.mediaType.includes('ncx') || entry.href.endsWith('.ncx')) {
      const tocPath = resolveZipPath(opfDir, entry.href);
      const tocFile = zip.file(tocPath);
      if (!tocFile) continue;
      const tocXml = await tocFile.async('string');
      const tocDir = path.posix.dirname(tocPath) === '.' ? '' : path.posix.dirname(tocPath);

      // EPUB3 <a href="...">Title</a>
      const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let am: RegExpExecArray | null;
      while ((am = aRe.exec(tocXml)) !== null) {
        const key = resolveZipPath(tocDir, am[1]);
        const label = cleanPlainText(decodeHtmlEntities(am[2].replace(/<[^>]+>/g, ''))).slice(0, 72);
        if (label && !tocMap.has(key)) tocMap.set(key, label);
      }

      // EPUB2 <navPoint> ... <text>Title</text> ... <content src="..."/>
      const npRe = /<navPoint[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content[^>]*src=["']([^"']+)["']/gi;
      let nm: RegExpExecArray | null;
      while ((nm = npRe.exec(tocXml)) !== null) {
        const label = cleanPlainText(decodeHtmlEntities(nm[1].replace(/<[^>]+>/g, ''))).slice(0, 72);
        const key = resolveZipPath(tocDir, nm[2]);
        if (label && !tocMap.has(key)) tocMap.set(key, label);
      }
    }
  }

  // Walk spine itemrefs in reading order
  const spineIds: string[] = [];
  const irRe = /<itemref\b[^>]*idref=["']([^"']+)["'][^>]*\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = irRe.exec(opfXml)) !== null) {
    spineIds.push(sm[1]);
  }

  const sections: ParsedSection[] = [];
  let chapterIdx = 0;

  for (const idref of spineIds) {
    const item = manifest.get(idref);
    if (!item) continue;
    const fullPath = resolveZipPath(opfDir, item.href);
    const file = zip.file(fullPath);
    if (!file) continue;
    const html = await file.async('string');
    const plain = htmlToPlainText(html);
    if (plain.length < 30) continue;

    chapterIdx++;
    const hMatch = html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const hTitle = hMatch
      ? cleanPlainText(decodeHtmlEntities(hMatch[1].replace(/<[^>]+>/g, ''))).slice(0, 72)
      : '';
    const chapterTitle = tocMap.get(fullPath) || hTitle || `第 ${chapterIdx} 章`;
    sections.push({
      chapterTitle,
      locationLabel: `第 ${chapterIdx} 章`,
      text: plain,
    });
  }

  const totalChars = sections.reduce((sum, s) => sum + s.text.length, 0);
  if (totalChars < 20) {
    throw new Error(`EPUB「${bookTitle}」未提取到可读文本（请检查是否为图片版电子书或已加密）。`);
  }

  return {
    title: bookTitle,
    titleConfidence: assessTitleConfidence(bookTitle),
    format: 'epub',
    sourceRef,
    sections,
    totalChars,
  };
}

function decompressPalmDocLz77(data: Buffer): Buffer {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    const b = data[i++];
    if (b === 0) {
      out.push(0);
    } else if (b >= 1 && b <= 8) {
      for (let k = 0; k < b && i < data.length; k++) out.push(data[i++]);
    } else if (b <= 0x7f) {
      out.push(b);
    } else if (b >= 0xc0) {
      out.push(0x20, b ^ 0x80);
    } else {
      // LZ77 back-reference (0x80..0xbf)
      if (i >= data.length) break;
      const next = data[i++];
      const combined = (b << 8) | next;
      const dist = (combined >> 3) & 0x07ff;
      const len = (combined & 0x07) + 3;
      if (dist === 0 || dist > out.length) continue;
      for (let k = 0; k < len; k++) {
        out.push(out[out.length - dist]);
      }
    }
  }
  return Buffer.from(out);
}

async function findCalibreConvert(): Promise<string | null> {
  const macPath = '/Applications/calibre.app/Contents/MacOS/ebook-convert';
  if (fs.existsSync(macPath)) return macPath;
  try {
    const { stdout } = await execFileAsync('which', ['ebook-convert'], { timeout: 2000 });
    const bin = stdout.trim();
    return bin || null;
  } catch {
    return null;
  }
}

export async function parseMobiOrAzw3Buffer(
  buffer: Buffer,
  fallbackTitle: string,
  format: 'mobi' | 'azw3',
  sourceRef: string,
): Promise<ParsedSourceDoc> {
  // 1. Inspect PalmDB + PalmDOC header for DRM encryption check first!
  if (buffer.length < 96) {
    throw new Error(`电子书「${fallbackTitle}」文件过小或格式无效。`);
  }
  const numRecords = buffer.readUInt16BE(76);
  if (numRecords < 2 || 78 + numRecords * 8 > buffer.length) {
    throw new Error(`电子书「${fallbackTitle}」不是合法的 MOBI/AZW3 PalmDB 格式。`);
  }

  const recordOffsets: number[] = [];
  for (let i = 0; i < numRecords; i++) {
    recordOffsets.push(buffer.readUInt32BE(78 + i * 8));
  }
  const rec0Start = recordOffsets[0];
  const rec0End = recordOffsets[1] ?? buffer.length;
  const rec0 = buffer.subarray(rec0Start, rec0End);

  if (rec0.length < 16) {
    throw new Error(`电子书「${fallbackTitle}」文件头损坏。`);
  }
  const compression = rec0.readUInt16BE(0);
  const textRecordCount = rec0.readUInt16BE(8);
  const encryptionType = rec0.readUInt16BE(12);

  if (encryptionType !== 0) {
    throw new Error(
      `《${fallbackTitle}》带有 Kindle DRM 加密保护，本地工具无法解密读取。请优先使用无加密的 EPUB 或 PDF 版本。`,
    );
  }

  // 2. If Calibre's ebook-convert is installed locally, convert losslessly to EPUB for 100% TOC/chapter fidelity!
  const calibreBin = await findCalibreConvert();
  if (calibreBin) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-ebook-'));
    const inPath = path.join(tmpDir, `input.${format}`);
    const outPath = path.join(tmpDir, 'output.epub');
    try {
      fs.writeFileSync(inPath, buffer);
      await execFileAsync(calibreBin, [inPath, outPath], { timeout: 35000 });
      const epubBuf = fs.readFileSync(outPath);
      const doc = await parseEpubBuffer(epubBuf, fallbackTitle, sourceRef);
      return { ...doc, format };
    } catch {
      // fall through to built-in pure-TS parser
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 3. Built-in pure-TypeScript PalmDOC (uncompressed=1 or LZ77=2) extractor
  if (compression !== 1 && compression !== 2) {
    throw new Error(
      `《${fallbackTitle}》使用了专有 Huff/CDIC 高级压缩（类型 ${compression}），本机未检测到 Calibre。推荐转为 EPUB 或 PDF 后上传以获得完整章节精读体验。`,
    );
  }

  // Extract UTF-8/CP1252 text records
  const chunks: Buffer[] = [];
  const maxRec = Math.min(textRecordCount, numRecords - 1);
  for (let i = 1; i <= maxRec; i++) {
    const start = recordOffsets[i];
    const end = i + 1 < recordOffsets.length ? recordOffsets[i + 1] : buffer.length;
    if (start >= buffer.length || end <= start) continue;
    const rawRec = buffer.subarray(start, Math.min(end, buffer.length));
    chunks.push(compression === 2 ? decompressPalmDocLz77(rawRec) : rawRec);
  }

  const combinedHtml = Buffer.concat(chunks).toString('utf-8');
  const sections = splitHtmlByHeadings(combinedHtml, fallbackTitle);
  const totalChars = sections.reduce((sum, s) => sum + s.text.length, 0);
  if (totalChars < 20) {
    throw new Error(
      `《${fallbackTitle}》未能提取到可读正文，建议转为 EPUB 或 PDF 后重新上传。`,
    );
  }

  const cleanedFallback = cleanFileBaseName(fallbackTitle) || fallbackTitle;
  return {
    title: cleanedFallback,
    titleConfidence: assessTitleConfidence(cleanedFallback),
    format,
    sourceRef,
    sections,
    totalChars,
    warning:
      '已使用内置纯文本解析器提取该 MOBI/AZW3 电子书（如遇章节识别不够细，推荐转为 EPUB 以获取原书完整目录）。',
  };
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h === '::1' ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    h.startsWith('0.')
  ) {
    return true;
  }
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

export function extractSmartHtmlTitle(
  html: string,
  fallback: string,
): { title: string; titleConfidence: 'high' | 'low' } {
  const candidates: string[] = [];

  // 1. WeChat official article heading (#activity-name / rich_media_title)
  const wxHeading =
    html.match(/<h1[^>]*id=["']activity-name["'][^>]*>([\s\S]*?)<\/h1>/i) ??
    html.match(/<h1[^>]*class=["'][^"']*rich_media_title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
  if (wxHeading?.[1]) {
    candidates.push(decodeHtmlEntities(wxHeading[1].replace(/<[^>]+>/g, '')));
  }

  // 2. WeChat JS var msg_title = '...' or window.msg_title = '...'
  const wxJsTitle = html.match(/(?:var|window\.)\s*msg_title\s*=\s*['"]([^'"\n]+)['"]/i);
  if (wxJsTitle?.[1]) {
    candidates.push(decodeHtmlEntities(wxJsTitle[1]));
  }

  // 3. OpenGraph / Twitter card meta title
  const ogTitle =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i) ??
    html.match(/<meta[^>]+name=["']twitter:title["'][^>]+content=["']([^"']+)["']/i);
  if (ogTitle?.[1]) {
    candidates.push(decodeHtmlEntities(ogTitle[1]));
  }

  // 4. Standard HTML <title> (preferred over chapter <h1> when non-generic, after stripping site suffixes)
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleTag?.[1]) {
    candidates.push(decodeHtmlEntities(titleTag[1].replace(/<[^>]+>/g, '')));
  }

  // 5. Fallback to first <h1> in main/article/body when <title> is missing or generic
  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match?.[1]) {
    const h1Text = decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ''));
    if (h1Text.trim().length >= 3 && h1Text.trim().length <= 68) {
      candidates.push(h1Text);
    }
  }

  // 6. Fallback filename / hostname
  candidates.push(cleanFileBaseName(fallback));

  for (const raw of candidates) {
    const cleaned = cleanExtractedTitle(raw);
    if (cleaned && !isPlaceholderOrBareTitle(cleaned)) {
      return { title: cleaned, titleConfidence: 'high' };
    }
  }

  const fallbackClean = cleanFileBaseName(fallback) || fallback;
  return {
    title: fallbackClean || '待提炼精读资料',
    titleConfidence: 'low',
  };
}

export async function parseWebUrl(urlStr: string): Promise<ParsedSourceDoc> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlStr.trim());
  } catch {
    throw new Error(`无效的网址：${urlStr}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`仅支持 http/https 链接：${urlStr}`);
  }
  if (isBlockedPrivateHost(parsedUrl.hostname)) {
    throw new Error(`出于安全限制，不允许抓取本机或内网地址：${parsedUrl.hostname}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  let res: Response;
  let contentType = '';
  let rawBytes: Buffer;
  try {
    res = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,text/markdown,text/plain,application/pdf;q=0.9,*/*;q=0.8',
      },
    });
    if (!res.ok) {
      throw new Error(`网页返回状态码 ${res.status}`);
    }
    contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    rawBytes = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw new Error(
      `抓取网页失败（${parsedUrl.hostname}）：${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
  }

  const urlBaseName = path.posix.basename(parsedUrl.pathname || '') || parsedUrl.hostname;

  // Support direct PDF URLs (e.g. arXiv papers, technical whitepapers)
  if (
    contentType.includes('application/pdf') ||
    (parsedUrl.pathname.toLowerCase().endsWith('.pdf') &&
      rawBytes.subarray(0, 5).toString('ascii') === '%PDF-')
  ) {
    return parsePdfBuffer(rawBytes, urlBaseName.replace(/\.pdf$/i, '') || parsedUrl.hostname, parsedUrl.toString());
  }

  const rawText = rawBytes.toString('utf-8');

  // Support direct Markdown / plain-text URLs (e.g. GitHub raw README / RFC .txt) without HTML-stripping code
  const looksLikeHtml = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(rawText);
  if (
    !looksLikeHtml &&
    (contentType.includes('text/markdown') ||
      contentType.includes('text/plain') ||
      /\.(md|markdown|txt)$/i.test(parsedUrl.pathname))
  ) {
    const isMd = contentType.includes('markdown') || /\.(md|markdown)$/i.test(parsedUrl.pathname);
    return parseMarkdownOrText(
      rawText,
      urlBaseName.replace(/\.(md|markdown|txt)$/i, '') || parsedUrl.hostname,
      isMd ? 'md' : 'txt',
      parsedUrl.toString(),
    );
  }

  const html = rawText;
  const { title, titleConfidence } = extractSmartHtmlTitle(html, parsedUrl.hostname);
  const candidate = extractMainHtmlContent(html);

  const sections = splitHtmlByHeadings(candidate, title);
  const totalChars = sections.reduce((sum, s) => sum + s.text.length, 0);
  if (totalChars < 40) {
    throw new Error(
      `未能从 ${parsedUrl.hostname} 提取到正文（可能需要登录或纯前端渲染，建议复制全文粘贴）。`,
    );
  }

  return {
    title,
    titleConfidence,
    format: 'url',
    sourceRef: parsedUrl.toString(),
    sections,
    totalChars,
  };
}

export function parseHtmlBuffer(
  buffer: Buffer,
  fallbackTitle: string,
  sourceRef: string,
): ParsedSourceDoc {
  const html = buffer.toString('utf-8');
  const { title, titleConfidence } = extractSmartHtmlTitle(html, fallbackTitle);
  const candidate = extractMainHtmlContent(html);

  const sections = splitHtmlByHeadings(candidate, title);
  const totalChars = sections.reduce((sum, s) => sum + s.text.length, 0);
  if (totalChars < 20) {
    throw new Error(`HTML 文件「${fallbackTitle}」未提取到可读正文内容。`);
  }

  return {
    title,
    titleConfidence,
    format: 'html',
    sourceRef,
    sections,
    totalChars,
  };
}

export async function parseUploadedFile(
  fileName: string,
  buffer: Buffer,
): Promise<ParsedSourceDoc> {
  const ext = path.extname(fileName).toLowerCase();
  const baseTitle = path.basename(fileName, ext).trim() || fileName;

  if (ext === '.html' || ext === '.htm') {
    return parseHtmlBuffer(buffer, baseTitle, fileName);
  }
  if (ext === '.pdf') {
    return parsePdfBuffer(buffer, baseTitle, fileName);
  }
  if (ext === '.docx') {
    return parseDocxBuffer(buffer, baseTitle, fileName);
  }
  if (ext === '.doc') {
    throw new Error(`「${fileName}」是旧版 .doc 二进制格式，请在 Word/WPS 中另存为 .docx 后上传。`);
  }
  if (ext === '.epub') {
    return parseEpubBuffer(buffer, baseTitle, fileName);
  }
  if (ext === '.mobi' || ext === '.azw3') {
    return parseMobiOrAzw3Buffer(buffer, baseTitle, ext === '.mobi' ? 'mobi' : 'azw3', fileName);
  }
  if (ext === '.md' || ext === '.markdown') {
    return parseMarkdownOrText(buffer.toString('utf-8'), baseTitle, 'md', fileName);
  }
  if (ext === '.txt' || ext === '.text') {
    return parseMarkdownOrText(buffer.toString('utf-8'), baseTitle, 'txt', fileName);
  }
  throw new Error(
    `暂不支持文件格式「${ext || '未知'}」。支持：HTML(.html/.htm) / PDF / Word(.docx) / Markdown(.md) / TXT / EPUB / 无加密 MOBI·AZW3。`,
  );
}

export function chunkParsedDoc(doc: ParsedSourceDoc): SourceChunkDraft[] {
  const out: SourceChunkDraft[] = [];
  const chunkTarget = computeAdaptiveChunkTarget(doc.totalChars);

  for (const sec of doc.sections) {
    const text = cleanPlainText(sec.text);
    if (!text) continue;

    if (text.length <= chunkTarget + 300) {
      out.push({
        chunkIndex: out.length,
        chapterTitle: sec.chapterTitle,
        locationLabel: sec.locationLabel,
        content: text,
      });
    } else {
      // Split large chapters cleanly along paragraph boundaries (100% lossless)
      const paras = text.split(/\n{2,}/);
      let acc = '';
      let part = 1;

      const pushAcc = () => {
        if (!acc.trim()) return;
        out.push({
          chunkIndex: out.length,
          chapterTitle: sec.chapterTitle,
          locationLabel: `${sec.locationLabel} · 节选 ${part}`,
          content: acc.trim(),
        });
        part++;
        acc = '';
      };

      for (const p of paras) {
        if (p.length > chunkTarget) {
          if (acc) pushAcc();
          for (let offset = 0; offset < p.length; offset += chunkTarget) {
            out.push({
              chunkIndex: out.length,
              chapterTitle: sec.chapterTitle,
              locationLabel: `${sec.locationLabel} · 节选 ${part}`,
              content: p.slice(offset, offset + chunkTarget).trim(),
            });
            part++;
            if (out.length >= HARD_SAFETY_MAX_CHUNKS) break;
          }
        } else if (acc.length + p.length + 2 > chunkTarget) {
          pushAcc();
          acc = p;
        } else {
          acc += (acc ? '\n\n' : '') + p;
        }
        if (out.length >= HARD_SAFETY_MAX_CHUNKS) break;
      }
      pushAcc();
    }

    if (out.length >= HARD_SAFETY_MAX_CHUNKS) break;
  }

  return out;
}
