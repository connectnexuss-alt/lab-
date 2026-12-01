import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const OUTLOOK_SCOPE = "https://graph.microsoft.com/Mail.Read";
const REDIRECT_URI = "http://localhost:5174/api/plugins/oauth/callback";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  labDataDir: process.env.LAB_DATA_DIR,
  encryptionKey: process.env.PLUGIN_ENCRYPTION_KEY,
  nodeEnv: process.env.NODE_ENV,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  googleRedirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  microsoftTenant: process.env.MICROSOFT_OAUTH_TENANT,
  microsoftClientId: process.env.MICROSOFT_CLIENT_ID,
  microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET,
  microsoftRedirectUri: process.env.MICROSOFT_OAUTH_REDIRECT_URI,
};

interface CapturedTokenCall {
  url: string;
  method: string;
  params: URLSearchParams;
}

let dataDir: string;
let tokenCalls: CapturedTokenCall[];
let fetchMock: (url: string, init?: RequestInit) => Response | Promise<Response>;
let storeModule: typeof import("../src/server/store");
let configModule: typeof import("../src/server/plugins/oauth/config");
let stateModule: typeof import("../src/server/plugins/oauth/state-store");
let providerModule: typeof import("../src/server/plugins/oauth/providers");
let tokenModule: typeof import("../src/server/plugins/oauth/tokens");
let tokenStoreModule: typeof import("../src/server/plugins/token-store");
let routesModule: typeof import("../src/server/routes/plugins");

globalThis.fetch = (input, init) => fetchMock(String(input), init);

function setOAuthEnvironment() {
  process.env.NODE_ENV = "test";
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
  process.env.GOOGLE_CLIENT_ID = "mock-google-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "mock-google-client-secret";
  process.env.GOOGLE_OAUTH_REDIRECT_URI = REDIRECT_URI;
  process.env.MICROSOFT_TENANT_NOTE = "unused";
  process.env.MICROSOFT_OAUTH_TENANT = "common";
  process.env.MICROSOFT_CLIENT_ID = "mock-microsoft-client-id";
  process.env.MICROSOFT_CLIENT_SECRET = "mock-microsoft-client-secret";
  process.env.MICROSOFT_OAUTH_REDIRECT_URI = REDIRECT_URI;
}

function mockTokenResponse(overrides: Record<string, unknown> = {}): Response {
  return Response.json({
    access_token: "mock-access-token",
    refresh_token: "mock-refresh-token",
    expires_in: 3600,
    scope: GMAIL_SCOPE,
    token_type: "Bearer",
    ...overrides,
  });
}

function capturedStateHash(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

function oauthRequest(method: string, pathWithQuery: string, cookie?: string): Request {
  return new Request(`http://localhost:5174${pathWithQuery}`, {
    method,
    headers: cookie ? { cookie } : undefined,
  });
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-oauth-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  setOAuthEnvironment();
  [
    storeModule,
    configModule,
    stateModule,
    providerModule,
    tokenModule,
    tokenStoreModule,
    routesModule,
  ] = await Promise.all([
    import("../src/server/store"),
    import("../src/server/plugins/oauth/config"),
    import("../src/server/plugins/oauth/state-store"),
    import("../src/server/plugins/oauth/providers"),
    import("../src/server/plugins/oauth/tokens"),
    import("../src/server/plugins/token-store"),
    import("../src/server/routes/plugins"),
  ]);
});

