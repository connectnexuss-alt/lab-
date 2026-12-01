import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LabError } from "../src/server/errors";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const TOKEN_PREFIX = "https://login.microsoftonline.com/";
const REDIRECT_URI = "http://localhost:5174/api/plugins/oauth/callback";
const ACCESS_TOKEN = "mock-outlook-access-token";
const SECRET_BODY = "PRIVATE OUTLOOK BODY 8821";
const SECRET_HEADER = "SENSITIVE HEADER VALUE 9931";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  microsoftTenant: process.env.MICROSOFT_OAUTH_TENANT,
  microsoftClientId: process.env.MICROSOFT_CLIENT_ID,
  microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET,
  microsoftRedirectUri: process.env.MICROSOFT_OAUTH_REDIRECT_URI,
};

interface GraphCall {
  url: URL;
  method: string;
  authorization: string | null;
  prefer: string | null;
}

let dataDir: string;
let graphCalls: GraphCall[];
let graphResponder: (url: URL, init?: RequestInit) => Response | Promise<Response>;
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
  if (url.href.startsWith(TOKEN_PREFIX)) {
    return Response.json({
      access_token: ACCESS_TOKEN,
      refresh_token: "mock-outlook-refresh-token",
      expires_in: 3600,
      scope: "offline_access https%3A%2F%2Fgraph.microsoft.com%2FMail.Read",
      token_type: "Bearer",
    });
  }
  if (url.href.startsWith(GRAPH_BASE)) {
    const headers = (init?.headers as Record<string, string> | undefined) ?? {};
    graphCalls.push({
      url,
      method: init?.method ?? "GET",
      authorization: headers.Authorization ?? null,
      prefer: headers.Prefer ?? null,
    });
    return graphResponder(url, init);
  }
  throw new Error(`Unexpected mocked fetch to ${url.href}`);
};

function request(url: string, cookie?: string): Request {
  return new Request(`http://localhost:5174${url}`, {
    headers: cookie ? { cookie } : undefined,
  });
}

async function connectOutlook(): Promise<void> {
  const start = await routesModule.oauthStartGET(request("/api/plugins/outlook/oauth/start"), {
    params: Promise.resolve({ id: "outlook" }),
  });
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const callback = await routesModule.oauthCallbackGET(
    request(`/api/plugins/oauth/callback?code=mock-outlook-code&state=${state}`, `nexuss_oauth_state=${state}`)
  );
  assert.match(callback.headers.get("Location")!, /oauth=connected&plugin=outlook/);
}

async function assertInvalid(toolId: string, input: Record<string, unknown>): Promise<void> {
  await assert.rejects(
    () => executorModule.invokeTool(toolId, input),
    (error: unknown) => error instanceof LabError && error.code === "INVALID_REQUEST" && error.status === 400
  );
}

function messageListResponse() {
  return {
    "@odata.nextLink": `${GRAPH_BASE}/me/messages?$skiptoken=abc123&$top=10`,
    value: [
      {
        id: "msg+001/AA==",
        parentFolderId: "inbox",
        receivedDateTime: "2026-11-30T10:00:00Z",
      },
      {
        id: "msg_002",
        parentFolderId: "archive",
        receivedDateTime: "2026-11-29T09:00:00Z",
      },
    ],
  };
}

function folderListResponse() {
  return {
    "@odata.nextLink": `${GRAPH_BASE}/me/mailFolders?$skiptoken=folder123&$top=10`,
    value: [
      {
        id: "inbox",
        displayName: "Inbox",
        childFolderCount: 2,
        totalItemCount: 120,
        unreadItemCount: 4,
        isHidden: false,
      },
      {
        id: "archive",
        displayName: "Archive",
        childFolderCount: 0,
        totalItemCount: 900,
        unreadItemCount: 0,
        isHidden: false,
      },
    ],
  };
}

