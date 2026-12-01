/**
 * Google Sheets API v4 client for read-only plugin tools.
 *
 * Uses the encrypted OAuth token issued by the shared OAuth infrastructure.
 * Requests are built only against the official Sheets v4 origin. Cell values
 * are never logged and API error bodies are reduced to safe status codes.
 */

import { LabError } from "@/server/errors";
import { GOOGLE_SHEETS_SCOPES } from "@/server/plugins/oauth/config";
import { getValidAccessToken } from "@/server/plugins/oauth/tokens";
import type {
  GoogleSheetGridSummary,
  GoogleSpreadsheetMetadata,
  GetSpreadsheetMetadataInput,
  ReadSpreadsheetRangeInput,
  ReadSpreadsheetRangeResult,
  SheetCellValue,
  SheetsMajorDimension,
  SheetsValueRenderOption,
} from "./types";

const GOOGLE_SHEETS_PLUGIN_ID = "google_sheets";
const SHEETS_API_BASE = "https://sheets.googleapis.com/v4";
const REQUEST_TIMEOUT_MS = 15_000;

const METADATA_FIELDS =
  "spreadsheetId,properties(title,locale,timeZone),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))";
const VALUES_FIELDS = "range,majorDimension,values";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ROWS = 5_000;
const MAX_CELLS = 10_000;
const MAX_CELL_CHARACTERS = 4_000;
const MAX_SHEETS = 100;
const MAX_SPREADSHEET_ID_LENGTH = 255;
const MAX_RANGE_LENGTH = 255;

const SPREADSHEET_ID_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;
const RANGE_PATTERN = /^[A-Za-z0-9_'!$:.()\- ]{1,255}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SAFE_ERROR_CODE = /^[a-z0-9_.-]{1,100}$/i;

const MAJOR_DIMENSIONS: SheetsMajorDimension[] = ["ROWS", "COLUMNS"];
const VALUE_RENDER_OPTIONS: SheetsValueRenderOption[] = [
  "FORMATTED_VALUE",
  "UNFORMATTED_VALUE",
  "FORMULA",
];

interface SheetsErrorBody {
  error?: {
    code?: unknown;
    errors?: Array<{ reason?: unknown }>;
  };
}

interface SheetsProperties {
  title?: unknown;
  locale?: unknown;
  timeZone?: unknown;
}

interface SheetsGridProperties {
  rowCount?: unknown;
  columnCount?: unknown;
}

interface SheetsSheetProperties {
  sheetId?: unknown;
  title?: unknown;
  gridProperties?: unknown;
}

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({ code: "INVALID_REQUEST", status: 400, message, recovery });
}

function invalidResponse(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Google Sheets returned an invalid response.",
    recovery: "Retry the request and reconnect Google Sheets if the problem persists.",
  });
}

function responseTooLarge(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Google Sheets response exceeded the configured size limit.",
    recovery: "Use a smaller range or request spreadsheet metadata first.",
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
      ? "The Google Sheets API request timed out."
      : "Could not reach the Google Sheets API.",
    recovery: "Check network connectivity and retry the request.",
  });
}

function normalizeSpreadsheetId(value: unknown): string {
  if (typeof value !== "string") {
    invalidRequest("spreadsheetId must be a string.", "Provide a Google Sheets spreadsheet ID.");
  }
  const spreadsheetId = value.trim();
  if (!SPREADSHEET_ID_PATTERN.test(spreadsheetId)) {
    invalidRequest(
      `spreadsheetId must contain 1 to ${MAX_SPREADSHEET_ID_LENGTH} letters, numbers, underscores, or hyphens.`,
      "Copy the spreadsheet ID from its Google Sheets URL."
    );
  }
  return spreadsheetId;
}

