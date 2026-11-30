/**
 * Stripe API client.
 * Uses the official Stripe SDK with the encrypted secret key loaded from
 * the plugin token store. Never logs or exposes secret credentials.
 */

import Stripe from "stripe";
import { LabError } from "@/server/errors";
import { loadToken } from "@/server/plugins/token-store";
import type {
  CreateCheckoutSessionInput,
  CreateCheckoutSessionResult,
  ListRecentPaymentsInput,
  ListRecentPaymentsResult,
  RefundPaymentInput,
  RetrievePaymentInput,
  StripePaymentSummary,
  StripeRefundResult,
  StripeWebhookEventSummary,
} from "./types";

const STRIPE_PLUGIN_ID = "stripe";
const DEFAULT_LIST_LIMIT = 10;
const MAX_LIST_LIMIT = 100;
const STRIPE_PAYMENT_ID_PATTERN = /^(pi|ch)_[A-Za-z0-9_]+$/;
const PAYMENT_INTENT_ID_PATTERN = /^pi_[A-Za-z0-9_]+$/;
const CURRENCY_CODE_PATTERN = /^[a-z]{3}$/;
const SECRET_PATTERN =
  /\b(?:(?:sk|rk|whsec)_[A-Za-z0-9_]+|(?:pi|seti)_[A-Za-z0-9_]+_secret_[A-Za-z0-9_]+)\b/g;

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({
    code: "INVALID_REQUEST",
    status: 400,
    message,
    recovery,
  });
}

function sanitizeMessage(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.replace(SECRET_PATTERN, "[redacted]");
}

function getStripeClient(): Stripe {
  let rawToken: string | undefined;
  try {
    rawToken = loadToken(STRIPE_PLUGIN_ID);
  } catch (err) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 500,
      message: "Unable to load the stored Stripe credential.",
      detail: sanitizeMessage(err instanceof Error ? err.message : undefined),
      recovery: "Ensure PLUGIN_ENCRYPTION_KEY is configured in .env.local and reconnect Stripe.",
    });
  }

  const apiKey = rawToken?.trim();
  if (!apiKey) {
    throw new LabError({
      code: "NOT_CONNECTED",
      status: 400,
      message: "Stripe is not connected.",
      recovery: "Connect Stripe first with POST /api/plugins/stripe/connect.",
    });
  }

  if (apiKey.startsWith("pk_") || !(apiKey.startsWith("sk_") || apiKey.startsWith("rk_"))) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 400,
      message: "Stored Stripe credential is not a valid secret or restricted API key.",
      recovery:
        "Reconnect Stripe with a valid secret key (sk_test_... / sk_live_...) or restricted key (rk_test_... / rk_live_...) via POST /api/plugins/stripe/connect.",
    });
  }

  return new Stripe(apiKey, {
    typescript: true,
    maxNetworkRetries: 2,
    timeout: 15000,
  });
}

function mapStripeError(err: unknown): never {
  if (err instanceof LabError) {
    throw err;
  }

  if (err instanceof Stripe.errors.StripeAuthenticationError) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 401,
      message: "Stripe rejected the configured API key.",
      detail: sanitizeMessage(err.message),
      recovery: "Verify your Stripe secret key and reconnect with POST /api/plugins/stripe/connect.",
    });
  }

  if (err instanceof Stripe.errors.StripePermissionError) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 403,
      message: "The Stripe API key lacks permission for this operation.",
      detail: sanitizeMessage(err.message),
      recovery: "Grant the required permissions on your Stripe key and reconnect.",
    });
  }

  if (err instanceof Stripe.errors.StripeInvalidRequestError) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: err.statusCode ?? 400,
      message: sanitizeMessage(err.message) || "Stripe rejected the request parameters.",
      detail: err.code ? `stripe_code=${err.code}` : undefined,
      recovery: "Check the provided Stripe identifiers, currency, amount, or URLs and try again.",
    });
  }

  if (err instanceof Stripe.errors.StripeRateLimitError) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 429,
      message: "Stripe rate limit exceeded.",
      recovery: "Wait briefly and retry the request.",
    });
  }

  if (err instanceof Stripe.errors.StripeConnectionError) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Could not reach the Stripe API.",
      recovery: "Check network connectivity and try again.",
    });
  }

  if (err instanceof Stripe.errors.StripeError) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: err.statusCode ?? 502,
      message: "Stripe returned an error while processing the request.",
      detail: sanitizeMessage(err.message),
      recovery: "Inspect the error detail and try again.",
    });
  }

  const message = err instanceof Error ? sanitizeMessage(err.message) : undefined;
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "Unexpected error while communicating with Stripe.",
    detail: message,
    recovery: "Retry the request and inspect server logs if the issue persists.",
  });
}

