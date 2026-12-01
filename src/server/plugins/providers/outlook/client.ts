/**
 * Microsoft Graph client for read-only Outlook plugin tools.
 *
 * Uses the encrypted OAuth token issued by the shared Microsoft OAuth flow.
 * Requests are limited to the official Graph v1 API origin. Message bodies,
 * tokens, and sensitive headers are never logged, and API error bodies are
 * reduced to safe status codes.
 */

import { LabError } from "@/server/errors";
import { OUTLOOK_SCOPES } from "@/server/plugins/oauth/config";
import { getValidAccessToken } from "@/server/plugins/oauth/tokens";
import type {
  GetMessageInput,
  ListMailFoldersInput,
  ListMailFoldersResult,
  ListMessagesInput,
  ListMessagesResult,
  OutlookFolderSummary,
  OutlookMessageDetail,
  OutlookMessageSummary,
} from "./types";

const OUTLOOK_PLUGIN_ID = "outlook";
const GRAPH_API_BASE = "https://graph.microsoft.com";
const MESSAGES_PATH = "/v1.0/me/messages";
const FOLDERS_PATH = "/v1.0/me/mailFolders";
const REQUEST_TIMEOUT_MS = 15_000;

const MESSAGE_LIST_SELECT = "id,parentFolderId,receivedDateTime";
const MESSAGE_DETAIL_SELECT = "id,parentFolderId,receivedDateTime,subject,bodyPreview,body,hasAttachments";
const FOLDER_LIST_SELECT = "id,displayName,childFolderCount,totalItemCount,unreadItemCount,isHidden";

const DEFAULT_TOP = 25;
const MAX_TOP = 100;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_PAGE_TOKEN_CHARS = 2048;
const MAX_ID_CHARS = 255;
const MAX_TEXT_CHARS = 500;
const MAX_BODY_CHARS = 48_000;

const ID_PATTERN = /^[A-Za-z0-9_+=/-]{1,255}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SAFE_ERROR_CODE = /^[a-z0-9_.-]{1,100}$/i;

interface GraphErrorBody {
  error?: {
    code?: unknown;
    message?: unknown;
  };
}

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({ code: "INVALID_REQUEST", status: 400, message, recovery });
}

function invalidResponse(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Microsoft Graph returned an invalid response.",
    recovery: "Retry the request and reconnect Outlook if the problem persists.",
  });
}

function responseTooLarge(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Microsoft Graph response exceeded the configured size limit.",
    recovery: "Use a smaller page size or a narrower request.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function throwRequestError(error: unknown): never {
  const timedOut =
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: timedOut ? 504 : 502,
    message: timedOut ? "The Microsoft Graph request timed out." : "Could not reach Microsoft Graph.",
    recovery: "Check network connectivity and retry the request.",
  });
}

function normalizeTop(value: unknown): number {
  if (value === undefined) return DEFAULT_TOP;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    invalidRequest("maxResults must be an integer.", "Use a whole number from 1 to 100.");
  }
  if (value < 1 || value > MAX_TOP) {
    invalidRequest(`maxResults must be between 1 and ${MAX_TOP}.`, "Use a smaller page size.");
  }
  return value;
}

function normalizeId(value: unknown, fieldName: string): string {
  if (typeof value !== "string") {
    invalidRequest(`${fieldName} must be a string.`, `Provide a valid Outlook ${fieldName}.`);
  }
  const id = value.trim();
  if (!id || id.length > MAX_ID_CHARS || !ID_PATTERN.test(id)) {
    invalidRequest(
      `${fieldName} must contain 1 to ${MAX_ID_CHARS} allowed characters.`,
      `Copy the ${fieldName} from an Outlook listing tool.`
    );
  }
  return id;
}

function isOfficialGraphUrl(url: URL, pathPrefix: string): boolean {
  return (
    url.protocol === "https:" &&
    url.hostname === "graph.microsoft.com" &&
    !url.username &&
    !url.password &&
    (url.pathname === pathPrefix || url.pathname.startsWith(`${pathPrefix}/`))
  );
}

function graphUrl(path: string, query: URLSearchParams, pathPrefix: string): URL {
  const url = new URL(`${GRAPH_API_BASE}${path}`);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  if (!isOfficialGraphUrl(url, pathPrefix)) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Outlook requests may only target the official Microsoft Graph v1 endpoint.",
      recovery: "Reconnect Outlook and retry the request.",
    });
  }
  return url;
}

