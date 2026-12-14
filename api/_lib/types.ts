import type {IncomingMessage, ServerResponse} from 'node:http';

export interface ApiRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ApiResponse extends ServerResponse {
  status: (code: number) => ApiResponse;
  json: (data: unknown) => void;
  send: (data: unknown) => void;
}

export const ALLOWED_CATEGORIES = ['Food', 'Place', 'Fashion', 'Activity', 'Other'] as const;
export type VaultCategory = (typeof ALLOWED_CATEGORIES)[number];

export interface AIExtractionResult {
  name: string;
  category: VaultCategory;
  location: string;
  summary: string[];
  search_keywords: string[];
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

export interface WorkspaceSetup {
  rootFolderId: string;
  rootFolderUrl: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetTabName: string;
  sheetId: number;
}
