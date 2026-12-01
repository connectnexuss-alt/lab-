/**
 * Type definitions for the Gmail plugin provider.
 * Shared plugin contracts remain in @/server/plugins/types.
 */

export interface GmailMessageSummary {
  id: string;
  threadId: string | null;
}

export interface ListMessagesInput {
  maxResults?: number;
  pageToken?: string;
  q?: string;
}

export interface ListMessagesResult {
  messages: GmailMessageSummary[];
  nextPageToken: string | null;
  resultSizeEstimate: number | null;
  count: number;
}

export interface GmailMessageHeaders {
  subject: string | null;
  from: string | null;
  to: string | null;
  date: string | null;
}

export interface GetMessageInput {
  messageId: string;
}

export interface GmailMessageDetail {
  id: string;
  threadId: string | null;
  labelIds: string[];
  internalDate: string | null;
  snippet: string | null;
  headers: GmailMessageHeaders;
  bodyText: string | null;
  sizeEstimate: number | null;
}
