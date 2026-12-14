import {
  ALLOWED_CATEGORIES,
  type AIExtractionResult,
  type VaultCategory,
  type VaultItem,
  type WorkspaceSetup,
} from './types.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const SHEETS_API = 'https://sheets.googleapis.com/v4';

const ROOT_FOLDER_NAME = 'IG Vault';
const INDEX_SHEET_NAME = 'IG Vault Index';
const SHEET_HEADERS = [
  'Timestamp',
  'Category',
  'Name',
  'Location',
  'Summary',
  'Search_Keywords',
  'Instagram_URL',
  'Drive_Folder_URL',
  'Image_File_ID',
];

export class GoogleWorkspaceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 500, code = 'WORKSPACE_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function extractBearerToken(authHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw) return null;
  const match = raw.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function googleFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, {...init, headers});
  if (res.status === 401) {
    throw new GoogleWorkspaceError(
      'Token akses Google Drive sudah kedaluwarsa. Silakan hubungkan ulang Google Drive.',
      401,
      'TOKEN_EXPIRED'
    );
  }
  return res;
}

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function sanitizeFilesystemName(raw: string): string {
  return (
    raw
      .replace(/[/\\:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Simpanan Instagram'
  ).slice(0, 80);
}

export function normalizeCategory(raw: string): VaultCategory {
  const found = ALLOWED_CATEGORIES.find(
    (c) => c.toLowerCase() === String(raw || '').trim().toLowerCase()
  );
  return found || 'Other';
}

function extractFolderIdFromUrl(url: string): string | undefined {
  const match = String(url || '').match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : undefined;
}

async function findOrCreateFolder(
  accessToken: string,
  name: string,
  parentId?: string
): Promise<{id: string; webViewLink: string}> {
  const qParts = [
    `name = '${escapeDriveQuery(name)}'`,
    "mimeType = 'application/vnd.google-apps.folder'",
    'trashed = false',
  ];
  if (parentId) {
    qParts.push(`'${escapeDriveQuery(parentId)}' in parents`);
  }

  const listUrl = `${DRIVE_API}/files?q=${encodeURIComponent(
    qParts.join(' and ')
  )}&fields=${encodeURIComponent(
    'files(id,name,webViewLink,shared,ownedByMe)'
  )}&orderBy=sharedWithMeTime desc,createdTime asc&includeItemsFromAllDrives=true&supportsAllDrives=true`;

  const listRes = await googleFetch(listUrl, accessToken);
  if (!listRes.ok) {
    throw new GoogleWorkspaceError(
      `Gagal mencari folder Google Drive (${listRes.status}).`,
      listRes.status
    );
  }

  const listData = (await listRes.json()) as {
    files?: Array<{id: string; name: string; webViewLink?: string; shared?: boolean}>;
  };

  if (listData.files && listData.files.length > 0) {
    const preferred = listData.files.find((f) => f.shared) || listData.files[0];
    return {
      id: preferred.id,
      webViewLink: preferred.webViewLink || `https://drive.google.com/drive/folders/${preferred.id}`,
    };
  }

  const createRes = await googleFetch(`${DRIVE_API}/files?fields=id,webViewLink`, accessToken, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? {parents: [parentId]} : {}),
    }),
  });

  if (!createRes.ok) {
    const text = await createRes.text();
    throw new GoogleWorkspaceError(
      `Gagal membuat folder Drive "${name}": ${text.slice(0, 160)}`,
      createRes.status
    );
  }

  const created = (await createRes.json()) as {id: string; webViewLink?: string};
  return {
    id: created.id,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

async function createUniqueFolder(
  accessToken: string,
  name: string,
  parentId: string
): Promise<{id: string; webViewLink: string}> {
  const createRes = await googleFetch(
    `${DRIVE_API}/files?fields=id,webViewLink&supportsAllDrives=true`,
    accessToken,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      }),
    }
  );
  if (!createRes.ok) {
    const text = await createRes.text();
    throw new GoogleWorkspaceError(
      `Gagal membuat folder item "${name}": ${text.slice(0, 160)}`,
      createRes.status
    );
  }
  const created = (await createRes.json()) as {id: string; webViewLink?: string};
  return {
    id: created.id,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

async function getSpreadsheetTabMetadata(
  accessToken: string,
  spreadsheetId: string
): Promise<{title: string; sheetId: number}> {
  const res = await googleFetch(
    `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent(
      'sheets.properties(sheetId,title)'
    )}`,
    accessToken
  );
  if (!res.ok) {
    throw new GoogleWorkspaceError(
      `Gagal membaca metadata spreadsheet (${res.status}).`,
      res.status
    );
  }
  const data = (await res.json()) as {
    sheets?: Array<{properties?: {sheetId?: number; title?: string}}>;
  };
  const firstSheet = data.sheets?.[0]?.properties;
  return {
    title: firstSheet?.title || 'Sheet1',
    sheetId: typeof firstSheet?.sheetId === 'number' ? firstSheet.sheetId : 0,
  };
}

export async function ensureVaultWorkspace(accessToken: string): Promise<WorkspaceSetup> {
  const rootFolder = await findOrCreateFolder(accessToken, ROOT_FOLDER_NAME);

  const q = [
    `name = '${escapeDriveQuery(INDEX_SHEET_NAME)}'`,
    "mimeType = 'application/vnd.google-apps.spreadsheet'",
    `'${escapeDriveQuery(rootFolder.id)}' in parents`,
    'trashed = false',
  ].join(' and ');

  const searchRes = await googleFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(
      q
    )}&fields=files(id,name,webViewLink)&includeItemsFromAllDrives=true&supportsAllDrives=true`,
    accessToken
  );
  if (!searchRes.ok) {
    throw new GoogleWorkspaceError(
      `Gagal mencari spreadsheet IG Vault Index (${searchRes.status}).`,
      searchRes.status
    );
  }

  const searchData = (await searchRes.json()) as {
    files?: Array<{id: string; name: string; webViewLink?: string}>;
  };

  let spreadsheetId: string;
  let spreadsheetUrl: string;
  let isNewSheet = false;

  if (searchData.files && searchData.files.length > 0) {
    spreadsheetId = searchData.files[0].id;
    spreadsheetUrl =
      searchData.files[0].webViewLink || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
  } else {
    const createRes = await googleFetch(
      `${DRIVE_API}/files?fields=id,webViewLink&supportsAllDrives=true`,
      accessToken,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: INDEX_SHEET_NAME,
          mimeType: 'application/vnd.google-apps.spreadsheet',
          parents: [rootFolder.id],
        }),
      }
    );
    if (!createRes.ok) {
      const text = await createRes.text();
      throw new GoogleWorkspaceError(
        `Gagal membuat IG Vault Index: ${text.slice(0, 160)}`,
        createRes.status
      );
    }
    const created = (await createRes.json()) as {id: string; webViewLink?: string};
    spreadsheetId = created.id;
    spreadsheetUrl =
      created.webViewLink || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
    isNewSheet = true;
  }

  const tab = await getSpreadsheetTabMetadata(accessToken, spreadsheetId);
  const headerRange = `'${tab.title.replace(/'/g, "''")}'!A1:I1`;

  if (isNewSheet) {
    await googleFetch(
      `${SHEETS_API}/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(headerRange)}?valueInputOption=RAW`,
      accessToken,
      {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({values: [SHEET_HEADERS]}),
      }
    );
  } else {
    const checkRes = await googleFetch(
      `${SHEETS_API}/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(headerRange)}`,
      accessToken
    );
    if (checkRes.ok) {
      const checkJson = (await checkRes.json()) as {values?: string[][]};
      if (!checkJson.values || checkJson.values.length === 0) {
        await googleFetch(
          `${SHEETS_API}/spreadsheets/${encodeURIComponent(
            spreadsheetId
          )}/values/${encodeURIComponent(headerRange)}?valueInputOption=RAW`,
          accessToken,
          {
            method: 'PUT',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({values: [SHEET_HEADERS]}),
          }
        );
      }
    }
  }

  return {
    rootFolderId: rootFolder.id,
    rootFolderUrl: rootFolder.webViewLink,
    spreadsheetId,
    spreadsheetUrl,
    sheetTabName: tab.title,
    sheetId: tab.sheetId,
  };
}

