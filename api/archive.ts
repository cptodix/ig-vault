import net from 'node:net';
import {GoogleGenAI, Type} from '@google/genai';
import {
  deleteVaultItemInWorkspace,
  extractBearerToken,
  GoogleWorkspaceError,
  normalizeCategory,
  sanitizeFilesystemName,
  saveArchiveToGoogleWorkspace,
  updateVaultItemInWorkspace,
} from './_lib/googleWorkspace.js';
import type {
  AIExtractionResult,
  ApiRequest,
  ApiResponse,
  VaultCategory,
  VaultItem,
} from './_lib/types.js';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum diatur di server.');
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

function cleanInstagramUrl(rawInput: string): string | null {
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

  parsed.search = '';
  parsed.hash = '';
  parsed.protocol = 'https:';
  parsed.hostname = host === 'instagr.am' ? 'www.instagram.com' : host;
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
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  } else if (ipType === 6) {
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    ) {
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
  const direct = extractStringField(record, [
    'locationName',
    'location_name',
    'post_location',
    'location',
  ]);
  if (direct) return direct;

  const locObj = record.location;
  if (locObj && typeof locObj === 'object') {
    const nested = extractStringField(locObj as Record<string, unknown>, [
      'name',
      'title',
      'city',
      'address',
    ]);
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

  pushIfString(record.displayUrl);
  pushIfString(record.thumbnailUrl);
  pushIfString(record.thumbnail);
  pushIfString(record.thumbnail_url);
  pushIfString(record.display_url);
  pushIfString(record.cover_image);
  pushIfString(record.video_thumbnail);
  pushIfString(record.image);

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
  }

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

  const childPosts = record.childPosts;
  if (Array.isArray(childPosts)) {
    for (const child of childPosts) {
      if (child && typeof child === 'object') {
        const obj = child as Record<string, unknown>;
        pushIfString(obj.displayUrl);
        pushIfString(obj.thumbnailUrl);
      }
    }
  }

  for (const url of candidates) {
    if (!/\.mp4(\?|$)/i.test(url)) {
      return url;
    }
  }

  return candidates[0] || '';
}

async function scrapeWithApify(cleanUrl: string, apiToken: string): Promise<Record<string, unknown>> {
  const endpoint =
    'https://api.apify.com/v2/acts/apify~instagram-scraper/run-sync-get-dataset-items';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      directUrls: [cleanUrl],
      resultsType: 'posts',
      resultsLimit: 1,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Permintaan Apify gagal (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const arr = Array.isArray(data) ? data : [data];
  if (!arr.length || !arr[0] || typeof arr[0] !== 'object') {
    throw new Error(
      'Postingan Instagram tidak mengembalikan data. Coba Unggah Screenshot jika akun privat.'
    );
  }
  const first = arr[0] as Record<string, unknown>;
  if (first.error) {
    throw new Error(String(first.error));
  }
  return first;
}

async function scrapeWithBrightData(
  cleanUrl: string,
  apiKey: string
): Promise<Record<string, unknown>> {
  const isReel = /\/reels?\//i.test(cleanUrl);
  const datasetId = isReel ? 'gd_lyclm20il4r5helnj' : 'gd_lk5ns7kz21pck8jpis';
  const triggerUrl = `https://api.brightdata.com/datasets/v3/scrape?dataset_id=${encodeURIComponent(
    datasetId
  )}&format=json`;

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
      throw new Error(
        'Postingan Instagram mengembalikan data kosong. Coba Unggah Screenshot jika akunnya privat.'
      );
    }
    return arr[0] as Record<string, unknown>;
  }

  if (response.status === 202) {
    const accepted = (await response.json()) as {snapshot_id?: string};
    const snapshotId = accepted.snapshot_id;
    if (!snapshotId) {
      throw new Error('Bright Data tidak mengembalikan snapshot_id.');
    }

    const pollUrl = `https://api.brightdata.com/datasets/v3/snapshot/${encodeURIComponent(
      snapshotId
    )}?format=json`;
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const pollRes = await fetch(pollUrl, {
        headers: {Authorization: `Bearer ${apiKey}`},
      });
      if (pollRes.status === 200) {
        const payload = await pollRes.json();
        if (Array.isArray(payload) && payload.length > 0) {
          return payload[0] as Record<string, unknown>;
        }
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const obj = payload as Record<string, unknown>;
          if (obj.status === 'running' || obj.status === 'building') continue;
          return obj;
        }
      }
    }
    throw new Error('Waktu tunggu pengambilan postingan habis. Coba Unggah Screenshot.');
  }

  const errText = await response.text();
  throw new Error(`Permintaan scraper gagal (${response.status}): ${errText.slice(0, 200)}`);
}