async function withStripe<T>(operation: (stripe: Stripe) => Promise<T>): Promise<T> {
  const stripe = getStripeClient();
  try {
    return await operation(stripe);
  } catch (err) {
    mapStripeError(err);
  }
}

function assertPositiveInteger(value: number, fieldName: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    invalidRequest(
      `${fieldName} must be a positive integer in the smallest currency unit.`,
      `Provide a positive integer for ${fieldName} (for example 1000 for $10.00 USD).`
    );
  }
  return value;
}

function assertHttpUrl(value: string, fieldName: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    invalidRequest(`${fieldName} must be a valid URL.`, `Provide a full http:// or https:// URL for ${fieldName}.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    invalidRequest(
      `${fieldName} must use http or https.`,
      `Provide an http:// or https:// URL for ${fieldName}.`
    );
  }
  return trimmed;
}

function assertPaymentId(paymentId: string): string {
  const trimmed = paymentId.trim();
  if (!STRIPE_PAYMENT_ID_PATTERN.test(trimmed)) {
    invalidRequest(
      "paymentId must be a valid Stripe PaymentIntent (pi_...) or Charge (ch_...) identifier.",
      "Pass a Stripe PaymentIntent ID starting with pi_ or Charge ID starting with ch_."
    );
  }
  return trimmed;
}

function toPaymentSummaryFromIntent(pi: Stripe.PaymentIntent): StripePaymentSummary {
  return {
    id: pi.id,
    type: "payment_intent",
    amount: pi.amount,
    amountReceived: pi.amount_received,
    currency: pi.currency,
    status: pi.status,
    created: pi.created,
    description: pi.description,
    livemode: pi.livemode,
    paymentMethodTypes: pi.payment_method_types,
  };
}

function toPaymentSummaryFromCharge(charge: Stripe.Charge): StripePaymentSummary {
  return {
    id: charge.id,
    type: "charge",
    amount: charge.amount,
    amountReceived: charge.amount_captured,
    currency: charge.currency,
    status: charge.status,
    created: charge.created,
    description: charge.description,
    livemode: charge.livemode,
    paid: charge.paid,
    refunded: charge.refunded,
    amountRefunded: charge.amount_refunded,
  };
}

/** Create a hosted Stripe Checkout Session for a single line item. */
export async function createCheckoutSession(
  input: CreateCheckoutSessionInput
): Promise<CreateCheckoutSessionResult> {
  const productName = input.productName.trim();
  if (!productName) {
    invalidRequest("productName must not be empty.", "Provide a non-empty product name.");
  }
  const amount = assertPositiveInteger(input.amount, "amount");
  const currency = input.currency.trim().toLowerCase();
  if (!CURRENCY_CODE_PATTERN.test(currency)) {
    invalidRequest(
      "currency must be a three-letter ISO currency code.",
      "Provide a 3-letter ISO currency code such as usd or eur."
    );
  }
  const successUrl = assertHttpUrl(input.successUrl, "successUrl");
  const cancelUrl = assertHttpUrl(input.cancelUrl, "cancelUrl");

  return withStripe(async (stripe) => {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency,
            unit_amount: amount,
            product_data: {
              name: productName,
            },
          },
          quantity: 1,
        },
      ],
      success_url: successUrl,
      cancel_url: cancelUrl,
    });

    if (!session.url) {
      throw new LabError({
        code: "UPSTREAM_ERROR",
        status: 502,
        message: "Stripe created the Checkout Session without a redirect URL.",
        recovery: "Retry creating the Checkout Session.",
      });
    }

    return {
      sessionId: session.id,
      checkoutUrl: session.url,
      status: session.status,
      paymentStatus: session.payment_status,
      amountTotal: session.amount_total,
      currency: session.currency,
    };
  });
}