function normalizeRange(value: unknown): string {
  if (typeof value !== "string") {
    invalidRequest("range must be a string.", "Provide an A1 notation range, for example Sheet1!A1:D20.");
  }
  const range = value.trim();
  if (range.length > MAX_RANGE_LENGTH || !RANGE_PATTERN.test(range)) {
    invalidRequest(
      `range must be A1 notation up to ${MAX_RANGE_LENGTH} supported characters.`,
      "Use a range such as Sheet1!A1:D20 or a named range."
    );
  }
  if (CONTROL_CHARACTER.test(range)) {
    invalidRequest("range must not contain control characters.", "Remove control characters from the range.");
  }
  return range;
}

function normalizeMajorDimension(value: unknown): SheetsMajorDimension {
  if (value === undefined) return "ROWS";
  if (typeof value !== "string" || !MAJOR_DIMENSIONS.includes(value as SheetsMajorDimension)) {
    invalidRequest("majorDimension must be ROWS or COLUMNS.", "Use one of the supported major dimensions.");
  }
  return value as SheetsMajorDimension;
}

function normalizeValueRenderOption(value: unknown): SheetsValueRenderOption | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !VALUE_RENDER_OPTIONS.includes(value as SheetsValueRenderOption)) {
    invalidRequest(
      "valueRenderOption must be FORMATTED_VALUE, UNFORMATTED_VALUE, or FORMULA.",
      "Use one of the supported value render options."
    );
  }
  return value as SheetsValueRenderOption;
}

function assertOfficialEndpoint(url: URL): void {
  if (
    url.protocol !== "https:" ||
    url.hostname !== "sheets.googleapis.com" ||
    !url.pathname.startsWith("/v4/spreadsheets/") ||
    url.username ||
    url.password
  ) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Google Sheets requests may only target the official Sheets v4 endpoint.",
      recovery: "Reconnect Google Sheets and retry the request.",
    });
  }
}

function sheetsUrl(path: string, query: URLSearchParams): URL {
  const url = new URL(`${SHEETS_API_BASE}${path}`);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  assertOfficialEndpoint(url);
  return url;
}

async function accessToken(): Promise<string> {
  return getValidAccessToken(GOOGLE_SHEETS_PLUGIN_ID, [GOOGLE_SHEETS_SCOPES.readonly]);
}

function parseErrorBody(text: string): SheetsErrorBody | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && isRecord(parsed.error) ? (parsed as SheetsErrorBody) : undefined;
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

function mapSheetsError(status: number, text: string): never {
  // Google error messages can echo spreadsheet titles or cell data. Only
  // numeric codes and stable reason strings are retained.
  const body = parseErrorBody(text);
  const code = safeCode(body?.error?.code);
  const reason = safeCode(body?.error?.errors?.[0]?.reason);
  const detail = code || reason ? JSON.stringify({ googleCode: code, reason }) : `status=${status}`;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Google rejected the stored Sheets authorization.",
      detail,
      recovery: "Disconnect and reconnect Google Sheets.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The connected Google account lacks permission for this Sheets operation.",
      detail,
      recovery: "Reconnect Google Sheets with the read-only spreadsheets scope.",
    });
  }
  if (status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "The requested spreadsheet or range was not found.",
      detail,
      recovery: "Check the spreadsheet ID and range.",
    });
  }
  if (status === 400) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "Google Sheets rejected the request.",
      detail,
      recovery: "Check the range and optional read parameters.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "Google Sheets rate limit exceeded.",
      detail,
      recovery: "Wait briefly before retrying.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Google Sheets returned HTTP ${status}.`,
    detail,
    recovery: "Check Google Sheets availability and retry later.",
  });
}

async function requestSheetsJson<T>(
  path: string,
  query: URLSearchParams
): Promise<T> {
  const token = await accessToken();
  const url = sheetsUrl(path, query);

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
      message: "Google Sheets redirected the API request.",
      recovery: "Retry the request; do not follow unofficial Sheets endpoints.",
    });
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throwRequestError(error);
  }
  if (!response.ok) mapSheetsError(response.status, text);
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) responseTooLarge();

  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    invalidResponse();
  }
}

