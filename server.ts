import 'dotenv/config';
import express from 'express';
import type {Request, Response} from 'express';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {GoogleGenAI, Type} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const SESSION_COOKIE_NAME = 'ig_vault_ws';
const FALLBACK_SESSION_KEY = crypto.randomBytes(32);

function getSessionEncryptionKey(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length > 0) {
    return crypto.createHash('sha256').update(secret).digest();
  }
  return FALLBACK_SESSION_KEY;
}

function encryptSessionPayload(payload: {
  accessToken: string;
  email: string;
  expiresAt: number;
}): string {
  const key = getSessionEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

function decryptSessionPayload(token: string): {
  accessToken: string;
  email: string;
  expiresAt: number;
} | null {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 28) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const encrypted = raw.subarray(28);
    const key = getSessionEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as {
      accessToken?: string;
      email?: string;
      expiresAt?: number;
    };
    if (!parsed.accessToken || !parsed.email || !parsed.expiresAt) return null;
    if (Date.now() >= parsed.expiresAt) return null;
    return {
      accessToken: parsed.accessToken,
      email: parsed.email,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isSameOriginMutation(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'IGVault') return true;
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function buildSessionCookieHeader(value: string, maxAgeSeconds: number): string {
  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'Secure',
    'SameSite=None',
    'Partitioned',
  ].join('; ');
}
const ALLOWED_CATEGORIES = ['Food', 'Place', 'Fashion', 'Activity', 'Other'] as const;
type VaultCategory = (typeof ALLOWED_CATEGORIES)[number];

interface AIExtractionResult {
  name: string;
  category: VaultCategory;
  location: string;
  summary: string[];
  search_keywords: string[];
}

interface ScrapedPostMetadata {
  caption: string;
  username: string;
  location: string;
  imageUrl: string;
}

interface SearchInputItem {
  id: string;
  name: string;
  category: string;
  location: string;
  summary: string[];
  searchKeywords: string[];
  timestamp: string;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sanitizeFilesystemName(raw: string): string {
  const cleaned = raw
    .replace(/[/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'Instagram Save').slice(0, 80);
}

function normalizeCategory(raw: string): VaultCategory {
  const matched = ALLOWED_CATEGORIES.find(
    (c) => c.toLowerCase() === String(raw || '').trim().toLowerCase()
  );
  return matched || 'Other';
}

export function cleanInstagramUrl(rawInput: string): string | null {
  const textMatch = String(rawInput || '').match(/https?:\/\/[^\s"'<>]+/i);
  const candidate = textMatch ? textMatch[0] : String(rawInput || '').trim();
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const isInstagram =
    host === 'instagram.com' ||
    host === 'www.instagram.com' ||
    host === 'm.instagram.com' ||
    host === 'instagr.am';

  if (!isInstagram) {
    return null;
  }

  // Strip all tracking parameters (igsh, igshid, utm_*, fbclid, etc.)
  parsed.search = '';
  parsed.hash = '';
  parsed.protocol = 'https:';
  parsed.hostname = host === 'instagr.am' ? 'www.instagram.com' : host;

  // Ensure trailing slash consistency for canonical IG URLs
  if (!parsed.pathname.endsWith('/')) {
    parsed.pathname = `${parsed.pathname}/`;
  }

  return parsed.toString();
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  } else if (ipType === 6) {
    if (lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function validateSafeExternalImageUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (isPrivateOrBlockedHost(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function extractStringField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

function extractLocation(record: Record<string, unknown>): string {
  const direct = extractStringField(record, ['location_name', 'post_location', 'location']);
  if (direct) return direct;

  const locObj = record.location;
  if (locObj && typeof locObj === 'object') {
    const nested = extractStringField(locObj as Record<string, unknown>, ['name', 'title', 'city', 'address']);
    if (nested) return nested;
  }
  return '';
}

function extractPrimaryImageUrl(record: Record<string, unknown>): string {
  const candidates: string[] = [];

  const pushIfString = (val: unknown) => {
    if (typeof val === 'string' && val.startsWith('http')) {
      candidates.push(val);
    }
  };

  // Check post_content (often array of objects or strings in Bright Data)
  const postContent = record.post_content;
  if (Array.isArray(postContent)) {
    for (const item of postContent) {
      if (typeof item === 'string') {
        pushIfString(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        pushIfString(obj.thumbnail_url);
        pushIfString(obj.thumbnail);
        pushIfString(obj.display_url);
        pushIfString(obj.image_url);
        if (String(obj.type || '').toLowerCase() !== 'video') {
          pushIfString(obj.url);
        }
      }
    }
    // Second pass in case url was the only field
    for (const item of postContent) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        pushIfString(obj.url);
      }
    }
  }

  // Check images array
  const images = record.images;
  if (Array.isArray(images)) {
    for (const img of images) {
      if (typeof img === 'string') {
        pushIfString(img);
      } else if (img && typeof img === 'object') {
        const obj = img as Record<string, unknown>;
        pushIfString(obj.url);
        pushIfString(obj.src);
      }
    }
  } else {
    pushIfString(images);
  }

  // Check thumbnail & common single-value fields
  pushIfString(record.thumbnail);
  pushIfString(record.thumbnail_url);
  pushIfString(record.display_url);
  pushIfString(record.cover_image);
  pushIfString(record.video_thumbnail);
  pushIfString(record.image);

  for (const url of candidates) {
    // Skip obvious .mp4 video streams when looking for an image thumbnail
    if (!/\.mp4(\?|$)/i.test(url)) {
      return url;
    }
  }

  return candidates[0] || '';
}

async function scrapeWithBrightData(cleanUrl: string): Promise<Record<string, unknown>> {
  const apiKey = process.env.BRIGHTDATA_API_KEY;
  if (!apiKey) {
    const err = new Error(
      'BRIGHTDATA_API_KEY belum diatur di server. Tambahkan di Settings > Secrets, atau gunakan Unggah Screenshot di bawah.'
    ) as Error & {code?: string; statusCode?: number};
    err.code = 'MISSING_BRIGHTDATA_KEY';
    err.statusCode = 503;
    throw err;
  }

  const isReel = /\/reels?\//i.test(cleanUrl);
  const datasetId = isReel ? 'gd_lyclm20il4r5helnj' : 'gd_lk5ns7kz21pck8jpis';
  const triggerUrl = `https://api.brightdata.com/datasets/v3/scrape?dataset_id=${encodeURIComponent(datasetId)}&format=json`;

  const response = await fetch(triggerUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([{url: cleanUrl}]),
  });

  if (response.status === 200) {
    const data = await response.json();
    const arr = Array.isArray(data) ? data : [data];
    if (!arr.length || !arr[0] || typeof arr[0] !== 'object') {
      throw new Error('Postingan Instagram mengembalikan data kosong. Coba Unggah Screenshot jika akunnya privat.');
    }
    if ((arr[0] as Record<string, unknown>).error) {
      throw new Error(String((arr[0] as Record<string, unknown>).error));
    }
    return arr[0] as Record<string, unknown>;
  }

  if (response.status === 202) {
    const accepted = (await response.json()) as {snapshot_id?: string};
    const snapshotId = accepted.snapshot_id;
    if (!snapshotId) {
      throw new Error('Bright Data accepted the scrape job without returning a snapshot_id.');
    }

    const pollUrl = `https://api.brightdata.com/datasets/v3/snapshot/${encodeURIComponent(snapshotId)}?format=json`;
    const maxAttempts = 20; // 20 * 3s = 60 seconds
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const pollRes = await fetch(pollUrl, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      });

      if (pollRes.status === 200) {
        const payload = await pollRes.json();
        if (Array.isArray(payload) && payload.length > 0) {
          const first = payload[0] as Record<string, unknown>;
          if (first.error) {
            throw new Error(String(first.error));
          }
          return first;
        }
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const obj = payload as Record<string, unknown>;
          if (obj.status === 'running' || obj.status === 'building') {
            continue;
          }
          if (obj.error) {
            throw new Error(String(obj.error));
          }
          return obj;
        }
      } else if (pollRes.status === 202) {
        continue;
      } else {
        const text = await pollRes.text();
        throw new Error(`Bright Data snapshot polling failed (${pollRes.status}): ${text.slice(0, 200)}`);
      }
    }

    throw new Error('Waktu tunggu pengambilan data postingan Instagram habis (60 detik). Coba Unggah Screenshot.');
  }

  const errText = await response.text();
  throw new Error(`Bright Data scrape request failed (${response.status}): ${errText.slice(0, 200)}`);
}

async function downloadImageToBuffer(imageUrl: string): Promise<{buffer: Buffer; mimeType: string}> {
  const safeUrl = validateSafeExternalImageUrl(imageUrl);
  if (!safeUrl) {
    throw new Error('Invalid or blocked image URL returned by scraper.');
  }

  const res = await fetch(safeUrl.toString(), {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      Accept: 'image/*,*/*;q=0.8',
    },
  });

  if (!res.ok) {
    throw new Error(`Failed to download post image (${res.status}).`);
  }

  const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
  const validMime =
    contentType === 'image/png' || contentType === 'image/webp' || contentType === 'image/jpeg'
      ? contentType
      : 'image/jpeg';

  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length === 0) {
    throw new Error('Downloaded post image was empty.');
  }
  if (buffer.length > 15 * 1024 * 1024) {
    throw new Error('Downloaded post image exceeds 15MB size limit.');
  }

  return {buffer, mimeType: validMime};
}

async function analyzePostWithGemini(params: {
  imageBase64: string;
  imageMimeType: string;
  caption: string;
  username: string;
  location: string;
  instagramUrl: string;
}): Promise<AIExtractionResult> {
  const ai = getGeminiClient();

  const promptText = [
    'Analyze this saved Instagram post image and its metadata so two partners can easily find it later by vague memory.',
    params.username ? `Author username: @${params.username}` : '',
    params.location ? `Instagram location tag: ${params.location}` : '',
    params.instagramUrl ? `Instagram URL: ${params.instagramUrl}` : '',
    params.caption ? `Caption:\n${params.caption}` : 'Caption: (none provided)',
    '',
    'Instructions:',
    '- name: Specific name of the restaurant, cafe, place, dish, product, or outfit item (concise, clean, filesystem-safe title without slashes or colons).',
    '- category: Strictly one of "Food", "Place", "Fashion", "Activity", or "Other".',
    '- location: City, neighborhood, mall, or address inferred from the IG location tag, caption, or visible storefront/menu text in the image (or "N/A" if none can be determined).',
    '- summary: Exactly 3 concise bullet points in natural Bahasa Indonesia (plain text strings without leading bullet symbols) summarizing key details: must-try dishes, price range, outfit details, opening tips, or why it was saved.',
    '- search_keywords: 12 to 15 descriptive keywords (mix of Bahasa Indonesia and common English terms) covering visual details in the photo (colors, food type, interior vibe, clothing style, textures) plus location synonyms and neighborhood nicknames so vague recall searches work later.',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-3.5-flash-lite',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: params.imageMimeType,
            data: params.imageBase64,
          },
        },
        {text: promptText},
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: 'Concise, filesystem-safe specific name of the place, dish, product, or outfit.',
          },
          category: {
            type: Type.STRING,
            enum: ['Food', 'Place', 'Fashion', 'Activity', 'Other'],
            description: 'Primary category.',
          },
          location: {
            type: Type.STRING,
            description: 'Inferred city, neighborhood, mall, or address, or "N/A".',
          },
          summary: {
            type: Type.ARRAY,
            items: {type: Type.STRING},
            description: '3 concise bullet point strings summarizing key details.',
          },
          search_keywords: {
            type: Type.ARRAY,
            items: {type: Type.STRING},
            description: '12-15 descriptive visual and location keywords for vague recall search.',
          },
        },
        required: ['name', 'category', 'location', 'summary', 'search_keywords'],
      },
    },
  });

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as Partial<AIExtractionResult>;

  return {
    name: sanitizeFilesystemName(parsed.name || 'Simpanan Instagram'),
    category: normalizeCategory(parsed.category || 'Other'),
    location: String(parsed.location || params.location || 'N/A').trim() || 'N/A',
    summary: Array.isArray(parsed.summary)
      ? parsed.summary.map((s) => String(s).replace(/^[•\-*]\s*/, '').trim()).filter(Boolean).slice(0, 3)
      : ['Disimpan dari Instagram.'],
    search_keywords: Array.isArray(parsed.search_keywords)
      ? parsed.search_keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 18)
      : [],
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '15mb'}));

  app.get('/api/session', (req: Request, res: Response) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      res.status(200).json({authenticated: false});
      return;
    }
    const payload = decryptSessionPayload(rawCookie);
    if (!payload) {
      res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0));
      res.status(200).json({authenticated: false});
      return;
    }
    res.json({
      authenticated: true,
      accessToken: payload.accessToken,
      email: payload.email,
      expiresAt: payload.expiresAt,
    });
  });

  app.post('/api/session', async (req: Request, res: Response) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({error: 'Invalid origin'});
      return;
    }
    try {
      const {accessToken} = (req.body || {}) as {accessToken?: string};
      if (!accessToken || typeof accessToken !== 'string') {
        res.status(400).json({error: 'Missing accessToken'});
        return;
      }

      // Verify the Google OAuth access token directly with Google UserInfo
      const verifyRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: {Authorization: `Bearer ${accessToken}`},
      });
      if (!verifyRes.ok) {
        res.status(401).json({error: 'Invalid Google access token'});
        return;
      }
      const userInfo = (await verifyRes.json()) as {email?: string};
      const email = String(userInfo.email || '').trim().toLowerCase();
      if (!email) {
        res.status(401).json({error: 'Google account email unavailable'});
        return;
      }

      const maxAgeSeconds = 55 * 60; // Google OAuth access tokens last 60 minutes
      const expiresAt = Date.now() + maxAgeSeconds * 1000;
      const encrypted = encryptSessionPayload({accessToken, email, expiresAt});

      res.setHeader('Set-Cookie', buildSessionCookieHeader(encrypted, maxAgeSeconds));
      res.json({ok: true, email, expiresAt});
    } catch {
      res.status(500).json({error: 'Failed to persist session'});
    }
  });

  app.post('/api/session/logout', (req: Request, res: Response) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({error: 'Invalid origin'});
      return;
    }
    res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0));
    res.json({ok: true});
  });

  app.post('/api/archive', async (req: Request, res: Response) => {
    const wantsStream =
      req.query.stream === '1' ||
      String(req.headers.accept || '').includes('text/event-stream');

    const sendEvent = (event: string, data: unknown) => {
      if (wantsStream && !res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const {instagramUrl} = (req.body || {}) as {instagramUrl?: string};
      const cleanUrl = cleanInstagramUrl(instagramUrl || '');
      if (!cleanUrl) {
        res.status(400).json({
          error: 'Masukkan tautan postingan atau reel instagram.com yang valid.',
          code: 'INVALID_URL',
          canUseScreenshotFallback: false,
        });
        return;
      }

      if (wantsStream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
      }

      sendEvent('progress', {step: 'scraping', message: 'Mengambil postingan...'});
      const record = await scrapeWithBrightData(cleanUrl);

      const scraped: ScrapedPostMetadata = {
        caption: extractStringField(record, ['description', 'caption', 'text']),
        username: extractStringField(record, ['user_posted', 'username', 'owner_username']),
        location: extractLocation(record),
        imageUrl: extractPrimaryImageUrl(record),
      };

      if (!scraped.imageUrl) {
        throw new Error(
          'Tidak ditemukan gambar utama atau thumbnail pada postingan Instagram ini. Coba gunakan Unggah Screenshot.'
        );
      }

      sendEvent('progress', {step: 'downloading', message: 'Mengunduh gambar postingan...'});
      const {buffer, mimeType} = await downloadImageToBuffer(scraped.imageUrl);
      const imageBase64 = buffer.toString('base64');

      sendEvent('progress', {step: 'analyzing', message: 'Menganalisis dengan Gemini...'});
      const analysis = await analyzePostWithGemini({
        imageBase64,
        imageMimeType: mimeType,
        caption: scraped.caption,
        username: scraped.username,
        location: scraped.location,
        instagramUrl: cleanUrl,
      });

      const payload = {
        cleanUrl,
        scraped,
        analysis,
        imageBase64,
        imageMimeType: mimeType,
      };

      if (wantsStream) {
        sendEvent('complete', payload);
        res.end();
      } else {
        res.json(payload);
      }
    } catch (err) {
      const errorObj = err as Error & {code?: string; statusCode?: number};
      const message = errorObj.message || 'Gagal mengarsipkan tautan Instagram.';
      const code = errorObj.code || 'SCRAPE_FAILED';
      const statusCode = errorObj.statusCode || 500;

      if (wantsStream) {
        sendEvent('error', {error: message, code, canUseScreenshotFallback: true});
        res.end();
      } else {
        res.status(statusCode).json({
          error: message,
          code,
          canUseScreenshotFallback: true,
        });
      }
    }
  });

  app.post('/api/analyze-screenshot', async (req: Request, res: Response) => {
    try {
      const {imageBase64, imageMimeType, caption, instagramUrl} = (req.body || {}) as {
        imageBase64?: string;
        imageMimeType?: string;
        caption?: string;
        instagramUrl?: string;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({error: 'Gambar screenshot diperlukan.'});
        return;
      }

      const safeMime =
        imageMimeType === 'image/png' || imageMimeType === 'image/webp' || imageMimeType === 'image/jpeg'
          ? imageMimeType
          : 'image/jpeg';

      const cleanUrl = instagramUrl ? cleanInstagramUrl(instagramUrl) || instagramUrl.trim() : '';

      const analysis = await analyzePostWithGemini({
        imageBase64,
        imageMimeType: safeMime,
        caption: String(caption || '').trim(),
        username: '',
        location: '',
        instagramUrl: cleanUrl,
      });

      res.json({
        cleanUrl,
        scraped: {
          caption: String(caption || '').trim(),
          username: '',
          location: analysis.location === 'N/A' ? '' : analysis.location,
          imageUrl: '',
        },
        analysis,
        imageBase64,
        imageMimeType: safeMime,
      });
    } catch (err) {
      const message = (err as Error).message || 'Gagal menganalisis screenshot dengan Gemini.';
      res.status(500).json({error: message});
    }
  });

  app.post('/api/search', async (req: Request, res: Response) => {
    try {
      const {query, items} = (req.body || {}) as {
        query?: string;
        items?: SearchInputItem[];
      };

      const trimmedQuery = String(query || '').trim();
      if (!trimmedQuery) {
        res.status(400).json({error: 'Kata kunci pencarian harus diisi.'});
        return;
      }

      if (!Array.isArray(items) || items.length === 0) {
        res.json({matches: []});
        return;
      }

      const ai = getGeminiClient();
      const compactCatalog = items.map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category,
        location: item.location,
        summary: item.summary,
        keywords: item.searchKeywords,
        savedAt: item.timestamp,
      }));

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: [
          'You are a memory-retrieval assistant for a shared couple Instagram archive called IG Vault.',
          `User memory query: "${trimmedQuery}"`,
          '',
          'Find and rank the saved items that best match what the user vaguely remembers—even if exact words do not match (for example, neighborhood synonyms, visual vibes, colors, cuisines, clothing styles, or activity types).',
          'Only include genuinely plausible matches. Order from strongest match to weakest match (maximum 12 results).',
          'For each match, return its exact id and a brief 1-sentence reason in natural Bahasa Indonesia explaining why it matches the memory.',
          '',
          `Saved Archive Catalog JSON:\n${JSON.stringify(compactCatalog)}`,
        ].join('\n'),
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              matches: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: {type: Type.STRING, description: 'Exact id of the matching archive item.'},
                    reason: {
                      type: Type.STRING,
                      description: 'Penjelasan singkat 1 kalimat dalam Bahasa Indonesia mengapa item ini cocok dengan ingatan pengguna.',
                    },
                  },
                  required: ['id', 'reason'],
                },
              },
            },
            required: ['matches'],
          },
        },
      });

      const rawText = (response.text ?? '{"matches":[]}').trim();
      const parsed = JSON.parse(rawText) as {matches?: Array<{id: string; reason: string}>};
      const validIds = new Set(items.map((i) => i.id));
      const filteredMatches = (parsed.matches || []).filter(
        (m) => m && typeof m.id === 'string' && validIds.has(m.id)
      );

      res.json({matches: filteredMatches});
    } catch (err) {
      const message = (err as Error).message || 'Pencarian AI gagal.';
      res.status(500).json({error: message});
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`IG Vault server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
