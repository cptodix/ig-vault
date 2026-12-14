import {GoogleGenAI, Type} from '@google/genai';
import {
  ensureVaultWorkspace,
  extractBearerToken,
  fetchVaultItems,
  GoogleWorkspaceError,
} from './_lib/googleWorkspace.js';
import type {ApiRequest, ApiResponse, VaultItem} from './_lib/types.js';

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
    if (req.method === 'GET') {
      const workspace = await ensureVaultWorkspace(accessToken);
      const items = await fetchVaultItems(accessToken, workspace);
      res.status(200).json({items, workspace});
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({error: 'Metode tidak diizinkan.'});
      return;
    }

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
    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as {
      query?: string;
      items?: VaultItem[];
    };

    const trimmedQuery = String(body.query || '').trim();
    if (!trimmedQuery) {
      res.status(400).json({error: 'Kata kunci pencarian harus diisi.'});
      return;
    }

    let catalogItems = Array.isArray(body.items) ? body.items : null;
    if (!catalogItems || catalogItems.length === 0) {
      const workspace = await ensureVaultWorkspace(accessToken);
      catalogItems = await fetchVaultItems(accessToken, workspace);
    }

    if (catalogItems.length === 0) {
      res.status(200).json({matches: []});
      return;
    }

    const ai = getGeminiClient();
    const compactCatalog = catalogItems.map((item) => ({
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
                    description:
                      'Penjelasan singkat 1 kalimat dalam Bahasa Indonesia mengapa item ini cocok dengan ingatan pengguna.',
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
    const validIds = new Set(catalogItems.map((i) => i.id));
    const filteredMatches = (parsed.matches || []).filter(
      (m) => m && typeof m.id === 'string' && validIds.has(m.id)
    );

    res.status(200).json({matches: filteredMatches});
  } catch (err) {
    if (err instanceof GoogleWorkspaceError) {
      res.status(err.statusCode).json({error: err.message, code: err.code});
      return;
    }
    const message = (err as Error).message || 'Pencarian memori AI gagal.';
    res.status(500).json({error: message});
  }
}
