import React, { useCallback, useEffect, useState } from 'react';
import { Inbox, Search, Settings } from 'lucide-react';
import type {
  AISettingsPublic,
  QuickstartResult,
  SoilSpark,
  SourceTreeCreateResult,
  StudyPulse,
  TreeDetail,
  TreeSummary,
} from '../shared/types';
import { api } from './api/client';
import { HomeView } from './views/HomeView';
import { TreeWorkspace } from './views/TreeWorkspace';
import { ImmersiveStudyView } from './views/ImmersiveStudyView';
import { SourceDigestView } from './views/SourceDigestView';
import { InboxView } from './views/InboxView';
import { SettingsModal } from './components/SettingsModal';
import { CommandPalette } from './components/CommandPalette';
import { ToastProvider } from './components/Toast';
import { useTreeNotebook } from './hooks/useTreeNotebook';
import { useTreeGenerationJob } from './hooks/useTreeGenerationJob';

export interface OpenTreeOptions {
  focusNodeId?: string | null;
  lessonId?: string | null;
  autoOpenBlueprint?: boolean;
  mode?: 'digest' | 'immersive' | 'panorama';
}

const AppInner: React.FC = () => {
  const [trees, setTrees] = useState<TreeSummary[]>([]);
  const [globalSoil, setGlobalSoil] = useState<SoilSpark[]>([]);
  const [studyPulse, setStudyPulse] = useState<StudyPulse | null>(null);
  const [pendingInboxCount, setPendingInboxCount] = useState(0);
  const [activeDetail, setActiveDetail] = useState<TreeDetail | null>(null);
  const [studyMode, setStudyMode] = useState<'digest' | 'immersive' | 'panorama'>('immersive');
  const [initialFocusNodeId, setInitialFocusNodeId] = useState<string | null>(null);
  const [initialLessonId, setInitialLessonId] = useState<string | null>(null);
  const [initialOpenBlueprint, setInitialOpenBlueprint] = useState(false);
  const [showInbox, setShowInbox] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [settings, setSettings] = useState<AISettingsPublic | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refreshHome = useCallback(async () => {
    const [treeList, soilList, cfg, inboxList, pulse] = await Promise.all([
      api.listTrees(),
      api.listSoil(),
      api.getSettings(),
      api.listInbox('pending'),
      api.getStudyPulse().catch(() => null),
    ]);
    setTrees(treeList);
    setGlobalSoil(soilList);
    setSettings(cfg);
    setPendingInboxCount(inboxList.length);
    setStudyPulse(pulse);
  }, []);

  useEffect(() => {
    refreshHome()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [refreshHome]);

  // Global Cmd+K / Ctrl+K Command Palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowSearch((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openTree = async (
    treeId: string,
    focusNodeId?: string | null,
    opts?: OpenTreeOptions,
  ) => {
    setError('');
    setShowInbox(false);
    try {
      const detail = await api.getTree(treeId);
      const hasStudyNodes = detail.nodes.some(
        (n) => n.nodeType === 'trunk' || n.nodeType === 'branch',
      );
      const isSourceTree =
        detail.tree.treeKind === 'source' && Boolean(detail.tree.sourceDigest);
      const resolvedMode: 'digest' | 'immersive' | 'panorama' =
        opts?.mode ??
        (opts?.autoOpenBlueprint
          ? 'panorama'
          : isSourceTree && !focusNodeId && !opts?.focusNodeId
            ? 'digest'
            : hasStudyNodes
              ? 'immersive'
              : 'panorama');

      setInitialFocusNodeId(opts?.focusNodeId ?? focusNodeId ?? null);
      setInitialLessonId(opts?.lessonId ?? null);
      setInitialOpenBlueprint(Boolean(opts?.autoOpenBlueprint));
      setStudyMode(resolvedMode);
      setActiveDetail(detail);
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleQuickstartReady = (res: QuickstartResult) => {
    setError('');
    setShowInbox(false);
    setInitialFocusNodeId(res.firstTrunkId);
    setInitialLessonId(res.firstLessonId);
    setInitialOpenBlueprint(false);
    setStudyMode('immersive');
    setActiveDetail(res.detail);
    window.scrollTo(0, 0);
    refreshHome().catch(() => {});
  };

  const handleSourceTreeReady = (res: SourceTreeCreateResult) => {
    setError('');
    setShowInbox(false);
    setInitialFocusNodeId(null);
    setInitialLessonId(null);
    setInitialOpenBlueprint(false);
    setStudyMode('digest');
    setActiveDetail(res.detail);
    window.scrollTo(0, 0);
    refreshHome().catch(() => {});
  };

  const backHome = async () => {
    setShowInbox(false);
    setActiveDetail(null);
    setInitialFocusNodeId(null);
    setInitialLessonId(null);
    setInitialOpenBlueprint(false);
    await refreshHome().catch(() => {});
  };

  const handleInboxChanged = async () => {
    await refreshHome().catch(() => {});
    if (activeDetail) {
      const refreshed = await api.getTree(activeDetail.tree.id).catch(() => null);
      if (refreshed) setActiveDetail(refreshed);
    }
  };

  const inTreeView = Boolean(activeDetail && !showInbox);
  const notebook = useTreeNotebook(inTreeView ? activeDetail?.tree.id ?? null : null);
  const generationJob = useTreeGenerationJob(inTreeView ? activeDetail?.tree.id ?? null : null);

  return (
    <>
      {!inTreeView && (
        <header className="topbar">
          <button type="button" className="brand" onClick={backHome}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path d="M12 2 5 11h3l-4 6h6v5h4v-5h6l-4-6h3z" fill="#2E6B3C" />
            </svg>
            <span>知树 · Knowledge Tree</span>
          </button>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn sm"
              title="跨全森林秒搜与速记 (⌘K)"
              onClick={() => setShowSearch(true)}
            >
              <Search size={14} /> <span className="desktop-only">搜索 ⌘K</span>
            </button>
            <button
              type="button"
              className={`btn sm ${showInbox ? 'primary' : ''}`}
              onClick={() => setShowInbox((v) => !v)}
            >
              <Inbox size={14} />
              <span className="desktop-only">收集箱</span>
              {pendingInboxCount > 0 && (
                <span className="badge green" style={{ padding: '0 6px', fontSize: 11, marginLeft: 2 }}>
                  {pendingInboxCount}
                </span>
              )}
            </button>
            {settings && (
              <span className="badge desktop-only" style={{ display: 'inline-flex' }}>
                {settings.hasApiKey || settings.baseUrl.includes('localhost')
                  ? settings.model
                  : '未配密钥'}
              </span>
            )}
            <button type="button" className="btn sm" onClick={() => setShowSettings(true)}>
              <Settings size={14} /> <span className="desktop-only">AI 设置</span>
            </button>
          </div>
        </header>
      )}

      {error && (
        <div style={{ maxWidth: 1180, margin: '12px auto 0', padding: '0 22px' }}>
          <div className="card brick-tint" style={{ color: 'var(--brick)', padding: '10px 14px', fontSize: 13.5 }}>
            {error}
          </div>
        </div>
      )}

      {loading ? (
        <div className="page-wrap muted" style={{ textAlign: 'center', paddingTop: 80 }}>
          正在唤醒本地知识森林...
        </div>
      ) : showInbox ? (
        <InboxView
          trees={trees}
          defaultTreeId={activeDetail?.tree.id ?? null}
          onBack={() => setShowInbox(false)}
          onChanged={handleInboxChanged}
        />
      ) : activeDetail ? (
        studyMode === 'digest' ? (
          <SourceDigestView
            detail={activeDetail}
            settings={settings}
            notebook={notebook}
            generationJob={generationJob}
            nodeLessonProgress={studyPulse?.nodeLessonProgress}
            onDetailChange={setActiveDetail}
            onBackHome={backHome}
            onEnterImmersive={(nodeId, lessonId) => {
              setInitialFocusNodeId(nodeId ?? null);
              setInitialLessonId(lessonId ?? null);
              setStudyMode('immersive');
            }}
            onSwitchToPanorama={(nodeId) => {
              setInitialFocusNodeId(nodeId ?? null);
              setStudyMode('panorama');
            }}
            onOpenSettings={() => setShowSettings(true)}
          />
        ) : studyMode === 'immersive' ? (
          <ImmersiveStudyView
            detail={activeDetail}
            initialNodeId={initialFocusNodeId}
            initialLessonId={initialLessonId}
            settings={settings}
            notebook={notebook}
            generationJob={generationJob}
            nodeLessonProgress={studyPulse?.nodeLessonProgress}
            onDetailChange={setActiveDetail}
            onBackHome={backHome}
            onOpenDigest={
              activeDetail.tree.treeKind === 'source'
                ? () => setStudyMode('digest')
                : undefined
            }
            onSwitchToPanorama={(nodeId) => {
              setInitialFocusNodeId(nodeId ?? null);
              setStudyMode('panorama');
            }}
            onOpenSettings={() => setShowSettings(true)}
          />
        ) : (
          <TreeWorkspace
            detail={activeDetail}
            initialFocusNodeId={initialFocusNodeId}
            initialOpenBlueprint={initialOpenBlueprint}
            notebook={notebook}
            generationJob={generationJob}
            nodeLessonProgress={studyPulse?.nodeLessonProgress}
            onConsumeInitialBlueprint={() => setInitialOpenBlueprint(false)}
            onSwitchToDigest={
              activeDetail.tree.treeKind === 'source'
                ? () => setStudyMode('digest')
                : undefined
            }
            onSwitchToImmersive={(nodeId) => {
              setInitialFocusNodeId(nodeId ?? null);
              setInitialLessonId(null);
              setStudyMode('immersive');
            }}
            pendingInboxCount={pendingInboxCount}
            settings={settings}
            onDetailChange={setActiveDetail}
            onBackHome={backHome}
            onOpenTree={(id, nodeId) => openTree(id, nodeId)}
            onOpenInbox={() => setShowInbox(true)}
            onOpenSettings={() => setShowSettings(true)}
            onOpenSearch={() => setShowSearch(true)}
          />
        )
      ) : (
        <HomeView
          trees={trees}
          globalSoil={globalSoil}
          studyPulse={studyPulse}
          settings={settings}
          onOpenTree={openTree}
          onQuickstartReady={handleQuickstartReady}
          onSourceTreeReady={handleSourceTreeReady}
          onRefresh={refreshHome}
        />
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onSaved={setSettings}
          onDataRestored={refreshHome}
          onClose={() => setShowSettings(false)}
        />
      )}

      <CommandPalette
        open={showSearch}
        activeTreeId={activeDetail?.tree.id ?? null}
        onClose={() => setShowSearch(false)}
        onSelectTree={(id, nodeId) => openTree(id, nodeId)}
        onOpenInbox={() => setShowInbox(true)}
      />
    </>
  );
};

export const App: React.FC = () => (
  <ToastProvider>
    <AppInner />
  </ToastProvider>
);
