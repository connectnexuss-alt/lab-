/**
 * Razorpay API client.
 * Uses Node.js built-in fetch and node:crypto with JSON-serialized
 * key_id/key_secret credentials loaded from the encrypted plugin token store.
 * Never logs or exposes API credentials or customer PII.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { LabError } from "@/server/errors";
import { loadToken } from "@/server/plugins/token-store";
import type {
  CreateOrderInput,
  FetchOrderInput,
  FetchPaymentInput,
  ListPaymentsInput,
  ListPaymentsResult,
  RazorpayCredentials,
  RazorpayNoteValue,
  RazorpayOrderEntity,
  RazorpayOrderSummary,
  RazorpayPaymentEntity,
  RazorpayPaymentSummary,
  RazorpayRefundEntity,
  RazorpayRefundResult,
  RazorpayWebhookEnvelope,
  RazorpayWebhookEventSummary,
  RefundPaymentInput,
} from "./types";

const RAZORPAY_PLUGIN_ID = "razorpay";
const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_LIST_COUNT = 10;
const MAX_LIST_COUNT = 100;
const MAX_NOTES_COUNT = 15;
const MAX_RECEIPT_LENGTH = 40;
const MAX_RAZORPAY_ERROR_FIELD_LENGTH = 120;
const MAX_RAZORPAY_ERROR_DESCRIPTION_LENGTH = 320;

const KEY_ID_PATTERN = /^rzp_(test|live)_[A-Za-z0-9]+$/;
const ORDER_ID_PATTERN = /^order_[A-Za-z0-9]+$/;
const PAYMENT_ID_PATTERN = /^pay_[A-Za-z0-9]+$/;
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SECRET_PATTERN =
  /\bAuthorization(?:\s+header)?\s*:\s*[^\r\n,;]+|\b(?:rzp_(?:test|live)_[A-Za-z0-9]+|(?:sk|rk|whsec)_[A-Za-z0-9_]+)\b|\b(?:Basic|Bearer)\s+[A-Za-z0-9+/=_~.-]+/gi;

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({
    code: "INVALID_REQUEST",
    status: 400,
    message,
    recovery,
  });
}

function sanitizeMessage(text: string | undefined, extraSecret?: string): string | undefined {
  if (!text) return undefined;
  let cleaned = text.replace(SECRET_PATTERN, "[redacted]");
  if (extraSecret) {
    cleaned = cleaned.split(extraSecret).join("[redacted]");
  }
  return cleaned;
}

function sanitizeRazorpayErrorValue(
  value: string | undefined,
  credentials: RazorpayCredentials,
  maxLength: number
): string | undefined {
  const sanitized = sanitizeMessage(value, credentials.keySecret);
  if (!sanitized) return undefined;

  return sanitized
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted]")
    .replace(/\+?\d[\d().\s-]{7,}\d/g, "[redacted]")
    .replace(/\b(?:pay|order|rfnd|cust)_[A-Za-z0-9]+\b/gi, "[redacted]")
    .replace(
      /\b(customer(?:\s+(?:name|email|phone))?|name|email|phone|mobile|address|account(?:\s+number)?|card(?:\s+number)?|token)\s*[:=]\s*[^,;\n]*/gi,
      "$1=[redacted]"
    )
    .slice(0, maxLength);
}

