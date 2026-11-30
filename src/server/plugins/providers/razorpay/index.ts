/**
 * Razorpay Payments plugin.
 * Exposes read tools (fetch order, fetch payment, list payments) and
 * write tools (create order, refund payment). Write tools are held by
 * the executor until a human approves them.
 */

import { randomUUID } from "node:crypto";
import { audit } from "@/server/audit-logger";
import { registerPlugin } from "@/server/plugins/registry";
import { store } from "@/server/store";
import type { PluginManifest } from "@/server/plugins/types";
import {
  createOrder,
  extractRazorpayWebhookSummary,
  fetchOrder,
  fetchPayment,
  listPayments,
  refundPayment,
  resolveRazorpayWebhookEventId,
  verifyRazorpayWebhookEvent,
} from "./client";
import type { RazorpayNoteValue, RazorpayRefundSpeed, RazorpayWebhookResponse } from "./types";

export const RAZORPAY_PLUGIN_ID = "razorpay";

const orderIdSchema = {
  type: "string" as const,
  description: "Razorpay Order identifier (starting with order_).",
  minLength: 7,
  maxLength: 64,
  pattern: "^order_[A-Za-z0-9]+$",
};

const paymentIdSchema = {
  type: "string" as const,
  description: "Razorpay Payment identifier (starting with pay_).",
  minLength: 5,
  maxLength: 64,
  pattern: "^pay_[A-Za-z0-9]+$",
};

export const razorpayManifest: PluginManifest = {
  id: RAZORPAY_PLUGIN_ID,
  name: "Razorpay",
  description:
    "Create Razorpay orders, fetch order and payment details, list payments, and issue full or partial refunds through the Razorpay API.",
  auth: "token",
  scopes: ["orders:write", "orders:read", "payments:read", "refunds:write"],
  tools: [
    {
      id: "razorpay.create_order",
      pluginId: RAZORPAY_PLUGIN_ID,
      name: "Create order",
      description:
        "Create a Razorpay order for an amount in the smallest currency subunit (e.g. paise for INR).",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["amount", "currency"],
        additionalProperties: false,
        properties: {
          amount: {
            type: "number",
            description:
              "Positive integer amount in the smallest currency subunit (for example 50000 for 500.00 INR).",
            minimum: 1,
          },
          currency: {
            type: "string",
            description: "Three-letter ISO 4217 currency code (for example INR, USD).",
            minLength: 3,
            maxLength: 3,
            pattern: "^[A-Za-z]{3}$",
          },
          receipt: {
            type: "string",
            description: "Optional merchant receipt identifier (1 to 40 characters).",
            minLength: 1,
            maxLength: 40,
          },
          partialPayment: {
            type: "boolean",
            description: "Optional flag indicating whether partial payments are allowed.",
          },
          notes: {
            type: "object",
            description: "Optional flat metadata key-value pairs (at most 15 entries).",
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "Created Razorpay order summary including orderId, amount, currency, and status.",
      },
      handler: async (input) => {
        return createOrder({
          amount: Number(input.amount),
          currency: String(input.currency),
          receipt: input.receipt !== undefined ? String(input.receipt) : undefined,
          partialPayment:
            input.partialPayment !== undefined ? Boolean(input.partialPayment) : undefined,
          notes:
            input.notes !== undefined
              ? (input.notes as Record<string, RazorpayNoteValue>)
              : undefined,
        });
      },
    },
    {
      id: "razorpay.fetch_order",
      pluginId: RAZORPAY_PLUGIN_ID,
      name: "Fetch order",
      description: "Retrieve non-sensitive Razorpay order details by order ID.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["orderId"],
        additionalProperties: false,
        properties: {
          orderId: orderIdSchema,
        },
      },
      outputSchema: {
        type: "object",
        description: "Order summary including orderId, amount, amountPaid, amountDue, currency, and status.",
      },
      handler: async (input) => {
        return fetchOrder({
          orderId: String(input.orderId),
        });
      },
    },
    {
      id: "razorpay.fetch_payment",
      pluginId: RAZORPAY_PLUGIN_ID,
      name: "Fetch payment",
      description: "Retrieve non-sensitive Razorpay payment details by payment ID.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["paymentId"],
        additionalProperties: false,
        properties: {
          paymentId: paymentIdSchema,
        },
      },
      outputSchema: {
        type: "object",
        description: "Payment summary including paymentId, orderId, amount, currency, status, and capture info.",
      },
      handler: async (input) => {
        return fetchPayment({
          paymentId: String(input.paymentId),
        });
      },
    },
    {
      id: "razorpay.list_payments",
      pluginId: RAZORPAY_PLUGIN_ID,
      name: "List payments",
      description: "List Razorpay payments with bounded pagination and optional Unix timestamp filters.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          count: {
            type: "number",
            description: "Maximum number of payments to return (1 to 100). Defaults to 10.",
            minimum: 1,
            maximum: 100,
          },
          skip: {
            type: "number",
            description: "Number of payments to skip for pagination (0 or greater).",
            minimum: 0,
          },
          from: {
            type: "number",
            description: "Optional start Unix timestamp in seconds.",
            minimum: 0,
          },
          to: {
            type: "number",
            description: "Optional end Unix timestamp in seconds.",
            minimum: 0,
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "List of sanitized payment summaries and returned count.",
      },
      handler: async (input) => {
        return listPayments({
          count: input.count !== undefined ? Number(input.count) : undefined,
          skip: input.skip !== undefined ? Number(input.skip) : undefined,
          from: input.from !== undefined ? Number(input.from) : undefined,
          to: input.to !== undefined ? Number(input.to) : undefined,
        });
      },
    },
    {
      id: "razorpay.refund_payment",
      pluginId: RAZORPAY_PLUGIN_ID,
      name: "Refund payment",
      description: "Issue a full or partial Razorpay refund for a captured payment.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["paymentId"],
        additionalProperties: false,
        properties: {
          paymentId: paymentIdSchema,
          amount: {
            type: "number",
            description:
              "Optional positive integer refund amount in the smallest currency subunit. Omit for a full refund.",
            minimum: 1,
          },
          speed: {
            type: "string",
            description: "Optional refund processing speed: normal or optimum.",
            enum: ["normal", "optimum"],
          },
          receipt: {
            type: "string",
            description: "Optional merchant receipt identifier (1 to 40 characters).",
            minLength: 1,
            maxLength: 40,
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "Created Razorpay refund summary including refundId, paymentId, amount, and status.",
      },
      handler: async (input) => {
        return refundPayment({
          paymentId: String(input.paymentId),
          amount: input.amount !== undefined ? Number(input.amount) : undefined,
          speed: input.speed !== undefined ? (String(input.speed) as RazorpayRefundSpeed) : undefined,
          receipt: input.receipt !== undefined ? String(input.receipt) : undefined,
        });
      },
    },
  ],
};