async function scrapeInstagramPost(cleanUrl: string): Promise<Record<string, unknown>> {
  const apifyToken = process.env.APIFY_API_TOKEN;
  if (apifyToken) {
    return scrapeWithApify(cleanUrl, apifyToken);
  }

  const brightDataKey = process.env.BRIGHTDATA_API_KEY;
  if (brightDataKey) {
    return scrapeWithBrightData(cleanUrl, brightDataKey);
  }

  const err = new Error(
    'APIFY_API_TOKEN belum diatur di environment server. Tambahkan APIFY_API_TOKEN di Vercel Environment Variables, atau gunakan Unggah Screenshot.'
  ) as Error & {code?: string; statusCode?: number};
  err.code = 'MISSING_SCRAPER_KEY';
  err.statusCode = 503;
  throw err;
}

async function downloadImageToBuffer(
  imageUrl: string
): Promise<{buffer: Buffer; mimeType: string}> {
  const safeUrl = validateSafeExternalImageUrl(imageUrl);
  if (!safeUrl) {
    throw new Error('URL gambar dari scraper tidak valid.');
  }

  const res = await fetch(safeUrl.toString(), {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      Accept: 'image/*,*/*;q=0.8',
    },
  });

  if (!res.ok) {
    throw new Error(`Gagal mengunduh gambar postingan (${res.status}).`);
  }

  const contentType = (res.headers.get('content-type') || 'image/jpeg')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const validMime =
    contentType === 'image/png' || contentType === 'image/webp' || contentType === 'image/jpeg'
      ? contentType
      : 'image/jpeg';

  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length === 0) {
    throw new Error('Gambar postingan yang diunduh kosong.');
  }
  if (buffer.length > 15 * 1024 * 1024) {
    throw new Error('Ukuran gambar melebihi batas 15MB.');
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
            description: '3 concise bullet point strings in Bahasa Indonesia summarizing key details.',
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
      ? parsed.summary
          .map((s) => String(s).replace(/^[•\-*]\s*/, '').trim())
          .filter(Boolean)
          .slice(0, 3)
      : ['Disimpan dari Instagram.'],
    search_keywords: Array.isArray(parsed.search_keywords)
      ? parsed.search_keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 18)
      : [],
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const accessToken = extractBearerToken(req.headers.authorization);
  if (!accessToken) {
    res.status(401).json({
      error: 'Sesi Google Drive tidak ditemukan. Silakan masuk atau hubungkan ulang Google Drive.',
      code: 'TOKEN_EXPIRED',
    });
    return;
  }

  try {
    let rawBody = req.body;
    if (Buffer.isBuffer(rawBody)) {
      rawBody = rawBody.toString('utf8');
    }
    if (typeof rawBody === 'string') {
      try {
        rawBody = JSON.parse(rawBody);
      } catch {
        rawBody = {};
      }
    }
    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<
      string,
      unknown
    >;

    if (req.method === 'PATCH') {
      const item = body.item as VaultItem | undefined;
      const updates = body.updates as
        | {name?: string; category?: VaultCategory; location?: string}
        | undefined;
      if (!item || !updates) {
        res.status(400).json({error: 'Data pembaruan tidak lengkap.'});
        return;
      }
      const updated = await updateVaultItemInWorkspace(accessToken, item, {
        name: String(updates.name || item.name),
        category: normalizeCategory(updates.category || item.category),
        location: String(updates.location || item.location || 'N/A'),
      });
      res.status(200).json({item: updated});
      return;
    }

    if (req.method === 'DELETE') {
      const item = body.item as VaultItem | undefined;
      if (!item) {
        res.status(400).json({error: 'Item yang akan dihapus tidak ditemukan.'});
        return;
      }
      await deleteVaultItemInWorkspace(accessToken, item);
      res.status(200).json({ok: true});
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({error: 'Metode tidak diizinkan.'});
      return;
    }

    if (body.mode === 'screenshot') {
      const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      if (!imageBase64) {
        res.status(400).json({error: 'Gambar screenshot diperlukan.'});
        return;
      }
      const rawMime = String(body.imageMimeType || 'image/jpeg').toLowerCase();
      const safeMime =
        rawMime === 'image/png' || rawMime === 'image/webp' || rawMime === 'image/jpeg'
          ? rawMime
          : 'image/jpeg';

      const rawUrl = typeof body.instagramUrl === 'string' ? body.instagramUrl : '';
      const cleanUrl = rawUrl ? cleanInstagramUrl(rawUrl) || rawUrl.trim() : '';
      const caption = typeof body.caption === 'string' ? body.caption.trim() : '';

      const analysis = await analyzePostWithGemini({
        imageBase64,
        imageMimeType: safeMime,
        caption,
        username: '',
        location: '',
        instagramUrl: cleanUrl,
      });

      const imageBuffer = Buffer.from(imageBase64, 'base64');
      const {item, workspace} = await saveArchiveToGoogleWorkspace(accessToken, {
        analysis,
        imageBuffer,
        imageMimeType: safeMime,
        cleanUrl,
        caption,
        username: '',
      });

      res.status(200).json({
        item,
        workspace,
        cleanUrl,
        imageDataUrl: `data:${safeMime};base64,${imageBase64}`,
      });
      return;
    }

    const instagramUrl = typeof body.instagramUrl === 'string' ? body.instagramUrl : '';
    const cleanUrl = cleanInstagramUrl(instagramUrl);
    if (!cleanUrl) {
      res.status(400).json({
        error: 'Masukkan tautan postingan atau reel instagram.com yang valid.',
        code: 'INVALID_URL',
        canUseScreenshotFallback: false,
      });
      return;
    }

    const record = await scrapeInstagramPost(cleanUrl);
    const caption = extractStringField(record, ['caption', 'description', 'text']);
    const username = extractStringField(record, ['ownerUsername', 'user_posted', 'username']);
    const location = extractLocation(record);
    const imageUrl = extractPrimaryImageUrl(record);

    if (!imageUrl) {
      res.status(422).json({
        error:
          'Tidak ditemukan gambar utama atau thumbnail pada postingan Instagram ini. Coba gunakan Unggah Screenshot.',
        code: 'NO_IMAGE_FOUND',
        canUseScreenshotFallback: true,
      });
      return;
    }

    const {buffer, mimeType} = await downloadImageToBuffer(imageUrl);
    const imageBase64 = buffer.toString('base64');

    const analysis = await analyzePostWithGemini({
      imageBase64,
      imageMimeType: mimeType,
      caption,
      username,
      location,
      instagramUrl: cleanUrl,
    });

    const {item, workspace} = await saveArchiveToGoogleWorkspace(accessToken, {
      analysis,
      imageBuffer: buffer,
      imageMimeType: mimeType,
      cleanUrl,
      caption,
      username,
    });

    res.status(200).json({
      item,
      workspace,
      cleanUrl,
      imageDataUrl: `data:${mimeType};base64,${imageBase64}`,
    });
  } catch (err) {
    if (err instanceof GoogleWorkspaceError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        canUseScreenshotFallback: false,
      });
      return;
    }

    const errorObj = err as Error & {code?: string; statusCode?: number};
    res.status(errorObj.statusCode || 500).json({
      error: errorObj.message || 'Gagal mengarsipkan postingan Instagram.',
      code: errorObj.code || 'SCRAPE_FAILED',
      canUseScreenshotFallback: true,
    });
  }
}
