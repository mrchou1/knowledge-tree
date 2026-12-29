import type { DatabaseSync } from 'node:sqlite';
import {
  normalizeLessonLevel,
  type AISettingsPublic,
  type AISettingsUpdate,
  type LessonCitation,
  type LessonLevel,
  type NativeSearchStyle,
  type ProviderType,
  type SearchApiProvider,
  type SearchMode,
  type SearchTestResult,
} from '../../shared/types.js';
import { formatCitationsForPrompt, runExternalWebSearch } from './websearch.js';

export interface AISettingsInternal {
  provider: ProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  pruningModel: string;
  whisperBaseUrl: string;
  whisperApiKey: string;
  whisperModel: string;
  userProfile: string;
  webSearchEnabled: boolean;
  searchMode: SearchMode;
  nativeSearchStyle: NativeSearchStyle;
  searchModel: string;
  searchApiProvider: SearchApiProvider;
  searchApiKey: string;
  defaultLessonLevel: LessonLevel;
}

const DEFAULT_SETTINGS: AISettingsInternal = {
  provider: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  pruningModel: '',
  whisperBaseUrl: '',
  whisperApiKey: '',
  whisperModel: 'whisper-1',
  userProfile: '',
  webSearchEnabled: true,
  searchMode: 'auto',
  nativeSearchStyle: 'auto',
  searchModel: '',
  searchApiProvider: 'none',
  searchApiKey: '',
  defaultLessonLevel: 'beginner',
};

export function maskSecret(secret: string): string {
  const s = secret.trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function getRawSettings(db: DatabaseSync): AISettingsInternal {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map<string, string>(rows.map((r) => [r.key, r.value]));
  const providerRaw = map.get('provider');
  const provider: ProviderType =
    providerRaw === 'gemini' || providerRaw === 'anthropic' || providerRaw === 'openai_compatible'
      ? providerRaw
      : DEFAULT_SETTINGS.provider;

  const smRaw = map.get('searchMode');
  const searchMode: SearchMode =
    smRaw === 'native' || smRaw === 'search_api' || smRaw === 'off' || smRaw === 'auto'
      ? smRaw
      : DEFAULT_SETTINGS.searchMode;

  const nsRaw = map.get('nativeSearchStyle');
  const nativeSearchStyle: NativeSearchStyle =
    nsRaw === 'deepseek_web_search' ||
    nsRaw === 'openai_web_search' ||
    nsRaw === 'enable_search' ||
    nsRaw === 'model_builtin' ||
    nsRaw === 'auto'
      ? nsRaw
      : DEFAULT_SETTINGS.nativeSearchStyle;

  const spRaw = map.get('searchApiProvider');
  const searchApiProvider: SearchApiProvider =
    spRaw === 'deepseek' ||
    spRaw === 'tavily' ||
    spRaw === 'bocha' ||
    spRaw === 'brave' ||
    spRaw === 'none'
      ? spRaw
      : DEFAULT_SETTINGS.searchApiProvider;

  const lvRaw = map.get('defaultLessonLevel');
  const defaultLessonLevel: LessonLevel = normalizeLessonLevel(lvRaw ?? 'beginner');

  return {
    provider,
    baseUrl: map.get('baseUrl') ?? DEFAULT_SETTINGS.baseUrl,
    apiKey: map.get('apiKey') ?? '',
    model: map.get('model') ?? DEFAULT_SETTINGS.model,
    pruningModel: map.get('pruningModel') ?? '',
    whisperBaseUrl: map.get('whisperBaseUrl') ?? '',
    whisperApiKey: map.get('whisperApiKey') ?? '',
    whisperModel: map.get('whisperModel') ?? DEFAULT_SETTINGS.whisperModel,
    userProfile: map.get('userProfile') ?? '',
    webSearchEnabled: (map.get('webSearchEnabled') ?? 'true') !== 'false',
    searchMode,
    nativeSearchStyle,
    searchModel: map.get('searchModel') ?? '',
    searchApiProvider,
    searchApiKey: map.get('searchApiKey') ?? '',
    defaultLessonLevel,
  };
}

export function getPublicSettings(db: DatabaseSync): AISettingsPublic {
  const raw = getRawSettings(db);
  return {
    provider: raw.provider,
    baseUrl: raw.baseUrl,
    apiKeyMasked: maskSecret(raw.apiKey),
    hasApiKey: Boolean(raw.apiKey.trim()),
    model: raw.model,
    pruningModel: raw.pruningModel,
    whisperBaseUrl: raw.whisperBaseUrl,
    whisperApiKeyMasked: maskSecret(raw.whisperApiKey),
    hasWhisperKey: Boolean(raw.whisperApiKey.trim()),
    whisperModel: raw.whisperModel,
    userProfile: raw.userProfile,
    webSearchEnabled: raw.webSearchEnabled,
    searchMode: raw.searchMode,
    nativeSearchStyle: raw.nativeSearchStyle,
    searchModel: raw.searchModel,
    searchApiProvider: raw.searchApiProvider,
    searchApiKeyMasked: maskSecret(raw.searchApiKey),
    hasSearchApiKey: Boolean(raw.searchApiKey.trim()),
    defaultLessonLevel: raw.defaultLessonLevel,
  };
}

export function saveSettings(db: DatabaseSync, patch: AISettingsUpdate): AISettingsPublic {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );

  const entries: Array<[string, string | undefined]> = [
    ['provider', patch.provider],
    ['baseUrl', patch.baseUrl],
    ['model', patch.model],
    ['pruningModel', patch.pruningModel],
    ['whisperBaseUrl', patch.whisperBaseUrl],
    ['whisperModel', patch.whisperModel],
    ['userProfile', patch.userProfile],
    [
      'webSearchEnabled',
      patch.webSearchEnabled !== undefined ? String(Boolean(patch.webSearchEnabled)) : undefined,
    ],
    ['searchMode', patch.searchMode],
    ['nativeSearchStyle', patch.nativeSearchStyle],
    ['searchModel', patch.searchModel],
    ['searchApiProvider', patch.searchApiProvider],
    ['defaultLessonLevel', patch.defaultLessonLevel],
  ];

  for (const [k, v] of entries) {
    if (v !== undefined) {
      upsert.run(k, String(v).trim());
    }
  }

  const secretFields: Array<[string, string | undefined]> = [
    ['apiKey', patch.apiKey],
    ['whisperApiKey', patch.whisperApiKey],
    ['searchApiKey', patch.searchApiKey],
  ];

  for (const [k, val] of secretFields) {
    if (val === undefined) continue;
    if (val === '__CLEAR__') {
      upsert.run(k, '');
    } else if (val.trim() && !val.includes('••••')) {
      upsert.run(k, val.trim());
    }
  }

  return getPublicSettings(db);
}

