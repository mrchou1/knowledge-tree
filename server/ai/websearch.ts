import type { LessonCitation, SearchApiProvider } from '../../shared/types.js';

export async function runExternalWebSearch(
  provider: SearchApiProvider,
  apiKey: string,
  query: string,
  maxResults = 5,
  parentSignal?: AbortSignal,
): Promise<LessonCitation[]> {
  const key = apiKey.trim();
  const q = query.trim();
  if (!key || !q || provider === 'none') return [];
  if (parentSignal?.aborted) {
    throw new Error('联网搜索已取消');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('外部搜索请求超时（超过 20 秒）')), 20_000);
  const onParentAbort = () => {
    const raw = parentSignal?.reason;
    const msg =
      raw instanceof Error ? raw.message : typeof raw === 'string' && raw ? raw : '联网搜索已取消';
    controller.abort(new Error(msg));
  };
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    if (provider === 'deepseek') {
      const res = await fetch('https://api.deepseek.com/v1/tools/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          query: q,
          type: 'text',
          count: maxResults,
          need_content: false,
        }),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`DeepSeek Search API 返回 ${res.status}: ${txt.slice(0, 160)}`);
      }
      const data = (await res.json()) as {
        results?: Array<{
          title?: string;
          url?: string;
          summary?: string;
          snippet?: string;
        }>;
      };
      return (data.results ?? [])
        .filter((r) => r.url)
        .slice(0, maxResults)
        .map((r) => ({
          title: (r.title ?? r.url ?? '参考来源').trim(),
          url: String(r.url),
          snippet: (r.summary || r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 420),
        }));
    }

    if (provider === 'tavily') {
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          api_key: key,
          query: q,
          search_depth: 'basic',
          max_results: maxResults,
          include_answer: false,
        }),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`Tavily 返回 ${res.status}: ${txt.slice(0, 140)}`);
      }
      const data = (await res.json()) as {
        results?: Array<{ title?: string; url?: string; content?: string }>;
      };
      return (data.results ?? [])
        .filter((r) => r.url)
        .slice(0, maxResults)
        .map((r) => ({
          title: (r.title ?? r.url ?? '参考来源').trim(),
          url: String(r.url),
          snippet: (r.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 420),
        }));
    }

    if (provider === 'bocha') {
      const res = await fetch('https://api.bochaai.com/v1/web-search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          query: q,
          freshness: 'noLimit',
          summary: true,
          count: maxResults,
        }),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`博查搜索返回 ${res.status}: ${txt.slice(0, 140)}`);
      }
      const data = (await res.json()) as {
        data?: {
          webPages?: {
            value?: Array<{ name?: string; url?: string; summary?: string; snippet?: string }>;
          };
        };
      };
      const items = data.data?.webPages?.value ?? [];
      return items
        .filter((r) => r.url)
        .slice(0, maxResults)
        .map((r) => ({
          title: (r.name ?? r.url ?? '参考来源').trim(),
          url: String(r.url),
          snippet: (r.summary || r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 420),
        }));
    }

    if (provider === 'brave') {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${maxResults}`;
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': key,
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`Brave Search 返回 ${res.status}: ${txt.slice(0, 140)}`);
      }
      const data = (await res.json()) as {
        web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
      };
      return (data.web?.results ?? [])
        .filter((r) => r.url)
        .slice(0, maxResults)
        .map((r) => ({
          title: (r.title ?? r.url ?? '参考来源').trim(),
          url: String(r.url),
          snippet: (r.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 420),
        }));
    }

    return [];
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

export function formatCitationsForPrompt(citations: LessonCitation[]): string {
  if (citations.length === 0) return '';
  return (
    '\n【本次联网检索到的实时一手参考资料（请优先吸收其中事实、标准与最新术语，不要照抄）】\n' +
    citations
      .map(
        (c, i) =>
          `[${i + 1}] ${c.title}\n    URL: ${c.url}\n    摘要: ${c.snippet || '（无摘要）'}`,
      )
      .join('\n')
  );
}
