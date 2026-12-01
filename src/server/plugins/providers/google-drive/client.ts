/**
 * Google Drive API v3 client for read-only plugin tools.
 *
 * Uses the encrypted OAuth token issued by the shared OAuth infrastructure.
 * All requests are built against the official Drive v3 origin and never use
 * URLs, tokens, or query strings supplied by the caller.
 */

import { LabError } from "@/server/errors";
import { GOOGLE_DRIVE_SCOPES } from "@/server/plugins/oauth/config";
import { getValidAccessToken } from "@/server/plugins/oauth/tokens";
import type {
  GetDriveFileMetadataInput,
  GoogleDriveFileSummary,
  ReadDriveFileInput,
  ReadDriveFileResult,
  SearchDriveFilesInput,
  SearchDriveFilesResult,
} from "./types";

const GOOGLE_DRIVE_PLUGIN_ID = "google_drive";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const REQUEST_TIMEOUT_MS = 15_000;

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_QUERY_LENGTH = 200;
const MAX_FILE_ID_LENGTH = 255;
const MAX_PAGE_TOKEN_LENGTH = 512;
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024;

const FILE_FIELDS = "id,name,mimeType,size,createdTime,modifiedTime,trashed,webViewLink";
const LIST_FIELDS = `nextPageToken,files(${FILE_FIELDS})`;

const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;
const PAGE_TOKEN_PATTERN = /^[A-Za-z0-9_+=/-]{1,512}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SAFE_ERROR_CODE = /^[a-z0-9_.-]{1,100}$/i;

const GOOGLE_NATIVE_MIME_PREFIX = "application/vnd.google-apps.";
const TEXT_MIME_PATTERN = /^(?:text\/|application\/(?:json|xml|x-www-form-urlencoded)$)/i;
const BINARY_MIME_TYPES = new Set([
  "application/pdf",
  "application/zip",
  "image/png",
  "image/jpeg",
  "image/gif",
]);

interface DriveFileEntity {
  id?: unknown;
  name?: unknown;
  mimeType?: unknown;
  size?: unknown;
  createdTime?: unknown;
  modifiedTime?: unknown;
  trashed?: unknown;
  webViewLink?: unknown;
}

interface DriveErrorBody {
  error?: {
    code?: unknown;
    message?: unknown;
    errors?: Array<{ reason?: unknown; message?: unknown }>;
  };
}

interface DriveBytesResponse {
  bytes: Uint8Array;
  mimeType: string;
}

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({ code: "INVALID_REQUEST", status: 400, message, recovery });
}

function invalidResponse(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Google Drive returned an invalid response.",
    recovery: "Retry the request and reconnect Google Drive if the problem persists.",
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
    message: timedOut
      ? "The Google Drive API request timed out."
      : "Could not reach the Google Drive API.",
    recovery: "Check network connectivity and retry the request.",
  });
}

function normalizeFileId(value: unknown): string {
  if (typeof value !== "string") {
    invalidRequest("fileId must be a string.", "Provide a Google Drive file ID.");
  }
  const fileId = value.trim();
  if (!FILE_ID_PATTERN.test(fileId)) {
    invalidRequest(
      `fileId must contain 1 to ${MAX_FILE_ID_LENGTH} letters, numbers, underscores, or hyphens.`,
      "Copy the file ID from the Google Drive share link."
    );
  }
  return fileId;
}

function normalizeSearchQuery(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string") {
    invalidRequest("query must be a string.", "Provide a file name search term.");
  }
  const query = value.trim();
  if (query.length > MAX_QUERY_LENGTH) {
    invalidRequest(`query must be at most ${MAX_QUERY_LENGTH} characters.`, "Use a shorter search term.");
  }
  if (CONTROL_CHARACTER.test(query)) {
    invalidRequest("query must not contain control characters.", "Remove control characters from the search term.");
  }
  return query;
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function normalizePageSize(value: unknown): number {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    invalidRequest(`pageSize must be an integer between 1 and ${MAX_PAGE_SIZE}.`, `Use a pageSize from 1 to ${MAX_PAGE_SIZE}.`);
  }
  return value;
}