function normalizePageToken(value: unknown, pathPrefix: string): URL | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    invalidRequest("pageToken must be a string.", "Use the nextPageToken returned by an Outlook listing tool.");
  }
  const token = value.trim();
  if (!token || token.length > MAX_PAGE_TOKEN_CHARS || CONTROL_CHARACTER.test(token)) {
    invalidRequest(
      `pageToken must be non-empty text up to ${MAX_PAGE_TOKEN_CHARS} characters.`,
      "Use the nextPageToken returned by an Outlook listing tool."
    );
  }

  let url: URL;
  try {
    url = new URL(token);
  } catch {
    invalidRequest("pageToken must be a valid Microsoft Graph nextLink URL.", "Use the exact nextPageToken value.");
  }
  if (!isOfficialGraphUrl(url, pathPrefix)) {
    invalidRequest(
      "pageToken must point to the official Microsoft Graph v1 endpoint.",
      "Use the exact nextPageToken value returned by an Outlook listing tool."
    );
  }
  const top = url.searchParams.get("$top");
  if (top && (!/^\d+$/.test(top) || Number(top) > MAX_TOP)) {
    invalidRequest(`pageToken $top must be between 1 and ${MAX_TOP}.`, "Use a smaller page size.");
  }
  return url;
}

function parseNextPageToken(value: unknown, pathPrefix: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !value || value.length > MAX_PAGE_TOKEN_CHARS) invalidResponse();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalidResponse();
  }
  if (!isOfficialGraphUrl(url, pathPrefix)) invalidResponse();
  const top = url.searchParams.get("$top");
  if (top && (!/^\d+$/.test(top) || Number(top) > MAX_TOP)) invalidResponse();
  return value;
}

async function accessToken(): Promise<string> {
  return getValidAccessToken(OUTLOOK_PLUGIN_ID, [OUTLOOK_SCOPES.mailRead]);
}

function parseErrorBody(text: string): GraphErrorBody | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && isRecord(parsed.error) ? (parsed as GraphErrorBody) : undefined;
  } catch {
    return undefined;
  }
}

function safeCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_ERROR_CODE.test(value) ? value : undefined;
}

function mapGraphError(status: number, text: string): never {
  // Graph error messages can echo message content. Only stable error codes are
  // retained; messages and inner details are discarded.
  const body = parseErrorBody(text);
  const code = safeCode(body?.error?.code);
  const detail = code ? JSON.stringify({ graphCode: code }) : `status=${status}`;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Microsoft rejected the stored Outlook authorization.",
      detail,
      recovery: "Disconnect and reconnect Outlook.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The connected Microsoft account lacks permission for this Outlook operation.",
      detail,
      recovery: "Reconnect Outlook with the read-only Mail.Read permission.",
    });
  }
  if (status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "The requested Outlook message or folder was not found.",
      detail,
      recovery: "Check the message or folder ID.",
    });
  }
  if (status === 400) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "Microsoft Graph rejected the Outlook request.",
      detail,
      recovery: "Check the request parameters and retry.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "Microsoft Graph rate limit exceeded.",
      detail,
      recovery: "Wait briefly before retrying.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Microsoft Graph returned HTTP ${status}.`,
    detail,
    recovery: "Check Microsoft Graph availability and retry later.",
  });
}

async function requestGraphJson<T>(url: URL, prefer?: string): Promise<T> {
  const token = await accessToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };
  if (prefer) headers.Prefer = prefer;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throwRequestError(error);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Microsoft Graph redirected the API request.",
      recovery: "Retry the request; do not follow unofficial Graph endpoints.",
    });
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throwRequestError(error);
  }
  if (!response.ok) mapGraphError(response.status, text);
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) responseTooLarge();

  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    invalidResponse();
  }
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARACTER, " ").trim();
  return cleaned ? cleaned.slice(0, MAX_TEXT_CHARS) : null;
}

function parseBodyText(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const plain = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(CONTROL_CHARACTER, " ");
  if (plain.length > MAX_BODY_CHARS) responseTooLarge();
  return plain;
}

