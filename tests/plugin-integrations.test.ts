import assert from "node:assert/strict";
import { test } from "node:test";
import {
  disconnectPlugin,
  fetchPluginIntegrations,
  friendlyScope,
  oauthResultNotice,
  oauthStartPath,
  PLUGIN_INTEGRATION_IDS,
  type IntegrationsFetch,
} from "../src/services/pluginIntegrations";

function response(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

test("fetchPluginIntegrations maps only the four supported integrations", async () => {
  const calls: string[] = [];
  const fetchImpl: IntegrationsFetch = async (input) => {
    calls.push(String(input));
    return response({
      plugins: [
        {
          id: "google_drive",
          name: "Google Drive",
          auth: "oauth",
          scopes: [
            "https://www.googleapis.com/auth/drive.metadata.readonly",
            "https://www.googleapis.com/auth/drive.readonly",
          ],
          tools: [{ id: "google_drive.search_files" }, { id: "google_drive.read_file" }],
          status: "connected",
          accountRef: "lab@example.com",
          connectedAt: 1764496800000,
        },
        { id: "wordpress", name: "WordPress", auth: "token", scopes: [], tools: [], status: "connected" },
        {
          id: "google_sheets",
          name: "Google Sheets",
          auth: "oauth",
          scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
          tools: [{ id: "google_sheets.read_range" }],
          status: "disconnected",
        },
        {
          id: "gmail",
          name: "Gmail",
          auth: "oauth",
          scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
          tools: [{ id: "gmail.list_messages" }],
          status: "disconnected",
        },
        {
          id: "outlook",
          name: "Outlook",
          auth: "oauth",
          scopes: ["offline_access", "https://graph.microsoft.com/Mail.Read"],
          tools: [{ id: "outlook.list_messages" }],
          status: "disconnected",
        },
      ],
    });
  };

  const integrations = await fetchPluginIntegrations(fetchImpl);
  assert.deepEqual(calls, ["/api/plugins"]);
  assert.deepEqual(integrations.map((item) => item.id), [...PLUGIN_INTEGRATION_IDS]);
  assert.equal(integrations[0].status, "connected");
  assert.equal(integrations[0].accountRef, "lab@example.com");
  assert.equal(integrations[0].connectedAt, 1764496800000);
  assert.equal(integrations[0].toolCount, 2);
  assert.deepEqual(integrations.map((item) => item.available), [true, true, true, true]);
  assert.ok(integrations.every((item) => !JSON.stringify(item).includes("token")));
});

test("fetchPluginIntegrations reports API errors and falls back for missing plugins", async () => {
  await assert.rejects(
    () =>
      fetchPluginIntegrations(async () =>
        response({ error: { message: "Plugin registry unavailable" } }, 500)
      ),
    /Plugin registry unavailable/
  );

  const integrations = await fetchPluginIntegrations(async () => response({ plugins: [] }));
  assert.equal(integrations.length, 4);
  assert.ok(integrations.every((item) => !item.available && item.status === "unavailable"));
});

test("disconnect uses the existing route without sending credentials", async () => {
  assert.equal(oauthStartPath("google_sheets"), "/api/plugins/google_sheets/oauth/start");
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: IntegrationsFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return response({ plugin: "gmail", status: "disconnected" });
  };

  await disconnectPlugin("gmail", fetchImpl);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/plugins/gmail/disconnect");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.body, "{}");
  assert.ok(!JSON.stringify(calls[0].init ?? {}).includes("access_token"));

  await assert.rejects(
    () =>
      disconnectPlugin("outlook", async () => response({ error: { message: "Disconnect failed" } }, 400)),
    /Disconnect failed/
  );
});

test("permissions and OAuth result messages are user-friendly", () => {
  assert.equal(friendlyScope("https://www.googleapis.com/auth/gmail.readonly"), "Read Gmail messages");
  assert.equal(friendlyScope("https://graph.microsoft.com/Mail.Read"), "Read Outlook mail");
  assert.equal(friendlyScope("offline_access"), "Keep the connection active");
  assert.equal(friendlyScope("https://example.com/secret"), "Additional read-only permission");

  assert.deepEqual(oauthResultNotice("?oauth=connected&plugin=google_drive"), {
    kind: "success",
    message: "Google Drive connected successfully.",
  });
  assert.equal(oauthResultNotice("?oauth=error&reason=access_denied")?.kind, "error");
  assert.match(
    oauthResultNotice("?oauth=error&reason=access_denied")?.message ?? "",
    /cancelled sign-in/i
  );
  assert.equal(oauthResultNotice("?oauth=error&reason=unknown")?.message, "The provider rejected the connection. Please try again.");
  assert.equal(oauthResultNotice(""), null);
});
