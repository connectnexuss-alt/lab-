/**
 * Google Calendar API v3 client for plugin tools.
 *
 * Uses the encrypted OAuth token issued by the shared OAuth infrastructure.
 * All requests are built against the official Calendar v3 origin and never
 * use URLs, tokens, or query strings supplied by the caller. Tokens, event
 * details and raw API error bodies are never logged or put into errors.
 */

import { LabError } from "@/server/errors";
import { GOOGLE_CALENDAR_SCOPES } from "@/server/plugins/oauth/config";
import { getValidAccessToken } from "@/server/plugins/oauth/tokens";
import type {
  CalendarAttendee,
  CalendarEventSummary,
  CalendarEventTime,
  CalendarFreeBusy,
  CheckFreeBusyInput,
  CheckFreeBusyResult,
  CreateEventInput,
  DeleteEventInput,
  GetEventInput,
  ListEventsInput,
  Page,
  UpdateEventInput,
} from "./types";

const GOOGLE_CALENDAR_PLUGIN_ID = "google_calendar";
const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_MAX_RESULTS = 25;
const MAX_RESULTS_LIMIT = 100;
const MAX_TEXT_CHARS = 500;
const MAX_DESCRIPTION_CHARS = 5000;
const MAX_ATTENDEES = 20;
const MAX_CALENDARS = 10;

const CALENDAR_ID_PATTERN = /^[A-Za-z0-9@._-]{1,255}$/;
const EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;
const PAGE_TOKEN_PATTERN = /^[A-Za-z0-9_+=/-]{1,512}$/;
const TIME_ZONE_PATTERN = /^[A-Za-z0-9/_+-]{1,100}$/;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/g;
const CONTROL_CHARACTER_TEST = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SAFE_ERROR_CODE = /^[a-z0-9_.-]{1,100}$/i;
const SEND_UPDATES_VALUES = ["all", "externalOnly", "none"];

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
    message: "Google Calendar returned an invalid response.",
    recovery: "Retry the request and reconnect Google Calendar if the problem persists.",
  });
}

function responseTooLarge(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Google Calendar response exceeded the configured size limit.",
    recovery: "Use a smaller page size or a narrower time range.",
  });
}

function throwRequestError(error: unknown): never {
  const timedOut =
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: timedOut ? 504 : 502,
    message: timedOut
      ? "The Google Calendar API request timed out."
      : "Could not reach the Google Calendar API.",
    recovery: "Check network connectivity and retry the request.",
  });
}

/* ---------- input validation ---------- */

function normalizeCalendarId(value: unknown): string {
  if (value === undefined) return "primary";
  if (typeof value !== "string") {
    invalidRequest("calendarId must be a string.", "Use primary or a calendar ID.");
  }
  const calendarId = value.trim();
  if (!CALENDAR_ID_PATTERN.test(calendarId)) {
    invalidRequest(
      "calendarId must be primary or 1 to 255 letters, numbers, at sign, dot, underscore, or hyphen.",
      "Use primary for the main calendar."
    );
  }
  return calendarId;
}

function normalizeEventId(value: unknown): string {
  if (typeof value !== "string") {
    invalidRequest("eventId must be a string.", "Provide the event ID from a list tool.");
  }
  const eventId = value.trim();
  if (!EVENT_ID_PATTERN.test(eventId)) {
    invalidRequest(
      "eventId must be 1 to 255 letters, numbers, underscores, or hyphens.",
      "Copy the event ID from a list tool."
    );
  }
  return eventId;
}

function normalizeMaxResults(value: unknown): number {
  if (value === undefined) return DEFAULT_MAX_RESULTS;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_RESULTS_LIMIT) {
    invalidRequest(
      `maxResults must be a whole number from 1 to ${MAX_RESULTS_LIMIT}.`,
      "Use a smaller page size."
    );
  }
  return value;
}

function normalizePageToken(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 512 || !PAGE_TOKEN_PATTERN.test(value)) {
    invalidRequest("pageToken is not valid.", "Use the nextPageToken returned by the previous call.");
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

function requireTime(value: unknown, field: string): string {
  const time = normalizeTime(value, field);
  if (!time) invalidRequest(`${field} is required.`, "Example: 2026-12-05T09:00:00Z");
  return time;
}

function normalizeText(value: unknown, field: string, max: number, required: boolean): string | undefined {
  if (value === undefined) {
    if (required) invalidRequest(`${field} is required.`, `Provide ${field}.`);
    return undefined;
  }
  if (typeof value !== "string" || value.length > max || CONTROL_CHARACTER_TEST.test(value)) {
    invalidRequest(`${field} must be text up to ${max} characters.`, `Shorten ${field}.`);
  }
  const text = value.trim();
  if (required && !text) invalidRequest(`${field} is required.`, `Provide ${field}.`);
  return text || undefined;
}

function normalizeTimeZone(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !TIME_ZONE_PATTERN.test(value.trim())) {
    invalidRequest("timeZone is not valid.", "Example: Asia/Karachi");
  }
  return value.trim();
}

