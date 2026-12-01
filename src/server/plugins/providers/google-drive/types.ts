/**
 * Type definitions for the Google Drive plugin provider.
 * Shared plugin contracts remain in @/server/plugins/types.
 */

export interface GoogleDriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  createdTime: string | null;
  modifiedTime: string | null;
  trashed: boolean;
  webViewLink: string | null;
}

export interface SearchDriveFilesInput {
  query?: string;
  pageSize?: number;
  pageToken?: string;
}

export interface SearchDriveFilesResult {
  files: GoogleDriveFileSummary[];
  nextPageToken: string | null;
}

export interface GetDriveFileMetadataInput {
  fileId: string;
}

export interface ReadDriveFileInput {
  fileId: string;
}

export interface ReadDriveFileResult {
  file: GoogleDriveFileSummary;
  mimeType: string;
  bytes: number;
  encoding: "utf8" | "base64";
  content?: string;
  base64?: string;
}
