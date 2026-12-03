/**
 * Google Calendar native plugin.
 * Three read tools and three write tools. The write tools are held for
 * approval by the shared plugin executor.
 */

import { registerPlugin } from "@/server/plugins/registry";
import { GOOGLE_CALENDAR_SCOPES } from "@/server/plugins/oauth/config";
import type { PluginManifest } from "@/server/plugins/types";
import {
  checkFreeBusy,
  createEvent,
  deleteEvent,
  getEvent,
  listEvents,
  updateEvent,
} from "./client";

export const GOOGLE_CALENDAR_PLUGIN_ID = "google_calendar";

const calendarIdSchema = {
  type: "string" as const,
  description: "Calendar ID. Use primary for the main calendar.",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9@._-]{1,255}$",
};

const eventIdSchema = {
  type: "string" as const,
  description: "Event ID returned by google_calendar.list_events.",
  minLength: 1,
  maxLength: 255,
  pattern: "^[A-Za-z0-9_-]{1,255}$",
};

const maxResultsSchema = {
  type: "number" as const,
  description: "Items per page, from 1 to 100. Defaults to 25.",
  minimum: 1,
  maximum: 100,
};

const pageTokenSchema = {
  type: "string" as const,
  description: "Pagination token returned by the previous call.",
  minLength: 1,
  maxLength: 512,
  pattern: "^[A-Za-z0-9_+=/-]{1,512}$",
};

const timeZoneSchema = {
  type: "string" as const,
  description: "Time zone, for example Asia/Karachi.",
  minLength: 1,
  maxLength: 100,
  pattern: "^[A-Za-z0-9/_+-]{1,100}$",
};

const timeSchema = (description: string) => ({
  type: "string" as const,
  description,
  maxLength: 40,
});