function getRazorpayCredentials(): RazorpayCredentials {
  let rawToken: string | undefined;
  try {
    rawToken = loadToken(RAZORPAY_PLUGIN_ID);
  } catch (err) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 500,
      message: "Unable to load the stored Razorpay credentials.",
      detail: sanitizeMessage(err instanceof Error ? err.message : undefined),
      recovery: "Ensure PLUGIN_ENCRYPTION_KEY is configured in .env.local and reconnect Razorpay.",
    });
  }

  const trimmed = rawToken?.trim();
  if (!trimmed) {
    throw new LabError({
      code: "NOT_CONNECTED",
      status: 400,
      message: "Razorpay is not connected.",
      recovery:
        'Connect Razorpay first with POST /api/plugins/razorpay/connect using {"token":"{\\"key_id\\":\\"rzp_test_...\\",\\"key_secret\\":\\"...\\"}"}.',
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 400,
      message: "Stored Razorpay credential must be a JSON string containing key_id and key_secret.",
      recovery:
        'Reconnect Razorpay via POST /api/plugins/razorpay/connect with JSON-serialized {"key_id":"rzp_test_...","key_secret":"..."}.',
    });
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 400,
      message: "Stored Razorpay credential must be a JSON object with key_id and key_secret.",
      recovery: "Reconnect Razorpay with valid key_id and key_secret credentials.",
    });
  }

  const record = parsed as Record<string, unknown>;
  const keyId = typeof record.key_id === "string" ? record.key_id.trim() : "";
  const keySecret = typeof record.key_secret === "string" ? record.key_secret.trim() : "";

  if (!KEY_ID_PATTERN.test(keyId) || !keySecret || /\s/.test(keySecret)) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 400,
      message: "Stored Razorpay credentials contain an invalid key_id or key_secret.",
      recovery:
        "Reconnect Razorpay via POST /api/plugins/razorpay/connect with a valid rzp_test_... or rzp_live_... key_id and key_secret.",
    });
  }

  return { keyId, keySecret };
}

function assertPositiveInteger(value: number, fieldName: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    invalidRequest(
      `${fieldName} must be a positive integer in the smallest currency subunit.`,
      `Provide a positive integer for ${fieldName} (for example 50000 for 500.00 INR).`
    );
  }
  return value;
}

function assertNonNegativeInteger(value: number, fieldName: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalidRequest(
      `${fieldName} must be a non-negative integer.`,
      `Provide an integer greater than or equal to 0 for ${fieldName}.`
    );
  }
  return value;
}

function assertOrderId(orderId: string): string {
  const trimmed = orderId.trim();
  if (!ORDER_ID_PATTERN.test(trimmed)) {
    invalidRequest(
      "orderId must be a valid Razorpay Order identifier (order_...).",
      "Pass a Razorpay Order ID starting with order_."
    );
  }
  return trimmed;
}

function assertPaymentId(paymentId: string): string {
  const trimmed = paymentId.trim();
  if (!PAYMENT_ID_PATTERN.test(trimmed)) {
    invalidRequest(
      "paymentId must be a valid Razorpay Payment identifier (pay_...).",
      "Pass a Razorpay Payment ID starting with pay_."
    );
  }
  return trimmed;
}

function normalizeReceipt(receipt: string | undefined): string | undefined {
  if (receipt === undefined) return undefined;
  const trimmed = receipt.trim();
  if (!trimmed || trimmed.length > MAX_RECEIPT_LENGTH) {
    invalidRequest(
      `receipt must be between 1 and ${MAX_RECEIPT_LENGTH} characters.`,
      `Provide a non-empty receipt identifier up to ${MAX_RECEIPT_LENGTH} characters.`
    );
  }
  return trimmed;
}

function normalizeNotes(
  notes: Record<string, RazorpayNoteValue> | undefined
): Record<string, RazorpayNoteValue> | undefined {
  if (notes === undefined) return undefined;
  if (notes === null || typeof notes !== "object" || Array.isArray(notes)) {
    invalidRequest("notes must be a key-value object.", "Provide notes as a flat JSON object.");
  }
  const entries = Object.entries(notes);
  if (entries.length > MAX_NOTES_COUNT) {
    invalidRequest(
      `notes cannot contain more than ${MAX_NOTES_COUNT} entries.`,
      `Reduce notes to at most ${MAX_NOTES_COUNT} key-value pairs.`
    );
  }
  const out: Record<string, RazorpayNoteValue> = {};
  for (const [rawKey, value] of entries) {
    const key = rawKey.trim();
    if (!key || key.length > 64) {
      invalidRequest(
        "Each key in notes must be a non-empty string up to 64 characters.",
        "Use concise string keys in notes."
      );
    }
    if (
      typeof value !== "string" &&
      (typeof value !== "number" || !Number.isFinite(value)) &&
      typeof value !== "boolean"
    ) {
      invalidRequest(
        `notes.${key} must be a string, finite number, or boolean.`,
        "Use flat scalar values in notes."
      );
    }
    if (typeof value === "string" && value.length > 256) {
      invalidRequest(
        `notes.${key} must be at most 256 characters.`,
        "Shorten the note value to 256 characters or fewer."
      );
    }
    out[key] = value;
  }
  return out;
}