beforeEach(() => {
  storeModule.resetStoreForTests();
  setOAuthEnvironment();
  tokenCalls = [];
  fetchMock = (url, init) => {
    tokenCalls.push({
      url,
      method: init?.method ?? "GET",
      params: new URLSearchParams(String(init?.body ?? "")),
    });
    return mockTokenResponse();
  };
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
  restore("MICROSOFT_OAUTH_TENANT", originalEnvironment.microsoftTenant);
  restore("MICROSOFT_CLIENT_ID", originalEnvironment.microsoftClientId);
  restore("MICROSOFT_CLIENT_SECRET", originalEnvironment.microsoftClientSecret);
  restore("MICROSOFT_OAUTH_REDIRECT_URI", originalEnvironment.microsoftRedirectUri);
  delete process.env.MICROSOFT_TENANT_NOTE;
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test("OAuth state is hashed, single-use, and expires", () => {
  const issued = stateModule.issueOAuthState({
    pluginId: "gmail",
    provider: "google",
    redirectUri: REDIRECT_URI,
    scopes: [GMAIL_SCOPE],
    usePkce: false,
  });

  assert.match(issued.state, /^[A-Za-z0-9_-]{43}$/);
  const rawRows = (storeModule.store() as unknown as { db: { prepare: (sql: string) => { all: () => unknown[] } } }).db
    .prepare(`SELECT * FROM lab_plugin_oauth_states`)
    .all();
  assert.equal(rawRows.length, 1);
  assert.equal(capturedStateHash(issued.state), issued.stateHash);
  assert.ok(!JSON.stringify(rawRows).includes(issued.state));

  const consumed = stateModule.consumeOAuthState(issued.state);
  assert.equal(consumed.pluginId, "gmail");
  assert.deepEqual(consumed.scopes, [GMAIL_SCOPE]);
  assert.throws(() => stateModule.consumeOAuthState(issued.state), /invalid, expired, or already used/);
});

test("expired state cannot be consumed", () => {
  const issued = stateModule.issueOAuthState({
    pluginId: "gmail",
    provider: "google",
    redirectUri: REDIRECT_URI,
    scopes: [GMAIL_SCOPE],
    usePkce: false,
  });
  (storeModule.store() as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db
    .prepare(`UPDATE lab_plugin_oauth_states SET expires_at=? WHERE state_hash=?`)
    .run(Date.now() - 1, issued.stateHash);

  assert.throws(() => stateModule.consumeOAuthState(issued.state), /invalid, expired, or already used/);
});

test("Microsoft PKCE uses S256 and carries the verifier to the token endpoint", async () => {
  const issued = stateModule.issueOAuthState({
    pluginId: "outlook",
    provider: "microsoft",
    redirectUri: REDIRECT_URI,
    scopes: ["offline_access", OUTLOOK_SCOPE],
    usePkce: true,
  });
  const expectedChallenge = createHash("sha256").update(issued.codeVerifier!).digest("base64url");
  assert.equal(issued.codeChallenge, expectedChallenge);
  assert.equal(issued.codeChallengeMethod, "S256");
  const rawVerifier = issued.codeVerifier!;
  const stateRow = (
    storeModule.store() as unknown as {
      db: { prepare: (sql: string) => { get: (...args: unknown[]) => { code_verifier: string } } };
    }
  ).db.prepare(`SELECT code_verifier FROM lab_plugin_oauth_states WHERE state_hash=?`).get(issued.stateHash);
  assert.ok(!stateRow.code_verifier.includes(rawVerifier));

  const consumed = stateModule.consumeOAuthState(issued.state);
  assert.equal(consumed.codeVerifier, issued.codeVerifier);

  const url = new URL(
    providerModule.buildAuthorizationUrl("microsoft", {
      state: issued.state,
      scopes: consumed.scopes,
      codeChallenge: issued.codeChallenge,
    })
  );
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), expectedChallenge);
  assert.equal(url.searchParams.get("state"), issued.state);
});

test("scope validation enforces per-plugin least privilege", () => {
  assert.deepEqual(configModule.validateRequestedScopes("gmail", []), [GMAIL_SCOPE]);
  assert.throws(
    () => configModule.validateRequestedScopes("gmail", ["https://www.googleapis.com/auth/drive"]),
    /not allowed/
  );
  assert.throws(
    () => configModule.validateRequestedScopes("gmail", ["https://www.googleapis.com/auth/gmail.send"]),
    /not allowed/
  );
  assert.throws(
    () => configModule.assertGrantedScopes("gmail", GMAIL_SCOPE, ["https://www.googleapis.com/auth/gmail.send"]),
    /not granted/
  );
  assert.doesNotThrow(() =>
    configModule.assertGrantedScopes(
      "outlook",
      "https%3A%2F%2Fgraph.microsoft.com%2FMail.Read",
      [OUTLOOK_SCOPE]
    )
  );
  assert.doesNotThrow(() =>
    configModule.assertGrantedScopes(
      "outlook",
      "https%3A%2F%2Fgraph.microsoft.com%2FMail.Read",
      ["offline_access", OUTLOOK_SCOPE]
    )
  );
});

test("OAuth tokens are encrypted at rest and rotate on refresh", async () => {
  tokenModule.storeOAuthToken(
    "gmail",
    "google",
    { access_token: "mock-access-token", refresh_token: "mock-refresh-token", expires_in: 3600, scope: GMAIL_SCOPE },
    [GMAIL_SCOPE]
  );
  const row = storeModule.store().getPluginToken("gmail");
  assert.ok(row);
  assert.ok(!JSON.stringify(row).includes("mock-access-token"));
  assert.ok(!JSON.stringify(row).includes("mock-refresh-token"));
  assert.equal(tokenModule.loadOAuthToken("gmail")?.access_token, "mock-access-token");

  tokenStoreModule.saveToken(
    "gmail",
    JSON.stringify({
      provider: "google",
      access_token: "mock-expired-access",
      refresh_token: "mock-old-refresh",
      expires_at: Date.now() - 1000,
      scope: GMAIL_SCOPE,
      token_type: "Bearer",
      issued_at: Date.now() - 10_000,
    })
  );
  fetchMock = (url, init) => {
    tokenCalls.push({ url, method: init?.method ?? "GET", params: new URLSearchParams(String(init?.body ?? "")) });
    return mockTokenResponse({
      access_token: "mock-rotated-access",
      refresh_token: "mock-rotated-refresh",
    });
  };

  const accessToken = await tokenModule.getValidAccessToken("gmail", [GMAIL_SCOPE]);
  assert.equal(accessToken, "mock-rotated-access");
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].params.get("grant_type"), "refresh_token");
  assert.equal(tokenCalls[0].params.get("refresh_token"), "mock-old-refresh");
  assert.equal(tokenModule.loadOAuthToken("gmail")?.refresh_token, "mock-rotated-refresh");
});