function normalizeAttendeeEmails(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_ATTENDEES) {
    invalidRequest(
      `attendeeEmails must be a list of at most ${MAX_ATTENDEES} emails.`,
      "Remove extra attendees."
    );
  }
  const emails: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length > 254 || !EMAIL_PATTERN.test(item.trim())) {
      invalidRequest("Each attendee email must be a valid email address.", "Check the attendee emails.");
    }
    emails.push(item.trim());
  }
  return emails.length > 0 ? emails : undefined;
}

function normalizeCalendarIds(value: unknown): string[] {
  if (value === undefined) return ["primary"];
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CALENDARS) {
    invalidRequest(
      `calendarIds must be a list of 1 to ${MAX_CALENDARS} calendar IDs.`,
      "Use primary or a short list of calendar IDs."
    );
  }
  return value.map((item) => normalizeCalendarId(item));
}

function normalizeSendUpdates(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !SEND_UPDATES_VALUES.includes(value)) {
    invalidRequest("sendUpdates must be all, externalOnly, or none.", "Use all, externalOnly, or none.");
  }
  return value;
}

/* ---------- HTTP ---------- */

function assertOfficialEndpoint(url: URL): void {
  if (
    url.protocol !== "https:" ||
    url.hostname !== "www.googleapis.com" ||
    !url.pathname.startsWith("/calendar/v3/") ||
    url.username ||
    url.password
  ) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Google Calendar requests may only target the official Calendar v3 endpoint.",
      recovery: "Reconnect Google Calendar and retry the request.",
    });
  }
}

function calendarUrl(path: string, query: URLSearchParams): URL {
  const url = new URL(`${CALENDAR_API_BASE}${path}`);
  for (const [key, value] of query.entries()) url.searchParams.set(key, value);
  assertOfficialEndpoint(url);
  return url;
}

async function accessToken(requiredScope: string): Promise<string> {
  return getValidAccessToken(GOOGLE_CALENDAR_PLUGIN_ID, [requiredScope]);
}

function safeCode(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599) {
    return String(value);
  }
  return typeof value === "string" && SAFE_ERROR_CODE.test(value) ? value : undefined;
}