interface RazorpayApiErrorBody {
  error?: {
    code?: string;
    description?: string;
    reason?: string;
    field?: string;
    source?: string;
    step?: string;
  };
}

function getRazorpayErrorDetails(
  rawText: string,
  credentials: RazorpayCredentials
): Partial<NonNullable<RazorpayApiErrorBody["error"]>> | undefined {
  let parsed: RazorpayApiErrorBody;
  try {
    parsed = JSON.parse(rawText) as RazorpayApiErrorBody;
  } catch {
    return undefined;
  }

  const error = parsed?.error;
  if (!error || typeof error !== "object") return undefined;

  const details: Partial<NonNullable<RazorpayApiErrorBody["error"]>> = {};
  for (const field of ["code", "field", "reason", "source", "step"] as const) {
    const value = sanitizeRazorpayErrorValue(
      typeof error[field] === "string" ? error[field] : undefined,
      credentials,
      MAX_RAZORPAY_ERROR_FIELD_LENGTH
    );
    if (value) details[field] = value;
  }

  const description = sanitizeRazorpayErrorValue(
    typeof error.description === "string" ? error.description : undefined,
    credentials,
    MAX_RAZORPAY_ERROR_DESCRIPTION_LENGTH
  );
  if (description) details.description = description;

  return Object.keys(details).length > 0 ? details : undefined;
}

function mapRazorpayHttpError(
  status: number,
  rawText: string,
  credentials: RazorpayCredentials
): never {
  const errorDetails = getRazorpayErrorDetails(rawText, credentials);
  const errorDescription = errorDetails?.description;
  const detail = errorDetails ? JSON.stringify(errorDetails) : undefined;

  if (status === 401 || status === 403) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "Razorpay rejected the configured API credentials.",
      detail,
      recovery:
        "Verify your Razorpay key_id and key_secret and reconnect with POST /api/plugins/razorpay/connect.",
    });
  }

  if (status === 400 || status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: errorDescription || "Razorpay rejected the request parameters.",
      detail,
      recovery:
        "Check the Razorpay identifiers, amount, currency, or payment capture status and try again.",
    });
  }

  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 429,
      message: "Razorpay rate limit exceeded.",
      detail: errorDescription,
      recovery: "Wait briefly and retry the request.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `Razorpay returned HTTP ${status} while processing the request.`,
    detail,
    recovery: "Inspect the error detail and try again.",
  });
}

