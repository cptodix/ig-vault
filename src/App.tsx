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
import {ConfirmDialog} from './components/ConfirmDialog';
import {GoogleSignInButton} from './components/GoogleSignInButton';
import {OfflineIndicator} from './components/OfflineIndicator';
import {PWAInstallButton} from './components/PWAInstallButton';
import {ShareVaultModal} from './components/ShareVaultModal';
import {StatusBanner} from './components/StatusBanner';
import {VaultCard} from './components/VaultCard';
import {
  clearStoredSession,
  getGoogleClientId,
  isSessionTokenValid,
  markStoredSessionExpired,
  readStoredSession,
  requestGoogleAccessToken,
} from './lib/googleAuth';
import {
  CATEGORY_LABELS,
  VAULT_CATEGORIES,
  type ArchiveApiResponse,
  type ArchiveStage,
  type GoogleUserProfile,
  type SearchMatch,
  type VaultCategory,
  type VaultItem,
  type WorkspaceSetup,
} from './types';

const CACHE_STORAGE_KEY = 'ig_vault_items_cache_v1';
const THEME_STORAGE_KEY = 'ig_vault_theme';

interface PendingScreenshotPayload {
  imageBase64: string;
  imageMimeType: string;
  caption: string;
  instagramUrl: string;
}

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