function normalizePageToken(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    value.length > MAX_PAGE_TOKEN_LENGTH ||
    !PAGE_TOKEN_PATTERN.test(value)
  ) {
    invalidRequest(
      `pageToken must be an opaque token up to ${MAX_PAGE_TOKEN_LENGTH} characters.`,
      "Use the nextPageToken returned by a previous search."
    );
  }
  return value;
}

function assertOfficialEndpoint(url: URL): void {
  if (
    url.protocol !== "https:" ||
    url.hostname !== "www.googleapis.com" ||
    !url.pathname.startsWith("/drive/v3/") ||
    url.username ||
    url.password
  ) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Google Drive requests may only target the official Drive v3 endpoint.",
      recovery: "Reconnect Google Drive and retry the request.",
    });
  }
}

function driveUrl(path: string, query: URLSearchParams): URL {
  const url = new URL(`${DRIVE_API_BASE}${path}`);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  assertOfficialEndpoint(url);
  return url;
}

async function accessToken(requiredScope: string): Promise<string> {
  return getValidAccessToken(GOOGLE_DRIVE_PLUGIN_ID, [requiredScope]);
}

function parseErrorBody(text: string): DriveErrorBody | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && isRecord(parsed.error) ? (parsed as DriveErrorBody) : undefined;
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

function mapDriveError(status: number, text: string): never {
  // Google error messages can echo resource details. Only numeric codes and
  // stable reason strings are retained; raw bodies are never logged or returned.
  const body = parseErrorBody(text);
  const code = safeCode(body?.error?.code);
  const reason = safeCode(body?.error?.errors?.[0]?.reason);
  const detail =
    code || reason ? JSON.stringify({ googleCode: code, reason }) : `status=${status}`;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Google rejected the stored Drive authorization.",
      detail,
      recovery: "Disconnect and reconnect Google Drive.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The connected Google account lacks permission for this Drive operation.",
      detail,
      recovery: "Reconnect Google Drive with the required read-only scopes.",
    });
  }
  if (status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "The requested Google Drive file was not found.",
      detail,
      recovery: "Check the file ID and whether the account has access to it.",
    });
  }
  if (status === 400) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "Google Drive rejected the request.",
      detail,
      recovery: "Check the search parameters and retry.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "Google Drive rate limit exceeded.",
      detail,
      recovery: "Wait briefly before retrying.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Google Drive returned HTTP ${status}.`,
    detail,
    recovery: "Check Google Drive availability and retry later.",
  });
}

async function requestDriveJson<T>(
  path: string,
  query: URLSearchParams,
  requiredScope: string
): Promise<T> {
  const token = await accessToken(requiredScope);
  const url = driveUrl(path, query);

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
      message: "Google Drive redirected the API request.",
      recovery: "Retry the request; do not follow unofficial Drive endpoints.",
    });
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throwRequestError(error);
  }
  if (!response.ok) mapDriveError(response.status, text);

  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    invalidResponse();
  }
}

async function requestDriveBytes(
  path: string,
  query: URLSearchParams,
  requiredScope: string
): Promise<DriveBytesResponse> {
  const token = await accessToken(requiredScope);
  const url = driveUrl(path, query);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "*/*" },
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
      message: "Google Drive redirected the file download.",
      recovery: "Retry the request; do not follow unofficial Drive endpoints.",
    });
  }
  if (!response.ok) {
    mapDriveError(response.status, "");
  }

  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isSafeInteger(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
    invalidRequest(
      `The file exceeds the ${MAX_DOWNLOAD_BYTES}-byte download limit.`,
      "Use a smaller file or a future export tool with chunked transfer."
    );
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch (error) {
    throwRequestError(error);
  }
  if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
    invalidRequest(
      `The file exceeds the ${MAX_DOWNLOAD_BYTES}-byte download limit.`,
      "Use a smaller file or a future export tool with chunked transfer."
    );
  }

  return {
    bytes: new Uint8Array(buffer),
    mimeType: (response.headers.get("content-type") || "application/octet-stream").split(";")[0] || "application/octet-stream",
  };
}

