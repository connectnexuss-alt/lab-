/**
 * Google Sheets native plugin.
 * All tools are read-only and run through the shared plugin executor.
 */

import { registerPlugin } from "@/server/plugins/registry";
import { GOOGLE_SHEETS_SCOPES } from "@/server/plugins/oauth/config";
import type { PluginManifest } from "@/server/plugins/types";
import { getSpreadsheetMetadata, readSpreadsheetRange } from "./client";

export const GOOGLE_SHEETS_PLUGIN_ID = "google_sheets";

const spreadsheetIdSchema = {
  type: "string" as const,
  description: "Google Sheets spreadsheet ID (letters, numbers, underscores, and hyphens).",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9_-]+$",
};

const rangeSchema = {
  type: "string" as const,
  description: "A1 notation range, for example Sheet1!A1:D20.",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9_'!$:.() -]+$",
};

export const googleSheetsManifest: PluginManifest = {
  id: GOOGLE_SHEETS_PLUGIN_ID,
  name: "Google Sheets",
  description:
    "Read spreadsheet metadata and bounded cell ranges through the Google Sheets API v4 using read-only OAuth access.",
  auth: "oauth",
  scopes: [GOOGLE_SHEETS_SCOPES.readonly],
  tools: [
    {
      id: "google_sheets.get_spreadsheet_metadata",
      pluginId: GOOGLE_SHEETS_PLUGIN_ID,
      name: "Get spreadsheet metadata",
      description: "Retrieve spreadsheet title, locale, time zone, and sheet grid summaries.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["spreadsheetId"],
        additionalProperties: false,
        properties: { spreadsheetId: spreadsheetIdSchema },
      },
      outputSchema: {
        type: "object",
        description: "Spreadsheet metadata and bounded sheet summaries.",
      },
      handler: async (input) =>
        getSpreadsheetMetadata({ spreadsheetId: String(input.spreadsheetId) }),
    },
    {
      id: "google_sheets.read_range",
      pluginId: GOOGLE_SHEETS_PLUGIN_ID,
      name: "Read spreadsheet range",
      description: "Read a bounded A1 notation range with optional dimension and value rendering.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["spreadsheetId", "range"],
        additionalProperties: false,
        properties: {
          spreadsheetId: spreadsheetIdSchema,
          range: rangeSchema,
          majorDimension: {
            type: "string",
            description: "Return rows or columns as the primary dimension. Defaults to ROWS.",
            enum: ["ROWS", "COLUMNS"],
          },
          valueRenderOption: {
            type: "string",
            description: "How values should be rendered. Defaults to Google Sheets FORMATTED_VALUE.",
            enum: ["FORMATTED_VALUE", "UNFORMATTED_VALUE", "FORMULA"],
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "Cell values, row count, cell count, and the resolved range.",
      },
      handler: async (input) =>
        readSpreadsheetRange({
          spreadsheetId: String(input.spreadsheetId),
          range: String(input.range),
          majorDimension:
            input.majorDimension !== undefined ? (String(input.majorDimension) as "ROWS" | "COLUMNS") : undefined,
          valueRenderOption:
            input.valueRenderOption !== undefined
              ? (String(input.valueRenderOption) as "FORMATTED_VALUE" | "UNFORMATTED_VALUE" | "FORMULA")
              : undefined,
        }),
    },
  ],
};

export function registerGoogleSheets(): void {
  registerPlugin(googleSheetsManifest);
}
