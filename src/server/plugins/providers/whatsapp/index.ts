/**
 * WhatsApp Business plugin.
 * Two write tools (template and session messages) plus the webhook
 * handlers Meta uses to deliver incoming messages and statuses.
 * Both tools are writes, so the executor holds them for approval.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { audit } from "@/server/audit-logger";
import { LabError } from "@/server/errors";
import { registerPlugin } from "@/server/plugins/registry";
import { store } from "@/server/store";
import type { PluginManifest } from "@/server/plugins/types";
import { sendTemplateMessage, sendTextMessage } from "./client";

export const WHATSAPP_PLUGIN_ID = "whatsapp";

const phoneSchema = {
  type: "string" as const,
  description: "Recipient phone number in international format, digits only, for example 923001234567.",
  pattern: "^[0-9]{7,15}$",
};

export const whatsappManifest: PluginManifest = {
  id: WHATSAPP_PLUGIN_ID,
  name: "WhatsApp Business",
  description:
    "Send template and session messages through the WhatsApp Cloud API and receive customer messages and delivery statuses through webhooks.",
  auth: "token",
  scopes: ["whatsapp_business_messaging", "whatsapp_business_management"],
  tools: [
    {
      id: "whatsapp.send_template_message",
      pluginId: WHATSAPP_PLUGIN_ID,
      name: "Send template message",
      description:
        "Send a Meta approved template message. Works outside the 24 hour service window. The hello_world template works with the test number.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["to", "template"],
        additionalProperties: false,
        properties: {
          to: phoneSchema,
          template: { type: "string", description: "Approved template name, for example hello_world." },
          language: { type: "string", description: "Template language code. Defaults to en_US." },
          parameters: {
            type: "array",
            description: "Text values for the template body placeholders, in order.",
            items: { type: "string" },
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "Meta's send response, including the message id.",
      },
      handler: async (input) => {
        return sendTemplateMessage({
          to: String(input.to),
          template: String(input.template),
          language: input.language ? String(input.language) : undefined,
          parameters: Array.isArray(input.parameters)
            ? (input.parameters as unknown[]).map(String)
            : undefined,
        });
      },
    },
    {
      id: "whatsapp.send_session_message",
      pluginId: WHATSAPP_PLUGIN_ID,
      name: "Send session message",
      description:
        "Send a free form text message inside the 24 hour customer service window that opens when a customer messages the business.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["to", "body"],
        additionalProperties: false,
        properties: {
          to: phoneSchema,
          body: { type: "string", description: "The message text.", minLength: 1, maxLength: 4096 },
        },
      },
      outputSchema: {
        type: "object",
        description: "Meta's send response, including the message id.",
      },
      handler: async (input) => {
        return sendTextMessage({ to: String(input.to), body: String(input.body) });
      },
    },
  ],
};

export function registerWhatsApp(): void {
  registerPlugin(whatsappManifest);
}

/** Meta webhook verification handshake (GET). */
export async function handleWebhookVerify(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (mode === "subscribe" && expected && token === expected && challenge) {
    audit().info("plugin.whatsapp", "webhook verified by Meta");
    return new Response(challenge, { status: 200 });
  }
  audit().warn("plugin.whatsapp", "webhook verification failed");
  return new Response("Forbidden", { status: 403 });
}

function signatureValid(rawBody: string, header: string | null): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return true; // Test phase: no secret configured yet.
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const given = header.slice("sha256=".length);
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface WebhookValue {
  messages?: Array<Record<string, unknown>>;
  statuses?: Array<Record<string, unknown>>;
}

/** Meta webhook event delivery (POST). Stores messages and statuses, then returns 200. */
export async function handleWebhookEvent(req: Request): Promise<Response> {
  const raw = await req.text();
  if (!signatureValid(raw, req.headers.get("x-hub-signature-256"))) {
    audit().warn("plugin.whatsapp", "webhook signature check failed");
    return new Response("Forbidden", { status: 403 });
  }
  let body: { entry?: Array<{ changes?: Array<{ value?: WebhookValue }> }> };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Webhook body must be valid JSON.",
      recovery: "Meta sends JSON webhook payloads. Check the sender.",
    });
  }

  let stored = 0;
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value) continue;
      for (const message of value.messages ?? []) {
        const ok = store().insertPluginWebhookEvent({
          id: crypto.randomUUID(),
          plugin_id: WHATSAPP_PLUGIN_ID,
          kind: "message",
          external_id: typeof message.id === "string" ? message.id : null,
          payload_json: JSON.stringify(message),
          received_at: Date.now(),
        });
        if (ok) stored++;
      }
      for (const status of value.statuses ?? []) {
        const sid = typeof status.id === "string" ? status.id : "unknown";
        const st = typeof status.status === "string" ? status.status : "unknown";
        const ok = store().insertPluginWebhookEvent({
          id: crypto.randomUUID(),
          plugin_id: WHATSAPP_PLUGIN_ID,
          kind: "status",
          external_id: `${sid}:${st}`,
          payload_json: JSON.stringify(status),
          received_at: Date.now(),
        });
        if (ok) stored++;
      }
    }
  }
  audit().info("plugin.whatsapp", `webhook events stored: ${stored}`);
  return new Response("OK", { status: 200 });
}
