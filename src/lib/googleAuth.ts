import {initializeApp, getApps, getApp} from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
];

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Explicitly persist Firebase Auth across browser and PWA restarts.
const persistenceReady = setPersistence(auth, browserLocalPersistence).catch(() => undefined);

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}

// Keep OAuth access token strictly in memory (never in localStorage/sessionStorage).
let isSigningIn = false;
let cachedAccessToken: string | null = null;

async function persistServerSession(accessToken: string): Promise<void> {
  try {
    await fetch('/api/session', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'IGVault',
      },
      body: JSON.stringify({accessToken}),
    });
  } catch {
    // Non-fatal if offline
  }
}

async function restoreServerSession(expectedEmail?: string | null): Promise<string | null> {
  try {
    const res = await fetch('/api/session', {
      method: 'GET',
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      authenticated?: boolean;
      accessToken?: string;
      email?: string;
    };
    if (!data.authenticated || !data.accessToken) return null;
    if (
      expectedEmail &&
      data.email &&
      data.email.toLowerCase() !== expectedEmail.toLowerCase()
    ) {
      return null;
    }
    return data.accessToken;
  } catch {
    return null;
  }
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void,
  onRestoring?: () => void
) => {
  let cancelled = false;
  let unsubscribe = () => {};

  void persistenceReady.then(() => {
    if (cancelled) return;
    unsubscribe = onAuthStateChanged(auth, async (user: User | null) => {
      if (cancelled) return;

      if (user) {
        if (cachedAccessToken) {
          if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
          return;
        }
        if (isSigningIn) {
          return;
        }

        if (onRestoring) onRestoring();

        // Restore from encrypted HttpOnly session cookie (survives browser/app close without popups)
        const cookieToken = await restoreServerSession(user.email);
        if (cancelled) return;
        if (cookieToken) {
          cachedAccessToken = cookieToken;
          if (onAuthSuccess) onAuthSuccess(user, cookieToken);
          return;
        }

        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure(user);
      } else {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure(null);
      }
    });
  });

  return () => {
    cancelled = true;
    unsubscribe();
  };
};

export const googleSignIn = async (
  selectAccount = false,
  loginHint?: string | null
): Promise<{user: User; accessToken: string} | null> => {
  try {
    isSigningIn = true;
    await persistenceReady;

    const params: Record<string, string> = {};
    if (selectAccount) {
      params.prompt = 'select_account';
    } else if (loginHint) {
      params.login_hint = loginHint;
    }
    provider.setCustomParameters(params);

    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Gagal mendapatkan token akses Google Workspace.');
    }
    cachedAccessToken = credential.accessToken;
    await persistServerSession(cachedAccessToken);
    return {user: result.user, accessToken: cachedAccessToken};
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const clearCachedToken = () => {
  cachedAccessToken = null;
};

export const logout = async () => {
  cachedAccessToken = null;
  await Promise.allSettled([
    auth.signOut(),
    fetch('/api/session/logout', {
      method: 'POST',
      credentials: 'include',
      headers: {'X-Requested-With': 'IGVault'},
    }),
  ]);
};
