/**
 * Gmail API v1 client for read-only plugin tools.
 *
 * Uses the encrypted OAuth token issued by the shared OAuth infrastructure.
 * Requests are built only against the official Gmail v1 origin. Message
 * bodies, tokens, and non-allowlisted headers are never logged, and API error
 * bodies are reduced to safe status codes.
 */

import { LabError } from "@/server/errors";
import { GMAIL_SCOPES } from "@/server/plugins/oauth/config";
import { getValidAccessToken } from "@/server/plugins/oauth/tokens";
import type {
  GetMessageInput,
  GmailMessageDetail,
  GmailMessageHeaders,
  GmailMessageSummary,
  ListMessagesInput,
  ListMessagesResult,
} from "./types";

const GMAIL_PLUGIN_ID = "gmail";
const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1";
const USER_PATH = "/users/me/messages";
const REQUEST_TIMEOUT_MS = 15_000;

const LIST_FIELDS = "messages(id,threadId),nextPageToken,resultSizeEstimate";

const DEFAULT_MAX_RESULTS = 25;
const MAX_LIST_RESULTS = 100;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_QUERY_CHARS = 500;
const MAX_PAGE_TOKEN_CHARS = 512;
const MAX_MESSAGE_ID_LENGTH = 255;
const MAX_SNIPPET_CHARS = 500;
const MAX_HEADER_VALUE_CHARS = 500;
const MAX_LABEL_IDS = 50;
const MAX_LABEL_ID_CHARS = 100;
const MAX_BODY_BYTES = 48_000;
const MAX_BODY_BASE64_CHARS = Math.ceil((MAX_BODY_BYTES * 4) / 3) + 8;
const MAX_PART_DEPTH = 8;
const MAX_PARTS = 100;

const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;
const PAGE_TOKEN_PATTERN = /^[A-Za-z0-9_+=/-]{1,512}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SAFE_ERROR_CODE = /^[a-z0-9_.-]{1,100}$/i;

const ALLOWED_HEADERS: Record<string, keyof GmailMessageHeaders> = {
  subject: "subject",
  from: "from",
  to: "to",
  date: "date",
};

interface GmailErrorBody {
  error?: {
    code?: unknown;
    errors?: Array<{ reason?: unknown }>;
  };
}

interface GmailBody {
  data?: unknown;
  size?: unknown;
}

interface GmailPayload {
  mimeType?: unknown;
  headers?: unknown;
  body?: unknown;
  parts?: unknown;
}

interface GmailHeader {
  name?: unknown;
  value?: unknown;
}

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({ code: "INVALID_REQUEST", status: 400, message, recovery });
}

function invalidResponse(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Gmail returned an invalid response.",
    recovery: "Retry the request and reconnect Gmail if the problem persists.",
  });
}

function responseTooLarge(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Gmail response exceeded the configured size limit.",
    recovery: "Use a narrower query or retrieve fewer messages.",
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
    message: timedOut ? "The Gmail API request timed out." : "Could not reach the Gmail API.",
    recovery: "Check network connectivity and retry the request.",
  });
}

function normalizeMessageId(value: unknown): string {
  if (typeof value !== "string") {
    invalidRequest("messageId must be a string.", "Provide a Gmail message ID.");
  }
  const messageId = value.trim();
  if (messageId.length > MAX_MESSAGE_ID_LENGTH || !MESSAGE_ID_PATTERN.test(messageId)) {
    invalidRequest(
      `messageId must contain 1 to ${MAX_MESSAGE_ID_LENGTH} letters, numbers, underscores, or hyphens.`,
      "Copy the message ID from gmail.list_messages."
    );
  }
  return messageId;
}

function normalizeMaxResults(value: unknown): number {
  if (value === undefined) return DEFAULT_MAX_RESULTS;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    invalidRequest("maxResults must be an integer.", "Use a whole number from 1 to 100.");
  }
  if (value < 1 || value > MAX_LIST_RESULTS) {
    invalidRequest(
      `maxResults must be between 1 and ${MAX_LIST_RESULTS}.`,
      "Use a smaller page size."
    );
  }
  return value;
}

function normalizePageToken(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    invalidRequest("pageToken must be a string.", "Use the nextPageToken returned by gmail.list_messages.");
  }
  const pageToken = value.trim();
  if (pageToken.length > MAX_PAGE_TOKEN_CHARS || !PAGE_TOKEN_PATTERN.test(pageToken)) {
    invalidRequest(
      `pageToken must contain 1 to ${MAX_PAGE_TOKEN_CHARS} allowed characters.`,
      "Use the nextPageToken returned by gmail.list_messages."
    );
  }
  return pageToken;
}