export function isLocalOllama(settings: AISettingsInternal): boolean {
  const url = settings.baseUrl.toLowerCase();
  return (
    settings.provider === 'openai_compatible' &&
    (url.includes('localhost') || url.includes('127.0.0.1') || url.includes('11434'))
  );
}

export function isAIConfigured(settings: AISettingsInternal): boolean {
  if (!settings.model.trim()) return false;
  if (isLocalOllama(settings)) return true;
  return Boolean(settings.apiKey.trim());
}

export interface ProviderMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface GroundedCompletionResult {
  text: string;
  citations: LessonCitation[];
  usedWebSearch: boolean;
  searchNote: string;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 60_000;
const DEFAULT_FIRST_DATA_TIMEOUT_MS = 120_000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 300_000;

function formatTimeoutError(label: string, ms: number): Error {
  const sec = Math.max(1, Math.round(ms / 1000));
  return new Error(`${label}（超过 ${sec} 秒无响应，已自动中断）`);
}

function createRequestGuard(opts: {
  parentSignal?: AbortSignal;
  connectTimeoutMs?: number;
  totalTimeoutMs?: number;
}) {
  const controller = new AbortController();
  let reasonMessage = '';
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;

  const triggerAbort = (msg: string) => {
    if (controller.signal.aborted) return;
    reasonMessage = msg;
    controller.abort(new Error(msg));
  };

  const onParentAbort = () => {
    const raw = opts.parentSignal?.reason;
    const msg =
      raw instanceof Error ? raw.message : typeof raw === 'string' && raw ? raw : '请求已取消';
    triggerAbort(msg);
  };

  if (opts.parentSignal) {
    if (opts.parentSignal.aborted) {
      onParentAbort();
    } else {
      opts.parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  if (opts.connectTimeoutMs && opts.connectTimeoutMs > 0 && !controller.signal.aborted) {
    connectTimer = setTimeout(() => {
      triggerAbort(formatTimeoutError('连接大模型接口首包超时', opts.connectTimeoutMs!).message);
    }, opts.connectTimeoutMs);
  }

  if (opts.totalTimeoutMs && opts.totalTimeoutMs > 0 && !controller.signal.aborted) {
    totalTimer = setTimeout(() => {
      triggerAbort(formatTimeoutError('大模型单次生成总时长超时', opts.totalTimeoutMs!).message);
    }, opts.totalTimeoutMs);
  }

  const clearConnectTimer = () => {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  const cleanup = () => {
    clearConnectTimer();
    if (totalTimer !== null) {
      clearTimeout(totalTimer);
      totalTimer = null;
    }
    if (opts.parentSignal) {
      opts.parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  return {
    controller,
    signal: controller.signal,
    triggerAbort,
    clearConnectTimer,
    cleanup,
    getReason: () => reasonMessage,
  };
}

export async function streamChatCompletion(options: {
  settings: AISettingsInternal;
  modelOverride?: string;
  systemPrompt: string;
  messages: ProviderMessage[];
  onDelta: (chunk: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<string> {
  const { settings, systemPrompt, messages, onDelta, signal, timeoutMs, idleTimeoutMs } = options;
  const model = (options.modelOverride?.trim() || settings.model).trim();

  if (!isAIConfigured(settings)) {
    throw new Error(
      '尚未配置 AI 模型密钥。请点击右上角「设置」填写 OpenAI / DeepSeek / Gemini / Claude 的 API Key，或配置本地 Ollama 地址。',
    );
  }

  if (settings.provider === 'gemini') {
    return streamGemini({
      settings,
      model,
      systemPrompt,
      messages,
      onDelta,
      signal,
      timeoutMs,
      idleTimeoutMs,
    });
  }
  if (settings.provider === 'anthropic') {
    return streamAnthropic({
      settings,
      model,
      systemPrompt,
      messages,
      onDelta,
      signal,
      timeoutMs,
      idleTimeoutMs,
    });
  }
  return streamOpenAICompatible({
    settings,
    model,
    systemPrompt,
    messages,
    onDelta,
    signal,
    timeoutMs,
    idleTimeoutMs,
  });
}

export async function completeOnce(options: {
  settings: AISettingsInternal;
  modelOverride?: string;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<string> {
  let acc = '';
  await streamChatCompletion({
    settings: options.settings,
    modelOverride: options.modelOverride,
    systemPrompt: options.systemPrompt,
    messages: [{ role: 'user', content: options.userPrompt }],
    onDelta: (c) => {
      acc += c;
    },
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
  });
  return acc;
}

function dedupeCitations(list: LessonCitation[]): LessonCitation[] {
  const seen = new Set<string>();
  const out: LessonCitation[] = [];
  for (const item of list) {
    const url = item.url?.trim();
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: (item.title || url).trim().slice(0, 120),
      url,
      snippet: item.snippet?.trim().slice(0, 320),
    });
  }
  return out.slice(0, 8);
}

export type ResolvedOpenAISearchStrategy =
  | 'deepseek_web_search'
  | 'openai_web_search'
  | 'enable_search'
  | 'model_builtin'
  | 'none';

export function detectOpenAISearchStrategy(
  baseUrl: string,
  model: string,
  configured: NativeSearchStyle,
): ResolvedOpenAISearchStrategy {
  if (configured !== 'auto') return configured;
  const url = baseUrl.toLowerCase();
  const m = model.toLowerCase();

  if (url.includes('perplexity') || m.includes('sonar') || m.includes(':online')) {
    return 'model_builtin';
  }
  if (url.includes('api.deepseek.com')) {
    return 'deepseek_web_search';
  }
  if (
    url.includes('dashscope') ||
    url.includes('aliyuncs') ||
    url.includes('volces.com') ||
    url.includes('ark.cn') ||
    url.includes('hunyuan') ||
    url.includes('bigmodel')
  ) {
    return 'enable_search';
  }
  if (m.includes('search')) {
    return 'openai_web_search';
  }
  return 'none';
}

export function resolveEffectiveSearchApiKey(settings: AISettingsInternal): string {
  if (settings.searchApiKey.trim()) return settings.searchApiKey.trim();
  if (
    settings.searchApiProvider === 'deepseek' &&
    settings.provider === 'openai_compatible' &&
    settings.baseUrl.toLowerCase().includes('deepseek.com')
  ) {
    return settings.apiKey.trim();
  }
  return '';
}

function getSearchApiProviderLabel(provider: SearchApiProvider): string {
  if (provider === 'deepseek') return 'DeepSeek Search API';
  if (provider === 'bocha') return '博查搜索';
  if (provider === 'tavily') return 'Tavily';
  if (provider === 'brave') return 'Brave';
  return '外部搜索';
}

function getNativeStrategyLabel(
  provider: ProviderType,
  strategy: ResolvedOpenAISearchStrategy,
): string {
  if (provider === 'gemini') return 'Gemini Google Search 原生联网';
  if (provider === 'anthropic') return 'Claude 原生联网搜索';
  if (strategy === 'deepseek_web_search') return 'DeepSeek 对话原生联网 (deepseek_web_search)';
  if (strategy === 'enable_search') return '兼容网关原生联网 (enable_search)';
  if (strategy === 'openai_web_search') return 'OpenAI 原生联网 (web_search_options)';
  if (strategy === 'model_builtin') return '模型内置联网搜索';
  return '未匹配到原生联网协议';
}

function extractOpenAICitationsFromObject(
  obj: unknown,
): { citations: LessonCitation[]; triggeredSearchTool: boolean } {
  const rawCites: LessonCitation[] = [];
  let triggeredSearchTool = false;
  if (!obj || typeof obj !== 'object') {
    return { citations: [], triggeredSearchTool: false };
  }

  const root = obj as {
    citations?: Array<string | { url?: string; title?: string; snippet?: string }>;
    search_info?: {
      search_results?: Array<{ url?: string; title?: string; site_name?: string }>;
    };
    choices?: Array<{
      message?: Record<string, unknown>;
      delta?: Record<string, unknown>;
    }>;
  };

  for (const item of root.citations ?? []) {
    if (typeof item === 'string') {
      rawCites.push({ title: item, url: item });
    } else if (item && typeof item === 'object' && item.url) {
      rawCites.push({
        title: item.title || item.url,
        url: item.url,
        snippet: item.snippet,
      });
    }
  }

  for (const sr of root.search_info?.search_results ?? []) {
    if (sr?.url) {
      triggeredSearchTool = true;
      rawCites.push({
        title: sr.title || sr.site_name || sr.url,
        url: sr.url,
      });
    }
  }

  const collectContainer = (container: Record<string, unknown> | undefined) => {
    if (!container) return;

    const annotations = container.annotations;
    if (Array.isArray(annotations)) {
      for (const ann of annotations) {
        if (!ann || typeof ann !== 'object') continue;
        const a = ann as {
          url?: string;
          title?: string;
          url_citation?: { url?: string; title?: string };
        };
        if (a.url_citation?.url) {
          triggeredSearchTool = true;
          rawCites.push({
            title: a.url_citation.title || a.url_citation.url,
            url: a.url_citation.url,
          });
        } else if (a.url) {
          triggeredSearchTool = true;
          rawCites.push({
            title: a.title || a.url,
            url: a.url,
          });
        }
      }
    }

    const serverToolCalls = container.server_tool_calls;
    if (Array.isArray(serverToolCalls) && serverToolCalls.length > 0) {
      for (const entry of serverToolCalls) {
        if (!entry || typeof entry !== 'object') continue;
        const stepObj = entry as {
          type?: string;
          kind?: string;
          calls?: Array<{
            type?: string;
            kind?: string;
            sources?: Array<{ url?: string; title?: string }>;
          }>;
          sources?: Array<{ url?: string; title?: string }>;
        };
        const calls = Array.isArray(stepObj.calls) ? stepObj.calls : [stepObj];
        for (const call of calls) {
          if (call && (call.type || call.kind || (Array.isArray(call.sources) && call.sources.length > 0))) {
            triggeredSearchTool = true;
          }
          for (const src of call?.sources ?? []) {
            if (src?.url) {
              rawCites.push({
                title: src.title || src.url,
                url: src.url,
              });
            }
          }
        }
      }
    }
  };

  for (const ch of root.choices ?? []) {
    collectContainer(ch.message);
    collectContainer(ch.delta);
  }

  return { citations: rawCites, triggeredSearchTool };
}

export async function completeWithSearch(options: {
  settings: AISettingsInternal;
  useWebSearch: boolean;
  searchQuery: string;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<GroundedCompletionResult> {
  const {
    settings,
    useWebSearch,
    searchQuery,
    systemPrompt,
    userPrompt,
    signal,
    timeoutMs,
    idleTimeoutMs,
  } = options;
  const mainModel = settings.model.trim();
  const nativeSearchModel = (settings.searchModel?.trim() || mainModel).trim();

  if (!isAIConfigured(settings)) {
    throw new Error('尚未配置 AI 模型密钥，无法调用大模型生成微课。');
  }

  // Note: settings.webSearchEnabled only controls the UI/API default value for useWebSearch;
  // searchMode === 'off' is the hard global disable switch.
  if (!useWebSearch || settings.searchMode === 'off') {
    const text = await completeOnce({
      settings,
      modelOverride: mainModel,
      systemPrompt,
      userPrompt,
      signal,
      timeoutMs,
      idleTimeoutMs,
    });
    return {
      text,
      citations: [],
      usedWebSearch: false,
      searchNote:
        settings.searchMode === 'off'
          ? `已使用 ${mainModel} 内建知识生成（联网检索已全局关闭）`
          : `已使用 ${mainModel} 内建知识生成（未开启联网检索）`,
    };
  }

  // Path 1: External Search API (DeepSeek Search / Bocha / Tavily / Brave)
  const effectiveSearchKey = resolveEffectiveSearchApiKey(settings);
  let externalSearchErr = '';
  if (
    settings.searchApiProvider !== 'none' &&
    effectiveSearchKey &&
    (settings.searchMode === 'auto' || settings.searchMode === 'search_api')
  ) {
    const label = getSearchApiProviderLabel(settings.searchApiProvider);
    try {
      const citations = await runExternalWebSearch(
        settings.searchApiProvider,
        effectiveSearchKey,
        searchQuery,
        5,
        signal,
      );
      if (signal?.aborted) {
        throw new Error('请求已取消');
      }
      if (citations.length > 0) {
        const groundedPrompt = `${userPrompt}\n${formatCitationsForPrompt(citations)}`;
        const text = await completeOnce({
          settings,
          modelOverride: mainModel,
          systemPrompt,
          userPrompt: groundedPrompt,
          signal,
          timeoutMs,
          idleTimeoutMs,
        });
        return {
          text,
          citations: dedupeCitations(citations),
          usedWebSearch: true,
          searchNote: `已通过 ${label} 实时检索 ${citations.length} 条一手资料，并由 ${mainModel} 整理精讲`,
        };
      }
      externalSearchErr = `${label} 未返回匹配网页`;
    } catch (err) {
      if (signal?.aborted) throw err;
      externalSearchErr = `${label}调用失败（${(err instanceof Error ? err.message : String(err)).slice(0, 90)}）`;
    }
  }

  // Path 2: Native Search-Enabled Models (DeepSeek / Gemini / Claude / OpenAI-compatible gateways)
  if (settings.searchMode === 'auto' || settings.searchMode === 'native') {
    if (settings.provider === 'gemini') {
      try {
        return await completeGeminiWithSearch({
          settings,
          model: nativeSearchModel,
          systemPrompt,
          userPrompt,
          signal,
          timeoutMs,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        const errHint = (err instanceof Error ? err.message : String(err)).slice(0, 80);
        const text = await completeOnce({
          settings,
          modelOverride: mainModel,
          systemPrompt,
          userPrompt,
          signal,
          timeoutMs,
          idleTimeoutMs,
        });
        return {
          text,
          citations: [],
          usedWebSearch: false,
          searchNote: `Gemini 联网搜索暂不可用（${errHint}），已自动回退为 ${mainModel} 内建知识精讲`,
        };
      }
    }

    if (settings.provider === 'anthropic') {
      try {
        return await completeAnthropicWithSearch({
          settings,
          model: nativeSearchModel,
          systemPrompt,
          userPrompt,
          signal,
          timeoutMs,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        const errHint = (err instanceof Error ? err.message : String(err)).slice(0, 80);
        const text = await completeOnce({
          settings,
          modelOverride: mainModel,
          systemPrompt,
          userPrompt,
          signal,
          timeoutMs,
          idleTimeoutMs,
        });
        return {
          text,
          citations: [],
          usedWebSearch: false,
          searchNote: `Claude 联网搜索暂不可用（${errHint}），已自动回退为 ${mainModel} 内建知识精讲`,
        };
      }
    }

    // OpenAI-compatible native search strategy (including DeepSeek native deepseek_web_search!)
    const strategy = detectOpenAISearchStrategy(
      settings.baseUrl,
      nativeSearchModel,
      settings.nativeSearchStyle,
    );

    if (strategy !== 'none') {
      try {
        return await completeOpenAICompatibleWithSearch({
          settings,
          model: nativeSearchModel,
          strategy,
          systemPrompt,
          userPrompt,
          signal,
          timeoutMs,
          idleTimeoutMs,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        const errHint = (err instanceof Error ? err.message : String(err)).slice(0, 90);
        const text = await completeOnce({
          settings,
          modelOverride: mainModel,
          systemPrompt,
          userPrompt,
          signal,
          timeoutMs,
          idleTimeoutMs,
        });
        return {
          text,
          citations: [],
          usedWebSearch: false,
          searchNote: `${getNativeStrategyLabel(settings.provider, strategy)}暂不可用（${errHint}），已自动回退为 ${mainModel} 内建知识精讲`,
        };
      }
    }
  }

  // Default fallback: standard model completion
  const text = await completeOnce({
    settings,
    modelOverride: mainModel,
    systemPrompt,
    userPrompt,
    signal,
    timeoutMs,
    idleTimeoutMs,
  });
  let fallbackNote = `已由 ${mainModel} 内建知识精讲（当前接口未匹配到原生联网协议，可在「AI 设置 → 联网检索」配置）`;
  if (externalSearchErr) {
    fallbackNote = `${externalSearchErr}，已回退为 ${mainModel} 内建知识精讲`;
  } else if (settings.searchMode === 'search_api') {
    fallbackNote = `已选「仅外部搜索 API」但尚未配置搜索服务商或 Key，本次已使用 ${mainModel} 内建知识精讲`;
  }
  return {
    text,
    citations: [],
    usedWebSearch: false,
    searchNote: fallbackNote,
  };
}

export async function testWebSearchSettings(
  settings: AISettingsInternal,
  signal?: AbortSignal,
): Promise<SearchTestResult> {
  const started = Date.now();
  if (settings.searchMode === 'off') {
    throw new Error('当前联网检索策略为「全局关闭」，请先切换为智能自动、模型原生联网或外部搜索 API。');
  }

  const effectiveSearchKey = resolveEffectiveSearchApiKey(settings);
  const useExternalPath =
    settings.searchMode === 'search_api' ||
    (settings.searchMode === 'auto' &&
      settings.searchApiProvider !== 'none' &&
      Boolean(effectiveSearchKey));

  if (useExternalPath) {
    if (settings.searchApiProvider === 'none' || !effectiveSearchKey) {
      throw new Error(
        settings.searchApiProvider === 'deepseek'
          ? '已选择 DeepSeek Search API，请填写搜索 API Key 或在上方配置 DeepSeek 官方 Base URL 与主力 API Key。'
          : '已选择「仅外部搜索 API」，请先选择搜索服务商并填写对应的搜索 API Key。',
      );
    }
    const label = getSearchApiProviderLabel(settings.searchApiProvider);
    const citations = dedupeCitations(
      await runExternalWebSearch(
        settings.searchApiProvider,
        effectiveSearchKey,
        'DeepSeek API 官方文档 2026',
        3,
        signal,
      ),
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      usedWebSearch: citations.length > 0,
      strategyLabel: `外部搜索 API · ${label}`,
      citationCount: citations.length,
      citations,
      searchNote:
        citations.length > 0
          ? `${label} 检索连通成功，返回 ${citations.length} 条一手网页`
          : `${label} 接口连通成功，但该测试查询返回 0 条结果`,
    };
  }

  if (!isAIConfigured(settings)) {
    throw new Error('尚未配置 AI 模型密钥，无法测试模型原生联网检索。');
  }

  const nativeSearchModel = (settings.searchModel?.trim() || settings.model).trim();
  const testSystem =
    '你是联网检索连通性测试助手。请务必使用联网搜索工具查询后再回答，回复控制在 60 字以内，简洁直接。';
  const testUser =
    '请联网查询 DeepSeek 官方 API 文档域名（例如 api-docs.deepseek.com）及当前主力模型名，用一句话简答。';

  if (settings.provider === 'gemini') {
    const res = await completeGeminiWithSearch({
      settings,
      model: nativeSearchModel,
      systemPrompt: testSystem,
      userPrompt: testUser,
      signal,
      timeoutMs: 90_000,
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      usedWebSearch: res.usedWebSearch,
      strategyLabel: getNativeStrategyLabel('gemini', 'none'),
      citationCount: res.citations.length,
      citations: res.citations.slice(0, 3),
      searchNote: res.searchNote,
      replyPreview: res.text.trim().slice(0, 120),
    };
  }

  if (settings.provider === 'anthropic') {
    const res = await completeAnthropicWithSearch({
      settings,
      model: nativeSearchModel,
      systemPrompt: testSystem,
      userPrompt: testUser,
      signal,
      timeoutMs: 90_000,
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      usedWebSearch: res.usedWebSearch,
      strategyLabel: getNativeStrategyLabel('anthropic', 'none'),
      citationCount: res.citations.length,
      citations: res.citations.slice(0, 3),
      searchNote: res.searchNote,
      replyPreview: res.text.trim().slice(0, 120),
    };
  }

  const strategy = detectOpenAISearchStrategy(
    settings.baseUrl,
    nativeSearchModel,
    settings.nativeSearchStyle,
  );
  if (strategy === 'none') {
    throw new Error(
      `当前 Base URL（${settings.baseUrl || '未填'}）与模型（${nativeSearchModel}）未匹配到内置原生联网协议。可在「高级」手动指定原生联网参数风格，或配置外部搜索 API。`,
    );
  }

  const res = await completeOpenAICompatibleWithSearch({
    settings,
    model: nativeSearchModel,
    strategy,
    systemPrompt: testSystem,
    userPrompt: testUser,
    signal,
    timeoutMs: 90_000,
  });
  return {
    ok: true,
    latencyMs: Date.now() - started,
    usedWebSearch: res.usedWebSearch,
    strategyLabel: getNativeStrategyLabel('openai_compatible', strategy),
    citationCount: res.citations.length,
    citations: res.citations.slice(0, 3),
    searchNote: res.searchNote,
    replyPreview: res.text.trim().slice(0, 120),
  };
}

async function completeGeminiWithSearch(args: {
  settings: AISettingsInternal;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<GroundedCompletionResult> {
  const base = (args.settings.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const endpoint = `${base}/v1beta/models/${encodeURIComponent(args.model)}:generateContent?key=${encodeURIComponent(args.settings.apiKey.trim())}`;

  // Non-streaming grounded generation waits for search + full synthesis before headers return;
  // enforce totalTimeoutMs without a 60s connectTimer that would prematurely abort long lessons.
  const guard = createRequestGuard({
    parentSignal: args.signal,
    totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
  });
  try {
    const res = await fetchWithDetail(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: guard.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: args.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: args.userPrompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.45 },
        }),
      },
      guard.getReason,
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini Search ${res.status}: ${errText.slice(0, 200)}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        groundingMetadata?: {
          webSearchQueries?: string[];
          groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
        };
      }>;
    };
    const cand = data.candidates?.[0];
    const text = (cand?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    if (!text.trim()) {
      throw new Error('Gemini 联网检索响应内容为空');
    }
    const citations = dedupeCitations(
      (cand?.groundingMetadata?.groundingChunks ?? [])
        .filter((ch) => ch.web?.uri)
        .map((ch) => ({
          title: ch.web?.title || ch.web?.uri || 'Google 检索来源',
          url: ch.web!.uri!,
        })),
    );
    const ranQueries = (cand?.groundingMetadata?.webSearchQueries ?? []).length > 0;
    const actuallySearched = citations.length > 0 || ranQueries;
    return {
      text,
      citations,
      usedWebSearch: actuallySearched,
      searchNote: actuallySearched
        ? `已启用 Gemini Google Search 实时联网检索${citations.length ? `（参考 ${citations.length} 条一手网页）` : ''}`
        : `已开放 Gemini Google Search（${args.model}），模型判断本节无需额外检索`,
    };
  } finally {
    guard.cleanup();
  }
}

async function completeAnthropicWithSearch(args: {
  settings: AISettingsInternal;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<GroundedCompletionResult> {
  const base = (args.settings.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const endpoint = base.endsWith('/v1/messages') ? base : `${base}/v1/messages`;

  const guard = createRequestGuard({
    parentSignal: args.signal,
    totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
  });
  try {
    const res = await fetchWithDetail(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': args.settings.apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        signal: guard.signal,
        body: JSON.stringify({
          model: args.model,
          max_tokens: 8192,
          system: args.systemPrompt,
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }],
          messages: [{ role: 'user', content: args.userPrompt }],
        }),
      },
      guard.getReason,
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic Search ${res.status}: ${errText.slice(0, 200)}`);
    }
    const data = (await res.json()) as {
      content?: Array<{
        type?: string;
        text?: string;
        content?: Array<{ url?: string; title?: string }>;
      }>;
    };
    const textParts: string[] = [];
    const rawCites: LessonCitation[] = [];
    let triggeredTool = false;
    for (const blk of data.content ?? []) {
      if (blk.type === 'text' && blk.text) textParts.push(blk.text);
      if (blk.type === 'server_tool_use') triggeredTool = true;
      if (blk.type === 'web_search_tool_result' && Array.isArray(blk.content)) {
        triggeredTool = true;
        for (const r of blk.content) {
          if (r.url) rawCites.push({ title: r.title || r.url, url: r.url });
        }
      }
    }
    const text = textParts.join('\n');
    if (!text.trim()) {
      throw new Error('Claude 联网检索响应内容为空');
    }
    const citations = dedupeCitations(rawCites);
    const actuallySearched = triggeredTool || citations.length > 0;
    return {
      text,
      citations,
      usedWebSearch: actuallySearched,
      searchNote: actuallySearched
        ? `已启用 Claude 原生联网搜索${citations.length ? `（参考 ${citations.length} 条一手网页）` : ''}`
        : `已开放 Claude 原生联网（${args.model}），模型判断本节无需额外检索`,
    };
  } finally {
    guard.cleanup();
  }
}

async function completeOpenAICompatibleWithSearch(args: {
  settings: AISettingsInternal;
  model: string;
  strategy: Exclude<ResolvedOpenAISearchStrategy, 'none'>;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<GroundedCompletionResult> {
  const base = (args.settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (args.settings.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${args.settings.apiKey.trim()}`;
  }

  // DeepSeek native server-side web search uses SSE streaming so keep-alive heartbeats
  // and multi-step search never hit non-streaming header timeouts.
  if (args.strategy === 'deepseek_web_search') {
    const bodyObj: Record<string, unknown> = {
      model: args.model,
      stream: true,
      temperature: 0.45,
      tools: [
        {
          type: 'deepseek_web_search',
          name: 'deepseek_web_search',
        },
      ],
      messages: [
        { role: 'system', content: args.systemPrompt },
        { role: 'user', content: args.userPrompt },
      ],
    };

    const guard = createRequestGuard({
      parentSignal: args.signal,
      connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
      totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
    });
    try {
      const res = await fetchWithDetail(
        endpoint,
        {
          method: 'POST',
          headers,
          signal: guard.signal,
          body: JSON.stringify(bodyObj),
        },
        guard.getReason,
      );
      guard.clearConnectTimer();
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`DeepSeek 原生联网返回 ${res.status}: ${errText.slice(0, 220)}`);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      let fullText = '';
      const rawCites: LessonCitation[] = [];
      let triggeredSearchTool = false;

      if (contentType.includes('application/json') || !res.body) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        fullText = data.choices?.[0]?.message?.content ?? '';
        const extracted = extractOpenAICitationsFromObject(data);
        rawCites.push(...extracted.citations);
        triggeredSearchTool = extracted.triggeredSearchTool;
      } else {
        await readSSELines(
          res.body,
          (data) => {
            try {
              const parsed = JSON.parse(data) as {
                choices?: Array<{
                  delta?: { content?: string };
                  message?: { content?: string };
                }>;
              };
              const deltaText =
                parsed.choices?.[0]?.delta?.content ??
                parsed.choices?.[0]?.message?.content ??
                '';
              if (deltaText) fullText += deltaText;
              const extracted = extractOpenAICitationsFromObject(parsed);
              if (extracted.citations.length > 0) rawCites.push(...extracted.citations);
              if (extracted.triggeredSearchTool) triggeredSearchTool = true;
            } catch {
              // ignore malformed partial SSE chunk
            }
          },
          {
            idleTimeoutMs: args.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
            signal: guard.signal,
            onTimeoutAbort: (reason) => guard.triggerAbort(reason),
          },
        );
      }

      if (!fullText.trim()) {
        throw new Error('DeepSeek 原生联网响应内容为空');
      }

      const citations = dedupeCitations(rawCites);
      const actuallySearched = triggeredSearchTool || citations.length > 0;
      return {
        text: fullText,
        citations,
        usedWebSearch: actuallySearched,
        searchNote: actuallySearched
          ? `已启用 DeepSeek 原生联网（${args.model}${citations.length ? `，参考 ${citations.length} 条一手网页` : '，已完成服务端检索'}）`
          : `已开放 DeepSeek 原生联网（${args.model}），模型判断本节无需额外联网检索`,
      };
    } finally {
      guard.cleanup();
    }
  }

  const bodyObj: Record<string, unknown> = {
    model: args.model,
    stream: false,
    temperature: 0.45,
    messages: [
      { role: 'system', content: args.systemPrompt },
      { role: 'user', content: args.userPrompt },
    ],
  };

  if (args.strategy === 'openai_web_search') {
    bodyObj.web_search_options = { search_context_size: 'medium' };
  } else if (args.strategy === 'enable_search') {
    bodyObj.enable_search = true;
    const baseLower = base.toLowerCase();
    if (baseLower.includes('dashscope') || baseLower.includes('aliyuncs')) {
      bodyObj.search_options = { enable_source: true };
    }
  }

  const guard = createRequestGuard({
    parentSignal: args.signal,
    totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
  });
  try {
    const res = await fetchWithDetail(
      endpoint,
      {
        method: 'POST',
        headers,
        signal: guard.signal,
        body: JSON.stringify(bodyObj),
      },
      guard.getReason,
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Search endpoint ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string };
      }>;
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) {
      throw new Error('原生联网搜索响应内容为空');
    }
    const extracted = extractOpenAICitationsFromObject(data);
    const citations = dedupeCitations(extracted.citations);
    const actuallySearched =
      args.strategy === 'model_builtin' ||
      args.strategy === 'openai_web_search' ||
      extracted.triggeredSearchTool ||
      citations.length > 0;
    return {
      text,
      citations,
      usedWebSearch: actuallySearched,
      searchNote: actuallySearched
        ? `已启用 ${args.model} 原生联网搜索${citations.length ? `（参考 ${citations.length} 条一手网页）` : ''}`
        : `已开放 ${args.model} 原生联网，模型判断本节无需额外检索`,
    };
  } finally {
    guard.cleanup();
  }
}

export async function readSSELines(
  body: ReadableStream<Uint8Array>,
  onEventData: (data: string) => void,
  opts?: {
    firstDataTimeoutMs?: number;
    idleTimeoutMs?: number;
    signal?: AbortSignal;
    onTimeoutAbort?: (reason: string) => void;
  },
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const idleTimeoutMs = opts?.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  const firstDataTimeoutMs = opts?.firstDataTimeoutMs ?? DEFAULT_FIRST_DATA_TIMEOUT_MS;
  let buffer = '';
  let hasReceivedData = false;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let failPendingRead: ((err: Error) => void) | null = null;
  let watchdogError: Error | null = null;

  const clearWatchdog = () => {
    if (watchdogTimer !== null) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  };

  const triggerWatchdogFail = (err: Error) => {
    if (watchdogError) return;
    watchdogError = err;
    clearWatchdog();
    opts?.onTimeoutAbort?.(err.message);
    reader.cancel().catch(() => {});
    const rejecter = failPendingRead;
    failPendingRead = null;
    rejecter?.(err);
  };

  // Only actual `data:` content frames arm/reset this timer — SSE `: keep-alive` comments are ignored!
  const armWatchdog = () => {
    clearWatchdog();
    const limitMs = hasReceivedData ? idleTimeoutMs : firstDataTimeoutMs;
    if (limitMs <= 0) return;
    watchdogTimer = setTimeout(() => {
      const label = hasReceivedData
        ? '模型流式响应空闲断流'
        : '模型排队等待首字超时';
      triggerWatchdogFail(formatTimeoutError(label, limitMs));
    }, limitMs);
  };

  const onParentAbort = () => {
    const raw = opts?.signal?.reason;
    const msg =
      raw instanceof Error ? raw.message : typeof raw === 'string' && raw ? raw : '模型流已中断';
    triggerWatchdogFail(new Error(msg));
  };

  if (opts?.signal) {
    if (opts.signal.aborted) {
      onParentAbort();
      throw watchdogError!;
    }
    opts.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  armWatchdog();

  const readChunkGuarded = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (watchdogError) return Promise.reject(watchdogError);
    return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      let settled = false;
      failPendingRead = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      reader.read().then(
        (res) => {
          if (settled) return;
          settled = true;
          failPendingRead = null;
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          failPendingRead = null;
          reject(watchdogError ?? err);
        },
      );
    });
  };

  try {
    while (true) {
      const { done, value } = await readChunkGuarded();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      let sawDataInChunk = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data && data !== '[DONE]') {
            sawDataInChunk = true;
            onEventData(data);
          }
        }
      }
      if (sawDataInChunk) {
        hasReceivedData = true;
        armWatchdog();
      }
    }
    const rest = buffer.trim();
    if (rest.startsWith('data:')) {
      const data = rest.slice(5).trim();
      if (data && data !== '[DONE]') onEventData(data);
    }
  } finally {
    clearWatchdog();
    failPendingRead = null;
    if (opts?.signal) {
      opts.signal.removeEventListener('abort', onParentAbort);
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

async function fetchWithDetail(
  endpoint: string,
  init: RequestInit,
  getAbortReason?: () => string,
): Promise<Response> {
  try {
    return await fetch(endpoint, init);
  } catch (err) {
    const abortReason = getAbortReason?.();
    if (abortReason) {
      throw new Error(abortReason);
    }
    const e = err as Error & { cause?: { code?: string; message?: string; errno?: number } };
    const causeCode = e?.cause?.code ? `[${e.cause.code}] ` : '';
    const causeMsg = e?.cause?.message || e?.message || String(err);
    const host = (() => {
      try {
        return new URL(endpoint).host;
      } catch {
        return endpoint;
      }
    })();
    throw new Error(
      `无法连接到 ${host}：${causeCode}${causeMsg}（请检查 Base URL、本机网络或代理设置）`,
    );
  }
}

async function streamOpenAICompatible(args: {
  settings: AISettingsInternal;
  model: string;
  systemPrompt: string;
  messages: ProviderMessage[];
  onDelta: (chunk: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<string> {
  const base = (args.settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (args.settings.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${args.settings.apiKey.trim()}`;
  }

  const guard = createRequestGuard({
    parentSignal: args.signal,
    connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
    totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
  });

  try {
    const res = await fetchWithDetail(
      endpoint,
      {
        method: 'POST',
        headers,
        signal: guard.signal,
        body: JSON.stringify({
          model: args.model,
          stream: true,
          temperature: 0.5,
          messages: [
            { role: 'system', content: args.systemPrompt },
            ...args.messages.map((m) => ({ role: m.role, content: m.content })),
          ],
        }),
      },
      guard.getReason,
    );
    guard.clearConnectTimer();

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`模型接口返回 ${res.status}：${errText.slice(0, 260) || res.statusText}`);
    }

    if (!res.body) {
      throw new Error('模型响应流为空');
    }

    let full = '';
    await readSSELines(
      res.body,
      (data) => {
        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
          };
          const delta =
            parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? '';
          if (delta) {
            full += delta;
            args.onDelta(delta);
          }
        } catch {
          // skip malformed partial chunk
        }
      },
      {
        idleTimeoutMs: args.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        signal: guard.signal,
        onTimeoutAbort: (reason) => guard.triggerAbort(reason),
      },
    );
    return full;
  } finally {
    guard.cleanup();
  }
}

async function streamGemini(args: {
  settings: AISettingsInternal;
  model: string;
  systemPrompt: string;
  messages: ProviderMessage[];
  onDelta: (chunk: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<string> {
  const base = (args.settings.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const endpoint = `${base}/v1beta/models/${encodeURIComponent(args.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(args.settings.apiKey.trim())}`;

  const guard = createRequestGuard({
    parentSignal: args.signal,
    connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
    totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
  });

  try {
    const res = await fetchWithDetail(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: guard.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: args.systemPrompt }] },
          contents: args.messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
          generationConfig: { temperature: 0.5 },
        }),
      },
      guard.getReason,
    );
    guard.clearConnectTimer();

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini 接口返回 ${res.status}：${errText.slice(0, 260) || res.statusText}`);
    }
    if (!res.body) throw new Error('Gemini 响应流为空');

    let full = '';
    await readSSELines(
      res.body,
      (data) => {
        try {
          const parsed = JSON.parse(data) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const parts = parsed.candidates?.[0]?.content?.parts ?? [];
          for (const p of parts) {
            if (p.text) {
              full += p.text;
              args.onDelta(p.text);
            }
          }
        } catch {
          // skip
        }
      },
      {
        idleTimeoutMs: args.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        signal: guard.signal,
        onTimeoutAbort: (reason) => guard.triggerAbort(reason),
      },
    );
    return full;
  } finally {
    guard.cleanup();
  }
}

async function streamAnthropic(args: {
  settings: AISettingsInternal;
  model: string;
  systemPrompt: string;
  messages: ProviderMessage[];
  onDelta: (chunk: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}): Promise<string> {
  const base = (args.settings.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const endpoint = base.endsWith('/v1/messages') ? base : `${base}/v1/messages`;

  const guard = createRequestGuard({
    parentSignal: args.signal,
    connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
    totalTimeoutMs: args.timeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
  });

  try {
    const res = await fetchWithDetail(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': args.settings.apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        signal: guard.signal,
        body: JSON.stringify({
          model: args.model,
          max_tokens: 8192,
          stream: true,
          system: args.systemPrompt,
          messages: args.messages.map((m) => ({ role: m.role, content: m.content })),
        }),
      },
      guard.getReason,
    );
    guard.clearConnectTimer();

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic 接口返回 ${res.status}：${errText.slice(0, 260) || res.statusText}`);
    }
    if (!res.body) throw new Error('Anthropic 响应流为空');

    let full = '';
    await readSSELines(
      res.body,
      (data) => {
        try {
          const parsed = JSON.parse(data) as {
            type?: string;
            delta?: { type?: string; text?: string };
          };
          if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
            full += parsed.delta.text;
            args.onDelta(parsed.delta.text);
          }
        } catch {
          // skip
        }
      },
      {
        idleTimeoutMs: args.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        signal: guard.signal,
        onTimeoutAbort: (reason) => guard.triggerAbort(reason),
      },
    );
    return full;
  } finally {
    guard.cleanup();
  }
}
