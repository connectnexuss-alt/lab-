import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LabError } from "../src/server/errors";

const keyId = "rzp_test_nexussmock";
const keySecret = "razorpay_test_secret_mock";
const webhookSecret = "razorpay_webhook_secret_mock";
const originalFetch = globalThis.fetch;
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
};

interface CapturedRequest {
  url: string;
  method: string;
  authorization: string | null;
  body: string;
}

let requests: CapturedRequest[] = [];
let shouldReturnApiError = false;
let dataDir: string;
let storeModule: typeof import("../src/server/store");
let providersModule: typeof import("../src/server/plugins/providers");
let registryModule: typeof import("../src/server/plugins/registry");
let executorModule: typeof import("../src/server/plugins/executor");
let routesModule: typeof import("../src/server/routes/plugins");
let razorpayProvider: typeof import("../src/server/plugins/providers/razorpay");

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function orderEntity() {
  return {
    id: "order_test1",
    amount: 50000,
    amount_paid: 10000,
    amount_due: 40000,
    currency: "INR",
    receipt: "nexuss-test",
    status: "created",
    attempts: 1,
    created_at: 1_700_000_000,
  };
}

function paymentEntity() {
  return {
    id: "pay_test1",
    order_id: "order_test1",
    amount: 50000,
    currency: "INR",
    status: "captured",
    method: "card",
    captured: true,
    amount_refunded: 0,
    refund_status: null,
    created_at: 1_700_000_000,
    error_code: null,
    error_description: null,
  };
}

function resetFetchMock(): void {
  requests = [];
  shouldReturnApiError = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    requests.push({
      url,
      method,
      authorization: headers.get("authorization"),
      body,
    });

    if (shouldReturnApiError) {
      return jsonResponse(
        {
          error: {
            code: "BAD_REQUEST_ERROR",
            description: `Authentication rejected ${keyId} ${keySecret}`,
          },
        },
        401
      );
    }

    if (url.endsWith("/orders") && method === "POST") return jsonResponse(orderEntity());
    if (url.endsWith("/orders/order_test1")) return jsonResponse(orderEntity());
    if (url.endsWith("/payments/pay_test1/refund") && method === "POST") {
      return jsonResponse({
        id: "rfnd_test1",
        payment_id: "pay_test1",
        amount: 5000,
        currency: "INR",
        status: "processed",
        speed_requested: "normal",
        speed_processed: "normal",
        receipt: "refund-test",
        created_at: 1_700_000_001,
      });
    }
    if (url.endsWith("/payments/pay_test1")) return jsonResponse(paymentEntity());
    if (url.includes("/payments?")) return jsonResponse({ items: [paymentEntity()] });
    throw new Error("Unexpected Razorpay API request.");
  };
}

async function connectRazorpay(token: string): Promise<Response> {
  return routesModule.connectPOST(
    new Request("http://nexuss.test/api/plugins/razorpay/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }),
    { params: Promise.resolve({ id: "razorpay" }) }
  );
}

function webhookBody(event: string) {
  return JSON.stringify({
    entity: "event",
    account_id: "acc_test",
    event,
    created_at: 1_700_000_000,
    payload: {
      payment: {
        entity: {
          id: "pay_test1",
          entity: "payment",
          order_id: "order_test1",
          amount: 50000,
          currency: "INR",
          status: "captured",
          method: "card",
          captured: true,
          created_at: 1_700_000_000,
        },
      },
    },
  });
}

function razorpaySignature(rawBody: string): string {
  return createHmac("sha256", webhookSecret).update(Buffer.from(rawBody)).digest("hex");
}

function webhookRequest(rawBody: string, signature?: string, eventId?: string): Request {
  const headers = new Headers();
  if (signature) headers.set("x-razorpay-signature", signature);
  if (eventId) headers.set("x-razorpay-event-id", eventId);
  return new Request("http://nexuss.test/api/plugins/razorpay/webhook", {
    method: "POST",
    headers,
    body: rawBody,
  });
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-razorpay-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
  process.env.NODE_ENV = "test";
  process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;
  [storeModule, providersModule, registryModule, executorModule, routesModule, razorpayProvider] =
    await Promise.all([
      import("../src/server/store"),
      import("../src/server/plugins/providers"),
      import("../src/server/plugins/registry"),
      import("../src/server/plugins/executor"),
      import("../src/server/routes/plugins"),
      import("../src/server/plugins/providers/razorpay"),
    ]);
  providersModule.registerAllProviders();
});

