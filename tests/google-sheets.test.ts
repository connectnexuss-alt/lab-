import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LabError } from "../src/server/errors";

const SHEETS_BASE = "https://sheets.googleapis.com/v4";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REDIRECT_URI = "http://localhost:5174/api/plugins/oauth/callback";
const ACCESS_TOKEN = "mock-sheets-access-token";
const SECRET_CELL = "SENSITIVE CELL VALUE 8472";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  googleRedirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
};

interface SheetsCall {
  url: URL;
  method: string;
  authorization: string | null;
}

let dataDir: string;
let sheetsCalls: SheetsCall[];
let sheetsResponder: (url: URL, init?: RequestInit) => Response | Promise<Response>;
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
      refresh_token: "mock-sheets-refresh-token",
      expires_in: 3600,
      scope: configModule.GOOGLE_SHEETS_SCOPES.readonly,
      token_type: "Bearer",
    });
  }
  if (url.href.startsWith(SHEETS_BASE)) {
    sheetsCalls.push({
      url,
      method: init?.method ?? "GET",
      authorization: ((init?.headers as Record<string, string> | undefined) ?? {}).Authorization ?? null,
    });
    return sheetsResponder(url, init);
  }
  throw new Error(`Unexpected mocked fetch to ${url.href}`);
};

function request(url: string, cookie?: string): Request {
  return new Request(`http://localhost:5174${url}`, {
    headers: cookie ? { cookie } : undefined,
  });
}

async function connectGoogleSheets(): Promise<void> {
  const start = await routesModule.oauthStartGET(
    request("/api/plugins/google_sheets/oauth/start"),
    { params: Promise.resolve({ id: "google_sheets" }) }
  );
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const callback = await routesModule.oauthCallbackGET(
    request(
      `/api/plugins/oauth/callback?code=mock-sheets-code&state=${state}`,
      `nexuss_oauth_state=${state}`
    )
  );
  assert.match(callback.headers.get("Location")!, /oauth=connected&plugin=google_sheets/);
}

async function assertInvalid(toolId: string, input: Record<string, unknown>): Promise<void> {
  await assert.rejects(
    () => executorModule.invokeTool(toolId, input),
    (error: unknown) => error instanceof LabError && error.code === "INVALID_REQUEST" && error.status === 400
  );
}