export const googleCalendarManifest: PluginManifest = {
  id: GOOGLE_CALENDAR_PLUGIN_ID,
  name: "Google Calendar",
  description:
    "List and read calendar events, check free and busy times, and create, update and delete events after approval, using the official Google Calendar API v3 with OAuth access.",
  auth: "oauth",
  scopes: [GOOGLE_CALENDAR_SCOPES.events, GOOGLE_CALENDAR_SCOPES.freebusy],
  tools: [
    {
      id: "google_calendar.list_events",
      pluginId: GOOGLE_CALENDAR_PLUGIN_ID,
      name: "List events",
      description: "List events on a calendar, optionally filtered by time range and search text.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          calendarId: calendarIdSchema,
          timeMin: timeSchema("Earliest event end time, ISO 8601, for example 2026-12-05T09:00:00Z."),
          timeMax: timeSchema("Latest event start time, ISO 8601."),
          maxResults: maxResultsSchema,
          pageToken: pageTokenSchema,
          query: { type: "string", description: "Optional search text, up to 200 characters.", maxLength: 200 },
          singleEvents: { type: "boolean", description: "Expand recurring events into single instances." },
        },
      },
      outputSchema: { type: "object", description: "Events with times, attendees and links." },
      handler: async (input) =>
        listEvents({
          calendarId: input.calendarId !== undefined ? String(input.calendarId) : undefined,
          timeMin: input.timeMin !== undefined ? String(input.timeMin) : undefined,
          timeMax: input.timeMax !== undefined ? String(input.timeMax) : undefined,
          maxResults: input.maxResults !== undefined ? Number(input.maxResults) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
          query: input.query !== undefined ? String(input.query) : undefined,
          singleEvents: typeof input.singleEvents === "boolean" ? input.singleEvents : undefined,
        }),
    },
    {
      id: "google_calendar.get_event",
      pluginId: GOOGLE_CALENDAR_PLUGIN_ID,
      name: "Get event",
      description: "Retrieve one event by ID.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["eventId"],
        additionalProperties: false,
        properties: {
          calendarId: calendarIdSchema,
          eventId: eventIdSchema,
        },
      },
      outputSchema: { type: "object", description: "Event details." },
      handler: async (input) =>
        getEvent({
          calendarId: input.calendarId !== undefined ? String(input.calendarId) : undefined,
          eventId: String(input.eventId),
        }),
    },
    {
      id: "google_calendar.check_freebusy",
      pluginId: GOOGLE_CALENDAR_PLUGIN_ID,
      name: "Check free and busy",
      description: "Return busy intervals for calendars in a time range, without event details.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["timeMin", "timeMax"],
        additionalProperties: false,
        properties: {
          timeMin: timeSchema("Start of the range, ISO 8601, for example 2026-12-05T09:00:00Z."),
          timeMax: timeSchema("End of the range, ISO 8601."),
          calendarIds: {
            type: "array",
            description: "Calendar IDs to check. Defaults to primary.",
            items: calendarIdSchema,
          },
          timeZone: timeZoneSchema,
        },
      },
      outputSchema: { type: "object", description: "Busy intervals per calendar." },
      handler: async (input) =>
        checkFreeBusy({
          timeMin: String(input.timeMin),
          timeMax: String(input.timeMax),
          calendarIds: Array.isArray(input.calendarIds)
            ? (input.calendarIds as unknown[]).map(String)
            : undefined,
          timeZone: input.timeZone !== undefined ? String(input.timeZone) : undefined,
        }),
    },
    {
      id: "google_calendar.create_event",
      pluginId: GOOGLE_CALENDAR_PLUGIN_ID,
      name: "Create event",
      description: "Create a new calendar event. Requires approval.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["summary", "startDateTime", "endDateTime"],
        additionalProperties: false,
        properties: {
          calendarId: calendarIdSchema,
          summary: { type: "string", description: "Event title.", minLength: 1, maxLength: 500 },
          description: { type: "string", description: "Optional event description.", maxLength: 5000 },
          location: { type: "string", description: "Optional event location.", maxLength: 500 },
          startDateTime: timeSchema("Event start time, ISO 8601, for example 2026-12-05T09:00:00Z."),
          endDateTime: timeSchema("Event end time, ISO 8601."),
          timeZone: timeZoneSchema,
          attendeeEmails: {
            type: "array",
            description: "Optional attendee email addresses.",
            items: { type: "string", description: "Attendee email address.", maxLength: 254 },
          },
        },
      },
      outputSchema: { type: "object", description: "Created event details." },
      handler: async (input) =>
        createEvent({
          calendarId: input.calendarId !== undefined ? String(input.calendarId) : undefined,
          summary: String(input.summary),
          description: input.description !== undefined ? String(input.description) : undefined,
          location: input.location !== undefined ? String(input.location) : undefined,
          startDateTime: String(input.startDateTime),
          endDateTime: String(input.endDateTime),
          timeZone: input.timeZone !== undefined ? String(input.timeZone) : undefined,
          attendeeEmails: Array.isArray(input.attendeeEmails)
            ? (input.attendeeEmails as unknown[]).map(String)
            : undefined,
        }),
    },
    {
      id: "google_calendar.update_event",
      pluginId: GOOGLE_CALENDAR_PLUGIN_ID,
      name: "Update event",
      description: "Update fields on an existing event. Requires approval.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["eventId"],
        additionalProperties: false,
        properties: {
          calendarId: calendarIdSchema,
          eventId: eventIdSchema,
          summary: { type: "string", description: "New event title.", minLength: 1, maxLength: 500 },
          description: { type: "string", description: "New event description.", maxLength: 5000 },
          location: { type: "string", description: "New event location.", maxLength: 500 },
          startDateTime: timeSchema("New start time, ISO 8601."),
          endDateTime: timeSchema("New end time, ISO 8601."),
          timeZone: timeZoneSchema,
        },
      },
      outputSchema: { type: "object", description: "Updated event details." },
      handler: async (input) =>
        updateEvent({
          calendarId: input.calendarId !== undefined ? String(input.calendarId) : undefined,
          eventId: String(input.eventId),
          summary: input.summary !== undefined ? String(input.summary) : undefined,
          description: input.description !== undefined ? String(input.description) : undefined,
          location: input.location !== undefined ? String(input.location) : undefined,
          startDateTime: input.startDateTime !== undefined ? String(input.startDateTime) : undefined,
          endDateTime: input.endDateTime !== undefined ? String(input.endDateTime) : undefined,
          timeZone: input.timeZone !== undefined ? String(input.timeZone) : undefined,
        }),
    },
    {
      id: "google_calendar.delete_event",
      pluginId: GOOGLE_CALENDAR_PLUGIN_ID,
      name: "Delete event",
      description: "Delete an event from a calendar. Requires approval.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["eventId"],
        additionalProperties: false,
        properties: {
          calendarId: calendarIdSchema,
          eventId: eventIdSchema,
          sendUpdates: {
            type: "string",
            description: "Who receives cancellation notices: all, externalOnly, or none.",
            enum: ["all", "externalOnly", "none"],
          },
        },
      },
      outputSchema: { type: "object", description: "Confirmation that the event was deleted." },
      handler: async (input) =>
        deleteEvent({
          calendarId: input.calendarId !== undefined ? String(input.calendarId) : undefined,
          eventId: String(input.eventId),
          sendUpdates: input.sendUpdates !== undefined ? String(input.sendUpdates) : undefined,
        }),
    },
  ],
};

export function registerGoogleCalendar(): void {
  registerPlugin(googleCalendarManifest);
}