function toFileSummary(entity: unknown): GoogleDriveFileSummary {
  if (!isRecord(entity)) invalidResponse();
  const file = entity as DriveFileEntity;
  if (typeof file.id !== "string" || typeof file.name !== "string" || typeof file.mimeType !== "string") {
    invalidResponse();
  }

  const size =
    typeof file.size === "string" && /^\d+$/.test(file.size) ? Number(file.size) : null;
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    size: size !== null && Number.isSafeInteger(size) ? size : null,
    createdTime: typeof file.createdTime === "string" ? file.createdTime : null,
    modifiedTime: typeof file.modifiedTime === "string" ? file.modifiedTime : null,
    trashed: file.trashed === true,
    webViewLink: typeof file.webViewLink === "string" ? file.webViewLink : null,
  };
}

function assertDownloadableMimeType(mimeType: string): void {
  const normalized = mimeType.toLowerCase();
  if (normalized.startsWith(GOOGLE_NATIVE_MIME_PREFIX)) {
    invalidRequest(
      "Native Google Workspace documents require an export tool, which is not available yet.",
      "Use a regular uploaded file, such as text, CSV, JSON, PDF, or image content."
    );
  }
  if (!TEXT_MIME_PATTERN.test(normalized) && !BINARY_MIME_TYPES.has(normalized)) {
    invalidRequest(
      "This file type is not supported for content reads.",
      "Use a text, JSON, XML, PDF, ZIP, or supported image file."
    );
  }
}

export async function searchDriveFiles(input: SearchDriveFilesInput): Promise<SearchDriveFilesResult> {
  const query = normalizeSearchQuery(input.query);
  const pageSize = normalizePageSize(input.pageSize);
  const pageToken = normalizePageToken(input.pageToken);
  const clauses = ["trashed = false"];
  if (query) clauses.push(`name contains '${escapeDriveQueryValue(query)}'`);

  const params = new URLSearchParams({
    q: clauses.join(" and "),
    pageSize: String(pageSize),
    fields: LIST_FIELDS,
  });
  if (pageToken) params.set("pageToken", pageToken);

  const data = await requestDriveJson<{ files?: unknown; nextPageToken?: unknown }>(
    "/files",
    params,
    GOOGLE_DRIVE_SCOPES.metadataReadonly
  );
  return {
    files: Array.isArray(data.files) ? data.files.map(toFileSummary) : [],
    nextPageToken: typeof data.nextPageToken === "string" ? data.nextPageToken : null,
  };
}

export async function getDriveFileMetadata(
  input: GetDriveFileMetadataInput
): Promise<GoogleDriveFileSummary> {
  const fileId = normalizeFileId(input.fileId);
  const params = new URLSearchParams({ fields: FILE_FIELDS });
  const data = await requestDriveJson(
    `/files/${encodeURIComponent(fileId)}`,
    params,
    GOOGLE_DRIVE_SCOPES.metadataReadonly
  );
  return toFileSummary(data);
}

export async function readDriveFile(input: ReadDriveFileInput): Promise<ReadDriveFileResult> {
  const fileId = normalizeFileId(input.fileId);
  const encodedId = encodeURIComponent(fileId);
  const metadataParams = new URLSearchParams({ fields: FILE_FIELDS });
  const file = toFileSummary(
    await requestDriveJson(
      `/files/${encodedId}`,
      metadataParams,
      GOOGLE_DRIVE_SCOPES.metadataReadonly
    )
  );

  if (file.trashed) {
    invalidRequest("The Google Drive file is in the trash.", "Restore the file and retry.");
  }
  assertDownloadableMimeType(file.mimeType);
  if (file.size !== null && file.size > MAX_DOWNLOAD_BYTES) {
    invalidRequest(
      `The file exceeds the ${MAX_DOWNLOAD_BYTES}-byte download limit.`,
      "Use a smaller file or a future export tool with chunked transfer."
    );
  }

  const downloaded = await requestDriveBytes(
    `/files/${encodedId}`,
    new URLSearchParams({ alt: "media" }),
    GOOGLE_DRIVE_SCOPES.readonly
  );
  const mimeType = file.mimeType.toLowerCase();
  if (TEXT_MIME_PATTERN.test(mimeType)) {
    return {
      file,
      mimeType: file.mimeType,
      bytes: downloaded.bytes.byteLength,
      encoding: "utf8",
      content: new TextDecoder("utf-8").decode(downloaded.bytes),
    };
  }

  return {
    file,
    mimeType: file.mimeType,
    bytes: downloaded.bytes.byteLength,
    encoding: "base64",
    base64: Buffer.from(downloaded.bytes).toString("base64"),
  };
}
