import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Stripe from "stripe";
import { LabError } from "../src/server/errors";

const stripeApiKey = "sk_test_nexuss_mock_key";
const stripeWebhookSecret = "whsec_nexuss_mock_secret";
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
};

let dataDir: string;
let storeModule: typeof import("../src/server/store");
let providersModule: typeof import("../src/server/plugins/providers");
let registryModule: typeof import("../src/server/plugins/registry");
let executorModule: typeof import("../src/server/plugins/executor");
let routesModule: typeof import("../src/server/routes/plugins");
let stripeProvider: typeof import("../src/server/plugins/providers/stripe");

let calls: Array<{ resource: string; args: unknown[] }> = [];
let mockError: Error | undefined;
let restoreMocks: Array<() => void> = [];

const stripeProbe = new Stripe(stripeApiKey);

function mockResourceMethod(
  resource: object,
  methodName: string,
  handler: (...args: unknown[]) => unknown
): () => void {
  const prototype = Object.getPrototypeOf(resource) as object;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, methodName);
  Object.defineProperty(prototype, methodName, {
    configurable: true,
    writable: true,
    value: handler,
  });
  return () => {
    if (descriptor) Object.defineProperty(prototype, methodName, descriptor);
    else Reflect.deleteProperty(prototype, methodName);
  };
}

function resetStripeMocks(): void {
  for (const restore of restoreMocks) restore();
  restoreMocks = [];
  calls = [];
  mockError = undefined;

  restoreMocks.push(
    mockResourceMethod(stripeProbe.checkout.sessions, "create", async (...args) => {
      calls.push({ resource: "checkout.sessions.create", args });
      if (mockError) throw mockError;
      return {
        id: "cs_test_mock",
        url: "https://checkout.stripe.test/session",
        status: "open",
        payment_status: "unpaid",
        amount_total: 2500,
        currency: "usd",
      };
    }),
    mockResourceMethod(stripeProbe.paymentIntents, "retrieve", async (...args) => {
      calls.push({ resource: "paymentIntents.retrieve", args });
      if (mockError) throw mockError;
      return {
        id: String(args[0]),
        amount: 2500,
        amount_received: 2500,
        currency: "usd",
        status: "succeeded",
        created: 1_700_000_000,
        description: null,
        livemode: false,
        payment_method_types: ["card"],
      };
    }),
    mockResourceMethod(stripeProbe.paymentIntents, "list", async (...args) => {
      calls.push({ resource: "paymentIntents.list", args });
      if (mockError) throw mockError;
      return {
        data: [
          {
            id: "pi_test_first",
            amount: 2500,
            amount_received: 2500,
            currency: "usd",
            status: "succeeded",
            created: 1_700_000_000,
            description: null,
            livemode: false,
            payment_method_types: ["card"],
          },
        ],
        has_more: true,
      };
    }),
    mockResourceMethod(stripeProbe.refunds, "create", async (...args) => {
      calls.push({ resource: "refunds.create", args });
      if (mockError) throw mockError;
      return {
        id: "re_test_mock",
        payment_intent: "pi_test_first",
        charge: "ch_test_mock",
        amount: 500,
        currency: "usd",
        status: "succeeded",
        created: 1_700_000_001,
        reason: null,
      };
    })
  );
}