function metadataResponse() {
  return {
    spreadsheetId: "sheet_123",
    properties: { title: "Lab Budget", locale: "en_US", timeZone: "Etc/GMT" },
    sheets: [
      {
        properties: {
          sheetId: 0,
          title: "Sheet1",
          gridProperties: { rowCount: 100, columnCount: 10 },
        },
      },
    ],
  };
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-google-sheets-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.NODE_ENV = "test";
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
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
  sheetsCalls = [];
  sheetsResponder = () => Response.json({ range: "", majorDimension: "ROWS", values: [] });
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

test("registers Google Sheets without changing Google Drive tools", async () => {
  const plugin = registryModule.getPlugin("google_sheets");
  assert.ok(plugin);
  assert.equal(plugin.name, "Google Sheets");
  assert.equal(plugin.auth, "oauth");
  assert.deepEqual(plugin.scopes, [configModule.GOOGLE_SHEETS_SCOPES.readonly]);
  assert.deepEqual(
    plugin.tools.map((tool) => tool.id),
    ["google_sheets.get_spreadsheet_metadata", "google_sheets.read_range"]
  );
  assert.ok(plugin.tools.every((tool) => tool.classification === "read"));
  assert.ok(!plugin.tools.some((tool) => /write|append|update|delete/.test(tool.id)));

  const drive = registryModule.getPlugin("google_drive");
  assert.deepEqual(
    drive?.tools.map((tool) => tool.id),
    ["google_drive.search_files", "google_drive.get_file_metadata", "google_drive.read_file"]
  );

  const response = await routesModule.pluginsGET(request("/api/plugins"));
  const body = (await response.json()) as {
    plugins: Array<{ id: string; status: string; auth: string }>;
  };
  assert.equal(body.plugins.find((entry) => entry.id === "google_sheets")?.status, "disconnected");
  assert.equal(body.plugins.find((entry) => entry.id === "google_sheets")?.auth, "oauth");
});

test("enforces the read-only Sheets scope before issuing API requests", async () => {
  assert.deepEqual(configModule.OAUTH_PLUGINS.google_sheets.defaultScopes, [
    configModule.GOOGLE_SHEETS_SCOPES.readonly,
  ]);
  assert.deepEqual(configModule.OAUTH_PLUGINS.google_sheets.allowedScopes, [
    configModule.GOOGLE_SHEETS_SCOPES.readonly,
  ]);

  await connectGoogleSheets();
  assert.equal(oauthTokenModule.loadOAuthToken("google_sheets")?.scope, configModule.GOOGLE_SHEETS_SCOPES.readonly);

  tokenStoreModule.saveToken(
    "google_sheets",
    JSON.stringify({
      provider: "google",
      access_token: "mock-wrong-scope-token",
      expires_at: null,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      token_type: "Bearer",
      issued_at: Date.now(),
    })
  );
  sheetsCalls = [];
  await assert.rejects(
    () => executorModule.invokeTool("google_sheets.read_range", { spreadsheetId: "sheet_123", range: "Sheet1!A1:B2" }),
    (error: unknown) => error instanceof LabError && error.code === "AUTH_FAILED" && error.status === 403
  );
  assert.equal(sheetsCalls.length, 0);
});

test("get_spreadsheet_metadata reads only bounded metadata fields", async () => {
  await connectGoogleSheets();
  sheetsResponder = () => Response.json(metadataResponse());

  const result = (await executorModule.invokeTool("google_sheets.get_spreadsheet_metadata", {
    spreadsheetId: "sheet_123",
  })) as {
    status: string;
    result: {
      spreadsheetId: string;
      title: string;
      locale: string;
      timeZone: string;
      sheets: Array<{ sheetId: number; title: string; rowCount: number; columnCount: number }>;
    };
  };
  assert.equal(result.status, "completed");
  assert.equal(result.result.spreadsheetId, "sheet_123");
  assert.equal(result.result.title, "Lab Budget");
  assert.equal(result.result.sheets[0].title, "Sheet1");
  assert.equal(result.result.sheets[0].rowCount, 100);
  assert.equal(sheetsCalls.length, 1);
  assert.equal(sheetsCalls[0].url.origin, "https://sheets.googleapis.com");
  assert.equal(sheetsCalls[0].url.pathname, "/v4/spreadsheets/sheet_123");
  assert.match(sheetsCalls[0].url.searchParams.get("fields") ?? "", /spreadsheetId,properties/);
  assert.equal(sheetsCalls[0].authorization, `Bearer ${ACCESS_TOKEN}`);
});

test("read_range returns bounded cell values without logging them", async () => {
  await connectGoogleSheets();
  sheetsResponder = () =>
    Response.json({
      range: "Sheet1!A1:B2",
      majorDimension: "ROWS",
      values: [
        ["name", "amount"],
        [SECRET_CELL, 42],
      ],
    });

  const result = (await executorModule.invokeTool("google_sheets.read_range", {
    spreadsheetId: "sheet_123",
    range: "Sheet1!A1:B2",
    majorDimension: "ROWS",
    valueRenderOption: "FORMATTED_VALUE",
  })) as {
    status: string;
    result: {
      spreadsheetId: string;
      range: string;
      majorDimension: string;
      values: string[][];
      rowCount: number;
      cellCount: number;
    };
  };
  assert.equal(result.status, "completed");
  assert.equal(result.result.range, "Sheet1!A1:B2");
  assert.deepEqual(result.result.values[1], [SECRET_CELL, 42]);
  assert.equal(result.result.rowCount, 2);
  assert.equal(result.result.cellCount, 4);
  assert.equal(sheetsCalls.length, 1);
  assert.equal(
    decodeURIComponent(sheetsCalls[0].url.pathname),
    "/v4/spreadsheets/sheet_123/values/Sheet1!A1:B2"
  );
  assert.equal(sheetsCalls[0].url.searchParams.get("majorDimension"), "ROWS");
  assert.equal(sheetsCalls[0].url.searchParams.get("valueRenderOption"), "FORMATTED_VALUE");
  assert.equal(sheetsCalls[0].url.searchParams.get("fields"), "range,majorDimension,values");

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(SECRET_CELL));
  assert.ok(!auditText.includes(ACCESS_TOKEN));
});