function parseId(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value || value.length > MAX_ID_CHARS || !ID_PATTERN.test(value)) {
    invalidResponse();
  }
  return value;
}

function parseOptionalId(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_ID_CHARS && ID_PATTERN.test(value) ? value : null;
}

function parseDateTime(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 50 || CONTROL_CHARACTER.test(value)) return null;
  return value;
}

function parseCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function parseMessageList(entity: unknown): ListMessagesResult {
  if (!isRecord(entity)) invalidResponse();
  const rawValues = entity.value ?? [];
  if (!Array.isArray(rawValues) || rawValues.length > MAX_TOP) responseTooLarge();

  const items: OutlookMessageSummary[] = rawValues.map((raw) => {
    if (!isRecord(raw)) invalidResponse();
    return {
      id: parseId(raw.id, "id"),
      parentFolderId: parseOptionalId(raw.parentFolderId),
      receivedDateTime: parseDateTime(raw.receivedDateTime),
    };
  });

  return {
    items,
    nextPageToken: parseNextPageToken(entity["@odata.nextLink"], MESSAGES_PATH),
    count: items.length,
  };
}

function parseFolderList(entity: unknown): ListMailFoldersResult {
  if (!isRecord(entity)) invalidResponse();
  const rawValues = entity.value ?? [];
  if (!Array.isArray(rawValues) || rawValues.length > MAX_TOP) responseTooLarge();

  const items: OutlookFolderSummary[] = rawValues.map((raw) => {
    if (!isRecord(raw)) invalidResponse();
    return {
      id: parseId(raw.id, "id"),
      displayName: cleanText(raw.displayName) ?? "",
      childFolderCount: parseCount(raw.childFolderCount),
      totalItemCount: parseCount(raw.totalItemCount),
      unreadItemCount: parseCount(raw.unreadItemCount),
      isHidden: typeof raw.isHidden === "boolean" ? raw.isHidden : null,
    };
  });

  return {
    items,
    nextPageToken: parseNextPageToken(entity["@odata.nextLink"], FOLDERS_PATH),
    count: items.length,
  };
}

function parseMessage(entity: unknown): OutlookMessageDetail {
  if (!isRecord(entity)) invalidResponse();
  const body: Record<string, unknown> = isRecord(entity.body) ? entity.body : {};

  return {
    id: parseId(entity.id, "id"),
    parentFolderId: parseOptionalId(entity.parentFolderId),
    receivedDateTime: parseDateTime(entity.receivedDateTime),
    subject: cleanText(entity.subject),
    bodyPreview: cleanText(entity.bodyPreview),
    bodyText: parseBodyText(body.content),
    hasAttachments: typeof entity.hasAttachments === "boolean" ? entity.hasAttachments : null,
  };
}

export async function listMessages(input: ListMessagesInput): Promise<ListMessagesResult> {
  const top = normalizeTop(input.maxResults);
  const pageUrl = normalizePageToken(input.pageToken, MESSAGES_PATH);
  const url =
    pageUrl ??
    graphUrl(
      MESSAGES_PATH,
      new URLSearchParams({ $top: String(top), $select: MESSAGE_LIST_SELECT }),
      MESSAGES_PATH
    );
  const data = await requestGraphJson(url);
  return parseMessageList(data);
}

export async function getMessage(input: GetMessageInput): Promise<OutlookMessageDetail> {
  const messageId = normalizeId(input.messageId, "messageId");
  const url = graphUrl(
    `${MESSAGES_PATH}/${encodeURIComponent(messageId)}`,
    new URLSearchParams({ $select: MESSAGE_DETAIL_SELECT }),
    MESSAGES_PATH
  );
  const data = await requestGraphJson(url, 'outlook.body-content-type="text"');
  return parseMessage(data);
}

export async function listMailFolders(input: ListMailFoldersInput): Promise<ListMailFoldersResult> {
  const top = normalizeTop(input.maxResults);
  const pageUrl = normalizePageToken(input.pageToken, FOLDERS_PATH);
  const url =
    pageUrl ??
    graphUrl(
      FOLDERS_PATH,
      new URLSearchParams({ $top: String(top), $select: FOLDER_LIST_SELECT }),
      FOLDERS_PATH
    );
  const data = await requestGraphJson(url);
  return parseFolderList(data);
}