export async function fetchVaultItems(
  accessToken: string,
  workspace: WorkspaceSetup
): Promise<VaultItem[]> {
  const escapedTab = `'${workspace.sheetTabName.replace(/'/g, "''")}'!A2:I`;
  const res = await googleFetch(
    `${SHEETS_API}/spreadsheets/${encodeURIComponent(
      workspace.spreadsheetId
    )}/values/${encodeURIComponent(escapedTab)}`,
    accessToken
  );

  if (!res.ok) {
    throw new GoogleWorkspaceError(
      `Gagal memuat baris IG Vault Index (${res.status}).`,
      res.status
    );
  }

  const data = (await res.json()) as {values?: string[][]};
  const rows = data.values || [];

  const items: VaultItem[] = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    if (!row || row.every((cell) => !String(cell || '').trim())) continue;

    const timestamp = String(row[0] || '').trim();
    const category = normalizeCategory(String(row[1] || 'Other'));
    const name = String(row[2] || 'Simpanan Tanpa Judul').trim();
    const location = String(row[3] || 'N/A').trim() || 'N/A';
    const summaryRaw = String(row[4] || '').trim();
    const keywordsRaw = String(row[5] || '').trim();
    const instagramUrl = String(row[6] || '').trim();
    const driveFolderUrl = String(row[7] || '').trim();
    const imageFileId = String(row[8] || '').trim();

    const summary = summaryRaw
      ? summaryRaw
          .split(/\r?\n|•/)
          .map((s) => s.replace(/^[-*]\s*/, '').trim())
          .filter(Boolean)
      : [];

    const searchKeywords = keywordsRaw
      ? keywordsRaw
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
      : [];

    const rowNumber = idx + 2;
    const folderId = extractFolderIdFromUrl(driveFolderUrl);

    items.push({
      id: folderId || imageFileId || `row-${rowNumber}-${timestamp}`,
      rowNumber,
      timestamp,
      category,
      name,
      location,
      summary,
      searchKeywords,
      instagramUrl,
      driveFolderUrl,
      imageFileId,
      folderId,
    });
  }

  return items.reverse();
}

