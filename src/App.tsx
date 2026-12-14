import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Link2,
  Loader2,
  Moon,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {User} from 'firebase/auth';
import {ConfirmDialog} from './components/ConfirmDialog';
import {GoogleSignInButton} from './components/GoogleSignInButton';
import {OfflineIndicator} from './components/OfflineIndicator';
import {PWAInstallButton} from './components/PWAInstallButton';
import {ShareVaultModal} from './components/ShareVaultModal';
import {StatusBanner} from './components/StatusBanner';
import {VaultCard} from './components/VaultCard';
import {
  clearCachedToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './lib/googleAuth';
import {
  deleteVaultItemInWorkspace,
  ensureVaultWorkspace,
  fetchVaultItems,
  saveArchiveToWorkspace,
  updateVaultItemInWorkspace,
  WorkspaceAuthError,
  type WorkspaceSetup,
} from './lib/googleWorkspace';
import {
  CATEGORY_LABELS,
  VAULT_CATEGORIES,
  type ArchivePipelineResult,
  type ArchiveStage,
  type SearchMatch,
  type VaultCategory,
  type VaultItem,
} from './types';

const CACHE_STORAGE_KEY = 'ig_vault_items_cache_v1';
const THEME_STORAGE_KEY = 'ig_vault_theme';

function extractAndCleanInstagramUrl(rawInput: string): string | null {
  const match = String(rawInput || '').match(/https?:\/\/[^\s"'<>]+/i);
  const candidate = match ? match[0] : String(rawInput || '').trim();
  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const isIG =
      host === 'instagram.com' ||
      host === 'www.instagram.com' ||
      host === 'm.instagram.com' ||
      host === 'instagr.am';
    if (!isIG) return null;

    parsed.search = '';
    parsed.hash = '';
    parsed.protocol = 'https:';
    parsed.hostname = host === 'instagr.am' ? 'www.instagram.com' : host;
    if (!parsed.pathname.endsWith('/')) {
      parsed.pathname = `${parsed.pathname}/`;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function readCachedItems(): VaultItem[] {
  try {
    const raw = localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as VaultItem[]) : [];
  } catch {
    return [];
  }
}

function writeCachedItems(items: VaultItem[]) {
  try {
    localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(items.slice(0, 200)));
  } catch {
    // Ignore quota errors
  }
}

function getInitialTheme(): 'dark' | 'light' {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light') return 'light';
  } catch {
    // Ignore storage errors
  }
  return 'dark';
}

export default function App() {
  // Theme state (Dark Mode as default)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => getInitialTheme());

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#020617' : '#2563eb');
    }
  }, [theme]);

  // Auth & Workspace state
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSetup | null>(null);

  // Feed & Cache state
  const [items, setItems] = useState<VaultItem[]>(() => readCachedItems());
  const [isLoadingFeed, setIsLoadingFeed] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<'All' | VaultCategory>('All');
  const [instantPreviewMap, setInstantPreviewMap] = useState<Record<string, string>>({});

  // Archive pipeline state
  const [manualUrl, setManualUrl] = useState('');
  const [stage, setStage] = useState<ArchiveStage>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [canUseScreenshotFallback, setCanUseScreenshotFallback] = useState(false);
  const [savedPreviewItem, setSavedPreviewItem] = useState<VaultItem | null>(null);
  const [pendingArchiveResult, setPendingArchiveResult] = useState<ArchivePipelineResult | null>(
    null
  );

  // Screenshot fallback state
  const [showScreenshotPanel, setShowScreenshotPanel] = useState(false);
  const [screenshotFile, setScreenshotFile] = useState<{
    base64: string;
    mimeType: string;
    name: string;
    dataUrl: string;
  } | null>(null);
  const [screenshotCaption, setScreenshotCaption] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');

  // Vague-memory AI search state
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(null);
  const [searchMatches, setSearchMatches] = useState<SearchMatch[] | null>(null);

  // Modals & Confirmation state
  const [showShareModal, setShowShareModal] = useState(false);
  const [pendingEdit, setPendingEdit] = useState<{
    item: VaultItem;
    updates: {name: string; category: VaultCategory; location: string};
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<VaultItem | null>(null);
  const [isMutating, setIsMutating] = useState(false);

  const shareHandledRef = useRef(false);
  const accessTokenRef = useRef<string | null>(null);
  const workspaceRef = useRef<WorkspaceSetup | null>(null);
  const pendingArchiveRef = useRef<ArchivePipelineResult | null>(null);
  const syncedOnRestoreRef = useRef(false);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);

  useEffect(() => {
    pendingArchiveRef.current = pendingArchiveResult;
  }, [pendingArchiveResult]);

  const handleAuthExpired = useCallback(() => {
    clearCachedToken();
    setAccessToken(null);
    setNeedsAuth(true);
    setAuthError('Sesi Google berakhir. Masuk kembali untuk menyinkronkan dengan Drive & Sheets.');
  }, []);

  const syncWorkspaceAndFeed = useCallback(
    async (token: string): Promise<WorkspaceSetup | null> => {
      setIsLoadingFeed(true);
      setFeedError(null);
      try {
        const ws = await ensureVaultWorkspace(token);
        setWorkspace(ws);
        workspaceRef.current = ws;
        const rows = await fetchVaultItems(token, ws);
        setItems(rows);
        writeCachedItems(rows);
        return ws;
      } catch (err) {
        if (err instanceof WorkspaceAuthError) {
          handleAuthExpired();
        } else {
          setFeedError((err as Error).message || 'Gagal memuat IG Vault Index.');
        }
        return null;
      } finally {
        setIsLoadingFeed(false);
      }
    },
    [handleAuthExpired]
  );

  const persistArchiveToGoogle = useCallback(
    async (result: ArchivePipelineResult, token: string, existingWorkspace?: WorkspaceSetup | null) => {
      setStage('saving');
      setStatusMessage('Menyimpan foto & ringkasan ke Google Drive...');
      try {
        const ws = existingWorkspace || (await ensureVaultWorkspace(token));
        setWorkspace(ws);
        workspaceRef.current = ws;

        const saved = await saveArchiveToWorkspace(token, ws, result);
        const dataUrl = `data:${result.imageMimeType};base64,${result.imageBase64}`;
        setInstantPreviewMap((prev) => ({...prev, [saved.id]: dataUrl}));

        setItems((prev) => {
          const next = [saved, ...prev];
          writeCachedItems(next);
          return next;
        });

        setPendingArchiveResult(null);
        pendingArchiveRef.current = null;
        setSavedPreviewItem(saved);
        setStage('saved');
        setStatusMessage('Disimpan ke Drive!');
      } catch (err) {
        if (err instanceof WorkspaceAuthError) {
          setPendingArchiveResult(result);
          pendingArchiveRef.current = result;
          setStage('idle');
          handleAuthExpired();
        } else {
          setStage('error');
          setArchiveError((err as Error).message || 'Gagal menyimpan ke Google Drive.');
          setCanUseScreenshotFallback(false);
        }
      }
    },
    [handleAuthExpired]
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (authedUser, token) => {
        setUser(authedUser);
        setAccessToken(token);
        accessTokenRef.current = token;
        setNeedsAuth(false);
        setIsRestoringSession(false);
        setAuthError(null);

        if (!syncedOnRestoreRef.current) {
          syncedOnRestoreRef.current = true;
          void syncWorkspaceAndFeed(token).then((ws) => {
            if (pendingArchiveRef.current) {
              void persistArchiveToGoogle(pendingArchiveRef.current, token, ws);
            }
          });
        } else if (pendingArchiveRef.current) {
          void persistArchiveToGoogle(pendingArchiveRef.current, token, workspaceRef.current);
        }
      },
      (maybeUser) => {
        setUser(maybeUser);
        setAccessToken(null);
        accessTokenRef.current = null;
        setNeedsAuth(true);
        setIsRestoringSession(false);
        syncedOnRestoreRef.current = false;
      },
      () => {
        setIsRestoringSession(true);
      }
    );
    return () => unsubscribe();
  }, [persistArchiveToGoogle, syncWorkspaceAndFeed]);

  const handleLogin = useCallback(
    async (selectAccount = false) => {
      setIsLoggingIn(true);
      setAuthError(null);
      try {
        const res = await googleSignIn(selectAccount, selectAccount ? null : user?.email);
        if (res) {
          setUser(res.user);
          setAccessToken(res.accessToken);
          accessTokenRef.current = res.accessToken;
          setNeedsAuth(false);
          syncedOnRestoreRef.current = true;
          const ws = await syncWorkspaceAndFeed(res.accessToken);
          if (pendingArchiveRef.current) {
            await persistArchiveToGoogle(pendingArchiveRef.current, res.accessToken, ws);
          }
        }
      } catch (err) {
        const msg = (err as Error).message || 'Proses masuk Google belum selesai.';
        setAuthError(msg);
      } finally {
        setIsLoggingIn(false);
      }
    },
    [persistArchiveToGoogle, syncWorkspaceAndFeed, user?.email]
  );

  const handleSignOut = async () => {
    await logout();
    setUser(null);
    setAccessToken(null);
    accessTokenRef.current = null;
    setWorkspace(null);
    workspaceRef.current = null;
    syncedOnRestoreRef.current = false;
    setNeedsAuth(true);
    setShowShareModal(false);
  };

  const runArchivePipeline = useCallback(
    async (rawUrl: string) => {
      const cleaned = extractAndCleanInstagramUrl(rawUrl);
      if (!cleaned) {
        setStage('error');
        setArchiveError('Masukkan tautan postingan atau reel instagram.com yang valid.');
        setCanUseScreenshotFallback(false);
        return;
      }

      setManualUrl(cleaned);
      setSavedPreviewItem(null);
      setArchiveError(null);
      setCanUseScreenshotFallback(false);
      setPendingArchiveResult(null);
      pendingArchiveRef.current = null;
      setStage('scraping');
      setStatusMessage('Mengambil postingan Instagram...');

      try {
        const response = await fetch('/api/archive?stream=1', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({instagramUrl: cleaned}),
        });

        const contentType = response.headers.get('content-type') || '';
        if (!response.ok && !contentType.includes('text/event-stream')) {
          const errJson = (await response.json().catch(() => ({}))) as {
            error?: string;
            canUseScreenshotFallback?: boolean;
          };
          setStage('error');
          setArchiveError(errJson.error || `Gagal mengambil postingan (${response.status}).`);
          setCanUseScreenshotFallback(Boolean(errJson.canUseScreenshotFallback));
          if (errJson.canUseScreenshotFallback) {
            setScreenshotUrl(cleaned);
          }
          return;
        }

        if (contentType.includes('text/event-stream') && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let finalResult: ArchivePipelineResult | null = null;

          while (true) {
            const {value, done} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, {stream: true});

            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() || '';

            for (const block of blocks) {
              const lines = block.split('\n');
              let eventName = 'message';
              let dataStr = '';
              for (const line of lines) {
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
              }
              if (!dataStr) continue;
              const payload = JSON.parse(dataStr);

              if (eventName === 'progress') {
                setStage(payload.step as ArchiveStage);
                setStatusMessage(payload.message || 'Memproses...');
              } else if (eventName === 'error') {
                setStage('error');
                setArchiveError(payload.error || 'Tidak dapat mengambil postingan ini.');
                setCanUseScreenshotFallback(Boolean(payload.canUseScreenshotFallback));
                if (payload.canUseScreenshotFallback) {
                  setScreenshotUrl(cleaned);
                }
                return;
              } else if (eventName === 'complete') {
                finalResult = payload as ArchivePipelineResult;
              }
            }
          }

          if (!finalResult) {
            throw new Error('Aliran proses arsip berhenti tanpa mengembalikan data postingan.');
          }

          const token = accessTokenRef.current || getAccessToken();
          if (token) {
            await persistArchiveToGoogle(finalResult, token, workspaceRef.current);
          } else {
            setPendingArchiveResult(finalResult);
            pendingArchiveRef.current = finalResult;
            setStage('idle');
          }
        } else {
          const data = (await response.json()) as ArchivePipelineResult;
          const token = accessTokenRef.current || getAccessToken();
          if (token) {
            await persistArchiveToGoogle(data, token, workspaceRef.current);
          } else {
            setPendingArchiveResult(data);
            pendingArchiveRef.current = data;
            setStage('idle');
          }
        }
      } catch (err) {
        setStage('error');
        setArchiveError((err as Error).message || 'Terjadi gangguan jaringan saat mengarsipkan.');
        setCanUseScreenshotFallback(true);
        setScreenshotUrl(cleaned);
      }
    },
    [persistArchiveToGoogle]
  );

  // Check URL parameters from PWA Share Target on mount
  useEffect(() => {
    if (shareHandledRef.current) return;
    shareHandledRef.current = true;

    const params = new URLSearchParams(window.location.search);
    const sharedUrlParam = params.get('url') || '';
    const sharedTextParam = params.get('text') || '';
    const sharedTitleParam = params.get('title') || '';

    const candidateUrl =
      extractAndCleanInstagramUrl(sharedUrlParam) ||
      extractAndCleanInstagramUrl(sharedTextParam) ||
      extractAndCleanInstagramUrl(sharedTitleParam);

    if (candidateUrl) {
      window.history.replaceState({}, '', '/');
      void runArchivePipeline(candidateUrl);
    }
  }, [runArchivePipeline]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualUrl.trim()) return;
    void runArchivePipeline(manualUrl);
  };

  const handleScreenshotFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) return;
      const base64 = dataUrl.slice(commaIdx + 1);
      const mimeType = file.type || 'image/jpeg';
      setScreenshotFile({base64, mimeType, name: file.name, dataUrl});
    };
    reader.readAsDataURL(file);
  };

  const handleScreenshotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!screenshotFile) return;

    setSavedPreviewItem(null);
    setArchiveError(null);
    setCanUseScreenshotFallback(false);
    setStage('analyzing');
    setStatusMessage('Menganalisis screenshot dengan Gemini...');

    try {
      const res = await fetch('/api/analyze-screenshot', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          imageBase64: screenshotFile.base64,
          imageMimeType: screenshotFile.mimeType,
          caption: screenshotCaption,
          instagramUrl: screenshotUrl,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menganalisis screenshot.');
      }

      const result = data as ArchivePipelineResult;
      const token = accessTokenRef.current || getAccessToken();
      if (token) {
        await persistArchiveToGoogle(result, token, workspaceRef.current);
        setScreenshotFile(null);
        setScreenshotCaption('');
        setScreenshotUrl('');
        setShowScreenshotPanel(false);
      } else {
        setPendingArchiveResult(result);
        pendingArchiveRef.current = result;
        setStage('idle');
      }
    } catch (err) {
      setStage('error');
      setArchiveError((err as Error).message || 'Tidak dapat menganalisis screenshot.');
    }
  };

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setActiveSearchQuery(null);
      setSearchMatches(null);
      setSearchError(null);
      return;
    }

    if (items.length === 0) {
      setActiveSearchQuery(trimmed);
      setSearchMatches([]);
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    try {
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({query: trimmed, items}),
      });
      const data = (await res.json()) as {matches?: SearchMatch[]; error?: string};
      if (!res.ok) {
        throw new Error(data.error || 'Pencarian gagal.');
      }
      setActiveSearchQuery(trimmed);
      setSearchMatches(data.matches || []);
    } catch (err) {
      setSearchError((err as Error).message || 'Pencarian memori AI gagal.');
    } finally {
      setIsSearching(false);
    }
  };

  const clearSearch = () => {
    setSearchQuery('');
    setActiveSearchQuery(null);
    setSearchMatches(null);
    setSearchError(null);
  };

  const confirmAndApplyEdit = async () => {
    if (!pendingEdit || !accessToken || !workspace) return;
    setIsMutating(true);
    try {
      const updated = await updateVaultItemInWorkspace(
        accessToken,
        workspace,
        pendingEdit.item,
        pendingEdit.updates
      );
      setItems((prev) => {
        const next = prev.map((it) => (it.id === updated.id ? updated : it));
        writeCachedItems(next);
        return next;
      });
      if (savedPreviewItem && savedPreviewItem.id === updated.id) {
        setSavedPreviewItem(updated);
      }
      setPendingEdit(null);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
      } else {
        setFeedError((err as Error).message || 'Gagal memperbarui entri.');
      }
      setPendingEdit(null);
    } finally {
      setIsMutating(false);
    }
  };

  const confirmAndApplyDelete = async () => {
    if (!pendingDelete || !accessToken || !workspace) return;
    setIsMutating(true);
    try {
      await deleteVaultItemInWorkspace(accessToken, workspace, pendingDelete);
      const deletedId = pendingDelete.id;
      setItems((prev) => {
        const next = prev.filter((it) => it.id !== deletedId);
        writeCachedItems(next);
        return next;
      });
      if (savedPreviewItem && savedPreviewItem.id === deletedId) {
        setSavedPreviewItem(null);
        setStage('idle');
      }
      const refreshed = await fetchVaultItems(accessToken, workspace);
      setItems(refreshed);
      writeCachedItems(refreshed);
      setPendingDelete(null);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
      } else {
        setFeedError((err as Error).message || 'Gagal menghapus entri.');
      }
      setPendingDelete(null);
    } finally {
      setIsMutating(false);
    }
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {All: items.length};
    for (const cat of VAULT_CATEGORIES) counts[cat] = 0;
    for (const item of items) {
      counts[item.category] = (counts[item.category] || 0) + 1;
    }
    return counts;
  }, [items]);

  const matchReasonById = useMemo(() => {
    const map = new Map<string, string>();
    if (searchMatches) {
      for (const m of searchMatches) {
        map.set(m.id, m.reason);
      }
    }
    return map;
  }, [searchMatches]);

  const displayedItems = useMemo(() => {
    let base = items;
    if (searchMatches !== null) {
      const byId = new Map(items.map((it) => [it.id, it]));
      base = searchMatches
        .map((m) => byId.get(m.id))
        .filter((it): it is VaultItem => Boolean(it));
    }
    if (activeCategory !== 'All') {
      base = base.filter((it) => it.category === activeCategory);
    }
    return base;
  }, [items, searchMatches, activeCategory]);

  const isArchiving =
    stage === 'scraping' || stage === 'downloading' || stage === 'analyzing' || stage === 'saving';

  return (
    <div className="min-h-screen bg-[#f7f8fa] dark:bg-slate-950 text-slate-900 dark:text-slate-100 pb-20 transition-colors duration-200">
      {/* Compact Sticky Top App Bar (<= 56px to respect 15% mobile sticky cap) */}
      <header className="sticky top-0 z-30 h-14 border-b border-slate-200/80 dark:border-slate-800/90 bg-white/90 dark:bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <a
            href="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            IG Vault
          </a>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Aktifkan mode terang' : 'Aktifkan mode gelap'}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4 text-slate-600" aria-hidden="true" />
              )}
            </button>

            <PWAInstallButton />

            {accessToken && user ? (
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Users className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span className="max-w-[110px] truncate">
                  {user.displayName?.split(' ')[0] || 'Vault'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleLogin(false)}
                disabled={isLoggingIn || isRestoringSession}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
              >
                {isRestoringSession ? 'Memuat...' : isLoggingIn ? 'Masuk...' : 'Masuk'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 sm:px-6 pt-5 sm:pt-7 space-y-6">
        {/* 1. Prominent AI Vague-Memory Search Bar */}
        <section aria-label="Pencarian memori AI" className="space-y-2.5">
          <form onSubmit={handleSearchSubmit} className="relative">
            <label htmlFor="vague-memory-search" className="sr-only">
              Ceritakan apa yang samar-samar kamu ingat
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500"
                  aria-hidden="true"
                />
                <input
                  id="vague-memory-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (!e.target.value.trim() && activeSearchQuery) {
                      clearSearch();
                    }
                  }}
                  placeholder="Ceritakan apa yang samar-samar kamu ingat (mis. 'kafe matcha di jakarta selatan' atau 'outer linen krem')..."
                  className="w-full min-h-[48px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-10 pr-10 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 shadow-xs focus:border-blue-600 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={clearSearch}
                    aria-label="Hapus pencarian"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={isSearching || !searchQuery.trim()}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 whitespace-nowrap shrink-0"
              >
                {isSearching ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Mencari...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    <span>Cari Ingatan</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {searchError && (
            <p className="text-xs font-medium text-red-600 dark:text-red-400 px-1">{searchError}</p>
          )}

          {activeSearchQuery && searchMatches !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-600 dark:text-slate-400">
              <span>
                Ditemukan{' '}
                <strong className="tabular-nums text-slate-900 dark:text-slate-100">
                  {searchMatches.length}
                </strong>{' '}
                hasil yang cocok untuk &ldquo;{activeSearchQuery}&rdquo;
              </span>
              <button
                type="button"
                onClick={clearSearch}
                className="font-semibold text-blue-600 dark:text-blue-400 hover:underline min-h-[36px] px-1"
              >
                Tampilkan semua simpanan
              </button>
            </div>
          )}
        </section>

        {/* 2. Status Banner (Done immediately after saved—no post-share edit form) */}
        <StatusBanner
          stage={stage}
          statusMessage={statusMessage}
          errorMessage={archiveError}
          canUseScreenshotFallback={canUseScreenshotFallback}
          savedItem={savedPreviewItem}
          needsAuthToFinishSave={Boolean(pendingArchiveResult && !accessToken)}
          onSignInToFinish={() => void handleLogin(false)}
          onOpenScreenshotFallback={() => setShowScreenshotPanel(true)}
          onDismiss={() => {
            setStage('idle');
            setArchiveError(null);
            setSavedPreviewItem(null);
          }}
        />

        {/* Quick Capture Bar + Collapsible Screenshot Fallback */}
        <section
          aria-label="Arsipkan postingan Instagram"
          className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs space-y-3.5"
        >
          <form onSubmit={handleManualSubmit} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Link2
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500"
                aria-hidden="true"
              />
              <input
                type="url"
                inputMode="url"
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="Tempel tautan postingan atau reel Instagram..."
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-10 pr-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={isArchiving || !manualUrl.trim()}
                className="flex-1 sm:flex-none min-h-[44px] rounded-xl bg-slate-900 dark:bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 dark:hover:bg-blue-500 disabled:bg-slate-300 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 whitespace-nowrap"
              >
                {isArchiving ? 'Mengarsipkan...' : 'Arsipkan'}
              </button>

              <button
                type="button"
                onClick={() => setShowScreenshotPanel((prev) => !prev)}
                aria-expanded={showScreenshotPanel}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
              >
                <Camera className="h-4 w-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                <span>Screenshot</span>
                {showScreenshotPanel ? (
                  <ChevronUp className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                )}
              </button>
            </div>
          </form>

          {showScreenshotPanel && (
            <form
              onSubmit={handleScreenshotSubmit}
              className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-3"
            >
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Akun privat atau gagal diambil? Unggah screenshot dan caption opsional—Gemini akan mengekstrak semuanya secara otomatis.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 px-4 py-3 text-center hover:border-blue-500 hover:bg-blue-50/30 dark:hover:bg-blue-950/30 transition-colors">
                  <Upload className="h-5 w-5 text-slate-400 dark:text-slate-500" aria-hidden="true" />
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {screenshotFile ? screenshotFile.name : 'Ketuk untuk unggah screenshot postingan'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleScreenshotFileChange}
                    className="sr-only"
                  />
                </label>

                <div className="space-y-2">
                  <textarea
                    rows={2}
                    value={screenshotCaption}
                    onChange={(e) => setScreenshotCaption(e.target.value)}
                    placeholder="Caption atau catatan opsional (mis. detail menu, nama jalan)..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none"
                  />
                  <input
                    type="url"
                    value={screenshotUrl}
                    onChange={(e) => setScreenshotUrl(e.target.value)}
                    placeholder="Tautan Instagram opsional..."
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!screenshotFile || isArchiving}
                  className="min-h-[44px] rounded-xl bg-blue-600 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 transition-colors"
                >
                  Analisis &amp; Simpan Screenshot
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Google Sign-In Gate (only shown once initial session restore check finishes) */}
        {needsAuth && !isRestoringSession && (
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center shadow-xs">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
              {user
                ? `Lanjutkan sebagai ${user.displayName?.split(' ')[0] || user.email}`
                : 'Simpan rekomendasi Instagram favorit ke Google Drive bersama'}
            </h1>
            <p className="mx-auto mt-2.5 max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              {user
                ? 'Izin akses Google Drive dan Sheets perlu disegarkan sekali lagi agar arsip bisa tersinkronisasi.'
                : (
                  <>
                    Hubungkan akun Google agar IG Vault dapat merapikan foto dan ringkasan di folder{' '}
                    <strong className="text-slate-900 dark:text-slate-100">IG Vault</strong> serta mencatat setiap simpanan ke{' '}
                    <strong className="text-slate-900 dark:text-slate-100">IG Vault Index</strong>.
                  </>
                )}
            </p>

            {authError && (
              <p className="mx-auto mt-3 max-w-md text-xs font-medium text-red-600 dark:text-red-400">
                {authError}
              </p>
            )}

            <div className="mt-5 flex justify-center">
              <GoogleSignInButton
                onClick={() => void handleLogin(false)}
                disabled={isLoggingIn}
                label={user ? 'Hubungkan Ulang Google Drive' : 'Masuk dengan Google'}
              />
            </div>
          </section>
        )}

        {/* 3. Browse Feed */}
        <section aria-label="Daftar arsip tersimpan" className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {/* Interactive Category Filter Buttons */}
            <div
              role="tablist"
              aria-label="Filter berdasarkan kategori"
              className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0"
            >
              {(['All', ...VAULT_CATEGORIES] as const).map((cat) => {
                const selected = activeCategory === cat;
                const count = categoryCounts[cat] || 0;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveCategory(cat)}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      selected
                        ? 'bg-slate-900 dark:bg-blue-600 text-white'
                        : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>{CATEGORY_LABELS[cat]}</span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        selected
                          ? 'text-slate-300 dark:text-blue-100'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {accessToken && (
              <button
                type="button"
                onClick={() => void syncWorkspaceAndFeed(accessToken)}
                disabled={isLoadingFeed}
                className="inline-flex min-h-[44px] self-start sm:self-auto items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    isLoadingFeed
                      ? 'animate-spin text-blue-600 dark:text-blue-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                  aria-hidden="true"
                />
                <span>{isLoadingFeed ? 'Menyinkronkan...' : 'Sinkronkan Sheet'}</span>
              </button>
            )}
          </div>

          {feedError && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs font-medium text-red-700 dark:text-red-300">
              {feedError}
            </div>
          )}

          {isLoadingFeed && items.length === 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {[0, 1, 2].map((skeleton) => (
                <div
                  key={skeleton}
                  className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 animate-pulse"
                >
                  <div className="aspect-4/3 w-full rounded-xl bg-slate-100 dark:bg-slate-800" />
                  <div className="h-5 w-2/3 rounded bg-slate-100 dark:bg-slate-800" />
                  <div className="h-3 w-1/2 rounded bg-slate-100 dark:bg-slate-800" />
                  <div className="space-y-1.5 pt-2">
                    <div className="h-3 w-full rounded bg-slate-100 dark:bg-slate-800" />
                    <div className="h-3 w-5/6 rounded bg-slate-100 dark:bg-slate-800" />
                  </div>
                </div>
              ))}
            </div>
          ) : displayedItems.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {activeSearchQuery
                  ? 'Tidak ada ingatan yang cocok ditemukan'
                  : items.length === 0
                    ? 'IG Vault Anda masih kosong'
                    : `Belum ada simpanan di kategori ${CATEGORY_LABELS[activeCategory]}`}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {activeSearchQuery
                  ? 'Coba deskripsi visual yang lebih umum, nama area, atau hapus filter pencarian.'
                  : 'Bagikan postingan Instagram langsung dari ponsel atau tempel tautan di atas untuk menyimpan.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {displayedItems.map((item) => (
                <VaultCard
                  key={item.id}
                  item={item}
                  accessToken={accessToken}
                  instantDataUrl={instantPreviewMap[item.id]}
                  matchReason={matchReasonById.get(item.id)}
                  onRequestEdit={(targetItem, updates) =>
                    setPendingEdit({item: targetItem, updates})
                  }
                  onRequestDelete={(targetItem) => setPendingDelete(targetItem)}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      <OfflineIndicator />

      <ShareVaultModal
        open={showShareModal}
        workspace={workspace}
        userEmail={user?.email || null}
        onSwitchAccount={() => {
          setShowShareModal(false);
          void handleLogin(true);
        }}
        onSignOut={() => void handleSignOut()}
        onClose={() => setShowShareModal(false)}
      />

      <ConfirmDialog
        open={Boolean(pendingEdit)}
        title="Perbarui entri arsip?"
        description={
          pendingEdit
            ? `Perubahan ini akan memperbarui "${pendingEdit.item.name}" di spreadsheet IG Vault Index serta mengubah nama atau memindahkan folder Google Drive ke "${CATEGORY_LABELS[pendingEdit.updates.category]} / ${pendingEdit.updates.name}".`
            : ''
        }
        confirmLabel="Simpan Perubahan"
        busy={isMutating}
        onConfirm={() => void confirmAndApplyEdit()}
        onCancel={() => setPendingEdit(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Hapus item tersimpan?"
        description={
          pendingDelete
            ? `Folder Google Drive untuk "${pendingDelete.name}" akan dipindahkan ke Sampah dan barisnya akan dihapus dari IG Vault Index.`
            : ''
        }
        confirmLabel="Hapus Item"
        destructive
        busy={isMutating}
        onConfirm={() => void confirmAndApplyDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
