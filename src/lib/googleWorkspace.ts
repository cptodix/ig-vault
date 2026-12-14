import {
  VAULT_CATEGORIES,
  type ArchivePipelineResult,
  type VaultCategory,
  type VaultItem,
} from '../types';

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

export interface WorkspaceSetup {
  rootFolderId: string;
  rootFolderUrl: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetTabName: string;
  sheetId: number;
}

export class WorkspaceAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceAuthError';
  }
}

async function googleFetch(url: string, accessToken: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, {...init, headers});
  if (res.status === 401) {
    throw new WorkspaceAuthError('Sesi Google Anda berakhir. Silakan masuk kembali untuk melanjutkan.');
  }
  return res;
}

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeFilename(raw: string): string {
  return (
    raw
      .replace(/[/\\:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Instagram Save'
  ).slice(0, 80);
}

function normalizeCategory(raw: string): VaultCategory {
  const found = VAULT_CATEGORIES.find((c) => c.toLowerCase() === raw.trim().toLowerCase());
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

  const listUrl = `${DRIVE_API}/files?q=${encodeURIComponent(qParts.join(' and '))}&fields=${encodeURIComponent(
    'files(id,name,webViewLink,shared,ownedByMe)'
  )}&orderBy=sharedWithMeTime desc,createdTime asc&includeItemsFromAllDrives=true&supportsAllDrives=true`;

  const listRes = await googleFetch(listUrl, accessToken);
  if (!listRes.ok) {
    throw new Error(`Failed to search Google Drive folders (${listRes.status}).`);
  }
  const listData = (await listRes.json()) as {
    files?: Array<{id: string; name: string; webViewLink?: string; shared?: boolean; ownedByMe?: boolean}>;
  };

  if (listData.files && listData.files.length > 0) {
    // Prefer a shared folder (so both partners use the same shared IG Vault) or first match
    const preferred =
      listData.files.find((f) => f.shared) || listData.files[0];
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
    throw new Error(`Failed to create Drive folder "${name}": ${text.slice(0, 160)}`);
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
    throw new Error(`Failed to inspect spreadsheet metadata (${res.status}).`);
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
  // 1. Find or create root folder "IG Vault" (checks both My Drive and Shared With Me)
  const rootFolder = await findOrCreateFolder(accessToken, ROOT_FOLDER_NAME);

  // 2. Find or create master Google Sheet "IG Vault Index" inside IG Vault
  const q = [
    `name = '${escapeDriveQuery(INDEX_SHEET_NAME)}'`,
    "mimeType = 'application/vnd.google-apps.spreadsheet'",
    `'${escapeDriveQuery(rootFolder.id)}' in parents`,
    'trashed = false',
  ].join(' and ');

  const searchRes = await googleFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,webViewLink)&includeItemsFromAllDrives=true&supportsAllDrives=true`,
    accessToken
  );
  if (!searchRes.ok) {
    throw new Error(`Failed to search for IG Vault Index (${searchRes.status}).`);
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
      searchData.files[0].webViewLink ||
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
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
      throw new Error(`Failed to create IG Vault Index sheet: ${text.slice(0, 160)}`);
    }
    const created = (await createRes.json()) as {id: string; webViewLink?: string};
    spreadsheetId = created.id;
    spreadsheetUrl =
      created.webViewLink || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
    isNewSheet = true;
  }

  // Always inspect actual first tab name instead of assuming "Sheet1"
  const tab = await getSpreadsheetTabMetadata(accessToken, spreadsheetId);

  if (isNewSheet) {
    const headerRange = `'${tab.title.replace(/'/g, "''")}'!A1:I1`;
    await googleFetch(
      `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
        headerRange
      )}?valueInputOption=RAW`,
      accessToken,
      {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({values: [SHEET_HEADERS]}),
      }
    );
  } else {
    // Verify header row exists if sheet was empty
    const checkRange = `'${tab.title.replace(/'/g, "''")}'!A1:I1`;
    const checkRes = await googleFetch(
      `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
        checkRange
      )}`,
      accessToken
    );
    if (checkRes.ok) {
      const checkJson = (await checkRes.json()) as {values?: string[][]};
      if (!checkJson.values || checkJson.values.length === 0) {
        await googleFetch(
          `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
            checkRange
          )}?valueInputOption=RAW`,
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
    throw new Error(`Failed to load IG Vault Index rows (${res.status}).`);
  }

  const data = (await res.json()) as {values?: string[][]};
  const rows = data.values || [];

  const items: VaultItem[] = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    if (!row || row.every((cell) => !String(cell || '').trim())) continue;

    const timestamp = String(row[0] || '').trim();
    const category = normalizeCategory(String(row[1] || 'Other'));
    const name = String(row[2] || 'Untitled Save').trim();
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

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function uploadMultipartFileToDrive(
  accessToken: string,
  params: {
    name: string;
    mimeType: string;
    parentId: string;
    content: Uint8Array | string;
  }
): Promise<{id: string; webViewLink: string}> {
  const boundary = `ig_vault_boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadataPart = JSON.stringify({
    name: params.name,
    parents: [params.parentId],
  });

  const head = [
    `--${boundary}\r\n`,
    'Content-Type: application/json; charset=UTF-8\r\n\r\n',
    metadataPart,
    '\r\n',
    `--${boundary}\r\n`,
    `Content-Type: ${params.mimeType}\r\n\r\n`,
  ].join('');

  const tail = `\r\n--${boundary}--`;
  const bodyParts: BlobPart[] =
    typeof params.content === 'string'
      ? [head, params.content, tail]
      : [head, params.content.buffer.slice(params.content.byteOffset, params.content.byteOffset + params.content.byteLength) as ArrayBuffer, tail];

  const bodyBlob = new Blob(bodyParts, {
    type: `multipart/related; boundary=${boundary}`,
  });

  const res = await googleFetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,webViewLink&supportsAllDrives=true`,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: bodyBlob,
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to upload ${params.name} to Google Drive: ${errText.slice(0, 160)}`);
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
      : '- Saved from Instagram';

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

export async function saveArchiveToWorkspace(
  accessToken: string,
  workspace: WorkspaceSetup,
  archive: ArchivePipelineResult
): Promise<VaultItem> {
  const safeName = sanitizeFilename(archive.analysis.name);
  const category = normalizeCategory(archive.analysis.category);
  const now = new Date();
  const datePrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
  const timestampIso = now.toISOString();

  // 1. Find or create category subfolder inside IG Vault
  const categoryFolder = await findOrCreateFolder(
    accessToken,
    category,
    workspace.rootFolderId
  );

  // 2. Create item folder "{YYYY-MM-DD} - {name}" inside category subfolder
  const itemFolderName = `${datePrefix} - ${safeName}`;
  const itemFolder = await findOrCreateFolderUnique(
    accessToken,
    itemFolderName,
    categoryFolder.id
  );

  // 3. Upload photo.jpg inside item folder
  const imageBytes = base64ToUint8Array(archive.imageBase64);
  const photoUpload = await uploadMultipartFileToDrive(accessToken, {
    name: 'photo.jpg',
    mimeType: archive.imageMimeType || 'image/jpeg',
    parentId: itemFolder.id,
    content: imageBytes,
  });

  // 4. Upload summary.md inside item folder
  const markdown = buildSummaryMarkdown({
    name: safeName,
    category,
    location: archive.analysis.location || 'N/A',
    dateSaved: datePrefix,
    instagramUrl: archive.cleanUrl,
    summary: archive.analysis.summary,
    searchKeywords: archive.analysis.search_keywords,
    caption: archive.scraped.caption,
    username: archive.scraped.username,
  });

  await uploadMultipartFileToDrive(accessToken, {
    name: 'summary.md',
    mimeType: 'text/markdown',
    parentId: itemFolder.id,
    content: markdown,
  });

  // 5. Append row to IG Vault Index spreadsheet
  const summaryCell = archive.analysis.summary.map((s) => `• ${s}`).join('\n');
  const keywordsCell = archive.analysis.search_keywords.join(', ');
  const rowValues = [
    timestampIso,
    category,
    safeName,
    archive.analysis.location || 'N/A',
    summaryCell,
    keywordsCell,
    archive.cleanUrl || '',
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
    throw new Error(`Saved files to Drive, but failed to update IG Vault Index: ${errText.slice(0, 160)}`);
  }

  const appendJson = (await appendRes.json()) as {
    updates?: {updatedRange?: string};
  };
  const rangeMatch = String(appendJson.updates?.updatedRange || '').match(/!A(\d+):/);
  const rowNumber = rangeMatch ? Number(rangeMatch[1]) : undefined;

  return {
    id: itemFolder.id,
    rowNumber,
    timestamp: timestampIso,
    category,
    name: safeName,
    location: archive.analysis.location || 'N/A',
    summary: archive.analysis.summary,
    searchKeywords: archive.analysis.search_keywords,
    instagramUrl: archive.cleanUrl || '',
    driveFolderUrl: itemFolder.webViewLink,
    imageFileId: photoUpload.id,
    folderId: itemFolder.id,
  };
}

async function findOrCreateFolderUnique(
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
    throw new Error(`Failed to create item folder "${name}": ${text.slice(0, 160)}`);
  }
  const created = (await createRes.json()) as {id: string; webViewLink?: string};
  return {
    id: created.id,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

export async function updateVaultItemInWorkspace(
  accessToken: string,
  workspace: WorkspaceSetup,
  item: VaultItem,
  updates: {name: string; category: VaultCategory; location: string}
): Promise<VaultItem> {
  const safeName = sanitizeFilename(updates.name);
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
      throw new Error(`Failed to update row in IG Vault Index (${res.status}).`);
    }
  }

  if (item.folderId) {
    const datePrefix = item.timestamp ? item.timestamp.slice(0, 10) : new Date().toISOString().slice(0, 10);
    const newFolderName = `${datePrefix} - ${safeName}`;

    let queryParams = 'supportsAllDrives=true';
    if (newCategory !== item.category) {
      const targetCategoryFolder = await findOrCreateFolder(
        accessToken,
        newCategory,
        workspace.rootFolderId
      );
      // Fetch current parents to move folder cleanly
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
  workspace: WorkspaceSetup,
  item: VaultItem
): Promise<void> {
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
      throw new Error(`Failed to remove row from IG Vault Index (${res.status}).`);
    }
  }
}

export async function fetchDriveImageBlobUrl(
  accessToken: string,
  fileId: string
): Promise<string> {
  const res = await googleFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    accessToken
  );
  if (!res.ok) {
    throw new Error(`Failed to load image ${fileId}`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
