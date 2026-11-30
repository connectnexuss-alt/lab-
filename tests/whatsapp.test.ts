import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handleWebhookEvent } from "../src/server/plugins/providers/whatsapp";

test("rejects WhatsApp webhook requests when the app secret is missing", async () => {
  const previousSecret = process.env.WHATSAPP_APP_SECRET;
  const previousDataDir = process.env.LAB_DATA_DIR;
  const previousNodeEnv = process.env.NODE_ENV;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-whatsapp-test-"));

  delete process.env.WHATSAPP_APP_SECRET;
  process.env.LAB_DATA_DIR = dataDir;
  process.env.NODE_ENV = "test";

  try {
    const response = await handleWebhookEvent(
      new Request("http://nexuss.test/api/plugins/whatsapp/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: [] }),
      })
    );
    assert.equal(response.status, 403);
  } finally {
    if (previousSecret === undefined) delete process.env.WHATSAPP_APP_SECRET;
    else process.env.WHATSAPP_APP_SECRET = previousSecret;
    if (previousDataDir === undefined) delete process.env.LAB_DATA_DIR;
    else process.env.LAB_DATA_DIR = previousDataDir;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    await rm(dataDir, { recursive: true, force: true });
  }
});
