/**
 * Encrypted OAuth token lifecycle helpers.
 *
 * OAuth tokens are JSON-serialized and handed to the existing AES-256-GCM
 * token store, so plaintext tokens never touch SQLite, audit logs, or API
 * responses. This module is provider-agnostic; provider endpoints live in
 * providers.ts.
 */

import { LabError } from "@/server/errors";
import { deleteToken, loadToken, saveToken } from "@/server/plugins/token-store";
import {
  assertGrantedScopes,
  getOAuthPluginConfig,
  isOAuthPluginId,
  type OAuthProvider,
} from "./config";
import { refreshAccessToken, revokeRemoteToken, type OAuthTokenResponse, type RemoteRevokeResult } from "./providers";

const EXPIRY_SKEW_MS = 60_000;

export interface OAuthTokenRecord {
  provider: OAuthProvider;
  access_token: string;
  refresh_token?: string;
  expires_at: number | null;
  scope: string;
  token_type: string;
  issued_at: number;
}

export function storeOAuthToken(
  pluginId: string,
  provider: OAuthProvider,
  response: OAuthTokenResponse,
  requestedScopes: string[]
): OAuthTokenRecord {
  const config = getOAuthPluginConfig(pluginId);
  if (config.provider !== provider) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 400,
      message: "OAuth token provider does not match the plugin configuration.",
      recovery: "Restart the connection flow for this plugin.",
    });
  }

  const scope = response.scope || requestedScopes.join(" ");
  assertGrantedScopes(config.pluginId, scope, requestedScopes);

  const existing = loadOAuthToken(pluginId);
  const expiresAt =
    typeof response.expires_in === "number" && response.expires_in > 0
      ? Date.now() + response.expires_in * 1000
      : null;

  const record: OAuthTokenRecord = {
    provider,
    access_token: response.access_token,
    // A returned refresh token replaces the old one. Microsoft rotation requires
    // the previous value to be discarded immediately.
    refresh_token: response.refresh_token || existing?.refresh_token,
    expires_at: expiresAt,
    scope,
    token_type: response.token_type || "Bearer",
    issued_at: Date.now(),
  };

  saveToken(pluginId, JSON.stringify(record));
  return record;
}

export function loadOAuthToken(pluginId: string): OAuthTokenRecord | undefined {
  if (!isOAuthPluginId(pluginId)) return undefined;
  const raw = loadToken(pluginId);
  if (!raw) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 500,
      message: "The stored OAuth connection is invalid.",
      recovery: "Disconnect and reconnect this plugin.",
    });
  }

  const record = parsed as Partial<OAuthTokenRecord>;
  const expectedProvider = getOAuthPluginConfig(pluginId).provider;
  if (
    typeof record.access_token !== "string" ||
    !record.access_token ||
    record.provider !== expectedProvider ||
    typeof record.scope !== "string"
  ) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 500,
      message: "The stored OAuth connection is invalid.",
      recovery: "Disconnect and reconnect this plugin.",
    });
  }

  return {
    provider: expectedProvider,
    access_token: record.access_token,
    refresh_token: typeof record.refresh_token === "string" ? record.refresh_token : undefined,
    expires_at: typeof record.expires_at === "number" ? record.expires_at : null,
    scope: record.scope,
    token_type: typeof record.token_type === "string" ? record.token_type : "Bearer",
    issued_at: typeof record.issued_at === "number" ? record.issued_at : Date.now(),
  };
}

/** Return a usable access token, refreshing and rotating it when needed. */
export async function getValidAccessToken(pluginId: string, requiredScopes: string[] = []): Promise<string> {
  const config = getOAuthPluginConfig(pluginId);
  const record = loadOAuthToken(pluginId);
  if (!record) {
    throw new LabError({
      code: "NOT_CONNECTED",
      status: 401,
      message: `Plugin ${pluginId} is not connected.`,
      recovery: "Complete the OAuth connection flow for this plugin first.",
    });
  }

  assertGrantedScopes(config.pluginId, record.scope, requiredScopes);

  if (!isExpiring(record.expires_at)) return record.access_token;
  if (!record.refresh_token) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 401,
      message: `The ${config.provider} connection has expired.`,
      recovery: "Disconnect and reconnect this plugin.",
    });
  }

  const rotated = await refreshAccessToken(config.provider, record.refresh_token, record.scope);
  // Some providers omit `scope` on refresh; keep the previously granted scope
  // so the existing least-privilege check remains enforceable.
  const next = storeOAuthToken(
    pluginId,
    config.provider,
    { ...rotated, scope: rotated.scope || record.scope },
    []
  );
  assertGrantedScopes(config.pluginId, next.scope, requiredScopes);
  return next.access_token;
}

export async function disconnectOAuthToken(pluginId: string): Promise<RemoteRevokeResult> {
  const config = getOAuthPluginConfig(pluginId);
  let record: OAuthTokenRecord | undefined;
  try {
    record = loadOAuthToken(pluginId);
  } catch {
    // A corrupt token must never prevent local disconnect.
    record = undefined;
  }
  deleteToken(pluginId);
  if (!record) return "unsupported";

  const tokenToRevoke = record.refresh_token || record.access_token;
  return revokeRemoteToken(config.provider, tokenToRevoke);
}

function isExpiring(expiresAt: number | null): boolean {
  return expiresAt !== null && expiresAt - EXPIRY_SKEW_MS <= Date.now();
}