function mapCalendarError(status: number, text: string): never {
  let code: string | undefined;
  let reason: string | undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && isRecord(parsed.error)) {
      code = safeCode(parsed.error.code);
      if (Array.isArray(parsed.error.errors) && isRecord(parsed.error.errors[0])) {
        reason = safeCode(parsed.error.errors[0].reason);
      }
    }
  } catch {
    code = undefined;
    reason = undefined;
  }
  const detail =
    code || reason ? JSON.stringify({ googleCode: code, reason }) : `status=${status}`;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Google rejected the stored Calendar authorization.",
      detail,
      recovery: "Disconnect and reconnect Google Calendar.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The connected Google account lacks permission for this Calendar operation.",
      detail,
      recovery: "Reconnect Google Calendar with the calendar.events and calendar.freebusy scopes.",
    });
  }
  if (status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "The requested calendar or event was not found.",
      detail,
      recovery: "Check the calendar ID and event ID, and whether the account has access.",
    });
  }
  if (status === 400 || status === 422) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: "Google Calendar rejected the request.",
      detail,
      recovery: "Check the event fields and time range, then try again.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "Google Calendar rate limit exceeded.",
      detail,
      recovery: "Wait briefly before retrying.",
    });
  }
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Google Calendar returned HTTP ${status}.`,
    detail,
    recovery: "Check Google Calendar availability and retry later.",
  });
}

async function requestCalendar<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  query: URLSearchParams,
  requiredScope: string,
  body?: Record<string, unknown>
): Promise<T> {
  const token = await accessToken(requiredScope);
  const url = calendarUrl(path, query);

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
    throwRequestError(error);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Google Calendar redirected the API request.",
      recovery: "Retry the request; do not follow unofficial Calendar endpoints.",
    });
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throwRequestError(error);
  }
  if (!response.ok) mapCalendarError(response.status, text);
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) responseTooLarge();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    invalidResponse();
  }
}

/* ---------- parsing helpers ---------- */

function text(value: unknown, max = MAX_TEXT_CHARS): string | null {
  if (typeof value !== "string") return null;
  return value.replace(CONTROL_CHARACTER, " ").trim().slice(0, max);
}

function mapEventTime(value: unknown): CalendarEventTime {
  const record = isRecord(value) ? value : {};
  return {
    dateTime: text(record.dateTime, 40),
    date: text(record.date, 20),
    timeZone: text(record.timeZone, 100),
  };
}

function mapAttendee(value: unknown): CalendarAttendee {
  const record = isRecord(value) ? value : {};
  return {
    email: text(record.email, 254),
    displayName: text(record.displayName, 200),
    responseStatus: text(record.responseStatus, 50),
  };
}

function mapEvent(value: unknown): CalendarEventSummary {
  if (!isRecord(value)) invalidResponse();
  return {
    id: text(value.id, 255),
    summary: text(value.summary, MAX_TEXT_CHARS),
    description: text(value.description, MAX_DESCRIPTION_CHARS),
    location: text(value.location, MAX_TEXT_CHARS),
    status: text(value.status, 50),
    start: mapEventTime(value.start),
    end: mapEventTime(value.end),
    attendees: Array.isArray(value.attendees) ? value.attendees.slice(0, MAX_ATTENDEES).map(mapAttendee) : [],
    htmlLink: text(value.htmlLink, 500),
    created: text(value.created, 40),
    updated: text(value.updated, 40),
  };
}

function parseEventPage(data: unknown): Page<CalendarEventSummary> {
  if (!isRecord(data) || !Array.isArray(data.items)) invalidResponse();
  if (data.items.length > MAX_RESULTS_LIMIT) responseTooLarge();
  const items = data.items.map(mapEvent);
  return {
    items,
    nextPageToken: typeof data.nextPageToken === "string" ? data.nextPageToken : null,
    count: items.length,
  };
}

function eventTimeBody(dateTime: string, timeZone: string | undefined): Record<string, unknown> {
  return timeZone ? { dateTime, timeZone } : { dateTime };
}

/* ---------- public functions ---------- */

export async function listEvents(input: ListEventsInput): Promise<Page<CalendarEventSummary>> {
  const calendarId = normalizeCalendarId(input.calendarId);
  const maxResults = normalizeMaxResults(input.maxResults);
  const pageToken = normalizePageToken(input.pageToken);
  const timeMin = normalizeTime(input.timeMin, "timeMin");
  const timeMax = normalizeTime(input.timeMax, "timeMax");
  const queryText = normalizeText(input.query, "query", 200, false);
  if (input.singleEvents !== undefined && typeof input.singleEvents !== "boolean") {
    invalidRequest("singleEvents must be true or false.", "Use true or false.");
  }

  const params = new URLSearchParams({ maxResults: String(maxResults) });
  if (pageToken) params.set("pageToken", pageToken);
  if (timeMin) params.set("timeMin", timeMin);
  if (timeMax) params.set("timeMax", timeMax);
  if (queryText) params.set("q", queryText);
  if (input.singleEvents !== undefined) {
    params.set("singleEvents", String(input.singleEvents));
    if (input.singleEvents) params.set("orderBy", "startTime");
  }

  const data = await requestCalendar(
    "GET",
    `/calendars/${encodeURIComponent(calendarId)}/events`,
    params,
    GOOGLE_CALENDAR_SCOPES.events
  );
  return parseEventPage(data);
}

export async function getEvent(input: GetEventInput): Promise<CalendarEventSummary> {
  const calendarId = normalizeCalendarId(input.calendarId);
  const eventId = normalizeEventId(input.eventId);
  const data = await requestCalendar(
    "GET",
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    new URLSearchParams(),
    GOOGLE_CALENDAR_SCOPES.events
  );
  return mapEvent(data);
}

export async function checkFreeBusy(input: CheckFreeBusyInput): Promise<CheckFreeBusyResult> {
  const timeMin = requireTime(input.timeMin, "timeMin");
  const timeMax = requireTime(input.timeMax, "timeMax");
  const calendarIds = normalizeCalendarIds(input.calendarIds);
  const timeZone = normalizeTimeZone(input.timeZone);

  const body: Record<string, unknown> = {
    timeMin,
    timeMax,
    items: calendarIds.map((id) => ({ id })),
  };
  if (timeZone) body.timeZone = timeZone;

  const data = await requestCalendar<Record<string, unknown>>(
    "POST",
    "/freeBusy",
    new URLSearchParams(),
    GOOGLE_CALENDAR_SCOPES.freebusy,
    body
  );
  if (!isRecord(data)) invalidResponse();

  const calendarsRecord = isRecord(data.calendars) ? data.calendars : {};
  const calendars: CalendarFreeBusy[] = calendarIds.map((calendarId) => {
    const entry = isRecord(calendarsRecord[calendarId]) ? calendarsRecord[calendarId] : {};
    const busy = Array.isArray(entry.busy)
      ? entry.busy.slice(0, 100).map((item) => {
          const record = isRecord(item) ? item : {};
          return { start: text(record.start, 40), end: text(record.end, 40) };
        })
      : [];
    const errorReasons = Array.isArray(entry.errors)
      ? entry.errors
          .slice(0, 10)
          .map((item) => (isRecord(item) ? text(item.reason, 100) : null))
          .filter((value): value is string => Boolean(value))
      : [];
    return { calendarId, busy, errorReasons };
  });

  return {
    timeMin: text(data.timeMin, 40),
    timeMax: text(data.timeMax, 40),
    calendars,
  };
}

export async function createEvent(input: CreateEventInput): Promise<CalendarEventSummary> {
  const calendarId = normalizeCalendarId(input.calendarId);
  const summary = normalizeText(input.summary, "summary", MAX_TEXT_CHARS, true);
  const description = normalizeText(input.description, "description", MAX_DESCRIPTION_CHARS, false);
  const location = normalizeText(input.location, "location", MAX_TEXT_CHARS, false);
  const startDateTime = requireTime(input.startDateTime, "startDateTime");
  const endDateTime = requireTime(input.endDateTime, "endDateTime");
  const timeZone = normalizeTimeZone(input.timeZone);
  const attendeeEmails = normalizeAttendeeEmails(input.attendeeEmails);

  const body: Record<string, unknown> = {
    summary,
    start: eventTimeBody(startDateTime, timeZone),
    end: eventTimeBody(endDateTime, timeZone),
  };
  if (description) body.description = description;
  if (location) body.location = location;
  if (attendeeEmails) body.attendees = attendeeEmails.map((email) => ({ email }));

  const data = await requestCalendar(
    "POST",
    `/calendars/${encodeURIComponent(calendarId)}/events`,
    new URLSearchParams(),
    GOOGLE_CALENDAR_SCOPES.events,
    body
  );
  return mapEvent(data);
}

export async function updateEvent(input: UpdateEventInput): Promise<CalendarEventSummary> {
  const calendarId = normalizeCalendarId(input.calendarId);
  const eventId = normalizeEventId(input.eventId);
  const summary = normalizeText(input.summary, "summary", MAX_TEXT_CHARS, false);
  const description = normalizeText(input.description, "description", MAX_DESCRIPTION_CHARS, false);
  const location = normalizeText(input.location, "location", MAX_TEXT_CHARS, false);
  const startDateTime = normalizeTime(input.startDateTime, "startDateTime");
  const endDateTime = normalizeTime(input.endDateTime, "endDateTime");
  const timeZone = normalizeTimeZone(input.timeZone);

  const body: Record<string, unknown> = {};
  if (summary !== undefined) body.summary = summary;
  if (description !== undefined) body.description = description;
  if (location !== undefined) body.location = location;
  if (startDateTime) body.start = eventTimeBody(startDateTime, timeZone);
  if (endDateTime) body.end = eventTimeBody(endDateTime, timeZone);
  if (Object.keys(body).length === 0) {
    invalidRequest(
      "Provide at least one field to update.",
      "Provide summary, description, location, startDateTime, or endDateTime."
    );
  }

  const data = await requestCalendar(
    "PATCH",
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    new URLSearchParams(),
    GOOGLE_CALENDAR_SCOPES.events,
    body
  );
  return mapEvent(data);
}

export async function deleteEvent(
  input: DeleteEventInput
): Promise<{ deleted: true; calendarId: string; eventId: string }> {
  const calendarId = normalizeCalendarId(input.calendarId);
  const eventId = normalizeEventId(input.eventId);
  const sendUpdates = normalizeSendUpdates(input.sendUpdates);

  const params = new URLSearchParams();
  if (sendUpdates) params.set("sendUpdates", sendUpdates);

  await requestCalendar(
    "DELETE",
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    params,
    GOOGLE_CALENDAR_SCOPES.events
  );
  return { deleted: true, calendarId, eventId };
}
