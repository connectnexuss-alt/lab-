/**
 * Calendly API v2 client using a Personal Access Token.
 *
 * The token comes from the encrypted token store. Requests only target
 * api.calendly.com, redirects are blocked, and tokens, invitee details and
 * raw API error bodies are never logged or put into errors.
 */

import { LabError } from "@/server/errors";
import { loadToken } from "@/server/plugins/token-store";
import type {
  CalendlyEventType,
  CalendlyInvitee,
  CalendlyScheduledEvent,
  CalendlyUser,
  CancelEventInput,
  EventIdInput,
  ListEventTypesInput,
  ListInviteesInput,
  ListScheduledEventsInput,
  Page,
} from "./types";

const CALENDLY_PLUGIN_ID = "calendly";
const API_HOST = "api.calendly.com";
const API_BASE = `https://${API_HOST}`;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_COUNT = 20;
const MAX_COUNT = 100;
const MAX_TEXT_CHARS = 500;
const MAX_REASON_CHARS = 1000;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const PAGE_TOKEN_PATTERN = /^[A-Za-z0-9_+=/.-]{1,512}$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SAFE_ERROR_CODE = /^[a-z0-9_.-]{1,64}$/i;
const EVENT_STATUSES = ["active", "canceled"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({ code: "INVALID_REQUEST", status: 400, message, recovery });
}

function invalidResponse(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Calendly returned an invalid response.",
    recovery: "Retry the request and reconnect Calendly if the problem persists.",
  });
}

function responseTooLarge(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Calendly response exceeded the configured size limit.",
    recovery: "Use a smaller page size or a narrower filter.",
  });
}

function accessToken(): string {
  const token = loadToken(CALENDLY_PLUGIN_ID);
  if (!token) {
    throw new LabError({
      code: "NOT_CONNECTED",
      status: 400,
      message: "Calendly is not connected.",
      recovery: "Connect Calendly from the Plugins screen with a Personal Access Token.",
    });
  }
  return token;
}

/* ---------- input validation ---------- */

function normalizeId(value: unknown, field: string): string {
  if (typeof value !== "string") invalidRequest(`${field} must be a string.`, "Provide the UUID from a list tool.");
  const id = value.trim();
  if (!ID_PATTERN.test(id)) {
    invalidRequest(`${field} must be 1 to 100 letters, numbers, underscores, or hyphens.`, "Copy the UUID from a list tool.");
  }
  return id;
}

function normalizeCount(value: unknown): number {
  if (value === undefined) return DEFAULT_COUNT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_COUNT) {
    invalidRequest(`count must be a whole number from 1 to ${MAX_COUNT}.`, "Use a smaller page size.");
  }
  return value;
}

function normalizePageToken(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !PAGE_TOKEN_PATTERN.test(value.trim())) {
    invalidRequest("pageToken is not valid.", "Use the nextPageToken returned by the previous call.");
  }
  return value.trim();
}

function normalizeStatus(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !EVENT_STATUSES.includes(value)) {
    invalidRequest("status must be active or canceled.", "Use active or canceled.");
  }
  return value;
}

function normalizeTime(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 40 || Number.isNaN(Date.parse(value))) {
    invalidRequest(`${field} must be an ISO 8601 time.`, "Example: 2026-12-05T09:00:00Z");
  }
  return value;
}

function normalizeReason(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_REASON_CHARS || CONTROL_CHARACTER.test(value)) {
    invalidRequest(`reason must be text up to ${MAX_REASON_CHARS} characters.`, "Shorten the reason.");
  }
  return value.trim() || undefined;
}

/* ---------- HTTP ---------- */

function safeCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_ERROR_CODE.test(value) ? value : undefined;
}

