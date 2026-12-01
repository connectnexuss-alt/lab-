/**
 * Microsoft Outlook native plugin.
 * All tools are read-only and run through the shared plugin executor.
 */

import { registerPlugin } from "@/server/plugins/registry";
import { OUTLOOK_SCOPES } from "@/server/plugins/oauth/config";
import type { PluginManifest } from "@/server/plugins/types";
import { getMessage, listMailFolders, listMessages } from "./client";

export const OUTLOOK_PLUGIN_ID = "outlook";

const maxResultsSchema = {
  type: "number" as const,
  description: "Maximum items per page, from 1 to 100. Defaults to 25.",
  minimum: 1,
  maximum: 100,
};

const pageTokenSchema = {
  type: "string" as const,
  description: "Official Microsoft Graph nextLink returned by an Outlook listing tool.",
  minLength: 1,
  maxLength: 2048,
};

const messageIdSchema = {
  type: "string" as const,
  description: "Outlook message ID returned by outlook.list_messages.",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9_+=/-]{1,255}$",
};

const pageProperties = {
  maxResults: maxResultsSchema,
  pageToken: pageTokenSchema,
};

export const outlookManifest: PluginManifest = {
  id: OUTLOOK_PLUGIN_ID,
  name: "Outlook",
  description:
    "List Outlook messages and mail folders and retrieve message content through the official Microsoft Graph v1 API using read-only delegated permissions.",
  auth: "oauth",
  scopes: [OUTLOOK_SCOPES.offlineAccess, OUTLOOK_SCOPES.mailRead],
  tools: [
    {
      id: "outlook.list_messages",
      pluginId: OUTLOOK_PLUGIN_ID,
      name: "List Outlook messages",
      description: "List message IDs with bounded pagination and minimal metadata.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: pageProperties,
      },
      outputSchema: {
        type: "object",
        description: "Message IDs, minimal metadata, and optional next-page token.",
      },
      handler: async (input) =>
        listMessages({
          maxResults: input.maxResults !== undefined ? Number(input.maxResults) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
        }),
    },
    {
      id: "outlook.get_message",
      pluginId: OUTLOOK_PLUGIN_ID,
      name: "Get Outlook message",
      description: "Retrieve one Outlook message with bounded, sanitized content.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["messageId"],
        additionalProperties: false,
        properties: { messageId: messageIdSchema },
      },
      outputSchema: {
        type: "object",
        description: "Sanitized message metadata and bounded plain-text body.",
      },
      handler: async (input) => getMessage({ messageId: String(input.messageId) }),
    },
    {
      id: "outlook.list_mail_folders",
      pluginId: OUTLOOK_PLUGIN_ID,
      name: "List Outlook mail folders",
      description: "List mail folder IDs and counts with bounded pagination.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: pageProperties,
      },
      outputSchema: {
        type: "object",
        description: "Mail folder summaries and optional next-page token.",
      },
      handler: async (input) =>
        listMailFolders({
          maxResults: input.maxResults !== undefined ? Number(input.maxResults) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
        }),
    },
  ],
};

export function registerOutlook(): void {
  registerPlugin(outlookManifest);
}
