/**
 * WhatsApp Cloud API client.
 * Sends messages through Meta's Graph API using the encrypted token
 * stored by the token store. The phone number id comes from
 * WHATSAPP_PHONE_NUMBER_ID in .env.local.
 */

import { LabError } from "@/server/errors";
import { loadToken } from "@/server/plugins/token-store";

const GRAPH_VERSION = "v21.0";
const MAX_ATTEMPTS = 3;

function config(): { token: string; phoneNumberId: string } {
  const token = loadToken("whatsapp");
  if (!token) {
    throw new LabError({
      code: "NOT_CONNECTED",
      status: 400,
      message: "WhatsApp is not connected.",
      recovery: "Connect WhatsApp first with POST /api/plugins/whatsapp/connect.",
    });
  }
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!phoneNumberId) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 500,
      message: "WHATSAPP_PHONE_NUMBER_ID is not set.",
      recovery: "Add WHATSAPP_PHONE_NUMBER_ID to .env.local from the Meta API Setup page.",
    });
  }
  return { token, phoneNumberId };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function send(payload: Record<string, unknown>): Promise<unknown> {
  const { token, phoneNumberId } = config();
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      lastError = e as Error;
      if (attempt < MAX_ATTEMPTS) await sleep(500 * attempt);
      continue;
    }

    const text = await res.text();
    if (res.ok) {
      return text ? (JSON.parse(text) as unknown) : {};
    }

    if (res.status === 429 && attempt < MAX_ATTEMPTS) {
      const retryAfter = Number(res.headers.get("retry-after") ?? "2");
      await sleep(Math.min(retryAfter, 10) * 1000);
      continue;
    }

    if (res.status === 401 || res.status === 403) {
      throw new LabError({
        code: "AUTH_FAILED",
        status: res.status,
        message: "Meta rejected the WhatsApp access token.",
        detail: text.slice(0, 500),
        recovery: "The token may have expired. Connect again with a fresh token from the Meta API Setup page.",
      });
    }

    if (res.status >= 500 && attempt < MAX_ATTEMPTS) {
      lastError = new Error(`Meta returned HTTP ${res.status}`);
      await sleep(500 * attempt);
      continue;
    }

    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: res.status,
      message: `Meta returned HTTP ${res.status} for the WhatsApp send.`,
      detail: text.slice(0, 500),
      recovery: "Check the detail for Meta's error message, then fix the request and try again.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Could not reach Meta after several attempts.",
    detail: lastError?.message,
    recovery: "Check the internet connection and try again.",
  });
}

export async function sendTemplateMessage(input: {
  to: string;
  template: string;
  language?: string;
  parameters?: string[];
}): Promise<unknown> {
  const template: Record<string, unknown> = {
    name: input.template,
    language: { code: input.language ?? "en_US" },
  };
  if (input.parameters && input.parameters.length > 0) {
    template.components = [
      {
        type: "body",
        parameters: input.parameters.map((p) => ({ type: "text", text: p })),
      },
    ];
  }
  return send({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: "template",
    template,
  });
}

export async function sendTextMessage(input: { to: string; body: string }): Promise<unknown> {
  return send({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: "text",
    text: { body: input.body },
  });
}