async function uploadMultipartBufferToDrive(
  accessToken: string,
  params: {
    name: string;
    mimeType: string;
    parentId: string;
    content: Buffer;
  }
): Promise<{id: string; webViewLink: string}> {
  const boundary = `ig_vault_boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadataPart = JSON.stringify({
    name: params.name,
    parents: [params.parentId],
  });

  const head = Buffer.from(
    [
      `--${boundary}\r\n`,
      'Content-Type: application/json; charset=UTF-8\r\n\r\n',
      metadataPart,
      '\r\n',
      `--${boundary}\r\n`,
      `Content-Type: ${params.mimeType}\r\n\r\n`,
    ].join(''),
    'utf8'
  );

  const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const body = Buffer.concat([head, params.content, tail]);

  const res = await googleFetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,webViewLink&supportsAllDrives=true`,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new GoogleWorkspaceError(
      `Gagal mengunggah ${params.name} ke Google Drive: ${errText.slice(0, 160)}`,
      res.status
    );
  }

  const data = (await res.json()) as {id: string; webViewLink?: string};
  return {
    id: data.id,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}

function buildSummaryMarkdown(params: {
  name: string;
  category: VaultCategory;
  location: string;
  dateSaved: string;
  instagramUrl: string;
  summary: string[];
  searchKeywords: string[];
  caption: string;
  username: string;
}): string {
  const bulletLines =
    params.summary.length > 0
      ? params.summary.map((line) => `- ${line}`).join('\n')
      : '- Disimpan dari Instagram';

  return [
    `# ${params.name}`,
    '',
    `- **Kategori:** ${params.category}`,
    `- **Lokasi:** ${params.location || 'N/A'}`,
    `- **Tanggal Disimpan:** ${params.dateSaved}`,
    `- **Tautan Instagram Asli:** ${params.instagramUrl || 'N/A (Unggahan Screenshot)'}`,
    '',
    '## Ringkasan AI',
    bulletLines,
    '',
    '## Kata Kunci Pencarian',
    params.searchKeywords.join(', '),
    '',
    '## Caption Asli',
    params.username ? `**@${params.username}**\n` : '',
    params.caption || '_Tidak ada teks caption._',
    '',
  ].join('\n');
}