test("invalid inputs are rejected before any API request", async () => {
  await assertInvalid("google_sheets.get_spreadsheet_metadata", {});
  await assertInvalid("google_sheets.get_spreadsheet_metadata", { spreadsheetId: "../secret" });
  await assertInvalid("google_sheets.read_range", { spreadsheetId: "sheet_123" });
  await assertInvalid("google_sheets.read_range", { spreadsheetId: "sheet_123", range: "=cmd()" });
  await assertInvalid("google_sheets.read_range", {
    spreadsheetId: "sheet_123",
    range: "Sheet1!A1",
    majorDimension: "DIAGONAL",
  });
  await assertInvalid("google_sheets.read_range", {
    spreadsheetId: "sheet_123",
    range: "Sheet1!A1",
    unexpected: true,
  });
  assert.equal(sheetsCalls.length, 0);
});

test("oversized cell values and responses are rejected", async () => {
  await connectGoogleSheets();
  sheetsResponder = () =>
    Response.json({ range: "Sheet1!A1", majorDimension: "ROWS", values: [["x".repeat(5_000)]] });
  await assert.rejects(
    () => executorModule.invokeTool("google_sheets.read_range", { spreadsheetId: "sheet_123", range: "Sheet1!A1" }),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );

  sheetsCalls = [];
  sheetsResponder = () =>
    new Response(JSON.stringify({ values: [["x".repeat(1024 * 1024 + 1)]] }), {
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    () => executorModule.invokeTool("google_sheets.read_range", { spreadsheetId: "sheet_123", range: "Sheet1!A1" }),
    (error: unknown) => error instanceof LabError && error.code === "UPSTREAM_ERROR"
  );
  assert.equal(sheetsCalls.length, 1);
});

test("Sheets API errors are mapped safely without leaking cell data", async () => {
  await connectGoogleSheets();
  sheetsCalls = [];
  sheetsResponder = () =>
    Response.json(
      {
        error: {
          code: 403,
          message: `range contains ${SECRET_CELL}`,
          errors: [{ reason: "forbidden" }],
        },
      },
      { status: 403 }
    );

  const error = await executorModule
    .invokeTool("google_sheets.read_range", { spreadsheetId: "sheet_123", range: "Sheet1!A1:B2" })
    .catch((e: unknown) => e);
  assert.ok(error instanceof LabError);
  assert.equal(error.code, "PERMISSION_REJECTED");
  assert.equal(error.status, 403);
  assert.ok(!error.message.includes(SECRET_CELL));
  assert.ok(!(error.detail ?? "").includes(SECRET_CELL));

  sheetsResponder = () =>
    Response.json({ error: { code: 404, errors: [{ reason: "notFound" }] } }, { status: 404 });
  await assert.rejects(
    () => executorModule.invokeTool("google_sheets.get_spreadsheet_metadata", { spreadsheetId: "missing" }),
    (error: unknown) => error instanceof LabError && error.status === 404
  );

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes(SECRET_CELL));
  assert.ok(!auditText.includes("range contains"));
  assert.ok(!auditText.includes(ACCESS_TOKEN));
});
