import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LabError } from "../src/server/errors";

const DRIVE_BASE = "https://www.googleapis.com/drive/v3";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REDIRECT_URI = "http://localhost:5174/api/plugins/oauth/callback";
const ACCESS_TOKEN = "mock-drive-access-token";
const CONTENT = "quarterly notes for the lab";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  googleRedirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
};

interface DriveCall {
  url: URL;
  method: string;
  authorization: string | null;
}

let dataDir: string;
let driveCalls: DriveCall[];
let driveResponder: (url: URL, init?: RequestInit) => Response | Promise<Response>;
let storeModule: typeof import("../src/server/store");
let configModule: typeof import("../src/server/plugins/oauth/config");
let providersModule: typeof import("../src/server/plugins/providers");
let registryModule: typeof import("../src/server/plugins/registry");
let executorModule: typeof import("../src/server/plugins/executor");
let routesModule: typeof import("../src/server/routes/plugins");
let oauthTokenModule: typeof import("../src/server/plugins/oauth/tokens");

globalThis.fetch = (input, init) => {
  const url = new URL(String(input));
  if (url.href.startsWith(TOKEN_ENDPOINT)) {
    return Response.json({
      access_token: ACCESS_TOKEN,
      refresh_token: "mock-drive-refresh-token",
      expires_in: 3600,
      scope: `${configModule.GOOGLE_DRIVE_SCOPES.metadataReadonly} ${configModule.GOOGLE_DRIVE_SCOPES.readonly}`,
      token_type: "Bearer",
    });
  }
  if (url.href.startsWith(DRIVE_BASE)) {
    driveCalls.push({
      url,
      method: init?.method ?? "GET",
      authorization: ((init?.headers as Record<string, string> | undefined) ?? {}).Authorization ?? null,
    });
    return driveResponder(url, init);
  }
  throw new Error(`Unexpected mocked fetch to ${url.href}`);
};

function driveFile(overrides: Record<string, unknown> = {}) {
  return {
    id: "file_123",
    name: "notes.txt",
    mimeType: "text/plain",
    size: String(CONTENT.length),
    createdTime: "2026-01-01T10:00:00.000Z",
    modifiedTime: "2026-01-02T10:00:00.000Z",
    trashed: false,
    webViewLink: "https://drive.google.com/file/d/file_123/view",
    ...overrides,
  };
}

function request(url: string, cookie?: string): Request {
  return new Request(`http://localhost:5174${url}`, {
    headers: cookie ? { cookie } : undefined,
  });
}

async function connectGoogleDrive(): Promise<void> {
  const start = await routesModule.oauthStartGET(
    request("/api/plugins/google_drive/oauth/start"),
    { params: Promise.resolve({ id: "google_drive" }) }
  );
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const callback = await routesModule.oauthCallbackGET(
    request(
      `/api/plugins/oauth/callback?code=mock-drive-code&state=${state}`,
      `nexuss_oauth_state=${state}`
    )
  );
  assert.match(callback.headers.get("Location")!, /oauth=connected&plugin=google_drive/);
}

async function assertInvalid(toolId: string, input: Record<string, unknown>): Promise<void> {
  await assert.rejects(
    () => executorModule.invokeTool(toolId, input),
    (error: unknown) => error instanceof LabError && error.code === "INVALID_REQUEST" && error.status === 400
  );
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-google-drive-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.NODE_ENV = "test";
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 13).toString("base64");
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
  ] = await Promise.all([
    import("../src/server/store"),
    import("../src/server/plugins/oauth/config"),
    import("../src/server/plugins/providers"),
    import("../src/server/plugins/registry"),
    import("../src/server/plugins/executor"),
    import("../src/server/routes/plugins"),
    import("../src/server/plugins/oauth/tokens"),
  ]);
  providersModule.registerAllProviders();
});

