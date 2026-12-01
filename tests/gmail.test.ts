import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LabError } from "../src/server/errors";

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REDIRECT_URI = "http://localhost:5174/api/plugins/oauth/callback";
const ACCESS_TOKEN = "mock-gmail-access-token";
const SECRET_BODY = "PRIVATE MESSAGE BODY 5521";
const SECRET_HEADER = "Authentication-Results SECRET AUTH HEADER 9931";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  googleRedirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
};

interface GmailCall {
  url: URL;
  method: string;
  authorization: string | null;
}

let dataDir: string;
let gmailCalls: GmailCall[];
let gmailResponder: (url: URL, init?: RequestInit) => Response | Promise<Response>;
let storeModule: typeof import("../src/server/store");
let configModule: typeof import("../src/server/plugins/oauth/config");
let providersModule: typeof import("../src/server/plugins/providers");
let registryModule: typeof import("../src/server/plugins/registry");
let executorModule: typeof import("../src/server/plugins/executor");
let routesModule: typeof import("../src/server/routes/plugins");
let oauthTokenModule: typeof import("../src/server/plugins/oauth/tokens");
let tokenStoreModule: typeof import("../src/server/plugins/token-store");

globalThis.fetch = (input, init) => {
  const url = new URL(String(input));
  if (url.href.startsWith(TOKEN_ENDPOINT)) {
    return Response.json({
      access_token: ACCESS_TOKEN,
      refresh_token: "mock-gmail-refresh-token",
      expires_in: 3600,
      scope: configModule.GMAIL_SCOPES.readonly,
      token_type: "Bearer",
    });
  }
  if (url.href.startsWith(GMAIL_BASE)) {
    gmailCalls.push({
      url,
      method: init?.method ?? "GET",
      authorization: ((init?.headers as Record<string, string> | undefined) ?? {}).Authorization ?? null,
    });
    return gmailResponder(url, init);
  }
  throw new Error(`Unexpected mocked fetch to ${url.href}`);
};

function request(url: string, cookie?: string): Request {
  return new Request(`http://localhost:5174${url}`, {
    headers: cookie ? { cookie } : undefined,
  });
}

async function connectGmail(): Promise<void> {
  const start = await routesModule.oauthStartGET(request("/api/plugins/gmail/oauth/start"), {
    params: Promise.resolve({ id: "gmail" }),
  });
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const callback = await routesModule.oauthCallbackGET(
    request(`/api/plugins/oauth/callback?code=mock-gmail-code&state=${state}`, `nexuss_oauth_state=${state}`)
  );
  assert.match(callback.headers.get("Location")!, /oauth=connected&plugin=gmail/);
}

async function assertInvalid(toolId: string, input: Record<string, unknown>): Promise<void> {
  await assert.rejects(
    () => executorModule.invokeTool(toolId, input),
    (error: unknown) => error instanceof LabError && error.code === "INVALID_REQUEST" && error.status === 400
  );
}

function listResponse() {
  return {
    messages: [
      { id: "msg_001", threadId: "thread_001" },
      { id: "msg_002", threadId: "thread_002" },
    ],
    nextPageToken: "token-2",
    resultSizeEstimate: 42,
  };
}

function messageResponse() {
  return {
    id: "msg_001",
    threadId: "thread_001",
    labelIds: ["INBOX", "UNREAD"],
    internalDate: "1764496800000",
    snippet: "Quarterly update",
    sizeEstimate: 2048,
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "Subject", value: "Quarterly update" },
        { name: "From", value: "manager@example.com" },
        { name: "To", value: "lab@example.com" },
        { name: "Date", value: "Mon, 30 Nov 2026 10:00:00 +0000" },
        { name: "Authentication-Results", value: SECRET_HEADER },
        { name: "Received", value: "SECRET RECEIVED HEADER 4471" },
      ],
      parts: [
        { mimeType: "text/html", body: { data: Buffer.from("<p>HTML SECRET 1188</p>").toString("base64url") } },
        { mimeType: "text/plain", body: { data: Buffer.from(SECRET_BODY, "utf8").toString("base64url") } },
      ],
    },
  };
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-gmail-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.NODE_ENV = "test";
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 23).toString("base64");
  process.env.GOOGLE_CLIENT_ID = "mock-google-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "mock-google-client-secret";
  process.env.GOOGLE_OAUTH_REDIRECT_URI = REDIRECT_URI;
  [
    storeModule,
    configModule,
    providersModule,
    registryModule,
    executorModule,
    routesModule,
    oauthTokenModule,
    tokenStoreModule,
  ] = await Promise.all([
    import("../src/server/store"),
    import("../src/server/plugins/oauth/config"),
    import("../src/server/plugins/providers"),
    import("../src/server/plugins/registry"),
    import("../src/server/plugins/executor"),
    import("../src/server/routes/plugins"),
    import("../src/server/plugins/oauth/tokens"),
    import("../src/server/plugins/token-store"),
  ]);
  providersModule.registerAllProviders();
});

beforeEach(() => {
  storeModule.resetStoreForTests();
  gmailCalls = [];
  gmailResponder = () => Response.json({ messages: [], resultSizeEstimate: 0 });
});

