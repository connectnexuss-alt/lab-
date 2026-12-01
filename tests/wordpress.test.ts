import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { requestWordPressWithDnsPin } from "../src/server/plugins/providers/wordpress/client";

const credentials = {
  username: "test-wp-user",
  applicationPassword: "abcd efgh ijkl mnop qrst uvwx",
};
let fetchMock: (url: string, init?: RequestInit) => Response | Promise<Response>;
let requestCount = 0;
let dataDir: string;
let mockServer: Server;
let mockOrigin: string;
let testSiteUrl: string;
let lastHostHeader = "";
let storeModule: typeof import("../src/server/store");
let providersModule: typeof import("../src/server/plugins/providers");
let registryModule: typeof import("../src/server/plugins/registry");
let executorModule: typeof import("../src/server/plugins/executor");
let routesModule: typeof import("../src/server/routes/plugins");

function wpEntity(id: number, type: "post" | "page" = "post") {
  return {
    id,
    type,
    date: "2026-01-02T03:04:05",
    slug: `test-${type}-${id}`,
    status: "draft",
    link: `http://localhost:8080/${type}/test-${id}`,
    parent: type === "page" ? 0 : undefined,
    title: { rendered: `Test ${type} ${id}` },
    content: { rendered: "<p>Example content</p>", raw: "Example content" },
    excerpt: { rendered: "Example excerpt" },
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return Response.json(body, { status, headers });
}

async function connectWordPress(siteUrl = testSiteUrl): Promise<Response> {
  return routesModule.connectPOST(
    new Request("http://nexuss.test/api/plugins/wordpress/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...credentials, siteUrl }),
    }),
    { params: Promise.resolve({ id: "wordpress" }) }
  );
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "nexuss-wordpress-test-"));
  process.env.LAB_DATA_DIR = dataDir;
  process.env.PLUGIN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.NODE_ENV = "test";
  mockServer = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    request.on("end", () => {
      void (async () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) headers.append(name, item);
          } else {
            headers.set(name, value);
          }
        }
        lastHostHeader = headers.get("host") ?? "";
        const body = Buffer.concat(chunks);
        const init: RequestInit = {
          method: request.method ?? "GET",
          headers,
          ...(body.length > 0 ? { body: body.toString("utf8") } : {}),
        };
        const upstream = await fetchMock(`${mockOrigin}${request.url ?? "/"}`, init);
        response.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
        response.end(Buffer.from(await upstream.arrayBuffer()));
      })().catch((error: unknown) =>
        response.destroy(error instanceof Error ? error : new Error(String(error)))
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    mockServer.once("error", reject);
    mockServer.listen(0, "127.0.0.1", resolve);
  });
  const address = mockServer.address() as AddressInfo;
  mockOrigin = `http://127.0.0.1:${address.port}`;
  testSiteUrl = `${mockOrigin}/wp`;
  [storeModule, providersModule, registryModule, executorModule, routesModule] =
    await Promise.all([
      import("../src/server/store"),
      import("../src/server/plugins/providers"),
      import("../src/server/plugins/registry"),
      import("../src/server/plugins/executor"),
      import("../src/server/routes/plugins"),
    ]);
  providersModule.registerAllProviders();
});

beforeEach(async () => {
  storeModule.resetStoreForTests();
  requestCount = 0;
  fetchMock = () => {
    requestCount++;
    return jsonResponse(wpEntity(1));
  };
  const result = await connectWordPress();
  assert.equal(result.status, 200);
});

after(async () => {
  storeModule.resetStoreForTests();
  await new Promise<void>((resolve, reject) => {
    mockServer.close((error) => (error ? reject(error) : resolve()));
  });
  await rm(dataDir, { recursive: true, force: true });
});

test("registers exactly one WordPress provider with all nine tools", () => {
  providersModule.registerAllProviders();
  assert.equal(
    registryModule.listPlugins().filter((plugin) => plugin.id === "wordpress").length,
    1
  );
  const tools = registryModule.listTools().filter((tool) => tool.pluginId === "wordpress");
  assert.deepEqual(
    tools.map((tool) => tool.id).sort(),
    [
      "wordpress.create_page",
      "wordpress.create_post",
      "wordpress.get_page",
      "wordpress.get_post",
      "wordpress.list_pages",
      "wordpress.list_posts",
      "wordpress.test_connection",
      "wordpress.update_page",
      "wordpress.update_post",
    ]
  );
  assert.equal(
    tools.filter((tool) => tool.classification === "write").length,
    4
  );
});

