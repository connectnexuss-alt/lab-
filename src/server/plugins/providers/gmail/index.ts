/**
 * Gmail native plugin.
 * All tools are read-only and run through the shared plugin executor.
 */

import { registerPlugin } from "@/server/plugins/registry";
import { GMAIL_SCOPES } from "@/server/plugins/oauth/config";
import type { PluginManifest } from "@/server/plugins/types";
import { getMessage, listMessages } from "./client";

export const GMAIL_PLUGIN_ID = "gmail";

const maxResultsSchema = {
  type: "number" as const,
  description: "Maximum messages per page, from 1 to 100. Defaults to 25.",
  minimum: 1,
  maximum: 100,
};

const pageTokenSchema = {
  type: "string" as const,
  description: "Pagination token returned by gmail.list_messages.",
  minLength: 1,
  maxLength: 512,
  pattern: "^[A-Za-z0-9_+=/-]{1,512}$",
};

const querySchema = {
  type: "string" as const,
  description: "Gmail search query, up to 500 printable characters.",
  minLength: 1,
  maxLength: 500,
};

const messageIdSchema = {
  type: "string" as const,
  description: "Gmail message ID returned by gmail.list_messages.",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9_-]{1,255}$",
};

export const gmailManifest: PluginManifest = {
  id: GMAIL_PLUGIN_ID,
  name: "Gmail",
  description:
    "List and retrieve Gmail messages through the official Gmail API v1 using read-only OAuth access.",
  auth: "oauth",
  scopes: [GMAIL_SCOPES.readonly],
  tools: [
    {
      id: "gmail.list_messages",
      pluginId: GMAIL_PLUGIN_ID,
      name: "List Gmail messages",
      description: "List message IDs with bounded pagination and an optional search query.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          maxResults: maxResultsSchema,
          pageToken: pageTokenSchema,
          q: querySchema,
        },
      },
      outputSchema: {
        type: "object",
        description: "Message IDs, optional next-page token, and result estimate.",
      },
      handler: async (input) =>
        listMessages({
          maxResults: input.maxResults !== undefined ? Number(input.maxResults) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
          q: input.q !== undefined ? String(input.q) : undefined,
        }),
    },
    {
      id: "gmail.get_message",
      pluginId: GMAIL_PLUGIN_ID,
      name: "Get Gmail message",
      description: "Retrieve a bounded, sanitized view of one Gmail message.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["messageId"],
        additionalProperties: false,
        properties: { messageId: messageIdSchema },
      },
      outputSchema: {
        type: "object",
        description: "Sanitized headers, bounded plain-text body, and message metadata.",
      },
      handler: async (input) => getMessage({ messageId: String(input.messageId) }),
    },
  ],
};

export function registerGmail(): void {
  registerPlugin(gmailManifest);
}
