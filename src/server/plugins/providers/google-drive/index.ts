/**
 * Google Drive native plugin.
 * All tools are read-only and run through the shared plugin executor.
 */

import { registerPlugin } from "@/server/plugins/registry";
import { GOOGLE_DRIVE_SCOPES } from "@/server/plugins/oauth/config";
import type { PluginManifest } from "@/server/plugins/types";
import { getDriveFileMetadata, readDriveFile, searchDriveFiles } from "./client";

export const GOOGLE_DRIVE_PLUGIN_ID = "google_drive";

const fileIdSchema = {
  type: "string" as const,
  description: "Google Drive file ID (letters, numbers, underscores, and hyphens).",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9_-]+$",
};

const searchProperties = {
  query: {
    type: "string" as const,
    description: "Optional file name search term (up to 200 characters).",
    maxLength: 200,
  },
  pageSize: {
    type: "number" as const,
    description: "Files per page (1 to 100). Defaults to 25.",
    minimum: 1,
    maximum: 100,
  },
  pageToken: {
    type: "string" as const,
    description: "Opaque nextPageToken returned by a previous search.",
    minLength: 1,
    maxLength: 512,
    pattern: "^[A-Za-z0-9_+=/-]+$",
  },
};

export const googleDriveManifest: PluginManifest = {
  id: GOOGLE_DRIVE_PLUGIN_ID,
  name: "Google Drive",
  description:
    "Search files, read metadata, and download supported file content through the Google Drive API v3 using read-only OAuth access.",
  auth: "oauth",
  scopes: [GOOGLE_DRIVE_SCOPES.metadataReadonly, GOOGLE_DRIVE_SCOPES.readonly],
  tools: [
    {
      id: "google_drive.search_files",
      pluginId: GOOGLE_DRIVE_PLUGIN_ID,
      name: "Search files",
      description: "List non-trashed Drive files by name with bounded pagination.",
      classification: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: searchProperties,
      },
      outputSchema: {
        type: "object",
        description: "File summaries and an optional nextPageToken.",
      },
      handler: async (input) =>
        searchDriveFiles({
          query: input.query !== undefined ? String(input.query) : undefined,
          pageSize: input.pageSize !== undefined ? Number(input.pageSize) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
        }),
    },
    {
      id: "google_drive.get_file_metadata",
      pluginId: GOOGLE_DRIVE_PLUGIN_ID,
      name: "Get file metadata",
      description: "Retrieve metadata for a specific Google Drive file.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["fileId"],
        additionalProperties: false,
        properties: { fileId: fileIdSchema },
      },
      outputSchema: {
        type: "object",
        description: "File metadata summary including id, name, MIME type, size, and timestamps.",
      },
      handler: async (input) => getDriveFileMetadata({ fileId: String(input.fileId) }),
    },
    {
      id: "google_drive.read_file",
      pluginId: GOOGLE_DRIVE_PLUGIN_ID,
      name: "Read file content",
      description:
        "Download supported text or binary file content with a 2 MiB limit. Native Google documents are not supported yet.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["fileId"],
        additionalProperties: false,
        properties: { fileId: fileIdSchema },
      },
      outputSchema: {
        type: "object",
        description: "File metadata, byte count, encoding, and content or base64 payload.",
      },
      handler: async (input) => readDriveFile({ fileId: String(input.fileId) }),
    },
  ],
};

export function registerGoogleDrive(): void {
  registerPlugin(googleDriveManifest);
}