/** Retrieve a single payment summary by PaymentIntent (pi_...) or Charge (ch_...) ID. */
export async function retrievePayment(
  input: RetrievePaymentInput
): Promise<StripePaymentSummary> {
  const paymentId = assertPaymentId(input.paymentId);

  return withStripe(async (stripe) => {
    if (paymentId.startsWith("ch_")) {
      const charge = await stripe.charges.retrieve(paymentId);
      return toPaymentSummaryFromCharge(charge);
    }
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentId);
    return toPaymentSummaryFromIntent(paymentIntent);
  });
}

/** List recent Stripe payments without exposing sensitive customer or method details. */
export async function listRecentPayments(
  input: ListRecentPaymentsInput
): Promise<ListRecentPaymentsResult> {
  const rawLimit = input.limit ?? DEFAULT_LIST_LIMIT;
  if (
    typeof rawLimit !== "number" ||
    !Number.isSafeInteger(rawLimit) ||
    rawLimit < 1 ||
    rawLimit > MAX_LIST_LIMIT
  ) {
    invalidRequest(
      `limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`,
      `Provide a limit between 1 and ${MAX_LIST_LIMIT}, or omit it to use ${DEFAULT_LIST_LIMIT}.`
    );
  }

  let startingAfter: string | undefined;
  if (input.startingAfter !== undefined) {
    const trimmedCursor = input.startingAfter.trim();
    if (
      trimmedCursor.length < 5 ||
      trimmedCursor.length > 255 ||
      !PAYMENT_INTENT_ID_PATTERN.test(trimmedCursor)
    ) {
      invalidRequest(
        "startingAfter must be a valid Stripe PaymentIntent identifier (pi_...).",
        "Pass the nextCursor PaymentIntent ID (starting with pi_) from a previous listing."
      );
    }
    startingAfter = trimmedCursor;
  }

  return withStripe(async (stripe) => {
    const params: Stripe.PaymentIntentListParams = { limit: rawLimit };
    if (startingAfter !== undefined) {
      params.starting_after = startingAfter;
    }

    const list = await stripe.paymentIntents.list(params);
    const payments = list.data.map(toPaymentSummaryFromIntent);
    const nextCursor =
      list.has_more && payments.length > 0 ? payments[payments.length - 1].id : null;

    return {
      payments,
      hasMore: list.has_more,
      nextCursor,
    };
  });
}

/** Create a full or partial refund for a PaymentIntent or Charge. */
export async function refundPayment(
  input: RefundPaymentInput
): Promise<StripeRefundResult> {
  const paymentId = assertPaymentId(input.paymentId);
  const amount =
    input.amount !== undefined ? assertPositiveInteger(input.amount, "amount") : undefined;

  return withStripe(async (stripe) => {
    const params: Stripe.RefundCreateParams = paymentId.startsWith("ch_")
      ? { charge: paymentId }
      : { payment_intent: paymentId };

    if (amount !== undefined) {
      params.amount = amount;
    }

    const refund = await stripe.refunds.create(params);
    return {
      refundId: refund.id,
      paymentIntentId:
        typeof refund.payment_intent === "string"
          ? refund.payment_intent
          : (refund.payment_intent?.id ?? null),
      chargeId:
        typeof refund.charge === "string" ? refund.charge : (refund.charge?.id ?? null),
      amount: refund.amount,
      currency: refund.currency,
      status: refund.status,
      created: refund.created,
      reason: refund.reason,
    };
  });
}

function getWebhookSecret(): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 500,
      message: "STRIPE_WEBHOOK_SECRET is not configured.",
      recovery: "Set STRIPE_WEBHOOK_SECRET in .env.local with your Stripe webhook signing secret.",
    });
  }
  return secret;
}

