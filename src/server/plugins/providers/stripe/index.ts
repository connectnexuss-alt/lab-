/**
 * Stripe Payments plugin.
 * Exposes read tools (retrieve payment, list recent payments) and
 * write tools (create Checkout Session, refund payment). Write tools
 * are held by the executor until a human approves them.
 */

import { randomUUID } from "node:crypto";
import { audit } from "@/server/audit-logger";
import { registerPlugin } from "@/server/plugins/registry";
import { store } from "@/server/store";
import type { PluginManifest } from "@/server/plugins/types";
import {
  createCheckoutSession,
  extractStripeWebhookSummary,
  listRecentPayments,
  refundPayment,
  retrievePayment,
  verifyStripeWebhookEvent,
} from "./client";
import type { StripeWebhookResponse } from "./types";

export const STRIPE_PLUGIN_ID = "stripe";

const paymentIdSchema = {
  type: "string" as const,
  description:
    "Stripe payment identifier (PaymentIntent ID starting with pi_ or Charge ID starting with ch_).",
  minLength: 5,
  maxLength: 255,
  pattern: "^(pi|ch)_[A-Za-z0-9_]+$",
};

export const stripeManifest: PluginManifest = {
  id: STRIPE_PLUGIN_ID,
  name: "Stripe",
  description:
    "Create Stripe Checkout Sessions, retrieve and list recent payments, and issue refunds through the Stripe API.",
  auth: "token",
  scopes: ["checkout_sessions:write", "payment_intents:read", "refunds:write"],
  tools: [
    {
      id: "stripe.create_checkout_session",
      pluginId: STRIPE_PLUGIN_ID,
      name: "Create checkout session",
      description:
        "Create a hosted Stripe Checkout Session for a product and return the session ID and checkout URL.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["productName", "amount", "currency", "successUrl", "cancelUrl"],
        additionalProperties: false,
        properties: {
          productName: {
            type: "string",
            description: "Display name of the product or service being purchased.",
            minLength: 1,
            maxLength: 250,
          },
          amount: {
            type: "number",
            description:
              "Positive integer amount in the smallest currency unit (for example 1000 for $10.00 USD).",
            minimum: 1,
          },
          currency: {
            type: "string",
            description: "Three-letter ISO currency code (for example usd, eur).",
            minLength: 3,
            maxLength: 3,
            pattern: "^[a-zA-Z]{3}$",
          },
          successUrl: {
            type: "string",
            description: "HTTP or HTTPS URL to redirect the customer to after successful payment.",
            minLength: 1,
            maxLength: 2048,
          },
          cancelUrl: {
            type: "string",
            description: "HTTP or HTTPS URL to redirect the customer to if checkout is canceled.",
            minLength: 1,
            maxLength: 2048,
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "Created Checkout Session summary, including sessionId and checkoutUrl.",
      },
      handler: async (input) => {
        return createCheckoutSession({
          productName: String(input.productName),
          amount: Number(input.amount),
          currency: String(input.currency),
          successUrl: String(input.successUrl),
          cancelUrl: String(input.cancelUrl),
        });
      },
    },
    {
      id: "stripe.retrieve_payment",
      pluginId: STRIPE_PLUGIN_ID,
      name: "Retrieve payment",
      description: "Retrieve non-sensitive payment details for a Stripe PaymentIntent or Charge.",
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
        description: "Payment summary including id, amount, currency, status, and timestamps.",
      },
      handler: async (input) => {
        return retrievePayment({
          paymentId: String(input.paymentId),
        });
      },
    },
    {
      id: "stripe.list_recent_payments",
      pluginId: STRIPE_PLUGIN_ID,
      name: "List recent payments",
      description: "List recent Stripe payments with a bounded result count.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          limit: {
            type: "number",
            description: "Maximum number of recent payments to return (1 to 100). Defaults to 10.",
            minimum: 1,
            maximum: 100,
          },
          startingAfter: {
            type: "string",
            description:
              "Optional PaymentIntent ID cursor (pi_...) returned as nextCursor from a previous page.",
            minLength: 5,
            maxLength: 255,
            pattern: "^pi_[A-Za-z0-9_]+$",
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "List of recent payment summaries, pagination indicator, and nextCursor.",
      },
      handler: async (input) => {
        return listRecentPayments({
          limit: input.limit !== undefined ? Number(input.limit) : undefined,
          startingAfter:
            input.startingAfter !== undefined ? String(input.startingAfter) : undefined,
        });
      },
    },
    {
      id: "stripe.refund_payment",
      pluginId: STRIPE_PLUGIN_ID,
      name: "Refund payment",
      description:
        "Create a full or partial Stripe refund for a PaymentIntent or Charge.",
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
              "Optional positive integer refund amount in the smallest currency unit. Omit for a full refund.",
            minimum: 1,
          },
        },
      },
      outputSchema: {
        type: "object",
        description: "Created Stripe refund summary, including refundId, amount, and status.",
      },
      handler: async (input) => {
        return refundPayment({
          paymentId: String(input.paymentId),
          amount: input.amount !== undefined ? Number(input.amount) : undefined,
        });
      },
    },
  ],
};

export function registerStripe(): void {
  registerPlugin(stripeManifest);
}

/** Stripe webhook event delivery (POST). Verifies raw-body signature, deduplicates, and stores events. */
export async function handleStripeWebhookEvent(req: Request): Promise<Response> {
  const rawBody = Buffer.from(await req.arrayBuffer());
  const event = verifyStripeWebhookEvent(rawBody, req.headers.get("stripe-signature"));
  const summary = extractStripeWebhookSummary(event);

  if (!summary) {
    audit().info("plugin.stripe", "webhook event ignored", {
      eventId: event.id,
      type: event.type,
    });
    const body: StripeWebhookResponse = {
      received: true,
      eventId: event.id,
      type: event.type,
      ignored: true,
    };
    return Response.json(body, { status: 200 });
  }

  const inserted = store().insertPluginWebhookEvent({
    id: randomUUID(),
    plugin_id: STRIPE_PLUGIN_ID,
    kind: event.type,
    external_id: event.id,
    payload_json: JSON.stringify(summary),
    received_at: Date.now(),
  });

  if (!inserted) {
    audit().info("plugin.stripe", "duplicate webhook event skipped", {
      eventId: event.id,
      type: event.type,
    });
    const body: StripeWebhookResponse = {
      received: true,
      eventId: event.id,
      type: event.type,
      duplicate: true,
    };
    return Response.json(body, { status: 200 });
  }

  audit().info("plugin.stripe", "webhook event processed", {
    eventId: event.id,
    type: event.type,
  });
  const body: StripeWebhookResponse = {
    received: true,
    eventId: event.id,
    type: event.type,
    duplicate: false,
  };
  return Response.json(body, { status: 200 });
}