export function registerRazorpay(): void {
  registerPlugin(razorpayManifest);
}

/** Razorpay webhook event delivery (POST). Verifies raw-body HMAC-SHA256 signature, deduplicates, and stores events. */
export async function handleRazorpayWebhookEvent(req: Request): Promise<Response> {
  const rawBody = Buffer.from(await req.arrayBuffer());
  const envelope = verifyRazorpayWebhookEvent(rawBody, req.headers.get("x-razorpay-signature"));
  const eventId = resolveRazorpayWebhookEventId(
    req.headers.get("x-razorpay-event-id"),
    envelope,
    rawBody
  );
  const summary = extractRazorpayWebhookSummary(envelope, eventId);

  if (!summary) {
    audit().info("plugin.razorpay", "webhook event ignored", {
      eventId,
      event: envelope.event,
    });
    const body: RazorpayWebhookResponse = {
      received: true,
      eventId,
      event: envelope.event,
      ignored: true,
    };
    return Response.json(body, { status: 200 });
  }

  const inserted = store().insertPluginWebhookEvent({
    id: randomUUID(),
    plugin_id: RAZORPAY_PLUGIN_ID,
    kind: envelope.event,
    external_id: eventId,
    payload_json: JSON.stringify(summary),
    received_at: Date.now(),
  });

  if (!inserted) {
    audit().info("plugin.razorpay", "duplicate webhook event skipped", {
      eventId,
      event: envelope.event,
    });
    const body: RazorpayWebhookResponse = {
      received: true,
      eventId,
      event: envelope.event,
      duplicate: true,
    };
    return Response.json(body, { status: 200 });
  }

  audit().info("plugin.razorpay", "webhook event processed", {
    eventId,
    event: envelope.event,
  });
  const body: RazorpayWebhookResponse = {
    received: true,
    eventId,
    event: envelope.event,
    duplicate: false,
  };
  return Response.json(body, { status: 200 });
}
