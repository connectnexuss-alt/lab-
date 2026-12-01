/**
 * Secure, short-lived OAuth state storage.
 *
 * Only a SHA-256 hash of the state is persisted. The raw state lives in the
 * browser's HttpOnly cookie and in the provider callback URL, so an attacker
 * cannot read it from the database. A state is consumed atomically and can
 * never be used twice.
 */

import { createHash, randomBytes } from "node:crypto";
import { LabError } from "@/server/errors";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "@/server/plugins/token-store";
import { store, type OAuthStateRow } from "@/server/store";
import { OAUTH_STATE_COOKIE, OAUTH_STATE_TTL_MS, type OAuthProvider } from "./config";

const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface IssuedOAuthState {
  state: string;
  stateHash: string;
  codeVerifier?: string;
  codeChallenge?: string;
  codeChallengeMethod?: "S256";
  expiresAt: number;
}

export interface ConsumedOAuthState {
  pluginId: string;
  provider: OAuthProvider;
  codeVerifier?: string;
  redirectUri: string;
  scopes: string[];
}

function hashState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

export function isValidStateFormat(state: string): boolean {
  return STATE_PATTERN.test(state);
}

export function issueOAuthState(input: {
  pluginId: string;
  provider: OAuthProvider;
  redirectUri: string;
  scopes: string[];
  usePkce: boolean;
}): IssuedOAuthState {
  const state = randomBytes(32).toString("base64url");
  const stateHash = hashState(state);
  const now = Date.now();
  const expiresAt = now + OAUTH_STATE_TTL_MS;
  const codeVerifier = input.usePkce ? randomBytes(32).toString("base64url") : undefined;
  const codeChallenge = codeVerifier
    ? createHash("sha256").update(codeVerifier).digest("base64url")
    : undefined;
  const storedVerifier = codeVerifier ? JSON.stringify(encryptSecret(codeVerifier)) : null;

  store().deleteExpiredOAuthStates(now);
  store().insertOAuthState({
    state_hash: stateHash,
    plugin_id: input.pluginId,
    provider: input.provider,
    code_challenge: codeChallenge ?? null,
    code_challenge_method: codeChallenge ? "S256" : null,
    code_verifier: storedVerifier,
    redirect_uri: input.redirectUri,
    scopes_json: JSON.stringify(input.scopes),
    created_at: now,
    expires_at: expiresAt,
    used_at: null,
  });

  return {
    state,
    stateHash,
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: codeChallenge ? "S256" : undefined,
    expiresAt,
  };
}

/** Consume a state exactly once. Throws a generic error for invalid/replayed states. */
export function consumeOAuthState(rawState: string): ConsumedOAuthState {
  if (!isValidStateFormat(rawState)) {
    throw invalidState();
  }

  store().deleteExpiredOAuthStates(Date.now());
  const row: OAuthStateRow | undefined = store().consumeOAuthState(hashState(rawState), Date.now());
  if (!row) return invalidState();

  let scopes: string[];
  try {
    const parsed = JSON.parse(row.scopes_json) as unknown;
    scopes = Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return invalidState();
  }

  let codeVerifier: string | undefined;
  if (row.code_challenge_method === "S256" && row.code_verifier) {
    try {
      codeVerifier = decryptSecret(JSON.parse(row.code_verifier) as EncryptedSecret);
    } catch {
      return invalidState();
    }
  }

  return {
    pluginId: row.plugin_id,
    provider: row.provider as OAuthProvider,
    codeVerifier,
    redirectUri: row.redirect_uri,
    scopes,
  };
}

function invalidState(): never {
  throw new LabError({
    code: "INVALID_REQUEST",
    status: 400,
    message: "The OAuth state is invalid, expired, or already used.",
    recovery: "Start the connection again from the plugin connection page.",
  });
}

export function serializeStateCookie(state: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${OAUTH_STATE_COOKIE}=${state}`,
    "Path=/api/plugins",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearStateCookie(secure: boolean): string {
  const parts = [
    `${OAUTH_STATE_COOKIE}=`,
    "Path=/api/plugins",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function readStateCookie(req: Request): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== OAUTH_STATE_COOKIE) continue;
    const value = rest.join("=");
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}
