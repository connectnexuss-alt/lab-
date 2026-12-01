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
import {
  assertCallbackMatchesConfig,
  getOAuthClientConfig,
  getOAuthPluginConfig,
  isOAuthPluginId,
  OAUTH_STATE_TTL_MS,
  validateRequestedScopes,
} from "@/server/plugins/oauth/config";
import { buildAuthorizationUrl, exchangeAuthorizationCode } from "@/server/plugins/oauth/providers";
import {
  clearStateCookie,
  consumeOAuthState,
  issueOAuthState,
  readStateCookie,
  serializeStateCookie,
} from "@/server/plugins/oauth/state-store";
import { disconnectOAuthToken, storeOAuthToken } from "@/server/plugins/oauth/tokens";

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

function isSecureRequest(req: Request): boolean {
  if (process.env.NODE_ENV === "production") return true;
  const forwarded = req.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]?.trim() === "https";
  return new URL(req.url).protocol === "https:";
}

function redirectWithOAuthResult(secure: boolean, reason: string, pluginId?: string): Response {
  const query = pluginId
    ? `oauth=connected&plugin=${encodeURIComponent(pluginId)}`
    : `oauth=error&reason=${encodeURIComponent(reason)}`;
  return new Response(null, {
    status: 302,
    headers: {
      Location: `/?${query}`,
      "Cache-Control": "no-store",
      "Set-Cookie": clearStateCookie(secure),
    },
  });
}

function safeOAuthFailureReason(error: unknown): string {
  if (!(error instanceof LabError)) return "provider_error";
  switch (error.status) {
    case 400:
      return "invalid_state";
    case 401:
      return "access_denied";
    case 403:
      return "insufficient_scopes";
    case 404:
      return "unknown_plugin";
    case 503:
      return "invalid_config";
    case 502:
      return "token_exchange_failed";
    default:
      return "provider_error";
  }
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
      message: `Plugin ${id} uses OAuth. Token-based connect is not available for this plugin.`,
      recovery: `Start the OAuth flow with GET /api/plugins/${id}/oauth/start.`,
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
  const registered = getPlugin(id);
  if (!registered && !isOAuthPluginId(id)) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Unknown plugin: ${id}`,
      recovery: "List plugins first with GET /api/plugins.",
    });
  }

  const now = Date.now();
  if (isOAuthPluginId(id)) {
    const revoke = await disconnectOAuthToken(id);
    audit().info(`plugin.${id}`, "oauth disconnected, token deleted", { revoke });
  } else {
    deleteToken(id);
    audit().info(`plugin.${id}`, "plugin disconnected, token deleted");
  }
  store().upsertPluginConnection({
    plugin_id: id,
    status: "disconnected",
    account_ref: null,
    connected_at: null,
    updated_at: now,
  });
  return json({ plugin: id, status: "disconnected" });
});

export const oauthStartGET = handler("plugins.oauth.start", async (req, ctx) => {
  const { id } = await ctx.params;
  const config = getOAuthPluginConfig(id);
  const url = new URL(req.url);
  const rawScopes = url.searchParams.get("scopes") ?? url.searchParams.get("scope") ?? "";
  const requested = rawScopes ? rawScopes.split(/[\s,]+/) : [];
  const scopes = validateRequestedScopes(config.pluginId, requested);
  const clientConfig = getOAuthClientConfig(config.provider);
  const issued = issueOAuthState({
    pluginId: config.pluginId,
    provider: config.provider,
    redirectUri: clientConfig.redirectUri,
    scopes,
    usePkce: config.provider === "microsoft",
  });
  const authorizationUrl = buildAuthorizationUrl(config.provider, {
    state: issued.state,
    scopes,
    codeChallenge: issued.codeChallenge,
  });

  audit().info(`plugin.${id}`, "oauth flow started", {
    provider: config.provider,
    scopes,
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizationUrl,
      "Cache-Control": "no-store",
      "Set-Cookie": serializeStateCookie(issued.state, OAUTH_STATE_TTL_MS / 1000, isSecureRequest(req)),
    },
  });
});

export const oauthCallbackGET = handler("plugins.oauth.callback", async (req) => {
  const secure = isSecureRequest(req);
  const url = new URL(req.url);
  const providerError = url.searchParams.get("error");
  const state = url.searchParams.get("state");
  const cookieState = readStateCookie(req);

  try {
    if (providerError || !state || !cookieState || state !== cookieState) {
      throw new LabError({
        code: "INVALID_REQUEST",
        status: providerError ? 401 : 400,
        message: "OAuth callback was rejected.",
        recovery: "Start the connection again from the plugin connection page.",
      });
    }

    // One-time claim happens before any code exchange, so a replayed callback
    // cannot trigger a second token exchange.
    const consumed = consumeOAuthState(state);
    assertCallbackMatchesConfig(consumed.provider, req.url);
    if (consumed.redirectUri !== getOAuthClientConfig(consumed.provider).redirectUri) {
      throw new LabError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "OAuth redirect configuration changed during the connection flow.",
        recovery: "Start the connection again.",
      });
    }

    const code = url.searchParams.get("code");
    if (!code || code.length > 4096 || /[\u0000-\u001f\u007f]/.test(code)) {
      throw new LabError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "OAuth callback did not include a valid authorization code.",
        recovery: "Start the connection again.",
      });
    }

    const tokens = await exchangeAuthorizationCode(consumed.provider, {
      code,
      redirectUri: consumed.redirectUri,
      codeVerifier: consumed.codeVerifier,
    });
    storeOAuthToken(consumed.pluginId, consumed.provider, tokens, consumed.scopes);

    const now = Date.now();
    store().upsertPluginConnection({
      plugin_id: consumed.pluginId,
      status: "connected",
      account_ref: null,
      connected_at: now,
      updated_at: now,
    });
    audit().info(`plugin.${consumed.pluginId}`, "oauth connected", {
      provider: consumed.provider,
      scopes: consumed.scopes,
    });
    return redirectWithOAuthResult(secure, "", consumed.pluginId);
  } catch (error) {
    audit().warn("plugins.oauth.callback", "oauth callback rejected", {
      reason: safeOAuthFailureReason(error),
    });
    return redirectWithOAuthResult(secure, safeOAuthFailureReason(error));
  }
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
