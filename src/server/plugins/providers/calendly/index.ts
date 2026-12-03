/**
 * Calendly native plugin (Personal Access Token).
 * Five read tools and one write tool. The write tool is held for approval
 * by the shared plugin executor.
 */

import { registerPlugin } from "@/server/plugins/registry";
import type { PluginManifest } from "@/server/plugins/types";
import {
  cancelEvent,
  getCurrentUser,
  getScheduledEvent,
  listEventTypes,
  listInvitees,
  listScheduledEvents,
} from "./client";

export const CALENDLY_PLUGIN_ID = "calendly";

const countSchema = {
  type: "number" as const,
  description: "Items per page, from 1 to 100. Defaults to 20.",
  minimum: 1,
  maximum: 100,
};

const pageTokenSchema = {
  type: "string" as const,
  description: "Pagination token returned by the previous call.",
  minLength: 1,
  maxLength: 512,
};

const eventIdSchema = {
  type: "string" as const,
  description: "Scheduled event UUID returned by calendly.list_scheduled_events.",
  minLength: 1,
  maxLength: 100,
  pattern: "^[A-Za-z0-9_-]{1,100}$",
};

const statusSchema = {
  type: "string" as const,
  description: "Filter by status: active or canceled.",
  enum: ["active", "canceled"],
};

const timeSchema = (description: string) => ({
  type: "string" as const,
  description,
  maxLength: 40,
});

export const calendlyManifest: PluginManifest = {
  id: CALENDLY_PLUGIN_ID,
  name: "Calendly",
  description:
    "Read Calendly event types, scheduled events and invitees, and cancel events after approval, using the official Calendly API v2 with a Personal Access Token.",
  auth: "token",
  scopes: ["calendly_personal_access_token"],
  tools: [
    {
      id: "calendly.get_current_user",
      pluginId: CALENDLY_PLUGIN_ID,
      name: "Get Calendly user",
      description: "Return the profile of the account that owns the connected token.",
      classification: "read",
      inputSchema: { type: "object", required: [], additionalProperties: false, properties: {} },
      outputSchema: { type: "object", description: "Name, email, timezone and scheduling link." },
      handler: async () => getCurrentUser(),
    },
    {
      id: "calendly.list_event_types",
      pluginId: CALENDLY_PLUGIN_ID,
      name: "List event types",
      description: "List the event types of the connected Calendly account.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          count: countSchema,
          pageToken: pageTokenSchema,
          active: { type: "boolean", description: "Only active or only inactive event types." },
        },
      },
      outputSchema: { type: "object", description: "Event types with durations and booking links." },
      handler: async (input) =>
        listEventTypes({
          count: input.count !== undefined ? Number(input.count) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
          active: typeof input.active === "boolean" ? input.active : undefined,
        }),
    },
    {
      id: "calendly.list_scheduled_events",
      pluginId: CALENDLY_PLUGIN_ID,
      name: "List scheduled events",
      description: "List scheduled events, optionally filtered by status and start time range.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          count: countSchema,
          pageToken: pageTokenSchema,
          status: statusSchema,
          minStartTime: timeSchema("Earliest start time, ISO 8601, for example 2026-12-05T09:00:00Z."),
          maxStartTime: timeSchema("Latest start time, ISO 8601."),
        },
      },
      outputSchema: { type: "object", description: "Scheduled events with times and invitee counts." },
      handler: async (input) =>
        listScheduledEvents({
          count: input.count !== undefined ? Number(input.count) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
          status: input.status !== undefined ? String(input.status) : undefined,
          minStartTime: input.minStartTime !== undefined ? String(input.minStartTime) : undefined,
          maxStartTime: input.maxStartTime !== undefined ? String(input.maxStartTime) : undefined,
        }),
    },
    {
      id: "calendly.get_scheduled_event",
      pluginId: CALENDLY_PLUGIN_ID,
      name: "Get scheduled event",
      description: "Retrieve one scheduled event by UUID.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["eventId"],
        additionalProperties: false,
        properties: { eventId: eventIdSchema },
      },
      outputSchema: { type: "object", description: "Event details." },
      handler: async (input) => getScheduledEvent({ eventId: String(input.eventId) }),
    },
    {
      id: "calendly.list_invitees",
      pluginId: CALENDLY_PLUGIN_ID,
      name: "List invitees",
      description: "List the invitees of one scheduled event.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["eventId"],
        additionalProperties: false,
        properties: {
          eventId: eventIdSchema,
          count: countSchema,
          pageToken: pageTokenSchema,
          status: statusSchema,
        },
      },
      outputSchema: { type: "object", description: "Invitee names, emails and status." },
      handler: async (input) =>
        listInvitees({
          eventId: String(input.eventId),
          count: input.count !== undefined ? Number(input.count) : undefined,
          pageToken: input.pageToken !== undefined ? String(input.pageToken) : undefined,
          status: input.status !== undefined ? String(input.status) : undefined,
        }),
    },
    {
      id: "calendly.cancel_event",
      pluginId: CALENDLY_PLUGIN_ID,
      name: "Cancel scheduled event",
      description: "Cancel a scheduled event and notify invitees. Requires approval.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["eventId"],
        additionalProperties: false,
        properties: {
          eventId: eventIdSchema,
          reason: { type: "string", description: "Optional cancellation reason.", maxLength: 1000 },
        },
      },
      outputSchema: { type: "object", description: "Confirmation that the event was canceled." },
      handler: async (input) =>
        cancelEvent({
          eventId: String(input.eventId),
          reason: input.reason !== undefined ? String(input.reason) : undefined,
        }),
    },
  ],
};

export function registerCalendly(): void {
  registerPlugin(calendlyManifest);
}