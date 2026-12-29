import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Globe,
  Mic,
  PlugZap,
  Save,
  SearchCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AISettingsPublic,
  LessonLevel,
  NativeSearchStyle,
  ProviderType,
  SearchApiProvider,
  SearchMode,
  SearchTestResult,
} from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface SettingsModalProps {
  settings: AISettingsPublic | null;
  onSaved: (updated: AISettingsPublic) => void;
  onDataRestored?: () => Promise<void>;
  onClose: () => void;
}

const PRESETS: Array<{
  label: string;
  provider: ProviderType;
  baseUrl: string;
  model: string;
}> = [
  {
    label: 'OpenAI',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    label: 'DeepSeek (原生联网)',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
  },
  {
    label: '阿里云百炼 (联网)',
    provider: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  {
    label: 'Google Gemini',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
  },
  {
    label: 'Anthropic Claude',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-3-5-sonnet-latest',
  },
  {
    label: '本地 Ollama',
    provider: 'openai_compatible',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:14b',
  },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  onSaved,
  onDataRestored,
  onClose,
}) => {
  const [provider, setProvider] = useState<ProviderType>(settings?.provider ?? 'openai_compatible');
  const [baseUrl, setBaseUrl] = useState(settings?.baseUrl ?? 'https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(settings?.model ?? 'gpt-4o-mini');
  const [pruningModel, setPruningModel] = useState(settings?.pruningModel ?? '');
  const [whisperBaseUrl, setWhisperBaseUrl] = useState(settings?.whisperBaseUrl ?? '');
  const [whisperApiKey, setWhisperApiKey] = useState('');
  const [whisperModel, setWhisperModel] = useState(settings?.whisperModel ?? 'whisper-1');
  const [userProfile, setUserProfile] = useState(settings?.userProfile ?? '');
  const [defaultLessonLevel, setDefaultLessonLevel] = useState<LessonLevel>(
    settings?.defaultLessonLevel ?? 'beginner',
  );
  const [webSearchEnabled, setWebSearchEnabled] = useState<boolean>(
    settings?.webSearchEnabled ?? true,
  );
  const [searchMode, setSearchMode] = useState<SearchMode>(settings?.searchMode ?? 'auto');
  const [nativeSearchStyle, setNativeSearchStyle] = useState<NativeSearchStyle>(
    settings?.nativeSearchStyle ?? 'auto',
  );
  const [searchModel, setSearchModel] = useState(settings?.searchModel ?? '');
  const [searchApiProvider, setSearchApiProvider] = useState<SearchApiProvider>(
    settings?.searchApiProvider ?? 'none',
  );
  const [searchApiKey, setSearchApiKey] = useState('');
  const [clearSearchApiKey, setClearSearchApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingSearch, setTestingSearch] = useState(false);
  const [importing, setImporting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [searchTestResult, setSearchTestResult] = useState<SearchTestResult | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const { notify } = useToast();

  useEffect(() => {
    if (!settings) return;
    setProvider(settings.provider);
    setBaseUrl(settings.baseUrl);
    setModel(settings.model);
    setPruningModel(settings.pruningModel);
    setWhisperBaseUrl(settings.whisperBaseUrl);
    setWhisperModel(settings.whisperModel || 'whisper-1');
    setUserProfile(settings.userProfile);
    setDefaultLessonLevel(settings.defaultLessonLevel ?? 'beginner');
    setWebSearchEnabled(settings.webSearchEnabled ?? true);
    setSearchMode(settings.searchMode ?? 'auto');
    setNativeSearchStyle(settings.nativeSearchStyle ?? 'auto');
    setSearchModel(settings.searchModel ?? '');
    setSearchApiProvider(settings.searchApiProvider ?? 'none');
    setClearSearchApiKey(false);
  }, [settings]);

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setProvider(p.provider);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setTestResult(null);
    setSearchTestResult(null);
  };

  const handleSave = async (): Promise<AISettingsPublic> => {
    setSaving(true);
    try {
      const searchApiKeyPatch = clearSearchApiKey
        ? { searchApiKey: '__CLEAR__' }
        : searchApiKey.trim()
          ? { searchApiKey: searchApiKey.trim() }
          : {};
      const updated = await api.saveSettings({
        provider,
        baseUrl,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        model,
        pruningModel,
        whisperBaseUrl,
        ...(whisperApiKey.trim() ? { whisperApiKey: whisperApiKey.trim() } : {}),
        whisperModel,
        userProfile,
        defaultLessonLevel,
        webSearchEnabled,
        searchMode,
        nativeSearchStyle,
        searchModel,
        searchApiProvider,
        ...searchApiKeyPatch,
      });
      setApiKey('');
      setWhisperApiKey('');
      setSearchApiKey('');
      setClearSearchApiKey(false);
      onSaved(updated);
      return updated;
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await handleSave();
      const res = await api.testSettings();
      setTestResult({
        ok: true,
        text: `连通成功（${res.latencyMs}ms）：${res.reply || 'OK'}`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestSearch = async () => {
    setTestingSearch(true);
    setSearchTestResult(null);
    try {
      await handleSave();
      const res = await api.testSearchSettings();
      setSearchTestResult(res);
    } catch (err) {
      setSearchTestResult({
        ok: false,
        latencyMs: 0,
        usedWebSearch: false,
        strategyLabel: '',
        citationCount: 0,
        citations: [],
        searchNote: '',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingSearch(false);
    }
  };

  // Real-time preview of which web search channel will actually take effect
  const effectiveSearchPreview = (() => {
    if (searchMode === 'off') {
      return {
        tone: 'muted' as const,
        text: '已全局关闭联网检索：蓝图与微课均仅使用模型内建知识（单页联网开关也会禁用）。',
      };
    }

    const urlLower = baseUrl.toLowerCase();
    const hasMainKey = Boolean(apiKey.trim() || settings?.hasApiKey);
    const hasSavedSearchKey = Boolean(settings?.hasSearchApiKey && !clearSearchApiKey);
    const canReuseDeepSeekMainKey =
      searchApiProvider === 'deepseek' &&
      provider === 'openai_compatible' &&
      urlLower.includes('deepseek.com') &&
      hasMainKey;
    const hasEffectiveSearchKey = Boolean(
      searchApiKey.trim() || hasSavedSearchKey || canReuseDeepSeekMainKey,
    );

    const apiLabel =
      searchApiProvider === 'deepseek'
        ? 'DeepSeek Search API（5元/千次）'
        : searchApiProvider === 'bocha'
          ? '博查搜索 Bocha'
          : searchApiProvider === 'tavily'
            ? 'Tavily Search'
            : searchApiProvider === 'brave'
              ? 'Brave Web Search'
              : '';

    const useExternal =
      searchMode === 'search_api' ||
      (searchMode === 'auto' && searchApiProvider !== 'none' && hasEffectiveSearchKey);

    if (useExternal) {
      if (searchApiProvider === 'none' || !hasEffectiveSearchKey) {
        return {
          tone: 'warn' as const,
          text:
            searchApiProvider === 'deepseek'
              ? '尚未就绪：已选 DeepSeek Search API，请填写搜索 Key，或在上方配置 DeepSeek 官方 Base URL 与主力 Key。'
              : '尚未就绪：已选「仅外部搜索 API」，请选择搜索服务商并填写对应 Key，否则将回退为模型内建知识。',
        };
      }
      return {
        tone: 'ok' as const,
        text: `当前生效：外部搜索 API · ${apiLabel}${canReuseDeepSeekMainKey && !searchApiKey.trim() && !hasSavedSearchKey ? '（自动复用主力 Key）' : ''} → 先检索一手资料，再由主力模型精讲。`,
      };
    }

    if (provider === 'gemini') {
      return {
        tone: 'ok' as const,
        text: '当前生效：Gemini 原生 Google Search 实时联网检索。',
      };
    }
    if (provider === 'anthropic') {
      return {
        tone: 'ok' as const,
        text: '当前生效：Claude 原生 Web Search 实时联网检索。',
      };
    }

    const effectiveNativeModel = (searchModel.trim() || model.trim()).toLowerCase();
    const resolvedStyle =
      nativeSearchStyle !== 'auto'
        ? nativeSearchStyle
        : urlLower.includes('perplexity') ||
            effectiveNativeModel.includes('sonar') ||
            effectiveNativeModel.includes(':online')
          ? 'model_builtin'
          : urlLower.includes('api.deepseek.com')
            ? 'deepseek_web_search'
            : urlLower.includes('dashscope') ||
                urlLower.includes('aliyuncs') ||
                urlLower.includes('volces.com') ||
                urlLower.includes('ark.cn') ||
                urlLower.includes('hunyuan') ||
                urlLower.includes('bigmodel')
              ? 'enable_search'
              : effectiveNativeModel.includes('search')
                ? 'openai_web_search'
                : 'none';

    if (resolvedStyle === 'deepseek_web_search') {
      return {
        tone: 'ok' as const,
        text: '当前生效：DeepSeek 对话原生联网（deepseek_web_search，流式直出，按 Token 计费、不另收搜索费）。',
      };
    }
    if (resolvedStyle === 'enable_search') {
      return {
        tone: 'ok' as const,
        text: '当前生效：兼容网关原生联网（enable_search，百炼已自动开启返回网页来源）。',
      };
    }
    if (resolvedStyle === 'openai_web_search') {
      return {
        tone: 'ok' as const,
        text: '当前生效：OpenAI 原生联网（web_search_options）。',
      };
    }
    if (resolvedStyle === 'model_builtin') {
      return {
        tone: 'ok' as const,
        text: '当前生效：模型内置联网搜索（Perplexity Sonar / :online）。',
      };
    }

    return {
      tone: 'warn' as const,
      text: '当前 Base URL 与模型暂未匹配到内置原生联网协议，将回退模型内建知识；可配置外部搜索 API，或在下方「高级」手动指定协议。',
    };
  })();

  const handleImportBackupFile = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const res = await api.importBackup(parsed, 'merge');
      notify(`✓ 整库恢复成功：导入 ${res.importedTrees} 棵树、${res.importedNodes} 个节点`);
      if (onDataRestored) await onDataRestored();
    } catch (err) {
      notify(`恢复失败：${err instanceof Error ? err.message : String(err)}`, 'brick');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>AI 教练、语音与本地数据设置</h3>
            <div className="muted" style={{ fontSize: 13 }}>
              密钥仅保存在本机 SQLite 数据库，备份导出自动剔除密钥
            </div>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="field">
          <label>快捷填入常用模型预设</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map((p) => (
              <button key={p.label} type="button" className="btn sm" onClick={() => applyPreset(p)}>
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div className="field">
            <label>协议类型</label>
            <select
              className="select"
              value={provider}
              onChange={(e) => setProvider(e.target.value as ProviderType)}
            >
              <option value="openai_compatible">OpenAI 兼容（DeepSeek / Ollama / 通义等）</option>
              <option value="gemini">Google Gemini 原生协议</option>
              <option value="anthropic">Anthropic Claude 原生协议</option>
            </select>
          </div>
          <div className="field">
            <label>主力学习模型</label>
            <input
              className="input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="如 deepseek-flash / gpt-4o-mini"
            />
          </div>
        </div>

        <div className="field">
          <label>API Base URL</label>
          <input
            className="input"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
          />
        </div>

        <div className="field">
          <label>
            API Key{' '}
            {settings?.hasApiKey && (
              <span className="badge green" style={{ marginLeft: 6 }}>
                已保存：{settings.apiKeyMasked}
              </span>
            )}
          </label>
          <input
            className="input"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              settings?.hasApiKey
                ? '留空继续使用已保存密钥；填入新值覆盖（本地 Ollama 可留空）'
                : '粘贴你的 API Key（本地 Ollama 可留空）'
            }
          />
        </div>

        <div className="field">
          <label>第 07 步「红队修剪」与微课「红队体检」专用强模型（可选）</label>
          <input
            className="input"
            value={pruningModel}
            onChange={(e) => setPruningModel(e.target.value)}
            placeholder="留空复用主力模型；手动点击「红队体检」或第 07 步修剪时优先调用，如 deepseek-v4-pro"
          />
        </div>

        <div className="field">
          <label>你的背景与兴趣（供「02 土壤」生成跨界类比）</label>
          <textarea
            className="textarea"
            rows={2}
            value={userProfile}
            onChange={(e) => setUserProfile(e.target.value)}
            placeholder="例如：我是产品经理，喜欢物理学、咖啡和网络安全。"
          />
        </div>

        {/* Micro-Course & Web Search Grounding Config */}
        <div className="card soft" style={{ padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Globe size={15} /> 微课讲授风格与联网检索配置
            </div>
            {searchMode !== 'off' && (
              <label
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}
                title="仅控制新建蓝图与微课时的默认勾选状态；关闭后仍可在单节微课里手动开启联网"
              >
                <input
                  type="checkbox"
                  checked={webSearchEnabled}
                  onChange={(e) => setWebSearchEnabled(e.target.checked)}
                  style={{ accentColor: 'var(--green)' }}
                />
                蓝图与微课默认开启联网
              </label>
            )}
          </div>

          <div
            style={{
              padding: '8px 11px',
              borderRadius: 9,
              fontSize: 12.2,
              lineHeight: 1.5,
              border: '1px solid var(--line-soft)',
              background:
                effectiveSearchPreview.tone === 'ok'
                  ? 'var(--green-bg, rgba(46, 125, 82, 0.08))'
                  : effectiveSearchPreview.tone === 'warn'
                    ? 'var(--amber-bg, rgba(217, 119, 6, 0.09))'
                    : 'var(--bg)',
              color:
                effectiveSearchPreview.tone === 'ok'
                  ? 'var(--green-d)'
                  : effectiveSearchPreview.tone === 'warn'
                    ? 'var(--amber, #9a5b00)'
                    : 'var(--muted)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ flex: '1 1 260px' }}>{effectiveSearchPreview.text}</span>
            {searchMode !== 'off' && (
              <button
                type="button"
                className="btn sm"
                disabled={testingSearch || saving}
                onClick={handleTestSearch}
                style={{ flex: 'none' }}
              >
                <SearchCheck size={13} />
                {testingSearch ? '实测联网中...' : '保存并测试联网'}
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <div className="field">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <BookOpen size={12} /> 默认微课讲授深度
              </label>
              <select
                className="select"
                value={defaultLessonLevel}
                onChange={(e) => setDefaultLessonLevel(e.target.value as LessonLevel)}
              >
                <option value="beginner">🌱 零基础通俗（默认新树起点，可按树单独调整）</option>
                <option value="intermediate">🌿 略知一二（跳过定义，重机制与易混点）</option>
                <option value="advanced">🌲 专家深研（重边界、反例与方案权衡）</option>
              </select>
            </div>
            <div className="field">
              <label>联网检索策略</label>
              <select
                className="select"
                value={searchMode}
                onChange={(e) => {
                  setSearchMode(e.target.value as SearchMode);
                  setSearchTestResult(null);
                }}
              >
                <option value="auto">智能自动（优先外部搜索 API，否则用模型原生联网）</option>
                <option value="native">仅模型原生联网（DeepSeek / Gemini / Claude / 百炼）</option>
                <option value="search_api">仅外部搜索 API（先检索再精讲，引用最稳）</option>
                <option value="off">全局关闭联网（仅用模型内建知识）</option>
              </select>
            </div>
          </div>

          {(searchMode === 'auto' || searchMode === 'search_api') && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
              <div className="field">
                <label>外部搜索 API（可选，配置后优先于模型原生联网）</label>
                <select
                  className="select"
                  value={searchApiProvider}
                  onChange={(e) => {
                    setSearchApiProvider(e.target.value as SearchApiProvider);
                    setSearchTestResult(null);
                  }}
                >
                  <option value="none">不配置（DeepSeek / Gemini / Claude 默认走模型原生联网）</option>
                  <option value="deepseek">DeepSeek Search API（5元/千次，可复用上方主力 Key）</option>
                  <option value="bocha">博查搜索 Bocha（中文生态强）</option>
                  <option value="tavily">Tavily Search（中英文技术文档强）</option>
                  <option value="brave">Brave Web Search</option>
                </select>
              </div>
              {searchApiProvider !== 'none' && (
                <div className="field">
                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span>
                      搜索 API Key{' '}
                      {settings?.hasSearchApiKey && !clearSearchApiKey && (
                        <span className="badge green" style={{ marginLeft: 4 }}>
                          已保存：{settings.searchApiKeyMasked}
                        </span>
                      )}
                      {clearSearchApiKey && (
                        <span className="badge" style={{ marginLeft: 4 }}>
                          保存后将清空
                        </span>
                      )}
                    </span>
                    {settings?.hasSearchApiKey && !clearSearchApiKey && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ padding: '1px 6px', fontSize: 11.5, color: 'var(--brick)' }}
                        onClick={() => {
                          setClearSearchApiKey(true);
                          setSearchApiKey('');
                        }}
                      >
                        <Trash2 size={11} /> 清空
                      </button>
                    )}
                  </label>
                  <input
                    className="input"
                    type="password"
                    value={searchApiKey}
                    onChange={(e) => {
                      setSearchApiKey(e.target.value);
                      if (e.target.value) setClearSearchApiKey(false);
                    }}
                    placeholder={
                      searchApiProvider === 'deepseek'
                        ? '留空自动复用上方 DeepSeek 主力 API Key'
                        : settings?.hasSearchApiKey && !clearSearchApiKey
                          ? '留空继续使用已保存搜索 Key'
                          : '填入 Bocha / Tavily / Brave Key'
                    }
                  />
                </div>
              )}
            </div>
          )}

          {provider === 'openai_compatible' && (searchMode === 'auto' || searchMode === 'native') && (
            <details style={{ fontSize: 12.5 }}>
              <summary style={{ cursor: 'pointer', color: 'var(--muted)', fontWeight: 600 }}>
                高级：OpenAI 兼容原生联网协议 & 同网关专用联网模型
              </summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, marginTop: 8 }}>
                <div className="field">
                  <label>原生联网参数风格</label>
                  <select
                    className="select"
                    value={nativeSearchStyle}
                    onChange={(e) => {
                      setNativeSearchStyle(e.target.value as NativeSearchStyle);
                      setSearchTestResult(null);
                    }}
                  >
                    <option value="auto">自动按 Base URL / 模型识别</option>
                    <option value="deepseek_web_search">DeepSeek 原生工具（deepseek_web_search）</option>
                    <option value="enable_search">阿里云百炼 / 火山方舟（enable_search）</option>
                    <option value="openai_web_search">OpenAI 风格（web_search_options）</option>
                    <option value="model_builtin">模型内置搜索（Perplexity Sonar / :online）</option>
                  </select>
                </div>
                <div className="field">
                  <label>同网关专用联网模型（可选）</label>
                  <input
                    className="input"
                    value={searchModel}
                    onChange={(e) => setSearchModel(e.target.value)}
                    placeholder="仅原生联网时生效，须与上方 Base URL 同服务商；留空复用主力模型"
                  />
                </div>
              </div>
            </details>
          )}

          {searchTestResult && (
            <div
              className={`card ${searchTestResult.ok ? 'green-tint' : 'brick-tint'}`}
              style={{
                padding: '9px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 12.5,
                color: searchTestResult.ok ? 'var(--green-d)' : 'var(--brick)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                {searchTestResult.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                <span>
                  {searchTestResult.ok
                    ? `${searchTestResult.strategyLabel}（${searchTestResult.latencyMs}ms）：${searchTestResult.searchNote}`
                    : `联网测试失败：${searchTestResult.error || '未知错误'}`}
                </span>
              </div>
              {searchTestResult.ok && searchTestResult.replyPreview && (
                <div style={{ fontSize: 12, color: 'var(--ink2)' }}>
                  回复摘要：{searchTestResult.replyPreview}
                </div>
              )}
              {searchTestResult.ok && searchTestResult.citations.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {searchTestResult.citations.slice(0, 3).map((c, idx) => (
                    <a
                      key={`${c.url}-${idx}`}
                      href={c.url}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 11.5,
                        padding: '2px 7px',
                        borderRadius: 999,
                        background: 'var(--card)',
                        border: '1px solid var(--line-soft)',
                        color: 'var(--green-d)',
                        textDecoration: 'none',
                        maxWidth: 260,
                      }}
                    >
                      <ExternalLink size={11} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {c.title}
                      </span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="muted" style={{ fontSize: 12, lineHeight: 1.55 }}>
            适用范围：主题蓝图推演与微课备课/精讲（文档深读树默认严格锚定上传原文切片，不混入联网检索）。DeepSeek 官方默认走对话原生 <code>deepseek_web_search</code>，仅按 Token 计费、不另收搜索费。
          </div>
        </div>

        {/* Whisper Voice Transcription Optional Config */}
        <details className="card soft" style={{ padding: '12px 14px' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 13.5, color: 'var(--green-d)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Mic size={14} /> Whisper 语音转写高级配置（可选，默认使用浏览器原生语音听写）
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 8 }}>
              <div className="field">
                <label>Whisper Base URL（留空复用上方 Base URL）</label>
                <input
                  className="input"
                  value={whisperBaseUrl}
                  onChange={(e) => setWhisperBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </div>
              <div className="field">
                <label>转写模型名</label>
                <input
                  className="input"
                  value={whisperModel}
                  onChange={(e) => setWhisperModel(e.target.value)}
                  placeholder="whisper-1"
                />
              </div>
            </div>
            <div className="field">
              <label>
                Whisper API Key（留空复用主力 Key）
                {settings?.hasWhisperKey && (
                  <span className="badge green" style={{ marginLeft: 6 }}>
                    已单独保存：{settings.whisperApiKeyMasked}
                  </span>
                )}
              </label>
              <input
                className="input"
                type="password"
                value={whisperApiKey}
                onChange={(e) => setWhisperApiKey(e.target.value)}
                placeholder="可选：单独指定语音接口密钥"
              />
            </div>
          </div>
        </details>

        {/* Full Local JSON Backup & Restore */}
        <div className="card green-tint" style={{ padding: '12px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Database size={16} color="var(--green-d)" />
            <div style={{ fontSize: 13 }}>
              <b style={{ color: 'var(--green-d)' }}>整库 JSON 数据备份与恢复</b>
              <div className="muted" style={{ fontSize: 12 }}>
                一键导出全部树/节点/修剪/跨树连线（不含密钥），随时跨机恢复
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <a className="btn sm" href="/api/backup/export" download>
              <Download size={13} /> 整库备份
            </a>
            <input
              ref={backupFileRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                handleImportBackupFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn sm"
              disabled={importing}
              onClick={() => backupFileRef.current?.click()}
            >
              <Upload size={13} /> {importing ? '导入中...' : '合并恢复'}
            </button>
          </div>
        </div>

        {testResult && (
          <div
            className={`card ${testResult.ok ? 'green-tint' : 'brick-tint'}`}
            style={{
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 13,
              color: testResult.ok ? 'var(--green-d)' : 'var(--brick)',
            }}
          >
            {testResult.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
            <span>{testResult.text}</span>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <button type="button" className="btn" disabled={testing || saving} onClick={handleTest}>
            <PlugZap size={15} />
            {testing ? '测试连通中...' : '保存并测试连接'}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn ghost" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={saving}
              onClick={async () => {
                await handleSave();
                notify('✓ 设置已保存');
                onClose();
              }}
            >
              <Save size={15} />
              {saving ? '保存中...' : '保存设置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