/** Verify the Stripe webhook signature against the raw payload bytes and construct the event. */
export function verifyStripeWebhookEvent(
  rawBody: Buffer,
  signatureHeader: string | null
): Stripe.Event {
  const webhookSecret = getWebhookSecret();
  const signature = signatureHeader?.trim();

  if (!signature) {
    invalidRequest(
      "Missing Stripe-Signature header.",
      "Include the stripe-signature header sent by Stripe."
    );
  }

  if (rawBody.length === 0) {
    invalidRequest(
      "Webhook request body must not be empty.",
      "Send the raw JSON event payload from Stripe."
    );
  }

  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    if (err instanceof Stripe.errors.StripeSignatureVerificationError) {
      throw new LabError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "Invalid Stripe webhook signature.",
        detail: sanitizeMessage(err.message),
        recovery: "Verify STRIPE_WEBHOOK_SECRET matches the Stripe webhook endpoint secret.",
      });
    }
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Malformed Stripe webhook payload.",
      detail: err instanceof SyntaxError ? "Invalid JSON syntax in webhook payload." : sanitizeMessage(err instanceof Error ? err.message : undefined),
      recovery: "Ensure the webhook request sends an unmodified JSON payload from Stripe.",
    });
  }

  const candidate = event as unknown as {
    id?: unknown;
    type?: unknown;
    created?: unknown;
    livemode?: unknown;
    data?: { object?: unknown } | null;
  };
  if (
    !candidate ||
    typeof candidate !== "object" ||
    typeof candidate.id !== "string" ||
    candidate.id.trim().length === 0 ||
    typeof candidate.type !== "string" ||
    candidate.type.trim().length === 0 ||
    !candidate.data ||
    typeof candidate.data !== "object" ||
    !candidate.data.object ||
    typeof candidate.data.object !== "object"
  ) {
    invalidRequest(
      "Malformed Stripe webhook payload.",
      "Ensure the webhook payload is a valid Stripe Event object with id, type, and data.object."
    );
  }

  return event;
}

/** Extract a sanitized summary for supported Stripe webhook event types without PII or secrets. */
export function extractStripeWebhookSummary(
  event: Stripe.Event
): StripeWebhookEventSummary | null {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      if (typeof session.id !== "string" || !session.id) {
        invalidRequest(
          "Malformed Stripe checkout.session.completed payload.",
          "Ensure data.object includes a valid Checkout Session id."
        );
      }
      return {
        eventId: event.id,
        eventType: "checkout.session.completed",
        created: event.created,
        livemode: event.livemode,
        sessionId: session.id,
        paymentIntentId:
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : (session.payment_intent?.id ?? null),
        amountTotal: session.amount_total ?? null,
        currency: session.currency ?? null,
        paymentStatus: session.payment_status,
        status: session.status ?? null,
        mode: session.mode,
      };
    }
    case "payment_intent.succeeded": {
      const pi = event.data.object as Stripe.PaymentIntent;
      if (typeof pi.id !== "string" || !pi.id) {
        invalidRequest(
          "Malformed Stripe payment_intent.succeeded payload.",
          "Ensure data.object includes a valid PaymentIntent id."
        );
      }
      return {
        eventId: event.id,
        eventType: "payment_intent.succeeded",
        created: event.created,
        livemode: event.livemode,
        paymentIntentId: pi.id,
        amount: pi.amount,
        amountReceived: pi.amount_received,
        currency: pi.currency,
        status: pi.status,
      };
    }
    case "payment_intent.payment_failed": {
      const pi = event.data.object as Stripe.PaymentIntent;
      if (typeof pi.id !== "string" || !pi.id) {
        invalidRequest(
          "Malformed Stripe payment_intent.payment_failed payload.",
          "Ensure data.object includes a valid PaymentIntent id."
        );
      }
      return {
        eventId: event.id,
        eventType: "payment_intent.payment_failed",
        created: event.created,
        livemode: event.livemode,
        paymentIntentId: pi.id,
        amount: pi.amount,
        currency: pi.currency,
        status: pi.status,
        failureCode: pi.last_payment_error?.code ?? null,
        failureMessage: sanitizeMessage(pi.last_payment_error?.message) ?? null,
      };
    }
    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      if (typeof charge.id !== "string" || !charge.id) {
        invalidRequest(
          "Malformed Stripe charge.refunded payload.",
          "Ensure data.object includes a valid Charge id."
        );
      }
      return {
        eventId: event.id,
        eventType: "charge.refunded",
        created: event.created,
        livemode: event.livemode,
        chargeId: charge.id,
        paymentIntentId:
          typeof charge.payment_intent === "string"
            ? charge.payment_intent
            : (charge.payment_intent?.id ?? null),
        amount: charge.amount,
        amountRefunded: charge.amount_refunded,
        currency: charge.currency,
        refunded: charge.refunded,
        status: charge.status,
      };
    }
    default:
      return null;
  }
}
