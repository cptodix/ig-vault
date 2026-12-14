import type {GoogleUserProfile} from '../types';

export const GOOGLE_OAUTH_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';

const SESSION_STORAGE_KEY = 'ig_vault_gis_session_v1';

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: {prompt?: string; login_hint?: string}) => void;
}

interface GisOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: GisTokenResponse) => void;
    error_callback?: (error: {type?: string; message?: string}) => void;
  }) => GisTokenClient;
  revoke?: (token: string, done?: () => void) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: GisOAuth2;
      };
    };
  }
}

export interface StoredGoogleSession {
  accessToken: string | null;
  expiresAt: number;
  profile: GoogleUserProfile | null;
}

export function getGoogleClientId(): string {
  return String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
}

export function readStoredSession(): StoredGoogleSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGoogleSession>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    return {
      accessToken: typeof parsed.accessToken === 'string' && parsed.accessToken ? parsed.accessToken : null,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
      profile: parsed.profile && typeof parsed.profile === 'object' ? parsed.profile : null,
    };
  } catch {
    return null;
  }
}

export function writeStoredSession(session: StoredGoogleSession | null): void {
  try {
    if (!session) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

export function isSessionTokenValid(session: StoredGoogleSession | null): boolean {
  if (!session || !session.accessToken) return false;
  return Date.now() < session.expiresAt;
}

export function markStoredSessionExpired(): StoredGoogleSession | null {
  const existing = readStoredSession();
  if (!existing) return null;
  const expired: StoredGoogleSession = {
    accessToken: null,
    expiresAt: 0,
    profile: existing.profile,
  };
  writeStoredSession(expired);
  return expired;
}

export function clearStoredSession(): void {
  const existing = readStoredSession();
  const token = existing?.accessToken;
  writeStoredSession(null);
  if (token && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(token);
    } catch {
      // Ignore revoke errors
    }
  }
}

async function fetchDriveUserProfile(accessToken: string): Promise<GoogleUserProfile | null> {
  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)',
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      user?: {displayName?: string; emailAddress?: string; photoLink?: string};
    };
    if (!data.user) return null;
    return {
      name: data.user.displayName,
      email: data.user.emailAddress,
      picture: data.user.photoLink,
    };
  } catch {
    return null;
  }
}

async function waitForGisLibrary(timeoutMs = 5000): Promise<GisOAuth2> {
  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return window.google.accounts.oauth2;
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (window.google?.accounts?.oauth2?.initTokenClient) {
      return window.google.accounts.oauth2;
    }
  }

  throw new Error(
    'Layanan Google Identity Services belum termuat. Periksa koneksi internet Anda lalu coba lagi.'
  );
}

/**
 * Must ONLY be invoked directly from a user click handler so browser popup blockers
 * do not block the Google OAuth consent popup.
 */
export async function requestGoogleAccessToken(options?: {
  prompt?: '' | 'consent' | 'select_account';
  loginHint?: string;
}): Promise<StoredGoogleSession> {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error(
      'VITE_GOOGLE_CLIENT_ID belum diatur. Tambahkan Google OAuth Client ID di environment variables.'
    );
  }

  const oauth2: GisOAuth2 =
    window.google?.accounts?.oauth2?.initTokenClient
      ? window.google.accounts.oauth2
      : await waitForGisLibrary();

  const tokenResp = await new Promise<GisTokenResponse>((resolve, reject) => {
    let settled = false;
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_OAUTH_SCOPES,
      callback: (response) => {
        if (settled) return;
        settled = true;
        if (response.error || !response.access_token) {
          reject(
            new Error(
              response.error_description ||
                response.error ||
                'Gagal mendapatkan izin akses Google Drive & Sheets.'
            )
          );
          return;
        }
        resolve(response);
      },
      error_callback: (err) => {
        if (settled) return;
        settled = true;
        if (err.type === 'popup_closed') {
          reject(new Error('Jendela login Google ditutup sebelum selesai.'));
        } else if (err.type === 'popup_failed_to_open') {
          reject(new Error('Popup login Google diblokir oleh browser. Izinkan popup lalu coba lagi.'));
        } else {
          reject(new Error(err.message || 'Autentikasi Google dibatalkan.'));
        }
      },
    });

    const override: {prompt?: string; login_hint?: string} = {};
    if (options?.prompt !== undefined) {
      override.prompt = options.prompt;
    }
    if (options?.loginHint) {
      override.login_hint = options.loginHint;
    }
    tokenClient.requestAccessToken(override);
  });

  const accessToken = tokenResp.access_token!;
  const expiresInSec = typeof tokenResp.expires_in === 'number' ? tokenResp.expires_in : 3600;
  const expiresAt = Date.now() + Math.max(expiresInSec - 60, 60) * 1000;

  const existing = readStoredSession();
  const fetchedProfile = await fetchDriveUserProfile(accessToken);
  const nextSession: StoredGoogleSession = {
    accessToken,
    expiresAt,
    profile: fetchedProfile || existing?.profile || null,
  };

  writeStoredSession(nextSession);
  return nextSession;
}