function normalizeQuery(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    invalidRequest("q must be a string.", "Provide a Gmail search query as text.");
  }
  const query = value.trim();
  if (!query || query.length > MAX_QUERY_CHARS || CONTROL_CHARACTER.test(query)) {
    invalidRequest(
      `q must be non-empty text up to ${MAX_QUERY_CHARS} characters with no control characters.`,
      "Shorten the Gmail search query and remove control characters."
    );
  }
  return query;
}

function assertOfficialEndpoint(url: URL): void {
  if (
    url.protocol !== "https:" ||
    url.hostname !== "gmail.googleapis.com" ||
    !url.pathname.startsWith(`/gmail/v1${USER_PATH}`) ||
    url.username ||
    url.password
  ) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Gmail requests may only target the official Gmail v1 endpoint.",
      recovery: "Reconnect Gmail and retry the request.",
    });
  }
}

function gmailUrl(path: string, query: URLSearchParams): URL {
  const url = new URL(`${GMAIL_API_BASE}${path}`);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  assertOfficialEndpoint(url);
  return url;
}

async function accessToken(): Promise<string> {
  return getValidAccessToken(GMAIL_PLUGIN_ID, [GMAIL_SCOPES.readonly]);
}

function parseErrorBody(text: string): GmailErrorBody | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && isRecord(parsed.error) ? (parsed as GmailErrorBody) : undefined;
  } catch {
    return undefined;
  }
}

function safeCode(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599) {
    return String(value);
  }
  return typeof value === "string" && SAFE_ERROR_CODE.test(value) ? value : undefined;
}

function mapGmailError(status: number, text: string): never {
  // Gmail error messages can echo query text or message content. Only numeric
  // codes and stable reason strings are retained.
  const body = parseErrorBody(text);
  const code = safeCode(body?.error?.code);
  const reason = safeCode(body?.error?.errors?.[0]?.reason);
  const detail = code || reason ? JSON.stringify({ googleCode: code, reason }) : `status=${status}`;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Google rejected the stored Gmail authorization.",
      detail,
      recovery: "Disconnect and reconnect Gmail.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The connected Google account lacks permission for this Gmail operation.",
      detail,
      recovery: "Reconnect Gmail with the read-only gmail scope.",
    });
  }
  if (status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "The requested Gmail message was not found.",
      detail,
      recovery: "Check the message ID or search query.",
    });
  }
  if (status === 400) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "Gmail rejected the request.",
      detail,
      recovery: "Check the query and pagination parameters.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "Gmail rate limit exceeded.",
      detail,
      recovery: "Wait briefly before retrying.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Gmail returned HTTP ${status}.`,
    detail,
    recovery: "Check Google Gmail availability and retry later.",
  });
}

async function requestGmailJson<T>(path: string, query: URLSearchParams): Promise<T> {
  const token = await accessToken();
  const url = gmailUrl(path, query);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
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
      message: "Gmail redirected the API request.",
      recovery: "Retry the request; do not follow unofficial Gmail endpoints.",
    });
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throwRequestError(error);
  }
  if (!response.ok) mapGmailError(response.status, text);
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) responseTooLarge();

  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    invalidResponse();
  }
}

function cleanHeaderText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARACTER, " ").trim();
  if (cleaned.length > MAX_HEADER_VALUE_CHARS) return cleaned.slice(0, MAX_HEADER_VALUE_CHARS);
  return cleaned;
}

function parseHeaders(rawHeaders: unknown): GmailMessageHeaders {
  const headers: GmailMessageHeaders = { subject: null, from: null, to: null, date: null };
  if (!Array.isArray(rawHeaders)) return headers;
  for (const rawHeader of rawHeaders) {
    if (!isRecord(rawHeader) || typeof rawHeader.name !== "string") continue;
    const key = ALLOWED_HEADERS[rawHeader.name.toLowerCase().trim()];
    if (!key) continue;
    const cleaned = cleanHeaderText(rawHeader.value);
    if (cleaned !== null) headers[key] = cleaned;
  }
  return headers;
}

function parseLabelIds(rawLabelIds: unknown): string[] {
  if (!Array.isArray(rawLabelIds)) return [];
  if (rawLabelIds.length > MAX_LABEL_IDS) responseTooLarge();
  return rawLabelIds.map((value) => {
    if (
      typeof value !== "string" ||
      !value ||
      value.length > MAX_LABEL_ID_CHARS ||
      CONTROL_CHARACTER.test(value)
    ) {
      invalidResponse();
    }
    return value;
  });
}