async function requestRazorpay<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  const credentials = getRazorpayCredentials();
  const authToken = Buffer.from(`${credentials.keyId}:${credentials.keySecret}`, "utf8").toString(
    "base64"
  );

  let res: Response;
  try {
    res = await fetch(`${RAZORPAY_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${authToken}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const detail = sanitizeMessage(err instanceof Error ? err.message : undefined, credentials.keySecret);
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Could not reach the Razorpay API.",
      detail,
      recovery: "Check network connectivity and try again.",
    });
  }

  const text = await res.text();
  if (!res.ok) {
    mapRazorpayHttpError(res.status, text, credentials);
  }

  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "Razorpay returned a non-JSON response.",
      recovery: "Retry the request and inspect server logs if the issue persists.",
    });
  }
}

function toOrderSummary(order: RazorpayOrderEntity): RazorpayOrderSummary {
  return {
    orderId: order.id,
    amount: order.amount,
    amountPaid: order.amount_paid,
    amountDue: order.amount_due,
    currency: order.currency,
    receipt: order.receipt ?? null,
    status: order.status,
    attempts: order.attempts,
    createdAt: order.created_at,
  };
}

function toPaymentSummary(payment: RazorpayPaymentEntity): RazorpayPaymentSummary {
  return {
    paymentId: payment.id,
    orderId: payment.order_id ?? null,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    method: payment.method ?? null,
    captured: Boolean(payment.captured),
    amountRefunded: payment.amount_refunded ?? 0,
    refundStatus: payment.refund_status ?? null,
    createdAt: payment.created_at,
    errorCode: payment.error_code ?? null,
    errorDescription: sanitizeMessage(payment.error_description ?? undefined) ?? null,
  };
}

function toRefundResult(refund: RazorpayRefundEntity): RazorpayRefundResult {
  return {
    refundId: refund.id,
    paymentId: refund.payment_id,
    amount: refund.amount,
    currency: refund.currency,
    status: refund.status,
    speedRequested: refund.speed_requested ?? null,
    speedProcessed: refund.speed_processed ?? null,
    receipt: refund.receipt ?? null,
    createdAt: refund.created_at,
  };
}

/** Create a Razorpay order in the smallest currency subunit. */
export async function createOrder(input: CreateOrderInput): Promise<RazorpayOrderSummary> {
  const amount = assertPositiveInteger(input.amount, "amount");
  const currency = input.currency.trim().toUpperCase();
  if (!CURRENCY_CODE_PATTERN.test(currency)) {
    invalidRequest(
      "currency must be a three-letter ISO currency code.",
      "Provide a 3-letter ISO currency code such as INR or USD."
    );
  }
  const receipt = normalizeReceipt(input.receipt);
  const notes = normalizeNotes(input.notes);

  const payload: Record<string, unknown> = {
    amount,
    currency,
  };
  if (receipt !== undefined) payload.receipt = receipt;
  if (input.partialPayment !== undefined) payload.partial_payment = Boolean(input.partialPayment);
  if (notes !== undefined) payload.notes = notes;

  const order = await requestRazorpay<RazorpayOrderEntity>("POST", "/orders", payload);
  return toOrderSummary(order);
}

/** Fetch non-sensitive Razorpay order details by order ID. */
export async function fetchOrder(input: FetchOrderInput): Promise<RazorpayOrderSummary> {
  const orderId = assertOrderId(input.orderId);
  const order = await requestRazorpay<RazorpayOrderEntity>(
    "GET",
    `/orders/${encodeURIComponent(orderId)}`
  );
  return toOrderSummary(order);
}

/** Fetch non-sensitive Razorpay payment details by payment ID. */
export async function fetchPayment(input: FetchPaymentInput): Promise<RazorpayPaymentSummary> {
  const paymentId = assertPaymentId(input.paymentId);
  const payment = await requestRazorpay<RazorpayPaymentEntity>(
    "GET",
    `/payments/${encodeURIComponent(paymentId)}`
  );
  return toPaymentSummary(payment);
}

/** List recent Razorpay payments without exposing customer PII. */
export async function listPayments(input: ListPaymentsInput): Promise<ListPaymentsResult> {
  const count = input.count ?? DEFAULT_LIST_COUNT;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_LIST_COUNT
  ) {
    invalidRequest(
      `count must be an integer between 1 and ${MAX_LIST_COUNT}.`,
      `Provide a count between 1 and ${MAX_LIST_COUNT}, or omit it to use ${DEFAULT_LIST_COUNT}.`
    );
  }

  const params = new URLSearchParams({ count: String(count) });

  if (input.skip !== undefined) {
    const skip = assertNonNegativeInteger(input.skip, "skip");
    params.set("skip", String(skip));
  }

  let from: number | undefined;
  if (input.from !== undefined) {
    from = assertNonNegativeInteger(input.from, "from");
    params.set("from", String(from));
  }

  if (input.to !== undefined) {
    const to = assertNonNegativeInteger(input.to, "to");
    if (from !== undefined && from > to) {
      invalidRequest(
        "from must be less than or equal to to.",
        "Ensure the start Unix timestamp (from) does not exceed the end timestamp (to)."
      );
    }
    params.set("to", String(to));
  }

  const collection = await requestRazorpay<{ items?: RazorpayPaymentEntity[] }>(
    "GET",
    `/payments?${params.toString()}`
  );
  const items = Array.isArray(collection.items) ? collection.items : [];
  const payments = items.map(toPaymentSummary);
  return {
    payments,
    count: payments.length,
  };
}

/** Create a full or partial refund for a captured Razorpay payment. */
export async function refundPayment(input: RefundPaymentInput): Promise<RazorpayRefundResult> {
  const paymentId = assertPaymentId(input.paymentId);
  const amount =
    input.amount !== undefined ? assertPositiveInteger(input.amount, "amount") : undefined;
  const receipt = normalizeReceipt(input.receipt);

  if (input.speed !== undefined && input.speed !== "normal" && input.speed !== "optimum") {
    invalidRequest(
      'speed must be either "normal" or "optimum".',
      'Pass speed as "normal" or "optimum", or omit it for the default.'
    );
  }

  const payload: Record<string, unknown> = {};
  if (amount !== undefined) payload.amount = amount;
  if (input.speed !== undefined) payload.speed = input.speed;
  if (receipt !== undefined) payload.receipt = receipt;

  const requestBody = Object.keys(payload).length > 0 ? payload : undefined;
  const refund = await requestRazorpay<RazorpayRefundEntity>(
    "POST",
    `/payments/${encodeURIComponent(paymentId)}/refund`,
    requestBody
  );
  return toRefundResult(refund);
}

function getWebhookSecret(): string {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!secret) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 500,
      message: "RAZORPAY_WEBHOOK_SECRET is not configured.",
      recovery:
        "Set RAZORPAY_WEBHOOK_SECRET in .env.local with your Razorpay webhook signing secret.",
    });
  }
  return secret;
}

/** Verify the Razorpay X-Razorpay-Signature HMAC-SHA256 digest against raw payload bytes and parse the event. */
export function verifyRazorpayWebhookEvent(
  rawBody: Buffer,
  signatureHeader: string | null
): RazorpayWebhookEnvelope {
  const webhookSecret = getWebhookSecret();
  const signature = signatureHeader?.trim().toLowerCase();

  if (!signature) {
    invalidRequest(
      "Missing X-Razorpay-Signature header.",
      "Include the X-Razorpay-Signature header sent by Razorpay."
    );
  }

  if (rawBody.length === 0) {
    invalidRequest(
      "Webhook request body must not be empty.",
      "Send the raw JSON event payload from Razorpay."
    );
  }

  if (!HEX_SHA256_PATTERN.test(signature)) {
    invalidRequest(
      "Invalid Razorpay webhook signature.",
      "Verify RAZORPAY_WEBHOOK_SECRET matches the Razorpay webhook endpoint secret."
    );
  }

  const expectedHex = createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(signature, "hex");

  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    invalidRequest(
      "Invalid Razorpay webhook signature.",
      "Verify RAZORPAY_WEBHOOK_SECRET matches the Razorpay webhook endpoint secret."
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch {
    invalidRequest(
      "Malformed Razorpay webhook payload.",
      "Ensure the webhook request sends an unmodified JSON payload from Razorpay."
    );
  }

  const candidate = parsed as Partial<RazorpayWebhookEnvelope> | null;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    Array.isArray(candidate) ||
    typeof candidate.event !== "string" ||
    candidate.event.trim().length === 0 ||
    !candidate.payload ||
    typeof candidate.payload !== "object" ||
    Array.isArray(candidate.payload)
  ) {
    invalidRequest(
      "Malformed Razorpay webhook payload.",
      "Ensure the webhook payload includes valid event and payload fields."
    );
  }

  return candidate as RazorpayWebhookEnvelope;
}

/** Derive a non-null external ID for webhook deduplication from X-Razorpay-Event-Id or payload identity. */
export function resolveRazorpayWebhookEventId(
  eventHeader: string | null,
  envelope: RazorpayWebhookEnvelope,
  rawBody: Buffer
): string {
  const fromHeader = eventHeader?.trim();
  if (fromHeader) {
    return fromHeader;
  }

  const entityId =
    envelope.payload?.refund?.entity?.id ??
    envelope.payload?.payment?.entity?.id ??
    envelope.payload?.order?.entity?.id;
  if (typeof entityId === "string" && entityId.trim().length > 0) {
    const createdPart =
      typeof envelope.created_at === "number" ? String(envelope.created_at) : "no_ts";
    return `${envelope.event}:${entityId.trim()}:${createdPart}`;
  }

  const digest = createHash("sha256").update(rawBody).digest("hex").slice(0, 32);
  return `${envelope.event}:sha256_${digest}`;
}

/** Extract a sanitized summary for supported Razorpay webhook events without PII or secrets. */
export function extractRazorpayWebhookSummary(
  envelope: RazorpayWebhookEnvelope,
  eventId: string
): RazorpayWebhookEventSummary | null {
  const accountId = typeof envelope.account_id === "string" ? envelope.account_id : null;
  const createdAt = typeof envelope.created_at === "number" ? envelope.created_at : null;

  switch (envelope.event) {
    case "order.paid": {
      const order = envelope.payload?.order?.entity;
      if (!order || typeof order.id !== "string" || !order.id) {
        invalidRequest(
          "Malformed Razorpay order.paid payload.",
          "Ensure payload.order.entity includes a valid order id."
        );
      }
      const payment = envelope.payload?.payment?.entity;
      return {
        eventId,
        eventType: "order.paid",
        accountId,
        createdAt,
        orderId: order.id,
        paymentId: typeof payment?.id === "string" ? payment.id : null,
        amount: order.amount,
        amountPaid: order.amount_paid,
        amountDue: order.amount_due,
        currency: order.currency,
        receipt: order.receipt ?? null,
        orderStatus: order.status,
        paymentStatus: typeof payment?.status === "string" ? payment.status : null,
        method: typeof payment?.method === "string" ? payment.method : null,
        captured: typeof payment?.captured === "boolean" ? payment.captured : null,
      };
    }
    case "payment.captured": {
      const payment = envelope.payload?.payment?.entity;
      if (!payment || typeof payment.id !== "string" || !payment.id) {
        invalidRequest(
          "Malformed Razorpay payment.captured payload.",
          "Ensure payload.payment.entity includes a valid payment id."
        );
      }
      return {
        eventId,
        eventType: "payment.captured",
        accountId,
        createdAt,
        paymentId: payment.id,
        orderId: payment.order_id ?? null,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        method: payment.method ?? null,
        captured: Boolean(payment.captured ?? true),
      };
    }
    case "payment.failed": {
      const payment = envelope.payload?.payment?.entity;
      if (!payment || typeof payment.id !== "string" || !payment.id) {
        invalidRequest(
          "Malformed Razorpay payment.failed payload.",
          "Ensure payload.payment.entity includes a valid payment id."
        );
      }
      return {
        eventId,
        eventType: "payment.failed",
        accountId,
        createdAt,
        paymentId: payment.id,
        orderId: payment.order_id ?? null,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        method: payment.method ?? null,
        errorCode: payment.error_code ?? null,
        errorReason: payment.error_reason ?? null,
        errorDescription: sanitizeMessage(payment.error_description ?? undefined) ?? null,
      };
    }
    case "refund.processed": {
      const refund = envelope.payload?.refund?.entity;
      if (!refund || typeof refund.id !== "string" || !refund.id) {
        invalidRequest(
          "Malformed Razorpay refund.processed payload.",
          "Ensure payload.refund.entity includes a valid refund id."
        );
      }
      return {
        eventId,
        eventType: "refund.processed",
        accountId,
        createdAt,
        refundId: refund.id,
        paymentId: refund.payment_id,
        amount: refund.amount,
        currency: refund.currency,
        status: refund.status,
        speedProcessed: refund.speed_processed ?? null,
        receipt: refund.receipt ?? null,
      };
    }
    default:
      return null;
  }
}
