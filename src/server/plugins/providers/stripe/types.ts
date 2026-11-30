/**
 * Type definitions for the Stripe plugin provider.
 * Plugin foundation contracts remain in @/server/plugins/types.
 */

export type StripePaymentObjectType = "payment_intent" | "charge";

export interface CreateCheckoutSessionInput {
  productName: string;
  amount: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
}

export interface CreateCheckoutSessionResult {
  sessionId: string;
  checkoutUrl: string;
  status: string | null;
  paymentStatus: string;
  amountTotal: number | null;
  currency: string | null;
}

export interface RetrievePaymentInput {
  paymentId: string;
}

export interface ListRecentPaymentsInput {
  limit?: number;
  startingAfter?: string;
}

export interface StripePaymentSummary {
  id: string;
  type: StripePaymentObjectType;
  amount: number;
  amountReceived: number;
  currency: string;
  status: string;
  created: number;
  description: string | null;
  livemode: boolean;
  paymentMethodTypes?: string[];
  paid?: boolean;
  refunded?: boolean;
  amountRefunded?: number;
}

export interface ListRecentPaymentsResult {
  payments: StripePaymentSummary[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface RefundPaymentInput {
  paymentId: string;
  amount?: number;
}

export interface StripeRefundResult {
  refundId: string;
  paymentIntentId: string | null;
  chargeId: string | null;
  amount: number;
  currency: string;
  status: string | null;
  created: number;
  reason: string | null;
}

export type StripeHandledWebhookEventType =
  | "checkout.session.completed"
  | "payment_intent.succeeded"
  | "payment_intent.payment_failed"
  | "charge.refunded";

export interface CheckoutSessionCompletedSummary {
  eventId: string;
  eventType: "checkout.session.completed";
  created: number;
  livemode: boolean;
  sessionId: string;
  paymentIntentId: string | null;
  amountTotal: number | null;
  currency: string | null;
  paymentStatus: string;
  status: string | null;
  mode: string;
}

export interface PaymentIntentSucceededSummary {
  eventId: string;
  eventType: "payment_intent.succeeded";
  created: number;
  livemode: boolean;
  paymentIntentId: string;
  amount: number;
  amountReceived: number;
  currency: string;
  status: string;
}

export interface PaymentIntentFailedSummary {
  eventId: string;
  eventType: "payment_intent.payment_failed";
  created: number;
  livemode: boolean;
  paymentIntentId: string;
  amount: number;
  currency: string;
  status: string;
  failureCode: string | null;
  failureMessage: string | null;
}

export interface ChargeRefundedSummary {
  eventId: string;
  eventType: "charge.refunded";
  created: number;
  livemode: boolean;
  chargeId: string;
  paymentIntentId: string | null;
  amount: number;
  amountRefunded: number;
  currency: string;
  refunded: boolean;
  status: string;
}

export type StripeWebhookEventSummary =
  | CheckoutSessionCompletedSummary
  | PaymentIntentSucceededSummary
  | PaymentIntentFailedSummary
  | ChargeRefundedSummary;

export interface StripeWebhookResponse {
  received: true;
  eventId: string;
  type: string;
  duplicate?: boolean;
  ignored?: boolean;
}