function decodeBody(body: unknown): string | null {
  if (!isRecord(body) || typeof body.data !== "string") return null;
  if (typeof body.size === "number" && Number.isSafeInteger(body.size) && body.size > MAX_BODY_BYTES) {
    responseTooLarge();
  }
  const data = body.data;
  if (data.length > MAX_BODY_BASE64_CHARS || !BASE64URL_PATTERN.test(data)) responseTooLarge();
  const bytes = Buffer.from(data, "base64url");
  if (bytes.byteLength > MAX_BODY_BYTES) responseTooLarge();
  return bytes.toString("utf8").replace(CONTROL_CHARACTER, " ");
}

function findPlainTextBody(payload: unknown, depth = 0, visited = { count: 0 }): string | null {
  if (depth > MAX_PART_DEPTH) invalidResponse();
  visited.count += 1;
  if (visited.count > MAX_PARTS) responseTooLarge();
  if (!isRecord(payload)) return null;

  if (payload.mimeType === "text/plain") {
    const body = decodeBody(payload.body);
    if (body !== null) return body;
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      const body = findPlainTextBody(part, depth + 1, visited);
      if (body !== null) return body;
    }
  }
  return null;
}

function parseList(entity: unknown): ListMessagesResult {
  if (!isRecord(entity)) invalidResponse();
  const rawMessages = entity.messages ?? [];
  if (!Array.isArray(rawMessages) || rawMessages.length > MAX_LIST_RESULTS) responseTooLarge();

  const messages: GmailMessageSummary[] = rawMessages.map((rawMessage) => {
    if (!isRecord(rawMessage) || typeof rawMessage.id !== "string" || !MESSAGE_ID_PATTERN.test(rawMessage.id)) {
      invalidResponse();
    }
    const threadId =
      typeof rawMessage.threadId === "string" && MESSAGE_ID_PATTERN.test(rawMessage.threadId)
        ? rawMessage.threadId
        : null;
    return { id: rawMessage.id, threadId };
  });

  const nextPageToken =
    typeof entity.nextPageToken === "string" && PAGE_TOKEN_PATTERN.test(entity.nextPageToken)
      ? entity.nextPageToken
      : null;
  const resultSizeEstimate =
    typeof entity.resultSizeEstimate === "number" && Number.isSafeInteger(entity.resultSizeEstimate)
      ? entity.resultSizeEstimate
      : null;

  return { messages, nextPageToken, resultSizeEstimate, count: messages.length };
}

function parseMessage(entity: unknown): GmailMessageDetail {
  if (!isRecord(entity)) invalidResponse();
  if (typeof entity.id !== "string" || !MESSAGE_ID_PATTERN.test(entity.id)) invalidResponse();

  const payload: GmailPayload = isRecord(entity.payload) ? entity.payload : {};
  const snippet = cleanHeaderText(entity.snippet);
  const internalDate =
    typeof entity.internalDate === "string" && /^\d{1,20}$/.test(entity.internalDate)
      ? entity.internalDate
      : null;
  const sizeEstimate =
    typeof entity.sizeEstimate === "number" && Number.isSafeInteger(entity.sizeEstimate)
      ? entity.sizeEstimate
      : null;

  return {
    id: entity.id,
    threadId:
      typeof entity.threadId === "string" && MESSAGE_ID_PATTERN.test(entity.threadId)
        ? entity.threadId
        : null,
    labelIds: parseLabelIds(entity.labelIds),
    internalDate,
    snippet: snippet === null ? null : snippet.slice(0, MAX_SNIPPET_CHARS),
    headers: parseHeaders(payload.headers),
    bodyText: findPlainTextBody(payload),
    sizeEstimate,
  };
}

export async function listMessages(input: ListMessagesInput): Promise<ListMessagesResult> {
  const maxResults = normalizeMaxResults(input.maxResults);
  const pageToken = normalizePageToken(input.pageToken);
  const query = normalizeQuery(input.q);

  const params = new URLSearchParams({ maxResults: String(maxResults), fields: LIST_FIELDS });
  if (pageToken) params.set("pageToken", pageToken);
  if (query) params.set("q", query);

  const data = await requestGmailJson(`${USER_PATH}`, params);
  return parseList(data);
}

export async function getMessage(input: GetMessageInput): Promise<GmailMessageDetail> {
  const messageId = normalizeMessageId(input.messageId);
  const params = new URLSearchParams({ format: "full" });
  const data = await requestGmailJson(`${USER_PATH}/${encodeURIComponent(messageId)}`, params);
  return parseMessage(data);
}
