import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { connectPlugin, fetchPlugins, type PluginConnectValues } from "../src/plugins/api";
import { usePluginsStore } from "../src/plugins/store";

const originalFetch = globalThis.fetch;

const emptyValues: PluginConnectValues = {
  token: "meta-token",
  keyId: "rzp_test_id",
  keySecret: "razorpay-secret",
  siteUrl: "https://wordpress.example",
  username: "editor",
  applicationPassword: "wordpress-app-password",
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  usePluginsStore.setState({ plugins: [], loading: true, error: null });
});

test("fetchPlugins reads and validates the plugins response envelope", async () => {
  const expected = [
    {
      id: "whatsapp",
      name: "WhatsApp Business",
      description: "Messaging",
      auth: "token",
      status: "disconnected",
    },
    {
      id: "stripe",
      name: "Stripe",
      description: "Payments",
      auth: "token",
      status: "connected",
      token: "must-not-enter-frontend-state",
    },
    {
      id: "razorpay",
      name: "Razorpay",
      description: "Payments",
      auth: "token",
      status: "disconnected",
    },
    {
      id: "wordpress",
      name: "WordPress",
      description: "Content management",
      auth: "token",
      status: "disconnected",
    },
  ];
  globalThis.fetch = async () => Response.json({ plugins: expected });

  const plugins = await fetchPlugins();
  assert.deepEqual(plugins.map((plugin) => plugin.id), [
    "whatsapp",
    "stripe",
    "razorpay",
    "wordpress",
  ]);
  assert.deepEqual(plugins[1], {
    id: "stripe",
    name: "Stripe",
    description: "Payments",
    auth: "token",
    status: "connected",
  });
  assert.equal("token" in plugins[1], false);
});

test("plugins store distinguishes an empty result from a failed request", async () => {
  globalThis.fetch = async () => Response.json({ plugins: [] });
  await usePluginsStore.getState().refresh();
  assert.deepEqual(usePluginsStore.getState().plugins, []);
  assert.equal(usePluginsStore.getState().error, null);
  assert.equal(usePluginsStore.getState().loading, false);

  globalThis.fetch = async () =>
    Response.json({ error: { message: "API unavailable" } }, { status: 503 });
  await usePluginsStore.getState().refresh();
  assert.equal(usePluginsStore.getState().plugins.length, 0);
  assert.equal(usePluginsStore.getState().error, "API unavailable");
  assert.equal(usePluginsStore.getState().loading, false);
});

test("connectPlugin sends the provider-specific credential payload", async () => {
  const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ input, init });
    return Response.json({ plugin: "wordpress", status: "connected" });
  };

  await connectPlugin("wordpress", emptyValues);
  await connectPlugin("razorpay", emptyValues);
  await connectPlugin("stripe", emptyValues);
  await connectPlugin("whatsapp", emptyValues);

  assert.deepEqual(
    requests.map(({ input, init }) => ({
      url: String(input),
      method: init?.method,
      body: JSON.parse(String(init?.body)) as unknown,
    })),
    [
      {
        url: "/api/plugins/wordpress/connect",
        method: "POST",
        body: {
          siteUrl: emptyValues.siteUrl,
          username: emptyValues.username,
          applicationPassword: emptyValues.applicationPassword,
        },
      },
      {
        url: "/api/plugins/razorpay/connect",
        method: "POST",
        body: { token: JSON.stringify({ key_id: emptyValues.keyId, key_secret: emptyValues.keySecret }) },
      },
      {
        url: "/api/plugins/stripe/connect",
        method: "POST",
        body: { token: emptyValues.token },
      },
      {
        url: "/api/plugins/whatsapp/connect",
        method: "POST",
        body: { token: emptyValues.token },
      },
    ]
  );
});

test("plugin response parsing rejects malformed envelopes and entries", async () => {
  globalThis.fetch = async () => Response.json({ plugins: { id: "stripe" } });
  await assert.rejects(fetchPlugins(), /did not contain a plugins list/);

  globalThis.fetch = async () => Response.json({ plugins: [{ id: "stripe" }] });
  await assert.rejects(fetchPlugins(), /invalid plugin entry/);
});