test("exposes WordPress tools through listing routes and preserves token-based connections", async () => {
  const pluginResponse = await routesModule.pluginsGET(new Request("http://nexuss.test/api/plugins"));
  const pluginBody = (await pluginResponse.json()) as {
    plugins: Array<{ id: string; tools: Array<{ id: string }> }>;
  };
  const wordpressEntries = pluginBody.plugins.filter((plugin) => plugin.id === "wordpress");
  assert.equal(wordpressEntries.length, 1);
  assert.equal(wordpressEntries[0].tools.length, 9);

  const toolsResponse = await routesModule.toolsGET(new Request("http://nexuss.test/api/plugins/tools"));
  const toolsBody = (await toolsResponse.json()) as {
    tools: Array<{ id: string; pluginId: string }>;
  };
  assert.equal(toolsBody.tools.filter((tool) => tool.pluginId === "wordpress").length, 9);

  for (const id of ["whatsapp"]) {
    assert.ok(pluginBody.plugins.some((plugin) => plugin.id === id));
  }
  const whatsappResponse = await routesModule.connectPOST(
    new Request("http://nexuss.test/api/plugins/whatsapp/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "test-whatsapp-token" }),
    }),
    { params: Promise.resolve({ id: "whatsapp" }) }
  );
  assert.equal(whatsappResponse.status, 200);
  assert.equal(storeModule.store().getPluginConnection("whatsapp")?.status, "connected");
});

test("connect route validates credentials and stores them encrypted", async () => {
  const row = storeModule.store().getPluginToken("wordpress");
  assert.ok(row);
  assert.ok(!row.ciphertext.includes(credentials.applicationPassword));
  assert.ok(!row.ciphertext.includes(credentials.username));

  const invalid = await routesModule.connectPOST(
    new Request("http://nexuss.test/api/plugins/wordpress/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...credentials,
        siteUrl: testSiteUrl,
        applicationPassword: "not-an-app-password",
      }),
    }),
    { params: Promise.resolve({ id: "wordpress" }) }
  );
  assert.equal(invalid.status, 400);
  assert.equal(requestCount, 0);
});

test("executes connection, post, and page read tools with pagination", async () => {
  fetchMock = (url) => {
    requestCount++;
    if (url.includes("/users/me")) {
      return jsonResponse({ id: 8, roles: ["administrator", "editor", "bad role"] });
    }
    if (url.includes("/posts?")) {
      assert.match(url, /page=2/);
      assert.match(url, /per_page=5/);
      assert.match(url, /search=release/);
      return jsonResponse([wpEntity(12)], 200, {
        "X-WP-Total": "16",
        "X-WP-TotalPages": "4",
      });
    }
    if (url.includes("/posts/12")) return jsonResponse(wpEntity(12));
    if (url.includes("/pages?")) {
      return jsonResponse([wpEntity(4, "page")], 200, {
        "X-WP-Total": "1",
        "X-WP-TotalPages": "1",
      });
    }
    if (url.includes("/pages/4")) return jsonResponse(wpEntity(4, "page"));
    throw new Error("Unexpected WordPress API request.");
  };

  const connection = await executorModule.invokeTool("wordpress.test_connection", {});
  assert.deepEqual(connection, {
    status: "completed",
    result: { connected: true, userId: 8, roles: ["administrator", "editor"] },
  });

  const posts = await executorModule.invokeTool("wordpress.list_posts", {
    page: 2,
    perPage: 5,
    search: "release",
  });
  assert.equal(posts.status, "completed");
  if (posts.status !== "completed") assert.fail("Post listing should complete immediately.");
  assert.deepEqual(posts.result.pagination, {
    page: 2,
    perPage: 5,
    total: 16,
    totalPages: 4,
    hasMore: true,
  });

  const post = await executorModule.invokeTool("wordpress.get_post", { id: 12 });
  assert.equal(post.status, "completed");
  if (post.status !== "completed") assert.fail("Post retrieval should complete immediately.");
  assert.equal((post.result as { id: number }).id, 12);

  const pages = await executorModule.invokeTool("wordpress.list_pages", { perPage: 1 });
  assert.equal(pages.status, "completed");
  if (pages.status !== "completed") assert.fail("Page listing should complete immediately.");
  assert.equal((pages.result as { items: Array<{ type: string }> }).items[0].type, "page");

  const page = await executorModule.invokeTool("wordpress.get_page", { id: 4 });
  assert.equal(page.status, "completed");
  if (page.status !== "completed") assert.fail("Page retrieval should complete immediately.");
  assert.equal((page.result as { id: number }).id, 4);
  assert.equal(requestCount, 5);
});