export async function saveArchiveToGoogleWorkspace(
  accessToken: string,
  params: {
    analysis: AIExtractionResult;
    imageBuffer: Buffer;
    imageMimeType: string;
    cleanUrl: string;
    caption: string;
    username: string;
  }
): Promise<{item: VaultItem; workspace: WorkspaceSetup}> {
  const workspace = await ensureVaultWorkspace(accessToken);
  const safeName = sanitizeFilesystemName(params.analysis.name);
  const category = normalizeCategory(params.analysis.category);
  const now = new Date();
  const datePrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(now.getDate()).padStart(2, '0')}`;
  const timestampIso = now.toISOString();

  const categoryFolder = await findOrCreateFolder(
    accessToken,
    category,
    workspace.rootFolderId
  );

  const itemFolderName = `${datePrefix} - ${safeName}`;
  const itemFolder = await createUniqueFolder(
    accessToken,
    itemFolderName,
    categoryFolder.id
  );

  const photoUpload = await uploadMultipartBufferToDrive(accessToken, {
    name: 'photo.jpg',
    mimeType: params.imageMimeType || 'image/jpeg',
    parentId: itemFolder.id,
    content: params.imageBuffer,
  });

  const markdown = buildSummaryMarkdown({
    name: safeName,
    category,
    location: params.analysis.location || 'N/A',
    dateSaved: datePrefix,
    instagramUrl: params.cleanUrl,
    summary: params.analysis.summary,
    searchKeywords: params.analysis.search_keywords,
    caption: params.caption,
    username: params.username,
  });

  await uploadMultipartBufferToDrive(accessToken, {
    name: 'summary.md',
    mimeType: 'text/markdown',
    parentId: itemFolder.id,
    content: Buffer.from(markdown, 'utf8'),
  });

  const summaryCell = params.analysis.summary.map((s) => `• ${s}`).join('\n');
  const keywordsCell = params.analysis.search_keywords.join(', ');
  const rowValues = [
    timestampIso,
    category,
    safeName,
    params.analysis.location || 'N/A',
    summaryCell,
    keywordsCell,
    params.cleanUrl || '',
    itemFolder.webViewLink,
    photoUpload.id,
  ];

  const escapedTab = `'${workspace.sheetTabName.replace(/'/g, "''")}'!A:I`;
  const appendRes = await googleFetch(
    `${SHEETS_API}/spreadsheets/${encodeURIComponent(
      workspace.spreadsheetId
    )}/values/${encodeURIComponent(escapedTab)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    accessToken,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({values: [rowValues]}),
    }
  );

  if (!appendRes.ok) {
    const errText = await appendRes.text();
    throw new GoogleWorkspaceError(
      `File tersimpan di Drive, tetapi gagal memperbarui IG Vault Index: ${errText.slice(0, 160)}`,
      appendRes.status
    );
  }

  const appendJson = (await appendRes.json()) as {
    updates?: {updatedRange?: string};
  };
  const rangeMatch = String(appendJson.updates?.updatedRange || '').match(/!A(\d+):/);
  const rowNumber = rangeMatch ? Number(rangeMatch[1]) : undefined;

  return {
    workspace,
    item: {
      id: itemFolder.id,
      rowNumber,
      timestamp: timestampIso,
      category,
      name: safeName,
      location: params.analysis.location || 'N/A',
      summary: params.analysis.summary,
      searchKeywords: params.analysis.search_keywords,
      instagramUrl: params.cleanUrl || '',
      driveFolderUrl: itemFolder.webViewLink,
      imageFileId: photoUpload.id,
      folderId: itemFolder.id,
    },
  };
}

export async function updateVaultItemInWorkspace(
  accessToken: string,
  item: VaultItem,
  updates: {name: string; category: VaultCategory; location: string}
): Promise<VaultItem> {
  const workspace = await ensureVaultWorkspace(accessToken);
  const safeName = sanitizeFilesystemName(updates.name);
  const newCategory = normalizeCategory(updates.category);
  const newLocation = updates.location.trim() || 'N/A';

  if (item.rowNumber) {
    const escapedRange = `'${workspace.sheetTabName.replace(/'/g, "''")}'!B${item.rowNumber}:D${item.rowNumber}`;
    const res = await googleFetch(
      `${SHEETS_API}/spreadsheets/${encodeURIComponent(
        workspace.spreadsheetId
      )}/values/${encodeURIComponent(escapedRange)}?valueInputOption=USER_ENTERED`,
      accessToken,
      {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({values: [[newCategory, safeName, newLocation]]}),
      }
    );
    if (!res.ok) {
      throw new GoogleWorkspaceError(
        `Gagal memperbarui baris IG Vault Index (${res.status}).`,
        res.status
      );
    }
  }

  if (item.folderId) {
    const datePrefix = item.timestamp
      ? item.timestamp.slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    const newFolderName = `${datePrefix} - ${safeName}`;

    let queryParams = 'supportsAllDrives=true';
    if (newCategory !== item.category) {
      const targetCategoryFolder = await findOrCreateFolder(
        accessToken,
        newCategory,
        workspace.rootFolderId
      );
      const metaRes = await googleFetch(
        `${DRIVE_API}/files/${encodeURIComponent(item.folderId)}?fields=parents&supportsAllDrives=true`,
        accessToken
      );
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as {parents?: string[]};
        const prevParents = (meta.parents || []).join(',');
        queryParams += `&addParents=${encodeURIComponent(targetCategoryFolder.id)}`;
        if (prevParents) {
          queryParams += `&removeParents=${encodeURIComponent(prevParents)}`;
        }
      }
    }

    await googleFetch(
      `${DRIVE_API}/files/${encodeURIComponent(item.folderId)}?${queryParams}`,
      accessToken,
      {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: newFolderName}),
      }
    );
  }

  return {
    ...item,
    name: safeName,
    category: newCategory,
    location: newLocation,
  };
}

export async function deleteVaultItemInWorkspace(
  accessToken: string,
  item: VaultItem
): Promise<void> {
  const workspace = await ensureVaultWorkspace(accessToken);

  if (item.folderId) {
    await googleFetch(
      `${DRIVE_API}/files/${encodeURIComponent(item.folderId)}?supportsAllDrives=true`,
      accessToken,
      {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({trashed: true}),
      }
    );
  }

  if (item.rowNumber && item.rowNumber >= 2) {
    const res = await googleFetch(
      `${SHEETS_API}/spreadsheets/${encodeURIComponent(workspace.spreadsheetId)}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          requests: [
            {
              deleteDimension: {
                range: {
                  sheetId: workspace.sheetId,
                  dimension: 'ROWS',
                  startIndex: item.rowNumber - 1,
                  endIndex: item.rowNumber,
                },
              },
            },
          ],
        }),
      }
    );
    if (!res.ok) {
      throw new GoogleWorkspaceError(
        `Gagal menghapus baris dari IG Vault Index (${res.status}).`,
        res.status
      );
    }
  }
}