async function readApiJson<T extends object>(
  res: Response
): Promise<Partial<T> & {error?: string; code?: string}> {
  type ApiPayload = Partial<T> & {error?: string; code?: string};
  const text = await res.text();
  if (!text) return {} as ApiPayload;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      return parsed as ApiPayload;
    }
    return {} as ApiPayload;
  } catch {
    const snippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    return {
      error: snippet
        ? `Server (${res.status}): ${snippet}`
        : `Respons server tidak valid (${res.status}).`,
    } as ApiPayload;
  }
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

  // Auth & Workspace state (GIS OAuth2 token persisted in localStorage)
  const initialSession = useMemo(() => readStoredSession(), []);
  const initialTokenValid = isSessionTokenValid(initialSession);
  const googleClientConfigured = Boolean(getGoogleClientId());

  const [userProfile, setUserProfile] = useState<GoogleUserProfile | null>(
    () => initialSession?.profile || null
  );
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    initialTokenValid ? initialSession?.accessToken || null : null
  );
  const [tokenExpired, setTokenExpired] = useState<boolean>(() =>
    Boolean(initialSession && !initialTokenValid)
  );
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
  const [pendingInstagramUrl, setPendingInstagramUrl] = useState<string | null>(null);
  const [pendingScreenshot, setPendingScreenshot] = useState<PendingScreenshotPayload | null>(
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
  const initialSyncDoneRef = useRef(false);
  const accessTokenRef = useRef<string | null>(accessToken);
  const pendingUrlRef = useRef<string | null>(pendingInstagramUrl);
  const pendingScreenshotRef = useRef<PendingScreenshotPayload | null>(pendingScreenshot);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    pendingUrlRef.current = pendingInstagramUrl;
  }, [pendingInstagramUrl]);

  useEffect(() => {
    pendingScreenshotRef.current = pendingScreenshot;
  }, [pendingScreenshot]);

  const handleAuthExpired = useCallback(() => {
    const expired = markStoredSessionExpired();
    setAccessToken(null);
    accessTokenRef.current = null;
    if (expired?.profile) {
      setUserProfile(expired.profile);
    }
    setTokenExpired(true);
    setAuthError(
      'Sesi Google Drive telah berakhir. Klik "Hubungkan Ulang Google Drive" untuk melanjutkan.'
    );
  }, []);

  const getLiveAccessToken = useCallback((): string | null => {
    const stored = readStoredSession();
    if (stored && isSessionTokenValid(stored) && stored.accessToken) {
      return stored.accessToken;
    }
    if (accessTokenRef.current || stored) {
      handleAuthExpired();
    }
    return null;
  }, [handleAuthExpired]);

  const syncWorkspaceAndFeed = useCallback(
    async (token: string): Promise<WorkspaceSetup | null> => {
      setIsLoadingFeed(true);
      setFeedError(null);
      try {
        const res = await fetch('/api/search', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        const data = await readApiJson<{
          items?: VaultItem[];
          workspace?: WorkspaceSetup;
        }>(res);

        if (res.status === 401 || data.code === 'TOKEN_EXPIRED') {
          handleAuthExpired();
          return null;
        }
        if (!res.ok) {
          throw new Error(data.error || `Gagal memuat IG Vault Index (${res.status}).`);
        }

        const ws = data.workspace || null;
        const rows = Array.isArray(data.items) ? data.items : [];
        setWorkspace(ws);
        setItems(rows);
        writeCachedItems(rows);
        return ws;
      } catch (err) {
        setFeedError((err as Error).message || 'Gagal memuat IG Vault Index.');
        return null;
      } finally {
        setIsLoadingFeed(false);
      }
    },
    [handleAuthExpired]
  );

  // Sync on initial load if a valid GIS token was restored from localStorage
  useEffect(() => {
    if (initialSyncDoneRef.current) return;
    initialSyncDoneRef.current = true;
    if (accessToken) {
      void syncWorkspaceAndFeed(accessToken);
    }
  }, [accessToken, syncWorkspaceAndFeed]);

  // Periodically check token expiry while app stays open
  useEffect(() => {
    if (!accessToken) return;
    const timer = window.setInterval(() => {
      const stored = readStoredSession();
      if (!stored || !isSessionTokenValid(stored)) {
        handleAuthExpired();
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [accessToken, handleAuthExpired]);

  const runArchivePipeline = useCallback(
    async (rawUrl: string, explicitToken?: string) => {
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

      const token = explicitToken || getLiveAccessToken();
      if (!token) {
        setPendingInstagramUrl(cleaned);
        pendingUrlRef.current = cleaned;
        setStage('idle');
        return;
      }

      setPendingInstagramUrl(null);
      pendingUrlRef.current = null;
      setStage('scraping');
      setStatusMessage('Mengambil postingan Instagram...');

      const analyzingTimer = window.setTimeout(() => {
        setStage((prev) => (prev === 'scraping' ? 'analyzing' : prev));
        setStatusMessage('Menganalisis foto & caption dengan Gemini...');
      }, 4000);
      const savingTimer = window.setTimeout(() => {
        setStage((prev) => (prev === 'scraping' || prev === 'analyzing' ? 'saving' : prev));
        setStatusMessage('Menyimpan foto & ringkasan ke Google Drive...');
      }, 9500);

      try {
        const res = await fetch('/api/archive', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({instagramUrl: cleaned}),
        });

        const data = await readApiJson<
          Partial<ArchiveApiResponse> & {
            canUseScreenshotFallback?: boolean;
          }
        >(res);

        if (res.status === 401 || data.code === 'TOKEN_EXPIRED') {
          setPendingInstagramUrl(cleaned);
          pendingUrlRef.current = cleaned;
          setStage('idle');
          handleAuthExpired();
          return;
        }

        if (!res.ok || !data.item) {
          setStage('error');
          setArchiveError(data.error || `Gagal mengarsipkan postingan (${res.status}).`);
          setCanUseScreenshotFallback(Boolean(data.canUseScreenshotFallback));
          if (data.canUseScreenshotFallback) {
            setScreenshotUrl(cleaned);
          }
          return;
        }

        const saved = data.item;
        if (data.workspace) {
          setWorkspace(data.workspace);
        }
        if (data.imageDataUrl) {
          setInstantPreviewMap((prev) => ({...prev, [saved.id]: data.imageDataUrl!}));
        }
        setItems((prev) => {
          const next = [saved, ...prev.filter((it) => it.id !== saved.id)];
          writeCachedItems(next);
          return next;
        });
        setSavedPreviewItem(saved);
        setStage('saved');
        setStatusMessage('Disimpan ke Drive!');
      } catch (err) {
        setStage('error');
        setArchiveError((err as Error).message || 'Terjadi gangguan jaringan saat mengarsipkan.');
        setCanUseScreenshotFallback(true);
        setScreenshotUrl(cleaned);
      } finally {
        window.clearTimeout(analyzingTimer);
        window.clearTimeout(savingTimer);
      }
    },
    [getLiveAccessToken, handleAuthExpired]
  );

  const submitScreenshotPayload = useCallback(
    async (payload: PendingScreenshotPayload, explicitToken?: string) => {
      setSavedPreviewItem(null);
      setArchiveError(null);
      setCanUseScreenshotFallback(false);

      const token = explicitToken || getLiveAccessToken();
      if (!token) {
        setPendingScreenshot(payload);
        pendingScreenshotRef.current = payload;
        setStage('idle');
        return;
      }

      setPendingScreenshot(null);
      pendingScreenshotRef.current = null;
      setStage('analyzing');
      setStatusMessage('Menganalisis screenshot dengan Gemini...');

      const savingTimer = window.setTimeout(() => {
        setStage((prev) => (prev === 'analyzing' ? 'saving' : prev));
        setStatusMessage('Menyimpan screenshot ke Google Drive...');
      }, 4500);

      try {
        const res = await fetch('/api/archive', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            mode: 'screenshot',
            imageBase64: payload.imageBase64,
            imageMimeType: payload.imageMimeType,
            caption: payload.caption,
            instagramUrl: payload.instagramUrl,
          }),
        });

        const data = await readApiJson<Partial<ArchiveApiResponse>>(res);

        if (res.status === 401 || data.code === 'TOKEN_EXPIRED') {
          setPendingScreenshot(payload);
          pendingScreenshotRef.current = payload;
          setStage('idle');
          handleAuthExpired();
          return;
        }

        if (!res.ok || !data.item) {
          throw new Error(data.error || 'Gagal menganalisis screenshot.');
        }

        const saved = data.item;
        if (data.workspace) {
          setWorkspace(data.workspace);
        }
        if (data.imageDataUrl) {
          setInstantPreviewMap((prev) => ({...prev, [saved.id]: data.imageDataUrl!}));
        }
        setItems((prev) => {
          const next = [saved, ...prev.filter((it) => it.id !== saved.id)];
          writeCachedItems(next);
          return next;
        });

        setScreenshotFile(null);
        setScreenshotCaption('');
        setScreenshotUrl('');
        setShowScreenshotPanel(false);
        setSavedPreviewItem(saved);
        setStage('saved');
        setStatusMessage('Disimpan ke Drive!');
      } catch (err) {
        setStage('error');
        setArchiveError((err as Error).message || 'Tidak dapat menganalisis screenshot.');
      } finally {
        window.clearTimeout(savingTimer);
      }
    },
    [getLiveAccessToken, handleAuthExpired]
  );

  const handleLogin = useCallback(
    async (selectAccount = false) => {
      setIsLoggingIn(true);
      setAuthError(null);
      try {
        const session = await requestGoogleAccessToken({
          prompt: selectAccount ? 'select_account' : '',
          loginHint: selectAccount ? undefined : userProfile?.email,
        });
        if (!session.accessToken) {
          throw new Error('Token akses Google tidak diterima.');
        }
        setAccessToken(session.accessToken);
        accessTokenRef.current = session.accessToken;
        setUserProfile(session.profile);
        setTokenExpired(false);

        await syncWorkspaceAndFeed(session.accessToken);

        if (pendingUrlRef.current) {
          const urlToRun = pendingUrlRef.current;
          setPendingInstagramUrl(null);
          pendingUrlRef.current = null;
          await runArchivePipeline(urlToRun, session.accessToken);
        } else if (pendingScreenshotRef.current) {
          const payload = pendingScreenshotRef.current;
          setPendingScreenshot(null);
          pendingScreenshotRef.current = null;
          await submitScreenshotPayload(payload, session.accessToken);
        }
      } catch (err) {
        setAuthError((err as Error).message || 'Proses masuk Google belum selesai.');
      } finally {
        setIsLoggingIn(false);
      }
    },
    [runArchivePipeline, submitScreenshotPayload, syncWorkspaceAndFeed, userProfile?.email]
  );

  const handleSignOut = () => {
    clearStoredSession();
    setUserProfile(null);
    setAccessToken(null);
    accessTokenRef.current = null;
    setTokenExpired(false);
    setWorkspace(null);
    setShowShareModal(false);
    setAuthError(null);
  };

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

    await submitScreenshotPayload({
      imageBase64: screenshotFile.base64,
      imageMimeType: screenshotFile.mimeType,
      caption: screenshotCaption,
      instagramUrl: screenshotUrl,
    });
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

    const token = getLiveAccessToken();
    if (!token) {
      setSearchError(
        tokenExpired
          ? 'Sesi Google Drive berakhir. Hubungkan ulang Google Drive untuk mencari.'
          : 'Masuk dengan Google Drive terlebih dahulu untuk menjalankan pencarian memori AI.'
      );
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
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({query: trimmed, items}),
      });
      const data = await readApiJson<{
        matches?: SearchMatch[];
      }>(res);
      if (res.status === 401 || data.code === 'TOKEN_EXPIRED') {
        handleAuthExpired();
        return;
      }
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
    if (!pendingEdit) return;
    const token = getLiveAccessToken();
    if (!token) {
      setPendingEdit(null);
      return;
    }

    setIsMutating(true);
    try {
      const res = await fetch('/api/archive', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          item: pendingEdit.item,
          updates: pendingEdit.updates,
        }),
      });
      const data = await readApiJson<{
        item?: VaultItem;
      }>(res);
      if (res.status === 401 || data.code === 'TOKEN_EXPIRED') {
        handleAuthExpired();
        setPendingEdit(null);
        return;
      }
      if (!res.ok || !data.item) {
        throw new Error(data.error || 'Gagal memperbarui entri.');
      }

      const updated = data.item;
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
      setFeedError((err as Error).message || 'Gagal memperbarui entri.');
      setPendingEdit(null);
    } finally {
      setIsMutating(false);
    }
  };

  const confirmAndApplyDelete = async () => {
    if (!pendingDelete) return;
    const token = getLiveAccessToken();
    if (!token) {
      setPendingDelete(null);
      return;
    }

    setIsMutating(true);
    try {
      const res = await fetch('/api/archive', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({item: pendingDelete}),
      });
      const data = await readApiJson<{
        ok?: boolean;
      }>(res);
      if (res.status === 401 || data.code === 'TOKEN_EXPIRED') {
        handleAuthExpired();
        setPendingDelete(null);
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menghapus entri.');
      }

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
      setPendingDelete(null);
      await syncWorkspaceAndFeed(token);
    } catch (err) {
      setFeedError((err as Error).message || 'Gagal menghapus entri.');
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
  const hasPendingWork = Boolean(pendingInstagramUrl || pendingScreenshot);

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

            {accessToken ? (
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Users className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span className="max-w-[110px] truncate">
                  {userProfile?.name?.split(' ')[0] || 'Vault'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleLogin(false)}
                disabled={isLoggingIn}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
              >
                {tokenExpired && <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>
                  {isLoggingIn
                    ? 'Menghubungkan...'
                    : tokenExpired
                      ? 'Hubungkan Ulang'
                      : 'Masuk'}
                </span>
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
          needsAuthToFinishSave={Boolean(hasPendingWork && !accessToken)}
          isReconnect={tokenExpired}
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

        {/* Google Sign-In / Reconnect Gate */}
        {!accessToken && (
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center shadow-xs">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
              {tokenExpired
                ? userProfile?.name
                  ? `Hubungkan ulang Drive, ${userProfile.name.split(' ')[0]}`
                  : 'Sesi Google Drive berakhir'
                : 'Simpan rekomendasi Instagram favorit ke Google Drive bersama'}
            </h1>
            <p className="mx-auto mt-2.5 max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              {tokenExpired
                ? 'Token akses Google Drive sudah kedaluwarsa. Klik tombol di bawah untuk menghubungkan ulang Google Drive dan menyinkronkan IG Vault Index.'
                : (
                  <>
                    Hubungkan akun Google agar IG Vault dapat merapikan foto dan ringkasan di folder{' '}
                    <strong className="text-slate-900 dark:text-slate-100">IG Vault</strong> serta mencatat setiap simpanan ke{' '}
                    <strong className="text-slate-900 dark:text-slate-100">IG Vault Index</strong>.
                  </>
                )}
            </p>

            {!googleClientConfigured && (
              <p className="mx-auto mt-3 max-w-lg rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-4 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-200">
                <code>VITE_GOOGLE_CLIENT_ID</code> belum diatur. Tambahkan Google OAuth Client ID di environment variables agar tombol masuk Google dapat digunakan.
              </p>
            )}

            {authError && (
              <p className="mx-auto mt-3 max-w-md text-xs font-medium text-red-600 dark:text-red-400">
                {authError}
              </p>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <GoogleSignInButton
                onClick={() => void handleLogin(false)}
                disabled={isLoggingIn || !googleClientConfigured}
                label={tokenExpired ? 'Hubungkan Ulang Google Drive' : 'Masuk dengan Google'}
              />
              {tokenExpired && (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  Keluar
                </button>
              )}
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
                  onTokenExpired={handleAuthExpired}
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
        userEmail={userProfile?.email || userProfile?.name || null}
        onSwitchAccount={() => {
          setShowShareModal(false);
          void handleLogin(true);
        }}
        onSignOut={handleSignOut}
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