beforeEach(async () => {
  storeModule.resetStoreForTests();
  resetFetchMock();
  const response = await connectRazorpay(JSON.stringify({ key_id: keyId, key_secret: keySecret }));
  assert.equal(response.status, 200);
});

after(async () => {
  storeModule.resetStoreForTests();
  globalThis.fetch = originalFetch;
  if (originalEnvironment.labDataDir === undefined) delete process.env.LAB_DATA_DIR;
  else process.env.LAB_DATA_DIR = originalEnvironment.labDataDir;
  if (originalEnvironment.encryptionKey === undefined) delete process.env.PLUGIN_ENCRYPTION_KEY;
  else process.env.PLUGIN_ENCRYPTION_KEY = originalEnvironment.encryptionKey;
  if (originalEnvironment.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment.nodeEnv;
  if (originalEnvironment.webhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
  else process.env.RAZORPAY_WEBHOOK_SECRET = originalEnvironment.webhookSecret;
  await rm(dataDir, { recursive: true, force: true });
});

test("registers Razorpay once with the five expected tools", () => {
  providersModule.registerAllProviders();
  assert.equal(
    registryModule.listPlugins().filter((plugin) => plugin.id === "razorpay").length,
    1
  );
  assert.deepEqual(
    registryModule
      .listTools()
      .filter((tool) => tool.pluginId === "razorpay")
      .map((tool) => tool.id)
      .sort(),
    [
      "razorpay.create_order",
      "razorpay.fetch_order",
      "razorpay.fetch_payment",
      "razorpay.list_payments",
      "razorpay.refund_payment",
    ]
  );
});

test("validates credentials and stores the connected secret encrypted", async () => {
  const stored = storeModule.store().getPluginToken("razorpay");
  assert.ok(stored);
  assert.ok(!stored.ciphertext.includes(keyId));
  assert.ok(!stored.ciphertext.includes(keySecret));

  await connectRazorpay("not-json");
  await assert.rejects(
    () => executorModule.invokeTool("razorpay.fetch_payment", { paymentId: "pay_test1" }),
    (error: unknown) => error instanceof LabError && error.code === "AUTH_FAILED"
  );
  assert.equal(requests.length, 0);

  await connectRazorpay(JSON.stringify({ key_id: "invalid", key_secret: keySecret }));
  await assert.rejects(
    () => executorModule.invokeTool("razorpay.fetch_payment", { paymentId: "pay_test1" }),
    (error: unknown) => error instanceof LabError && error.code === "AUTH_FAILED"
  );
  assert.equal(requests.length, 0);
});

test("creates orders and fetches, lists, and paginates through mocked API responses", async () => {
  const create = await executorModule.invokeTool("razorpay.create_order", {
    amount: 50000,
    currency: "inr",
    receipt: "nexuss-test",
    partialPayment: true,
    notes: { source: "mock-test" },
  });
  assert.equal(create.status, "approval_required");
  assert.equal(requests.length, 0);
  if (create.status !== "approval_required") assert.fail("Order creation must require approval.");
  const created = await executorModule.decideApproval(create.approvalId, true);
  assert.equal(created.status, "completed");
  assert.deepEqual(created.result, {
    orderId: "order_test1",
    amount: 50000,
    amountPaid: 10000,
    amountDue: 40000,
    currency: "INR",
    receipt: "nexuss-test",
    status: "created",
    attempts: 1,
    createdAt: 1_700_000_000,
  });
  assert.deepEqual(JSON.parse(requests[0].body), {
    amount: 50000,
    currency: "INR",
    receipt: "nexuss-test",
    partial_payment: true,
    notes: { source: "mock-test" },
  });

  const order = await executorModule.invokeTool("razorpay.fetch_order", {
    orderId: "order_test1",
  });
  assert.equal(order.status, "completed");
  if (order.status !== "completed") assert.fail("Order fetch should complete immediately.");
  assert.deepEqual(order.result, {
    orderId: "order_test1",
    amount: 50000,
    amountPaid: 10000,
    amountDue: 40000,
    currency: "INR",
    receipt: "nexuss-test",
    status: "created",
    attempts: 1,
    createdAt: 1_700_000_000,
  });

  const payment = await executorModule.invokeTool("razorpay.fetch_payment", {
    paymentId: "pay_test1",
  });
  assert.equal(payment.status, "completed");
  if (payment.status !== "completed") assert.fail("Payment fetch should complete immediately.");
  assert.equal((payment.result as { paymentId: string }).paymentId, "pay_test1");

  const listed = await executorModule.invokeTool("razorpay.list_payments", {
    count: 1,
    skip: 2,
    from: 100,
    to: 200,
  });
  assert.equal(listed.status, "completed");
  if (listed.status !== "completed") assert.fail("Payment listing should complete immediately.");
  assert.deepEqual((listed.result as { count: number }).count, 1);
  assert.ok(requests[3].url.endsWith("/payments?count=1&skip=2&from=100&to=200"));
  assert.ok(
    requests.every(
      (request) =>
        request.authorization ===
        `Basic ${Buffer.from(`${keyId}:${keySecret}`, "utf8").toString("base64")}`
    )
  );
});

test("holds refunds for approval and sends the approved refund request", async () => {
  const refund = await executorModule.invokeTool("razorpay.refund_payment", {
    paymentId: "pay_test1",
    amount: 5000,
    speed: "normal",
    receipt: "refund-test",
  });
  assert.equal(refund.status, "approval_required");
  assert.equal(requests.length, 0);
  if (refund.status !== "approval_required") assert.fail("Refund creation must require approval.");

  const result = await executorModule.decideApproval(refund.approvalId, true);
  assert.equal(result.status, "completed");
  assert.deepEqual(JSON.parse(requests[0].body), {
    amount: 5000,
    speed: "normal",
    receipt: "refund-test",
  });
  assert.ok(requests[0].url.endsWith("/payments/pay_test1/refund"));
  assert.deepEqual(result.result, {
    refundId: "rfnd_test1",
    paymentId: "pay_test1",
    amount: 5000,
    currency: "INR",
    status: "processed",
    speedRequested: "normal",
    speedProcessed: "normal",
    receipt: "refund-test",
    createdAt: 1_700_000_001,
  });
});

test("verifies webhook HMAC, deduplicates events, and ignores unsupported events", async () => {
  const body = webhookBody("payment.captured");
  const signature = razorpaySignature(body);
  const first = await razorpayProvider.handleRazorpayWebhookEvent(
    webhookRequest(body, signature, "evt_razorpay_duplicate")
  );
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {
    received: true,
    eventId: "evt_razorpay_duplicate",
    event: "payment.captured",
    duplicate: false,
  });

  const duplicate = await razorpayProvider.handleRazorpayWebhookEvent(
    webhookRequest(body, signature, "evt_razorpay_duplicate")
  );
  assert.deepEqual(await duplicate.json(), {
    received: true,
    eventId: "evt_razorpay_duplicate",
    event: "payment.captured",
    duplicate: true,
  });
  assert.equal(storeModule.store().listPluginWebhookEvents("razorpay").length, 1);

  const unsupportedBody = webhookBody("subscription.activated");
  const unsupported = await razorpayProvider.handleRazorpayWebhookEvent(
    webhookRequest(unsupportedBody, razorpaySignature(unsupportedBody), "evt_unsupported")
  );
  assert.deepEqual(await unsupported.json(), {
    received: true,
    eventId: "evt_unsupported",
    event: "subscription.activated",
    ignored: true,
  });
  assert.equal(storeModule.store().listPluginWebhookEvents("razorpay").length, 1);
});

test("rejects missing and invalid webhook signatures", async () => {
  const body = webhookBody("payment.captured");
  await assert.rejects(
    () => razorpayProvider.handleRazorpayWebhookEvent(webhookRequest(body)),
    (error: unknown) => error instanceof LabError && error.status === 400
  );
  await assert.rejects(
    () => razorpayProvider.handleRazorpayWebhookEvent(webhookRequest(body, "invalid")),
    (error: unknown) => error instanceof LabError && error.status === 400
  );
});

test("maps API errors and redacts Razorpay credentials from errors and logs", async () => {
  shouldReturnApiError = true;
  await assert.rejects(
    () => executorModule.invokeTool("razorpay.fetch_payment", { paymentId: "pay_test1" }),
    (error: unknown) => {
      assert.ok(error instanceof LabError);
      assert.equal(error.code, "AUTH_FAILED");
      assert.ok(!`${error.message} ${error.detail ?? ""}`.includes(keyId));
      assert.ok(!`${error.message} ${error.detail ?? ""}`.includes(keySecret));
      return true;
    }
  );

  const auditLog = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditLog.includes(keyId));
  assert.ok(!auditLog.includes(keySecret));
});
