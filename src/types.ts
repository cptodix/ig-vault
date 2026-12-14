export type VaultCategory = 'Food' | 'Place' | 'Fashion' | 'Activity' | 'Other';

export const VAULT_CATEGORIES: VaultCategory[] = [
  'Food',
  'Place',
  'Fashion',
  'Activity',
  'Other',
];

export const CATEGORY_LABELS: Record<'All' | VaultCategory, string> = {
  All: 'Semua',
  Food: 'Makanan',
  Place: 'Tempat',
  Fashion: 'Fesyen',
  Activity: 'Aktivitas',
  Other: 'Lainnya',
};

export interface AIExtractionResult {
  name: string;
  category: VaultCategory;
  location: string;
  summary: string[];
  search_keywords: string[];
}

export interface WorkspaceSetup {
  rootFolderId: string;
  rootFolderUrl: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetTabName: string;
  sheetId: number;
}

export interface GoogleUserProfile {
  name?: string;
  email?: string;
  picture?: string;
}

export interface VaultItem {
  id: string;
  rowNumber?: number;
  timestamp: string;
  category: VaultCategory;
  name: string;
  location: string;
  summary: string[];
  searchKeywords: string[];
  instagramUrl: string;
  driveFolderUrl: string;
  imageFileId: string;
  folderId?: string;
}

export interface SearchMatch {
  id: string;
  reason: string;
}

export type ArchiveStage =
  | 'idle'
  | 'scraping'
  | 'downloading'
  | 'analyzing'
  | 'saving'
  | 'saved'
  | 'error';

export interface ArchiveApiResponse {
  item: VaultItem;
  workspace: WorkspaceSetup;
  cleanUrl: string;
  imageDataUrl?: string;
}