beforeEach(() => {
  storeModule.resetStoreForTests();
  driveCalls = [];
  driveResponder = () => Response.json({ files: [], nextPageToken: null });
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

test("registers Google Drive with three read-only OAuth tools", async () => {
  const plugin = registryModule.getPlugin("google_drive");
  assert.ok(plugin);
  assert.equal(plugin.name, "Google Drive");
  assert.equal(plugin.auth, "oauth");
  assert.ok(plugin.scopes.includes(configModule.GOOGLE_DRIVE_SCOPES.readonly));
  assert.ok(!plugin.scopes.includes("https://www.googleapis.com/auth/drive"));
  assert.deepEqual(
    plugin.tools.map((tool) => tool.id),
    [
      "google_drive.search_files",
      "google_drive.get_file_metadata",
      "google_drive.read_file",
    ]
  );
  assert.ok(plugin.tools.every((tool) => tool.classification === "read"));

  const response = await routesModule.pluginsGET(request("/api/plugins"));
  const body = (await response.json()) as {
    plugins: Array<{ id: string; status: string; auth: string }>;
  };
  const listed = body.plugins.find((entry) => entry.id === "google_drive");
  assert.equal(listed?.status, "disconnected");
  assert.equal(listed?.auth, "oauth");
});

test("OAuth connection works through the existing callback and encrypts the token", async () => {
  await connectGoogleDrive();
  const record = oauthTokenModule.loadOAuthToken("google_drive");
  assert.equal(record?.access_token, ACCESS_TOKEN);
  const stored = storeModule.store().getPluginToken("google_drive");
  assert.ok(stored);
  assert.ok(!JSON.stringify(stored).includes(ACCESS_TOKEN));

  const connect = await routesModule.connectPOST(
    new Request("http://localhost:5174/api/plugins/google_drive/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "should-not-be-used" }),
    }),
    { params: Promise.resolve({ id: "google_drive" }) }
  );
  assert.equal(connect.status, 400);
  assert.match((await connect.text()).replace(/\\n/g, ""), /oauth\/start/);
});

test("search_files builds a bounded official Drive v3 request", async () => {
  await connectGoogleDrive();
  driveResponder = () =>
    Response.json({
      files: [driveFile(), driveFile({ id: "file_456", name: "other.txt" })],
      nextPageToken: "next-token-123",
    });

  const result = (await executorModule.invokeTool("google_drive.search_files", {
    query: "notes",
    pageSize: 2,
  })) as {
    status: string;
    result: { files: Array<{ id: string; name: string }>; nextPageToken: string | null };
  };
  assert.equal(result.status, "completed");
  assert.deepEqual(
    result.result.files.map((file) => file.id),
    ["file_123", "file_456"]
  );
  assert.equal(result.result.nextPageToken, "next-token-123");
  assert.equal(driveCalls.length, 1);
  assert.equal(driveCalls[0].url.origin, "https://www.googleapis.com");
  assert.equal(driveCalls[0].url.pathname, "/drive/v3/files");
  assert.match(driveCalls[0].url.searchParams.get("q") ?? "", /trashed = false/);
  assert.match(driveCalls[0].url.searchParams.get("q") ?? "", /name contains 'notes'/);
  assert.equal(driveCalls[0].url.searchParams.get("pageSize"), "2");
  assert.equal(driveCalls[0].authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.equal(driveCalls[0].url.searchParams.has("alt"), false);
});

test("get_file_metadata returns a bounded file summary", async () => {
  await connectGoogleDrive();
  driveResponder = () => Response.json(driveFile());

  const result = (await executorModule.invokeTool("google_drive.get_file_metadata", {
    fileId: "file_123",
  })) as { status: string; result: { id: string; name: string; size: number; trashed: boolean } };
  assert.equal(result.status, "completed");
  assert.equal(result.result.id, "file_123");
  assert.equal(result.result.name, "notes.txt");
  assert.equal(result.result.size, CONTENT.length);
  assert.equal(result.result.trashed, false);
  assert.equal(driveCalls.length, 1);
  assert.equal(driveCalls[0].url.pathname, "/drive/v3/files/file_123");
  assert.match(driveCalls[0].url.searchParams.get("fields") ?? "", /^id,name,mimeType,size/);
  assert.equal(driveCalls[0].url.searchParams.has("alt"), false);
});

test("read_file downloads supported text content within the size limit", async () => {
  await connectGoogleDrive();
  driveResponder = (url) => {
    if (url.searchParams.get("alt") === "media") {
      return new Response(CONTENT, { headers: { "content-type": "text/plain" } });
    }
    return Response.json(driveFile());
  };

  const result = (await executorModule.invokeTool("google_drive.read_file", {
    fileId: "file_123",
  })) as {
    status: string;
    result: { encoding: string; content: string; bytes: number; mimeType: string };
  };
  assert.equal(result.status, "completed");
  assert.equal(result.result.encoding, "utf8");
  assert.equal(result.result.content, CONTENT);
  assert.equal(result.result.bytes, CONTENT.length);
  assert.equal(driveCalls.length, 2);
  assert.equal(driveCalls[1].url.searchParams.get("alt"), "media");

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(CONTENT));
  assert.ok(!auditText.includes(ACCESS_TOKEN));
});

test("read_file rejects oversized and native Google documents before download", async () => {
  await connectGoogleDrive();
  driveResponder = () => Response.json(driveFile({ size: String(3 * 1024 * 1024) }));
  await assert.rejects(
    () => executorModule.invokeTool("google_drive.read_file", { fileId: "file_123" }),
    (error: unknown) => error instanceof LabError && /download limit/.test(error.message)
  );
  assert.equal(driveCalls.length, 1);

  driveCalls = [];
  driveResponder = () =>
    Response.json(driveFile({ mimeType: "application/vnd.google-apps.document", size: undefined }));
  await assert.rejects(
    () => executorModule.invokeTool("google_drive.read_file", { fileId: "file_123" }),
    (error: unknown) => error instanceof LabError && /export tool/.test(error.message)
  );
  assert.equal(driveCalls.length, 1);
});

test("invalid tool inputs are rejected before any API request", async () => {
  await assertInvalid("google_drive.get_file_metadata", {});
  await assertInvalid("google_drive.get_file_metadata", { fileId: "../secret" });
  await assertInvalid("google_drive.search_files", { pageSize: 0 });
  await assertInvalid("google_drive.search_files", { pageSize: 101 });
  await assertInvalid("google_drive.search_files", { pageToken: "bad token!" });
  await assertInvalid("google_drive.search_files", { unexpected: true });
  assert.equal(driveCalls.length, 0);
});

test("Drive API errors are mapped safely without leaking tokens or messages", async () => {
  await connectGoogleDrive();
  driveCalls = [];
  driveResponder = () =>
    Response.json(
      {
        error: {
          code: 403,
          message: `permission denied for ${ACCESS_TOKEN}`,
          errors: [{ reason: "forbidden", message: "private file contents" }],
        },
      },
      { status: 403 }
    );

  await assert.rejects(
    () => executorModule.invokeTool("google_drive.search_files", {}),
    (error: unknown) => error instanceof LabError && error.code === "PERMISSION_REJECTED" && error.status === 403
  );
  const lastError = (await executorModule.invokeTool("google_drive.search_files", {}).catch((e: unknown) => e)) as LabError;
  assert.ok(!lastError.message.includes(ACCESS_TOKEN));
  assert.ok(!(lastError.detail ?? "").includes(ACCESS_TOKEN));
  assert.ok(!(lastError.detail ?? "").includes("permission denied"));

  driveResponder = () =>
    Response.json({ error: { code: 404, errors: [{ reason: "notFound" }] } }, { status: 404 });
  await assert.rejects(
    () => executorModule.invokeTool("google_drive.get_file_metadata", { fileId: "missing" }),
    (error: unknown) => error instanceof LabError && error.status === 404
  );

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(ACCESS_TOKEN));
  assert.ok(!auditText.includes("private file contents"));
});