function mapError(status: number, text: string): never {
  let title: string | undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) title = safeCode(parsed.title?.toString().replace(/\s+/g, "_"));
  } catch {
    title = undefined;
  }
  const detail = title ? JSON.stringify({ title }) : `status=${status}`;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Calendly rejected the Personal Access Token.",
      detail,
      recovery: "Create a new token in Calendly integrations settings and connect again.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The Calendly account lacks permission for this operation.",
      detail,
      recovery: "Check the account plan and the token owner's role.",
    });
  }
  if (status === 404 || status === 400 || status === 422) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "Calendly rejected the request or the item was not found.",
      detail,
      recovery: "Check the UUID and the filters, then try again.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "Calendly rate limit exceeded.",
      detail,
      recovery: "Wait briefly before retrying.",
    });
  }
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Calendly returned HTTP ${status}.`,
    detail,
    recovery: "Check Calendly availability and retry later.",
  });
}

async function request(
  method: "GET" | "POST",
  path: string,
  query: URLSearchParams = new URLSearchParams(),
  body?: Record<string, unknown>
): Promise<unknown> {
  const token = accessToken();
  const url = new URL(`${API_BASE}${path}`);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  if (url.protocol !== "https:" || url.hostname !== API_HOST || url.username || url.password) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Calendly requests may only target the official Calendly API.",
      recovery: "Reconnect Calendly and retry.",
    });
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: timedOut ? 504 : 502,
      message: timedOut ? "The Calendly API request timed out." : "Could not reach the Calendly API.",
      recovery: "Check network connectivity and retry.",
    });
  }

  if (response.status >= 300 && response.status < 400) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Calendly redirected the API request.",
      recovery: "Retry the request.",
    });
  }

  const text = await response.text().catch(() => invalidResponse());
  if (!response.ok) mapError(response.status, text);
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) responseTooLarge();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    invalidResponse();
  }
}

/* ---------- parsing helpers ---------- */

function text(value: unknown, max = MAX_TEXT_CHARS): string | null {
  if (typeof value !== "string") return null;
  return value.replace(CONTROL_CHARACTER, " ").trim().slice(0, max);
}

function uuidFromUri(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith(`${API_BASE}/`)) return null;
  const last = value.split("/").filter(Boolean).pop() ?? "";
  return ID_PATTERN.test(last) ? last : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resourceOf(data: unknown): Record<string, unknown> {
  if (!isRecord(data) || !isRecord(data.resource)) invalidResponse();
  return data.resource;
}

function parsePage<T>(data: unknown, mapItem: (item: Record<string, unknown>) => T): Page<T> {
  if (!isRecord(data) || !Array.isArray(data.collection)) invalidResponse();
  if (data.collection.length > MAX_COUNT) responseTooLarge();
  const items = data.collection.map((item) => {
    if (!isRecord(item)) invalidResponse();
    return mapItem(item);
  });
  const pagination = isRecord(data.pagination) ? data.pagination : {};
  const next =
    typeof pagination.next_page_token === "string" && PAGE_TOKEN_PATTERN.test(pagination.next_page_token)
      ? pagination.next_page_token
      : null;
  return { items, nextPageToken: next, count: items.length };
}

function mapUser(r: Record<string, unknown>): CalendlyUser {
  return {
    uuid: uuidFromUri(r.uri),
    name: text(r.name),
    email: text(r.email),
    timezone: text(r.timezone, 100),
    schedulingUrl: text(r.scheduling_url, 300),
    organizationUuid: uuidFromUri(r.current_organization),
  };
}

function mapEventType(r: Record<string, unknown>): CalendlyEventType {
  return {
    uuid: uuidFromUri(r.uri),
    name: text(r.name),
    slug: text(r.slug, 100),
    active: r.active === true,
    kind: text(r.kind, 50),
    durationMinutes: num(r.duration),
    schedulingUrl: text(r.scheduling_url, 300),
  };
}

function mapEvent(r: Record<string, unknown>): CalendlyScheduledEvent {
  const location = isRecord(r.location) ? r.location : {};
  const counter = isRecord(r.invitees_counter) ? r.invitees_counter : {};
  return {
    uuid: uuidFromUri(r.uri),
    name: text(r.name),
    status: text(r.status, 50),
    startTime: text(r.start_time, 40),
    endTime: text(r.end_time, 40),
    eventTypeUuid: uuidFromUri(r.event_type),
    locationType: text(location.type, 100),
    activeInvitees: num(counter.active),
    inviteesLimit: num(counter.limit),
    createdAt: text(r.created_at, 40),
  };
}

function mapInvitee(r: Record<string, unknown>): CalendlyInvitee {
  const cancellation = isRecord(r.cancellation) ? r.cancellation : {};
  return {
    uuid: uuidFromUri(r.uri),
    name: text(r.name),
    email: text(r.email),
    status: text(r.status, 50),
    timezone: text(r.timezone, 100),
    createdAt: text(r.created_at, 40),
    cancelReason: text(cancellation.reason, MAX_REASON_CHARS),
  };
}

async function currentUserUri(): Promise<string> {
  const resource = resourceOf(await request("GET", "/users/me"));
  if (typeof resource.uri !== "string" || !resource.uri.startsWith(`${API_BASE}/`)) invalidResponse();
  return resource.uri;
}

/* ---------- public functions ---------- */

export async function getCurrentUser(): Promise<CalendlyUser> {
  return mapUser(resourceOf(await request("GET", "/users/me")));
}

export async function listEventTypes(input: ListEventTypesInput): Promise<Page<CalendlyEventType>> {
  const count = normalizeCount(input.count);
  const pageToken = normalizePageToken(input.pageToken);
  if (input.active !== undefined && typeof input.active !== "boolean") {
    invalidRequest("active must be true or false.", "Use true or false.");
  }
  const params = new URLSearchParams({ user: await currentUserUri(), count: String(count) });
  if (pageToken) params.set("page_token", pageToken);
  if (input.active !== undefined) params.set("active", String(input.active));
  return parsePage(await request("GET", "/event_types", params), mapEventType);
}

export async function listScheduledEvents(input: ListScheduledEventsInput): Promise<Page<CalendlyScheduledEvent>> {
  const count = normalizeCount(input.count);
  const pageToken = normalizePageToken(input.pageToken);
  const status = normalizeStatus(input.status);
  const minStart = normalizeTime(input.minStartTime, "minStartTime");
  const maxStart = normalizeTime(input.maxStartTime, "maxStartTime");
  const params = new URLSearchParams({ user: await currentUserUri(), count: String(count) });
  if (pageToken) params.set("page_token", pageToken);
  if (status) params.set("status", status);
  if (minStart) params.set("min_start_time", minStart);
  if (maxStart) params.set("max_start_time", maxStart);
  return parsePage(await request("GET", "/scheduled_events", params), mapEvent);
}

export async function getScheduledEvent(input: EventIdInput): Promise<CalendlyScheduledEvent> {
  const eventId = normalizeId(input.eventId, "eventId");
  return mapEvent(resourceOf(await request("GET", `/scheduled_events/${encodeURIComponent(eventId)}`)));
}

export async function listInvitees(input: ListInviteesInput): Promise<Page<CalendlyInvitee>> {
  const eventId = normalizeId(input.eventId, "eventId");
  const count = normalizeCount(input.count);
  const pageToken = normalizePageToken(input.pageToken);
  const status = normalizeStatus(input.status);
  const params = new URLSearchParams({ count: String(count) });
  if (pageToken) params.set("page_token", pageToken);
  if (status) params.set("status", status);
  return parsePage(
    await request("GET", `/scheduled_events/${encodeURIComponent(eventId)}/invitees`, params),
    mapInvitee
  );
}

export async function cancelEvent(input: CancelEventInput): Promise<{ canceled: true; eventId: string }> {
  const eventId = normalizeId(input.eventId, "eventId");
  const reason = normalizeReason(input.reason);
  await request(
    "POST",
    `/scheduled_events/${encodeURIComponent(eventId)}/cancellation`,
    new URLSearchParams(),
    reason ? { reason } : {}
  );
  return { canceled: true, eventId };
}