test("Google callback validates state, stores tokens, and rejects replay", async () => {
  const start = await routesModule.oauthStartGET(
    oauthRequest("GET", "/api/plugins/gmail/oauth/start"),
    { params: Promise.resolve({ id: "gmail" }) }
  );
  assert.equal(start.status, 302);
  const location = start.headers.get("Location")!;
  const authUrl = new URL(location);
  assert.equal(authUrl.hostname, "accounts.google.com");
  assert.equal(authUrl.searchParams.get("access_type"), "offline");
  assert.equal(authUrl.searchParams.get("redirect_uri"), REDIRECT_URI);
  const state = authUrl.searchParams.get("state")!;
  const setCookie = start.headers.get("Set-Cookie")!;
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.ok(!setCookie.includes("mock-google-client-secret"));

  const callbackPath = `/api/plugins/oauth/callback?code=mock-code&state=${state}`;
  const callback = await routesModule.oauthCallbackGET(
    oauthRequest("GET", callbackPath, `nexuss_oauth_state=${state}`)
  );
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get("Location")!, /oauth=connected&plugin=gmail/);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].params.get("grant_type"), "authorization_code");
  assert.equal(tokenCalls[0].params.get("code"), "mock-code");
  assert.equal(storeModule.store().getPluginConnection("gmail")?.status, "connected");

  const replay = await routesModule.oauthCallbackGET(
    oauthRequest("GET", callbackPath, `nexuss_oauth_state=${state}`)
  );
  assert.match(replay.headers.get("Location")!, /reason=invalid_state/);
  assert.equal(tokenCalls.length, 1);

  const auditText = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditText.includes("mock-code"));
  assert.ok(!auditText.includes("mock-access-token"));
  assert.ok(!auditText.includes("mock-google-client-secret"));
});