function parseMetadata(entity: unknown): GoogleSpreadsheetMetadata {
  if (!isRecord(entity)) invalidResponse();
  if (typeof entity.spreadsheetId !== "string" || !entity.spreadsheetId) invalidResponse();

  const properties: SheetsProperties = isRecord(entity.properties) ? entity.properties : {};
  const rawSheets = entity.sheets ?? [];
  if (!Array.isArray(rawSheets) || rawSheets.length > MAX_SHEETS) responseTooLarge();

  const sheets: GoogleSheetGridSummary[] = rawSheets.map((rawSheet) => {
    if (!isRecord(rawSheet) || !isRecord(rawSheet.properties)) invalidResponse();
    const sheet = rawSheet.properties as SheetsSheetProperties;
    if (typeof sheet.title !== "string") invalidResponse();
    const grid: SheetsGridProperties = isRecord(sheet.gridProperties) ? sheet.gridProperties : {};
    return {
      sheetId: typeof sheet.sheetId === "number" && Number.isInteger(sheet.sheetId) ? sheet.sheetId : null,
      title: sheet.title,
      rowCount:
        typeof grid.rowCount === "number" && Number.isSafeInteger(grid.rowCount) ? grid.rowCount : null,
      columnCount:
        typeof grid.columnCount === "number" && Number.isSafeInteger(grid.columnCount) ? grid.columnCount : null,
    };
  });

  return {
    spreadsheetId: entity.spreadsheetId,
    title: typeof properties.title === "string" ? properties.title : "",
    locale: typeof properties.locale === "string" ? properties.locale : null,
    timeZone: typeof properties.timeZone === "string" ? properties.timeZone : null,
    sheets,
  };
}

function normalizeCell(value: unknown): SheetCellValue {
  if (value === null) return null;
  if (typeof value === "string") {
    if (value.length > MAX_CELL_CHARACTERS) responseTooLarge();
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  return invalidResponse();
}

function parseValues(
  entity: unknown,
  spreadsheetId: string,
  requestedRange: string,
  majorDimension: SheetsMajorDimension
): ReadSpreadsheetRangeResult {
  if (!isRecord(entity)) invalidResponse();
  const rawValues = entity.values ?? [];
  if (!Array.isArray(rawValues) || rawValues.length > MAX_ROWS) responseTooLarge();

  const values: SheetCellValue[][] = [];
  let cellCount = 0;
  for (const rawRow of rawValues) {
    if (!Array.isArray(rawRow)) invalidResponse();
    cellCount += rawRow.length;
    if (cellCount > MAX_CELLS) responseTooLarge();
    values.push(rawRow.map(normalizeCell));
  }

  return {
    spreadsheetId,
    range: typeof entity.range === "string" && entity.range ? entity.range : requestedRange,
    majorDimension,
    values,
    rowCount: values.length,
    cellCount,
  };
}

export async function getSpreadsheetMetadata(
  input: GetSpreadsheetMetadataInput
): Promise<GoogleSpreadsheetMetadata> {
  const spreadsheetId = normalizeSpreadsheetId(input.spreadsheetId);
  const params = new URLSearchParams({ fields: METADATA_FIELDS });
  const data = await requestSheetsJson(`/spreadsheets/${encodeURIComponent(spreadsheetId)}`, params);
  return parseMetadata(data);
}

export async function readSpreadsheetRange(
  input: ReadSpreadsheetRangeInput
): Promise<ReadSpreadsheetRangeResult> {
  const spreadsheetId = normalizeSpreadsheetId(input.spreadsheetId);
  const range = normalizeRange(input.range);
  const majorDimension = normalizeMajorDimension(input.majorDimension);
  const valueRenderOption = normalizeValueRenderOption(input.valueRenderOption);

  const params = new URLSearchParams({ majorDimension, fields: VALUES_FIELDS });
  if (valueRenderOption) params.set("valueRenderOption", valueRenderOption);
  const data = await requestSheetsJson(
    `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
    params
  );
  return parseValues(data, spreadsheetId, range, majorDimension);
}
