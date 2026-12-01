/**
 * Provider-specific OAuth endpoints built on the shared OAuth state/token
 * infrastructure. Uses the platform fetch API only; no new dependencies and
 * no provider SDK is required for authorization-code handling.
 *
 * Secrets and authorization codes are sent in POST bodies only and are never
 * included in errors, audit data, or returned to the browser.
 */

import { LabError } from "@/server/errors";
import { getOAuthClientConfig, type OAuthProvider } from "./config";

export interface OAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

export type RemoteRevokeResult = "revoked" | "unsupported" | "failed";

const REQUEST_TIMEOUT_MS = 10_000;
const SAFE_ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

export function buildAuthorizationUrl(
  provider: OAuthProvider,
  options: { state: string; scopes: string[]; codeChallenge?: string }
): string {
  const config = getOAuthClientConfig(provider);

  if (provider === "google") {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", config.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", options.scopes.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("state", options.state);
    return url.toString();
  }

  if (!options.codeChallenge) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 500,
      message: "Microsoft OAuth requires PKCE.",
      recovery: "Restart the Microsoft connection flow.",
    });
  }

  const url = new URL(`https://login.microsoftonline.com/${config.tenant}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", options.scopes.join(" "));
  url.searchParams.set("state", options.state);
  url.searchParams.set("code_challenge", options.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function exchangeAuthorizationCode(
  provider: OAuthProvider,
  options: { code: string; redirectUri: string; codeVerifier?: string }
): Promise<OAuthTokenResponse> {
  const config = getOAuthClientConfig(provider);
  const params: Record<string, string> = {
    grant_type: "authorization_code",
    code: options.code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: options.redirectUri,
  };
  if (provider === "microsoft") {
    if (!options.codeVerifier) {
      throw new LabError({
        code: "AUTH_FAILED",
        status: 500,
        message: "Microsoft OAuth requires a PKCE verifier.",
        recovery: "Restart the Microsoft connection flow.",
      });
    }
    params.code_verifier = options.codeVerifier;
  }
  return postTokenRequest(provider, tokenEndpoint(provider, config.tenant), params);
}

export function refreshAccessToken(
  provider: OAuthProvider,
  refreshToken: string,
  scope?: string
): Promise<OAuthTokenResponse> {
  const config = getOAuthClientConfig(provider);
  const params: Record<string, string> = {
    grant_type: "refresh_token",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
  };
  if (provider === "microsoft" && scope) params.scope = scope;
  return postTokenRequest(provider, tokenEndpoint(provider, config.tenant), params);
}

/** Best-effort remote revocation. Never throws; local deletion always follows. */
export async function revokeRemoteToken(
  provider: OAuthProvider,
  token: string
): Promise<RemoteRevokeResult> {
  if (provider === "microsoft") {
    // Microsoft identity platform v2 does not expose a public refresh-token
    // revocation endpoint for this flow. Local deletion is the supported path.
    return "unsupported";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({ token }).toString(),
      signal: controller.signal,
    });
    return response.ok ? "revoked" : "failed";
  } catch {
    return "failed";
  } finally {
    clearTimeout(timer);
  }
}

function tokenEndpoint(provider: OAuthProvider, tenant?: string): string {
  if (provider === "google") return "https://oauth2.googleapis.com/token";
  return `https://login.microsoftonline.com/${tenant || "common"}/oauth2/v2.0/token`;
}

async function postTokenRequest(
  provider: OAuthProvider,
  endpoint: string,
  params: Record<string, string>
): Promise<OAuthTokenResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(params).toString(),
      signal: controller.signal,
    });
  } catch {
    throw tokenError(provider, "token endpoint could not be reached");
  } finally {
    clearTimeout(timer);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw tokenError(provider, `token endpoint returned HTTP ${response.status}`);
  }

  const errorCode = safeErrorCode((payload as { error?: unknown } | null)?.error);
  if (!response.ok) {
    throw tokenError(provider, errorCode ? `token endpoint rejected the request (${errorCode})` : `HTTP ${response.status}`);
  }

  const accessToken = (payload as { access_token?: unknown } | null)?.access_token;
  if (typeof accessToken !== "string" || !accessToken) {
    throw tokenError(provider, "token response did not contain an access token");
  }

  const raw = payload as Record<string, unknown>;
  return {
    access_token: accessToken,
    refresh_token: typeof raw.refresh_token === "string" ? raw.refresh_token : undefined,
    expires_in: typeof raw.expires_in === "number" && raw.expires_in > 0 ? raw.expires_in : undefined,
    scope: typeof raw.scope === "string" ? raw.scope : undefined,
    token_type: typeof raw.token_type === "string" ? raw.token_type : "Bearer",
  };
}

function safeErrorCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_ERROR_CODE.test(value) ? value : undefined;
}

function tokenError(provider: OAuthProvider, detail: string): LabError {
  return new LabError({
    code: "AUTH_FAILED",
    status: 502,
    message: `The ${provider} token endpoint could not complete OAuth authorization.`,
    detail,
    recovery: "Disconnect and reconnect this plugin, or check the server OAuth configuration.",
  });
}