after(async () => {
  globalThis.fetch = originalFetch;
  storeModule?.resetStoreForTests();
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore("LAB_DATA_DIR", originalEnvironment.labDataDir);
  restore("PLUGIN_ENCRYPTION_KEY", originalEnvironment.encryptionKey);
  restore("NODE_ENV", originalEnvironment.nodeEnv);
  restore("GOOGLE_CLIENT_ID", originalEnvironment.googleClientId);
  restore("GOOGLE_CLIENT_SECRET", originalEnvironment.googleClientSecret);
  restore("GOOGLE_OAUTH_REDIRECT_URI", originalEnvironment.googleRedirectUri);
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test("registers Gmail without changing Google Drive or Google Sheets tools", async () => {
  const plugin = registryModule.getPlugin("gmail");
  assert.ok(plugin);
  assert.equal(plugin.name, "Gmail");
  assert.equal(plugin.auth, "oauth");
  assert.deepEqual(plugin.scopes, [configModule.GMAIL_SCOPES.readonly]);
  assert.deepEqual(
    plugin.tools.map((tool) => tool.id),
    ["gmail.list_messages", "gmail.get_message"]
  );
  assert.ok(plugin.tools.every((tool) => tool.classification === "read"));
  assert.ok(!plugin.tools.some((tool) => /send|draft|delete|archive|label|trash|modify/.test(tool.id)));

  assert.deepEqual(
    registryModule.getPlugin("google_drive")?.tools.map((tool) => tool.id),
    ["google_drive.search_files", "google_drive.get_file_metadata", "google_drive.read_file"]
  );
  assert.deepEqual(
    registryModule.getPlugin("google_sheets")?.tools.map((tool) => tool.id),
    ["google_sheets.get_spreadsheet_metadata", "google_sheets.read_range"]
  );

  const response = await routesModule.pluginsGET(request("/api/plugins"));
  const body = (await response.json()) as {
    plugins: Array<{ id: string; status: string; auth: string }>;
  };
  assert.equal(body.plugins.find((entry) => entry.id === "gmail")?.status, "disconnected");
  assert.equal(body.plugins.find((entry) => entry.id === "gmail")?.auth, "oauth");
});

test("enforces the read-only Gmail scope before issuing API requests", async () => {
  assert.deepEqual(configModule.OAUTH_PLUGINS.gmail.defaultScopes, [configModule.GMAIL_SCOPES.readonly]);
  assert.deepEqual(configModule.OAUTH_PLUGINS.gmail.allowedScopes, [configModule.GMAIL_SCOPES.readonly]);

  await connectGmail();
  assert.equal(oauthTokenModule.loadOAuthToken("gmail")?.scope, configModule.GMAIL_SCOPES.readonly);

  tokenStoreModule.saveToken(
    "gmail",
    JSON.stringify({
      provider: "google",
      access_token: "mock-wrong-scope-token",
      expires_at: null,
      scope: "https://www.googleapis.com/auth/gmail.modify",
      token_type: "Bearer",
      issued_at: Date.now(),
    })
  );
  gmailCalls = [];
  await assert.rejects(
    () => executorModule.invokeTool("gmail.list_messages", {}),
    (error: unknown) => error instanceof LabError && error.code === "AUTH_FAILED" && error.status === 403
  );
  assert.equal(gmailCalls.length, 0);
});

test("list_messages builds a bounded official request and returns only message IDs", async () => {
  await connectGmail();
  gmailResponder = () => Response.json(listResponse());

  const result = (await executorModule.invokeTool("gmail.list_messages", {
    maxResults: 10,
    pageToken: "token-1",
    q: "label:inbox newer_than:7d",
  })) as {
    status: string;
    result: {
      messages: Array<{ id: string; threadId: string | null }>;
      nextPageToken: string | null;
      resultSizeEstimate: number | null;
      count: number;
    };
  };
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result.messages, [
    { id: "msg_001", threadId: "thread_001" },
    { id: "msg_002", threadId: "thread_002" },
  ]);
  assert.equal(result.result.nextPageToken, "token-2");
  assert.equal(result.result.resultSizeEstimate, 42);
  assert.equal(result.result.count, 2);
  assert.equal(gmailCalls.length, 1);
  assert.equal(gmailCalls[0].url.origin, "https://gmail.googleapis.com");
  assert.equal(gmailCalls[0].url.pathname, "/gmail/v1/users/me/messages");
  assert.equal(gmailCalls[0].url.searchParams.get("maxResults"), "10");
  assert.equal(gmailCalls[0].url.searchParams.get("pageToken"), "token-1");
  assert.equal(gmailCalls[0].url.searchParams.get("q"), "label:inbox newer_than:7d");
  assert.match(gmailCalls[0].url.searchParams.get("fields") ?? "", /messages\(id,threadId\)/);
  assert.equal(gmailCalls[0].authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.ok(!JSON.stringify(result.result).includes("snippet"));
  assert.ok(!JSON.stringify(result.result).includes("headers"));
});

test("get_message returns sanitized headers and a bounded plain-text body", async () => {
  await connectGmail();
  gmailResponder = () => Response.json(messageResponse());

  const result = (await executorModule.invokeTool("gmail.get_message", { messageId: "msg_001" })) as {
    status: string;
    result: {
      id: string;
      threadId: string;
      labelIds: string[];
      internalDate: string;
      snippet: string;
      headers: Record<string, string>;
      bodyText: string;
      sizeEstimate: number;
    };
  };
  assert.equal(result.status, "completed");
  assert.equal(result.result.id, "msg_001");
  assert.equal(result.result.threadId, "thread_001");
  assert.deepEqual(result.result.labelIds, ["INBOX", "UNREAD"]);
  assert.equal(result.result.internalDate, "1764496800000");
  assert.equal(result.result.snippet, "Quarterly update");
  assert.deepEqual(Object.keys(result.result.headers).sort(), ["date", "from", "subject", "to"]);
  assert.equal(result.result.headers.subject, "Quarterly update");
  assert.equal(result.result.bodyText, SECRET_BODY);
  assert.equal(result.result.sizeEstimate, 2048);
  assert.equal(gmailCalls.length, 1);
  assert.equal(
    decodeURIComponent(gmailCalls[0].url.pathname),
    "/gmail/v1/users/me/messages/msg_001"
  );
  assert.equal(gmailCalls[0].url.searchParams.get("format"), "full");
});

test("invalid inputs are rejected before any API request", async () => {
  await assertInvalid("gmail.get_message", {});
  await assertInvalid("gmail.get_message", { messageId: "../secret" });
  await assertInvalid("gmail.list_messages", { maxResults: 0 });
  await assertInvalid("gmail.list_messages", { maxResults: 101 });
  await assertInvalid("gmail.list_messages", { maxResults: 1.5 });
  await assertInvalid("gmail.list_messages", { pageToken: "bad token!" });
  await assertInvalid("gmail.list_messages", { q: "line\nbreak" });
  await assertInvalid("gmail.list_messages", { q: "x".repeat(501) });
  await assertInvalid("gmail.list_messages", { unexpected: true });
  assert.equal(gmailCalls.length, 0);
});

test("pagination, body, and response limits are enforced", async () => {
  await connectGmail();
  gmailResponder = () =>
    Response.json({
      messages: Array.from({ length: 101 }, (_, index) => ({
        id: `msg_${String(index).padStart(3, "0")}`,
        threadId: `thread_${index}`,
      })),
    });
  await assert.rejects(
    () => executorModule.invokeTool("gmail.list_messages", { maxResults: 100 }),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );

  gmailResponder = () => Response.json({ messages: [{ id: "x".repeat(1024 * 1024 + 1) }] });
  await assert.rejects(
    () => executorModule.invokeTool("gmail.list_messages", {}),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );

  gmailResponder = () =>
    Response.json({
      id: "msg_001",
      payload: {
        mimeType: "text/plain",
        body: { data: "A".repeat(64_010) },
      },
    });
  await assert.rejects(
    () => executorModule.invokeTool("gmail.get_message", { messageId: "msg_001" }),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );
  assert.equal(gmailCalls.length, 3);
});

test("Gmail API errors are mapped safely without leaking query or content", async () => {
  await connectGmail();
  gmailCalls = [];
  gmailResponder = () =>
    Response.json(
      {
        error: {
          code: 403,
          message: `query matched ${SECRET_BODY} and ${SECRET_HEADER}`,
          errors: [{ reason: "forbidden" }],
        },
      },
      { status: 403 }
    );

  const error = await executorModule
    .invokeTool("gmail.list_messages", { q: SECRET_BODY })
    .catch((e: unknown) => e);
  assert.ok(error instanceof LabError);
  assert.equal(error.code, "PERMISSION_REJECTED");
  assert.equal(error.status, 403);
  assert.ok(!error.message.includes(SECRET_BODY));
  assert.ok(!error.message.includes(SECRET_HEADER));
  assert.ok(!(error.detail ?? "").includes(SECRET_BODY));
  assert.ok(!(error.detail ?? "").includes(SECRET_HEADER));

  gmailResponder = () =>
    Response.json({ error: { code: 404, errors: [{ reason: "notFound" }] } }, { status: 404 });
  await assert.rejects(
    () => executorModule.invokeTool("gmail.get_message", { messageId: "missing" }),
    (error: unknown) => error instanceof LabError && error.status === 404
  );
});

test("redacts sensitive message content and tokens from audit logs", async () => {
  await connectGmail();
  gmailResponder = () => Response.json(messageResponse());
  await executorModule.invokeTool("gmail.get_message", { messageId: "msg_001" });

  gmailCalls = [];
  gmailResponder = () =>
    Response.json({ error: { code: 403, message: SECRET_HEADER, errors: [{ reason: "forbidden" }] } }, { status: 403 });
  await executorModule
    .invokeTool("gmail.get_message", { messageId: "msg_001" })
    .catch(() => undefined);

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(SECRET_BODY));
  assert.ok(!auditText.includes(SECRET_HEADER));
  assert.ok(!auditText.includes("HTML SECRET"));
  assert.ok(!auditText.includes(ACCESS_TOKEN));
});