test("callback rejects cookie mismatch and redirect URI mismatch", async () => {
  const start = await routesModule.oauthStartGET(
    oauthRequest("GET", "/api/plugins/gmail/oauth/start"),
    { params: Promise.resolve({ id: "gmail" }) }
  );
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;

  const mismatch = await routesModule.oauthCallbackGET(
    oauthRequest(
      "GET",
      `/api/plugins/oauth/callback?code=mock-code&state=${state}`,
      "nexuss_oauth_state=differentstatevalue0000000000000000000000"
    )
  );
  assert.match(mismatch.headers.get("Location")!, /reason=invalid_state/);
  assert.equal(tokenCalls.length, 0);

  const wrongRedirect = new Request(
    `https://evil.example/api/plugins/oauth/callback?code=mock-code&state=${state}`,
    { headers: { cookie: `nexuss_oauth_state=${state}` } }
  );
  const rejected = await routesModule.oauthCallbackGET(wrongRedirect);
  assert.match(rejected.headers.get("Location")!, /reason=invalid_state/);
  assert.equal(tokenCalls.length, 0);
});

test("Microsoft callback sends the PKCE verifier to the token endpoint", async () => {
  const start = await routesModule.oauthStartGET(
    oauthRequest("GET", "/api/plugins/outlook/oauth/start"),
    { params: Promise.resolve({ id: "outlook" }) }
  );
  const authUrl = new URL(start.headers.get("Location")!);
  assert.equal(authUrl.hostname, "login.microsoftonline.com");
  const state = authUrl.searchParams.get("state")!;
  const encryptedVerifier = (
    storeModule.store() as unknown as {
      db: { prepare: (sql: string) => { get: (...args: unknown[]) => { code_verifier: string } } };
    }
  ).db.prepare(`SELECT code_verifier FROM lab_plugin_oauth_states WHERE state_hash=?`).get(capturedStateHash(state))
    .code_verifier;
  const verifier = tokenStoreModule.decryptSecret(JSON.parse(encryptedVerifier));

  fetchMock = (url, init) => {
    tokenCalls.push({ url, method: init?.method ?? "GET", params: new URLSearchParams(String(init?.body ?? "")) });
    return mockTokenResponse({ scope: "offline_access https%3A%2F%2Fgraph.microsoft.com%2FMail.Read" });
  };

  const callback = await routesModule.oauthCallbackGET(
    oauthRequest(
      "GET",
      `/api/plugins/oauth/callback?code=mock-ms-code&state=${state}`,
      `nexuss_oauth_state=${state}`
    )
  );
  assert.match(callback.headers.get("Location")!, /oauth=connected&plugin=outlook/);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].params.get("code_verifier"), verifier);
  assert.ok(!tokenCalls[0].url.includes(verifier));
  assert.equal(tokenModule.loadOAuthToken("outlook")?.provider, "microsoft");
});

test("OAuth disconnect deletes the token and attempts best-effort revocation", async () => {
  tokenModule.storeOAuthToken(
    "gmail",
    "google",
    { access_token: "mock-access-token", refresh_token: "mock-refresh-token", expires_in: 3600, scope: GMAIL_SCOPE },
    [GMAIL_SCOPE]
  );
  const now = Date.now();
  storeModule.store().upsertPluginConnection({
    plugin_id: "gmail",
    status: "connected",
    account_ref: null,
    connected_at: now,
    updated_at: now,
  });

  const response = await routesModule.disconnectPOST(
    oauthRequest("POST", "/api/plugins/gmail/disconnect"),
    { params: Promise.resolve({ id: "gmail" }) }
  );
  assert.equal(response.status, 200);
  assert.equal(tokenStoreModule.hasToken("gmail"), false);
  assert.equal(storeModule.store().getPluginConnection("gmail")?.status, "disconnected");
  assert.equal(tokenCalls.length, 1);
  assert.match(tokenCalls[0].url, /oauth2\.googleapis\.com\/revoke/);
  assert.equal(tokenCalls[0].params.get("token"), "mock-refresh-token");
});
