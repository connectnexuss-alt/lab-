/**
 * Type definitions for the Microsoft Outlook plugin provider.
 * Shared plugin contracts remain in @/server/plugins/types.
 */

export interface OutlookMessageSummary {
  id: string;
  parentFolderId: string | null;
  receivedDateTime: string | null;
}

export interface OutlookFolderSummary {
  id: string;
  displayName: string;
  childFolderCount: number | null;
  totalItemCount: number | null;
  unreadItemCount: number | null;
  isHidden: boolean | null;
}

export interface OutlookPage<T> {
  items: T[];
  nextPageToken: string | null;
  count: number;
}

export type ListMessagesInput = PageInput;
export type ListMailFoldersInput = PageInput;

export interface PageInput {
  maxResults?: number;
  pageToken?: string;
}

export type ListMessagesResult = OutlookPage<OutlookMessageSummary>;
export type ListMailFoldersResult = OutlookPage<OutlookFolderSummary>;

export interface GetMessageInput {
  messageId: string;
}

export interface OutlookMessageDetail {
  id: string;
  parentFolderId: string | null;
  receivedDateTime: string | null;
  subject: string | null;
  bodyPreview: string | null;
  bodyText: string | null;
  hasAttachments: boolean | null;
}