async function connectStripe(token = stripeApiKey): Promise<Response> {
  return routesModule.connectPOST(
    new Request("http://nexuss.test/api/plugins/stripe/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }),
    { params: Promise.resolve({ id: "stripe" }) }
  );
}

function stripeEvent(eventId: string, type: string): string {
  return JSON.stringify({
    id: eventId,
    object: "event",
    type,
    created: 1_700_000_000,
    livemode: false,
    data: {
      object: {
        id: "pi_test_first",
        object: "payment_intent",
        amount: 2500,
        amount_received: 2500,
        currency: "usd",
        status: "succeeded",
      },
    },
  });
}

function stripeSignature(rawBody: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", stripeWebhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

function webhookRequest(rawBody: string, signature?: string): Request {
  return new Request("http://nexuss.test/api/plugins/stripe/webhook", {
    method: "POST",
    headers: signature ? { "stripe-signature": signature } : {},
    body: rawBody,
  });
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-stripe-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.NODE_ENV = "test";
  process.env.STRIPE_WEBHOOK_SECRET = stripeWebhookSecret;
  [storeModule, providersModule, registryModule, executorModule, routesModule, stripeProvider] =
    await Promise.all([
      import("../src/server/store"),
      import("../src/server/plugins/providers"),
      import("../src/server/plugins/registry"),
      import("../src/server/plugins/executor"),
      import("../src/server/routes/plugins"),
      import("../src/server/plugins/providers/stripe"),
    ]);
  providersModule.registerAllProviders();
});

beforeEach(async () => {
  storeModule.resetStoreForTests();
  resetStripeMocks();
  const response = await connectStripe();
  assert.equal(response.status, 200);
});

after(async () => {
  for (const restore of restoreMocks) restore();
  storeModule.resetStoreForTests();
  if (originalEnvironment.labDataDir === undefined) delete process.env.LAB_DATA_DIR;
  else process.env.LAB_DATA_DIR = originalEnvironment.labDataDir;
  if (originalEnvironment.encryptionKey === undefined) delete process.env.PLUGIN_ENCRYPTION_KEY;
  else process.env.PLUGIN_ENCRYPTION_KEY = originalEnvironment.encryptionKey;
  if (originalEnvironment.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment.nodeEnv;
  if (originalEnvironment.webhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = originalEnvironment.webhookSecret;
  await rm(dataDir, { recursive: true, force: true });
});

test("validates Stripe credentials and stores connected credentials encrypted", async () => {
  const row = storeModule.store().getPluginToken("stripe");
  assert.ok(row);
  assert.ok(!row.ciphertext.includes(stripeApiKey));

  await connectStripe("pk_test_not_a_secret_key");
  await assert.rejects(
    () => executorModule.invokeTool("stripe.retrieve_payment", { paymentId: "pi_test_first" }),
    (error: unknown) => {
      assert.ok(error instanceof LabError);
      assert.equal(error.code, "AUTH_FAILED");
      return true;
    }
  );
  assert.equal(calls.length, 0);

  await connectStripe();
  await routesModule.disconnectPOST(
    new Request("http://nexuss.test/api/plugins/stripe/disconnect", { method: "POST" }),
    { params: Promise.resolve({ id: "stripe" }) }
  );
  await assert.rejects(
    () => executorModule.invokeTool("stripe.retrieve_payment", { paymentId: "pi_test_first" }),
    (error: unknown) => {
      assert.ok(error instanceof LabError);
      assert.equal(error.code, "NOT_CONNECTED");
      return true;
    }
  );
});

test("retrieves and paginates payments through mocked Stripe responses", async () => {
  const retrieved = await executorModule.invokeTool("stripe.retrieve_payment", {
    paymentId: "pi_test_first",
  });
  assert.equal(retrieved.status, "completed");
  if (retrieved.status !== "completed") assert.fail("Payment retrieval should complete immediately.");
  assert.equal((retrieved.result as { id: string }).id, "pi_test_first");

  const listed = await executorModule.invokeTool("stripe.list_recent_payments", {
    limit: 1,
    startingAfter: "pi_test_cursor",
  });
  assert.equal(listed.status, "completed");
  if (listed.status !== "completed") assert.fail("Payment listing should complete immediately.");
  assert.deepEqual(listed.result, {
    payments: [
      {
        id: "pi_test_first",
        type: "payment_intent",
        amount: 2500,
        amountReceived: 2500,
        currency: "usd",
        status: "succeeded",
        created: 1_700_000_000,
        description: null,
        livemode: false,
        paymentMethodTypes: ["card"],
      },
    ],
    hasMore: true,
    nextCursor: "pi_test_first",
  });
  assert.deepEqual(calls.map((call) => call.resource), [
    "paymentIntents.retrieve",
    "paymentIntents.list",
  ]);
  assert.deepEqual(calls[1].args[0], { limit: 1, starting_after: "pi_test_cursor" });
});

test("holds checkout and refund writes until approval, then returns mocked responses", async () => {
  const checkout = await executorModule.invokeTool("stripe.create_checkout_session", {
    productName: "Mock product",
    amount: 2500,
    currency: "USD",
    successUrl: "https://merchant.example/success",
    cancelUrl: "https://merchant.example/cancel",
  });
  assert.equal(checkout.status, "approval_required");
  assert.equal(calls.length, 0);
  if (checkout.status !== "approval_required") assert.fail("Checkout creation must require approval.");
  const checkoutResult = await executorModule.decideApproval(checkout.approvalId, true);
  assert.equal(checkoutResult.status, "completed");
  assert.deepEqual(checkoutResult.result, {
    sessionId: "cs_test_mock",
    checkoutUrl: "https://checkout.stripe.test/session",
    status: "open",
    paymentStatus: "unpaid",
    amountTotal: 2500,
    currency: "usd",
  });
  assert.deepEqual(calls[0].args[0], {
    mode: "payment",
    line_items: [
      {
        price_data: {
          currency: "usd",
          unit_amount: 2500,
          product_data: { name: "Mock product" },
        },
        quantity: 1,
      },
    ],
    success_url: "https://merchant.example/success",
    cancel_url: "https://merchant.example/cancel",
  });

  const refund = await executorModule.invokeTool("stripe.refund_payment", {
    paymentId: "pi_test_first",
    amount: 500,
  });
  assert.equal(refund.status, "approval_required");
  assert.equal(calls.length, 1);
  if (refund.status !== "approval_required") assert.fail("Refund creation must require approval.");
  const refundResult = await executorModule.decideApproval(refund.approvalId, true);
  assert.equal(refundResult.status, "completed");
  assert.deepEqual(refundResult.result, {
    refundId: "re_test_mock",
    paymentIntentId: "pi_test_first",
    chargeId: "ch_test_mock",
    amount: 500,
    currency: "usd",
    status: "succeeded",
    created: 1_700_000_001,
    reason: null,
  });
  assert.deepEqual(calls[1].args[0], { payment_intent: "pi_test_first", amount: 500 });
});

test("verifies webhook signatures, deduplicates events, and ignores unsupported events", async () => {
  const eventBody = stripeEvent("evt_test_duplicate", "payment_intent.succeeded");
  const signature = stripeSignature(eventBody);
  const firstResponse = await stripeProvider.handleStripeWebhookEvent(
    webhookRequest(eventBody, signature)
  );
  assert.equal(firstResponse.status, 200);
  assert.deepEqual(await firstResponse.json(), {
    received: true,
    eventId: "evt_test_duplicate",
    type: "payment_intent.succeeded",
    duplicate: false,
  });

  const duplicateResponse = await stripeProvider.handleStripeWebhookEvent(
    webhookRequest(eventBody, signature)
  );
  assert.deepEqual(await duplicateResponse.json(), {
    received: true,
    eventId: "evt_test_duplicate",
    type: "payment_intent.succeeded",
    duplicate: true,
  });
  assert.equal(storeModule.store().listPluginWebhookEvents("stripe").length, 1);

  const unsupportedBody = stripeEvent("evt_test_unsupported", "customer.created");
  const unsupported = await stripeProvider.handleStripeWebhookEvent(
    webhookRequest(unsupportedBody, stripeSignature(unsupportedBody))
  );
  assert.deepEqual(await unsupported.json(), {
    received: true,
    eventId: "evt_test_unsupported",
    type: "customer.created",
    ignored: true,
  });
  assert.equal(storeModule.store().listPluginWebhookEvents("stripe").length, 1);
});

test("rejects missing and invalid webhook signatures", async () => {
  const body = stripeEvent("evt_test_signature", "payment_intent.succeeded");
  await assert.rejects(
    () => stripeProvider.handleStripeWebhookEvent(webhookRequest(body)),
    (error: unknown) => error instanceof LabError && error.status === 400
  );
  await assert.rejects(
    () => stripeProvider.handleStripeWebhookEvent(webhookRequest(body, "t=1,v1=invalid")),
    (error: unknown) => error instanceof LabError && error.status === 400
  );
});

test("maps Stripe API errors and redacts secret keys from errors and logs", async () => {
  mockError = new Stripe.errors.StripeAuthenticationError({
    message: `Invalid API key ${stripeApiKey}`,
  });

  await assert.rejects(
    () => executorModule.invokeTool("stripe.retrieve_payment", { paymentId: "pi_test_first" }),
    (error: unknown) => {
      assert.ok(error instanceof LabError);
      assert.equal(error.code, "AUTH_FAILED");
      assert.ok(!`${error.message} ${error.detail ?? ""}`.includes(stripeApiKey));
      return true;
    }
  );

  const auditLog = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditLog.includes(stripeApiKey));
});