function messageDetailResponse() {
  return {
    id: "msg+001/AA==",
    parentFolderId: "inbox",
    receivedDateTime: "2026-11-30T10:00:00Z",
    subject: "Quarterly plan SECRET SUBJECT 7712",
    bodyPreview: "Preview SECRET PREVIEW 3312",
    body: {
      contentType: "html",
      content: `<p>${SECRET_BODY}</p><br><span>${SECRET_HEADER}</span>`,
    },
    hasAttachments: false,
    internetMessageHeaders: [{ name: "X-Internal-Secret", value: SECRET_HEADER }],
  };
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-outlook-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.NODE_ENV = "test";
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 31).toString("base64");
  process.env.MICROSOFT_OAUTH_TENANT = "common";
  process.env.MICROSOFT_CLIENT_ID = "mock-microsoft-client-id";
  process.env.MICROSOFT_CLIENT_SECRET = "mock-microsoft-client-secret";
  process.env.MICROSOFT_OAUTH_REDIRECT_URI = REDIRECT_URI;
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
  graphCalls = [];
  graphResponder = () => Response.json({ value: [] });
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
  restore("MICROSOFT_OAUTH_TENANT", originalEnvironment.microsoftTenant);
  restore("MICROSOFT_CLIENT_ID", originalEnvironment.microsoftClientId);
  restore("MICROSOFT_CLIENT_SECRET", originalEnvironment.microsoftClientSecret);
  restore("MICROSOFT_OAUTH_REDIRECT_URI", originalEnvironment.microsoftRedirectUri);
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test("registers Outlook without changing Google provider tools", async () => {
  const plugin = registryModule.getPlugin("outlook");
  assert.ok(plugin);
  assert.equal(plugin.name, "Outlook");
  assert.equal(plugin.auth, "oauth");
  assert.deepEqual(plugin.scopes, [configModule.OUTLOOK_SCOPES.offlineAccess, configModule.OUTLOOK_SCOPES.mailRead]);
  assert.deepEqual(
    plugin.tools.map((tool) => tool.id),
    ["outlook.list_messages", "outlook.get_message", "outlook.list_mail_folders"]
  );
  assert.ok(plugin.tools.every((tool) => tool.classification === "read"));
  assert.ok(!plugin.tools.some((tool) => /send|draft|delete|move|update|modify|create/.test(tool.id)));

  assert.deepEqual(
    registryModule.getPlugin("google_drive")?.tools.map((tool) => tool.id),
    ["google_drive.search_files", "google_drive.get_file_metadata", "google_drive.read_file"]
  );
  assert.deepEqual(
    registryModule.getPlugin("google_sheets")?.tools.map((tool) => tool.id),
    ["google_sheets.get_spreadsheet_metadata", "google_sheets.read_range"]
  );
  assert.deepEqual(
    registryModule.getPlugin("gmail")?.tools.map((tool) => tool.id),
    ["gmail.list_messages", "gmail.get_message"]
  );

  const response = await routesModule.pluginsGET(request("/api/plugins"));
  const body = (await response.json()) as {
    plugins: Array<{ id: string; status: string; auth: string }>;
  };
  assert.equal(body.plugins.find((entry) => entry.id === "outlook")?.status, "disconnected");
  assert.equal(body.plugins.find((entry) => entry.id === "outlook")?.auth, "oauth");
});

test("enforces the delegated Mail.Read scope before issuing Graph requests", async () => {
  assert.deepEqual(configModule.OAUTH_PLUGINS.outlook.defaultScopes, [
    configModule.OUTLOOK_SCOPES.offlineAccess,
    configModule.OUTLOOK_SCOPES.mailRead,
  ]);
  assert.deepEqual(configModule.OAUTH_PLUGINS.outlook.allowedScopes, [
    configModule.OUTLOOK_SCOPES.offlineAccess,
    configModule.OUTLOOK_SCOPES.mailRead,
  ]);

  await connectOutlook();
  assert.equal(oauthTokenModule.loadOAuthToken("outlook")?.provider, "microsoft");
  assert.match(
    oauthTokenModule.loadOAuthToken("outlook")?.scope ?? "",
    /graph\.microsoft\.com%2FMail\.Read/i
  );

  tokenStoreModule.saveToken(
    "outlook",
    JSON.stringify({
      provider: "microsoft",
      access_token: "mock-wrong-scope-token",
      expires_at: null,
      scope: "https%3A%2F%2Fgraph.microsoft.com%2FMail.ReadBasic",
      token_type: "Bearer",
      issued_at: Date.now(),
    })
  );
  graphCalls = [];
  await assert.rejects(
    () => executorModule.invokeTool("outlook.list_messages", {}),
    (error: unknown) => error instanceof LabError && error.code === "AUTH_FAILED" && error.status === 403
  );
  assert.equal(graphCalls.length, 0);
});

