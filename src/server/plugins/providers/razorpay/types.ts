/**
 * Type definitions for the Razorpay plugin provider.
 * Plugin foundation contracts remain in @/server/plugins/types.
 */

export type RazorpayNoteValue = string | number | boolean;

export type RazorpayRefundSpeed = "normal" | "optimum";

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
}

export interface CreateOrderInput {
  amount: number;
  currency: string;
  receipt?: string;
  partialPayment?: boolean;
  notes?: Record<string, RazorpayNoteValue>;
}

export interface FetchOrderInput {
  orderId: string;
}

export interface FetchPaymentInput {
  paymentId: string;
}

export interface ListPaymentsInput {
  count?: number;
  skip?: number;
  from?: number;
  to?: number;
}

export interface RefundPaymentInput {
  paymentId: string;
  amount?: number;
  speed?: RazorpayRefundSpeed;
  receipt?: string;
}

export interface RazorpayOrderSummary {
  orderId: string;
  amount: number;
  amountPaid: number;
  amountDue: number;
  currency: string;
  receipt: string | null;
  status: string;
  attempts: number;
  createdAt: number;
}

export interface RazorpayPaymentSummary {
  paymentId: string;
  orderId: string | null;
  amount: number;
  currency: string;
  status: string;
  method: string | null;
  captured: boolean;
  amountRefunded: number;
  refundStatus: string | null;
  createdAt: number;
  errorCode: string | null;
  errorDescription: string | null;
}

export interface ListPaymentsResult {
  payments: RazorpayPaymentSummary[];
  count: number;
}

export interface RazorpayRefundResult {
  refundId: string;
  paymentId: string;
  amount: number;
  currency: string;
  status: string;
  speedRequested: string | null;
  speedProcessed: string | null;
  receipt: string | null;
  createdAt: number;
}

export type RazorpayHandledWebhookEventType =
  | "order.paid"
  | "payment.captured"
  | "payment.failed"
  | "refund.processed";

export interface RazorpayOrderEntity {
  id: string;
  entity?: string;
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt?: string | null;
  status: string;
  attempts: number;
  created_at: number;
}

export interface RazorpayPaymentEntity {
  id: string;
  entity?: string;
  order_id?: string | null;
  amount: number;
  currency: string;
  status: string;
  method?: string | null;
  captured?: boolean;
  amount_refunded?: number;
  refund_status?: string | null;
  created_at: number;
  error_code?: string | null;
  error_description?: string | null;
  error_reason?: string | null;
}

export interface RazorpayRefundEntity {
  id: string;
  entity?: string;
  payment_id: string;
  amount: number;
  currency: string;
  status: string;
  speed_requested?: string | null;
  speed_processed?: string | null;
  receipt?: string | null;
  created_at: number;
}

export interface RazorpayWebhookEnvelope {
  entity?: string;
  account_id?: string;
  event: string;
  contains?: string[];
  created_at?: number;
  payload?: {
    order?: { entity?: RazorpayOrderEntity };
    payment?: { entity?: RazorpayPaymentEntity };
    refund?: { entity?: RazorpayRefundEntity };
  };
}

export interface OrderPaidWebhookSummary {
  eventId: string;
  eventType: "order.paid";
  accountId: string | null;
  createdAt: number | null;
  orderId: string;
  paymentId: string | null;
  amount: number;
  amountPaid: number;
  amountDue: number;
  currency: string;
  receipt: string | null;
  orderStatus: string;
  paymentStatus: string | null;
  method: string | null;
  captured: boolean | null;
}

export interface PaymentCapturedWebhookSummary {
  eventId: string;
  eventType: "payment.captured";
  accountId: string | null;
  createdAt: number | null;
  paymentId: string;
  orderId: string | null;
  amount: number;
  currency: string;
  status: string;
  method: string | null;
  captured: boolean;
}

export interface PaymentFailedWebhookSummary {
  eventId: string;
  eventType: "payment.failed";
  accountId: string | null;
  createdAt: number | null;
  paymentId: string;
  orderId: string | null;
  amount: number;
  currency: string;
  status: string;
  method: string | null;
  errorCode: string | null;
  errorReason: string | null;
  errorDescription: string | null;
}

export interface RefundProcessedWebhookSummary {
  eventId: string;
  eventType: "refund.processed";
  accountId: string | null;
  createdAt: number | null;
  refundId: string;
  paymentId: string;
  amount: number;
  currency: string;
  status: string;
  speedProcessed: string | null;
  receipt: string | null;
}

export type RazorpayWebhookEventSummary =
  | OrderPaidWebhookSummary
  | PaymentCapturedWebhookSummary
  | PaymentFailedWebhookSummary
  | RefundProcessedWebhookSummary;

export interface RazorpayWebhookResponse {
  received: true;
  eventId: string;
  event: string;
  duplicate?: boolean;
  ignored?: boolean;
}