test("holds every write for approval and executes approved content writes", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let nextId = 20;
  fetchMock = async (url, init) => {
    requestCount++;
    requests.push({
      url,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    const type = url.includes("/pages") ? "page" : "post";
    return jsonResponse(wpEntity(nextId++, type));
  };

  const writeInputs: Array<[string, Record<string, unknown>]> = [
    ["wordpress.create_post", { title: "Draft post", content: "Text" }],
    ["wordpress.update_post", { id: 21, title: "Updated post" }],
    ["wordpress.create_page", { title: "Draft page", parent: 3 }],
    ["wordpress.update_page", { id: 22, status: "private", parent: 0 }],
  ];

  for (const [toolId, input] of writeInputs) {
    const callsBefore = requestCount;
    const held = await executorModule.invokeTool(toolId, input);
    assert.equal(held.status, "approval_required");
    if (held.status !== "approval_required") assert.fail("Write must wait for approval.");
    assert.equal(requestCount, callsBefore);
    const result = await executorModule.decideApproval(held.approvalId, true);
    assert.equal(result.status, "completed");
  }

  assert.equal(requests.length, 4);
  assert.deepEqual(requests[0].body, {
    title: "Draft post",
    content: "Text",
    status: "draft",
  });
  assert.deepEqual(requests[1].body, { title: "Updated post" });
  assert.deepEqual(requests[2].body, {
    title: "Draft page",
    parent: 3,
    status: "draft",
  });
  assert.deepEqual(requests[3].body, { status: "private", parent: 0 });
});

test("pins WordPress requests to the DNS address that passed validation", async () => {
  let resolutionCount = 0;
  const rebindResolver = async () => {
    resolutionCount++;
    return [
      {
        address: resolutionCount === 1 ? "127.0.0.1" : "10.0.0.1",
        family: 4,
      },
    ];
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Unpinned fetch must not be used.");
  };

  try {
    const response = await requestWordPressWithDnsPin(
      `http://localhost:${new URL(mockOrigin).port}/wp/wp-json/wp/v2/users/me`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(5_000),
      },
      rebindResolver
    );
    assert.equal(response.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(resolutionCount, 1);
  assert.equal(lastHostHeader, `localhost:${new URL(mockOrigin).port}`);
  assert.equal(requestCount, 1);
});

test("rejects invalid tool inputs and private network destinations", async () => {
  await assert.rejects(() => executorModule.invokeTool("wordpress.list_posts", { page: 0 }));
  await assert.rejects(() => executorModule.invokeTool("wordpress.get_post", { id: 0 }));
  await assert.rejects(() => executorModule.invokeTool("wordpress.list_pages", { extra: true }));

  await connectWordPress("https://10.0.0.1");
  await assert.rejects(() => executorModule.invokeTool("wordpress.test_connection", {}));
  assert.equal(requestCount, 0);

  const nonHttps = await connectWordPress("http://example.com");
  assert.equal(nonHttps.status, 400);
});

test("maps authentication failures without exposing WordPress credentials", async () => {
  fetchMock = () => {
    requestCount++;
    return jsonResponse(
      {
        code: "rest_authentication_error",
        message: `Authentication failed for ${credentials.username} with ${credentials.applicationPassword}`,
      },
      401
    );
  };

  await assert.rejects(
    () => executorModule.invokeTool("wordpress.test_connection", {}),
    (error: unknown) => {
      const message = JSON.stringify(error);
      assert.match(message, /AUTH_FAILED|rejected the Application Password/);
      assert.ok(!message.includes(credentials.username));
      assert.ok(!message.includes(credentials.applicationPassword));
      return true;
    }
  );
  const auditLog = await readFile(path.join(dataDir, "audit.log"), "utf8");
  assert.ok(!auditLog.includes(credentials.username));
  assert.ok(!auditLog.includes(credentials.applicationPassword));
});
