/**
 * Plugin routes. Handlers only; all logic lives in the plugin layer.
 * These routes sit beside the OpenCode surface and never call it.
 */

import { handler, json, readJson } from "@/server/api";
import { audit } from "@/server/audit-logger";
import { LabError } from "@/server/errors";
import { store } from "@/server/store";
import { decideApproval, invokeTool } from "@/server/plugins/executor";
import { registerAllProviders } from "@/server/plugins/providers";
import {
  handleWebhookEvent,
  handleWebhookVerify,
} from "@/server/plugins/providers/whatsapp";
import { handleStripeWebhookEvent } from "@/server/plugins/providers/stripe";
import { handleRazorpayWebhookEvent } from "@/server/plugins/providers/razorpay";
import { WORDPRESS_PLUGIN_ID } from "@/server/plugins/providers/wordpress";
import { normalizeWordPressCredentials } from "@/server/plugins/providers/wordpress/client";
import {
  getPlugin,
  listPlugins,
  listTools,
  toPublicPlugin,
  toPublicTool,
} from "@/server/plugins/registry";
import { deleteToken, saveToken } from "@/server/plugins/token-store";

registerAllProviders();

function requirePlugin(id: string) {
  const plugin = getPlugin(id);
  if (!plugin) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Unknown plugin: ${id}`,
      recovery: "List plugins first with GET /api/plugins.",
    });
  }
  return plugin;
}

export const pluginsGET = handler("plugins.list", async () => {
  const out = listPlugins().map((p) => {
    const conn = store().getPluginConnection(p.id);
    return {
      ...toPublicPlugin(p),
      status: conn?.status ?? "disconnected",
      accountRef: conn?.account_ref ?? null,
      connectedAt: conn?.connected_at ?? null,
    };
  });
  return json({ plugins: out });
});

export const connectPOST = handler("plugins.connect", async (req, ctx) => {
  const { id } = await ctx.params;
  const plugin = requirePlugin(id);
  if (plugin.auth !== "token") {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 400,
      message: `Plugin ${id} uses OAuth, which is not wired yet.`,
      recovery: "OAuth connect arrives with the Calendly and Google Calendar plugins.",
    });
  }
  const body = await readJson<Record<string, unknown>>(req);
  let token: string;
  let accountRef: string | null = null;
  if (id === WORDPRESS_PLUGIN_ID) {
    token = JSON.stringify(normalizeWordPressCredentials(body));
  } else {
    if (!body.token || typeof body.token !== "string") {
      throw new LabError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "A token is required to connect this plugin.",
        recovery: "Send { token } in the request body.",
      });
    }
    token = body.token;
    accountRef = typeof body.accountRef === "string" ? body.accountRef : null;
  }
  const now = Date.now();
  saveToken(id, token);
  store().upsertPluginConnection({
    plugin_id: id,
    status: "connected",
    account_ref: accountRef,
    connected_at: now,
    updated_at: now,
  });
  audit().info(`plugin.${id}`, "plugin connected", { accountRef });
  return json({ plugin: id, status: "connected" });
});

export const disconnectPOST = handler("plugins.disconnect", async (_req, ctx) => {
  const { id } = await ctx.params;
  requirePlugin(id);
  const now = Date.now();
  deleteToken(id);
  store().upsertPluginConnection({
    plugin_id: id,
    status: "disconnected",
    account_ref: null,
    connected_at: null,
    updated_at: now,
  });
  audit().info(`plugin.${id}`, "plugin disconnected, token deleted");
  return json({ plugin: id, status: "disconnected" });
});

export const toolsGET = handler("plugins.tools", async () => {
  return json({ tools: listTools().map(toPublicTool) });
});

export const invokePOST = handler("plugins.invoke", async (req, ctx) => {
  const { toolId } = await ctx.params;
  const body = await readJson<{ input?: Record<string, unknown> }>(req);
  const result = await invokeTool(toolId, body.input ?? {});
  return json(result, { status: result.status === "approval_required" ? 202 : 200 });
});

export const approvalsGET = handler("plugins.approvals", async (req) => {
  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? undefined;
  const rows = store().listPluginApprovals(status);
  const approvals = rows.map((r) => ({
    id: r.id,
    pluginId: r.plugin_id,
    toolId: r.tool_id,
    input: JSON.parse(r.input_json) as Record<string, unknown>,
    status: r.status,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    result: r.result_json ? (JSON.parse(r.result_json) as unknown) : null,
    error: r.error,
  }));
  return json({ approvals });
});

export const decidePOST = handler("plugins.decide", async (req, ctx) => {
  const { id } = await ctx.params;
  const body = await readJson<{ decision?: string }>(req);
  if (body.decision !== "approve" && body.decision !== "reject") {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Decision must be approve or reject.",
      recovery: "Send { decision: \"approve\" } or { decision: \"reject\" }.",
    });
  }
  const result = await decideApproval(id, body.decision === "approve");
  return json(result);
});

export const webhookGET = handler("plugins.whatsapp.webhook.verify", async (req) => {
  return handleWebhookVerify(req);
});

export const webhookPOST = handler("plugins.whatsapp.webhook.event", async (req) => {
  return handleWebhookEvent(req);
});

export const stripeWebhookPOST = handler("plugins.stripe.webhook.event", async (req) => {
  return handleStripeWebhookEvent(req);
});

export const razorpayWebhookPOST = handler("plugins.razorpay.webhook.event", async (req) => {
  return handleRazorpayWebhookEvent(req);
});