test("list_messages builds a bounded official Graph request and follows official pagination", async () => {
  await connectOutlook();
  graphResponder = () => Response.json(messageListResponse());

  const first = (await executorModule.invokeTool("outlook.list_messages", { maxResults: 10 })) as {
    status: string;
    result: {
      items: Array<{ id: string; parentFolderId: string | null; receivedDateTime: string | null }>;
      nextPageToken: string | null;
      count: number;
    };
  };
  assert.equal(first.status, "completed");
  assert.deepEqual(first.result.items, [
    { id: "msg+001/AA==", parentFolderId: "inbox", receivedDateTime: "2026-11-30T10:00:00Z" },
    { id: "msg_002", parentFolderId: "archive", receivedDateTime: "2026-11-29T09:00:00Z" },
  ]);
  assert.equal(first.result.count, 2);
  assert.equal(first.result.nextPageToken, `${GRAPH_BASE}/me/messages?$skiptoken=abc123&$top=10`);
  assert.equal(graphCalls[0].url.origin, "https://graph.microsoft.com");
  assert.equal(graphCalls[0].url.pathname, "/v1.0/me/messages");
  assert.equal(graphCalls[0].url.searchParams.get("$top"), "10");
  assert.equal(graphCalls[0].url.searchParams.get("$select"), "id,parentFolderId,receivedDateTime");
  assert.equal(graphCalls[0].authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.ok(!JSON.stringify(first.result).includes("body"));
  assert.ok(!JSON.stringify(first.result).includes("subject"));

  graphResponder = () => Response.json({ value: [{ id: "msg_003" }] });
  await executorModule.invokeTool("outlook.list_messages", {
    maxResults: 10,
    pageToken: first.result.nextPageToken!,
  });
  assert.equal(graphCalls.length, 2);
  assert.equal(graphCalls[1].url.pathname, "/v1.0/me/messages");
  assert.equal(graphCalls[1].url.searchParams.get("$skiptoken"), "abc123");
  assert.equal(graphCalls[1].url.searchParams.get("$top"), "10");
});

test("get_message returns sanitized body content and drops unrequested headers", async () => {
  await connectOutlook();
  graphResponder = () => Response.json(messageDetailResponse());

  const result = (await executorModule.invokeTool("outlook.get_message", {
    messageId: "msg+001/AA==",
  })) as {
    status: string;
    result: {
      id: string;
      parentFolderId: string;
      subject: string;
      bodyPreview: string;
      bodyText: string;
      hasAttachments: boolean;
    };
  };
  assert.equal(result.status, "completed");
  assert.equal(result.result.id, "msg+001/AA==");
  assert.equal(result.result.parentFolderId, "inbox");
  assert.equal(result.result.subject, "Quarterly plan SECRET SUBJECT 7712");
  assert.ok(result.result.bodyText.includes(SECRET_BODY));
  assert.ok(result.result.bodyText.includes(SECRET_HEADER));
  assert.ok(!result.result.bodyText.includes("<p>"));
  assert.equal(result.result.hasAttachments, false);
  assert.ok(!("internetMessageHeaders" in result.result));
  assert.ok(!JSON.stringify(result.result).includes("X-Internal-Secret"));
  assert.equal(graphCalls.length, 1);
  assert.equal(
    decodeURIComponent(graphCalls[0].url.pathname),
    "/v1.0/me/messages/msg+001/AA=="
  );
  assert.equal(graphCalls[0].url.searchParams.get("$select"), "id,parentFolderId,receivedDateTime,subject,bodyPreview,body,hasAttachments");
  assert.equal(graphCalls[0].prefer, 'outlook.body-content-type="text"');
});

test("list_mail_folders returns bounded folder summaries", async () => {
  await connectOutlook();
  graphResponder = () => Response.json(folderListResponse());

  const result = (await executorModule.invokeTool("outlook.list_mail_folders", { maxResults: 10 })) as {
    status: string;
    result: {
      items: Array<{
        id: string;
        displayName: string;
        childFolderCount: number;
        totalItemCount: number;
        unreadItemCount: number;
        isHidden: boolean;
      }>;
      nextPageToken: string | null;
      count: number;
    };
  };
  assert.equal(result.status, "completed");
  assert.equal(result.result.items[0].displayName, "Inbox");
  assert.equal(result.result.items[0].totalItemCount, 120);
  assert.equal(result.result.count, 2);
  assert.equal(result.result.nextPageToken, `${GRAPH_BASE}/me/mailFolders?$skiptoken=folder123&$top=10`);
  assert.equal(graphCalls[0].url.pathname, "/v1.0/me/mailFolders");
  assert.equal(graphCalls[0].url.searchParams.get("$top"), "10");
  assert.equal(
    graphCalls[0].url.searchParams.get("$select"),
    "id,displayName,childFolderCount,totalItemCount,unreadItemCount,isHidden"
  );
});

test("invalid inputs are rejected before any Graph request", async () => {
  await assertInvalid("outlook.get_message", {});
  await assertInvalid("outlook.get_message", { messageId: "../secret" });
  await assertInvalid("outlook.list_messages", { maxResults: 0 });
  await assertInvalid("outlook.list_messages", { maxResults: 101 });
  await assertInvalid("outlook.list_messages", { maxResults: 1.5 });
  await assertInvalid("outlook.list_messages", { pageToken: "not-a-url" });
  await assertInvalid("outlook.list_messages", { pageToken: "https://evil.example/steal" });
  await assertInvalid("outlook.list_messages", {
    pageToken: `${GRAPH_BASE}/me/messages?$top=999`,
  });
  await assertInvalid("outlook.list_messages", { pageToken: `${GRAPH_BASE}/me/messages?x=line\nbreak` });
  await assertInvalid("outlook.list_mail_folders", {
    pageToken: `${GRAPH_BASE}/me/messages?$skiptoken=abc`,
  });
  await assertInvalid("outlook.list_mail_folders", { unexpected: true });
  assert.equal(graphCalls.length, 0);
});

test("pagination, body, and response limits are enforced", async () => {
  await connectOutlook();
  graphResponder = () =>
    Response.json({
      value: Array.from({ length: 101 }, (_, index) => ({ id: `msg_${index}` })),
    });
  await assert.rejects(
    () => executorModule.invokeTool("outlook.list_messages", { maxResults: 100 }),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );

  graphResponder = () => Response.json({ value: [{ id: "x".repeat(1024 * 1024 + 1) }] });
  await assert.rejects(
    () => executorModule.invokeTool("outlook.list_messages", {}),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );

  graphResponder = () =>
    Response.json({
      value: Array.from({ length: 101 }, (_, index) => ({ id: `folder_${index}`, displayName: "f" })),
    });
  await assert.rejects(
    () => executorModule.invokeTool("outlook.list_mail_folders", {}),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );

  graphResponder = () =>
    Response.json({
      id: "msg_001",
      body: { contentType: "text", content: "x".repeat(48_001) },
    });
  await assert.rejects(
    () => executorModule.invokeTool("outlook.get_message", { messageId: "msg_001" }),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );
  assert.equal(graphCalls.length, 4);
});

test("Graph API errors are mapped safely without leaking message content", async () => {
  await connectOutlook();
  graphCalls = [];
  graphResponder = () =>
    Response.json(
      {
        error: {
          code: "AccessDenied",
          message: `query matched ${SECRET_BODY} and ${SECRET_HEADER}`,
        },
      },
      { status: 403 }
    );

  const error = await executorModule
    .invokeTool("outlook.list_messages", { maxResults: 10 })
    .catch((e: unknown) => e);
  assert.ok(error instanceof LabError);
  assert.equal(error.code, "PERMISSION_REJECTED");
  assert.equal(error.status, 403);
  assert.ok(!error.message.includes(SECRET_BODY));
  assert.ok(!error.message.includes(SECRET_HEADER));
  assert.ok(!(error.detail ?? "").includes(SECRET_BODY));
  assert.ok(!(error.detail ?? "").includes(SECRET_HEADER));

  graphResponder = () =>
    Response.json({ error: { code: "ItemNotFound", message: SECRET_BODY } }, { status: 404 });
  await assert.rejects(
    () => executorModule.invokeTool("outlook.get_message", { messageId: "missing" }),
    (error: unknown) => error instanceof LabError && error.status === 404
  );

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(SECRET_BODY));
  assert.ok(!auditText.includes(SECRET_HEADER));
  assert.ok(!auditText.includes(ACCESS_TOKEN));
});

test("redacts message bodies, subjects, headers, and tokens from audit logs", async () => {
  await connectOutlook();
  graphResponder = () => Response.json(messageDetailResponse());
  await executorModule.invokeTool("outlook.get_message", { messageId: "msg+001/AA==" });

  graphCalls = [];
  graphResponder = () =>
    Response.json(
      { error: { code: "AccessDenied", message: SECRET_HEADER } },
      { status: 403 }
    );
  await executorModule
    .invokeTool("outlook.list_mail_folders", {})
    .catch(() => undefined);

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(SECRET_BODY));
  assert.ok(!auditText.includes(SECRET_HEADER));
  assert.ok(!auditText.includes("SECRET SUBJECT"));
  assert.ok(!auditText.includes("SECRET PREVIEW"));
  assert.ok(!auditText.includes("X-Internal-Secret"));
  assert.ok(!auditText.includes(ACCESS_TOKEN));
});
