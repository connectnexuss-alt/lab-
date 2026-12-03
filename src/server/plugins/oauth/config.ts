/**
 * Shared OAuth configuration for Google and Microsoft plugin connections.
 *
 * This module holds configuration and allowed scope sets only. It performs no
 * network calls and never reads or returns secret values to the browser.
 */

import { LabError } from "@/server/errors";

export type OAuthProvider = "google" | "microsoft";

export type OAuthPluginId = "google_drive" | "google_sheets" | "gmail" | "outlook" | "google_calendar";

export interface OAuthPluginConfig {
  pluginId: OAuthPluginId;
  provider: OAuthProvider;
  /** Least-privilege scopes requested when none are supplied explicitly. */
  defaultScopes: string[];
  /** Maximum scopes this plugin may ever request through the OAuth start route. */
  allowedScopes: string[];
}

// Drive, Sheets and Gmail scopes are read-only. The Calendar events scope
// allows creating and editing events for the Google Calendar plugin tools.
const GOOGLE_SCOPES = {
  driveMetadataReadonly: "https://www.googleapis.com/auth/drive.metadata.readonly",
  driveReadonly: "https://www.googleapis.com/auth/drive.readonly",
  spreadsheetsReadonly: "https://www.googleapis.com/auth/spreadsheets.readonly",
  gmailReadonly: "https://www.googleapis.com/auth/gmail.readonly",
  calendarEvents: "https://www.googleapis.com/auth/calendar.events",
  calendarFreebusy: "https://www.googleapis.com/auth/calendar.freebusy",
} as const;

export const GOOGLE_DRIVE_SCOPES = {
  metadataReadonly: GOOGLE_SCOPES.driveMetadataReadonly,
  readonly: GOOGLE_SCOPES.driveReadonly,
} as const;

export const GOOGLE_SHEETS_SCOPES = {
  readonly: GOOGLE_SCOPES.spreadsheetsReadonly,
} as const;

export const GMAIL_SCOPES = {
  readonly: GOOGLE_SCOPES.gmailReadonly,
} as const;

export const GOOGLE_CALENDAR_SCOPES = {
  events: GOOGLE_SCOPES.calendarEvents,
  freebusy: GOOGLE_SCOPES.calendarFreebusy,
} as const;

export const MICROSOFT_SCOPES = {
  offlineAccess: "offline_access",
  mailRead: "https://graph.microsoft.com/Mail.Read",
} as const;

export const OUTLOOK_SCOPES = {
  offlineAccess: MICROSOFT_SCOPES.offlineAccess,
  mailRead: MICROSOFT_SCOPES.mailRead,
} as const;

export const OAUTH_PLUGINS: Record<OAuthPluginId, OAuthPluginConfig> = {
  google_drive: {
    pluginId: "google_drive",
    provider: "google",
    defaultScopes: [GOOGLE_DRIVE_SCOPES.metadataReadonly, GOOGLE_DRIVE_SCOPES.readonly],
    allowedScopes: [GOOGLE_DRIVE_SCOPES.metadataReadonly, GOOGLE_DRIVE_SCOPES.readonly],
  },
  google_sheets: {
    pluginId: "google_sheets",
    provider: "google",
    defaultScopes: [GOOGLE_SHEETS_SCOPES.readonly],
    allowedScopes: [GOOGLE_SHEETS_SCOPES.readonly],
  },
  gmail: {
    pluginId: "gmail",
    provider: "google",
    defaultScopes: [GMAIL_SCOPES.readonly],
    allowedScopes: [GMAIL_SCOPES.readonly],
  },
  outlook: {
    pluginId: "outlook",
    provider: "microsoft",
    defaultScopes: [OUTLOOK_SCOPES.offlineAccess, OUTLOOK_SCOPES.mailRead],
    allowedScopes: [OUTLOOK_SCOPES.offlineAccess, OUTLOOK_SCOPES.mailRead],
  },
  google_calendar: {
    pluginId: "google_calendar",
    provider: "google",
    defaultScopes: [GOOGLE_CALENDAR_SCOPES.events, GOOGLE_CALENDAR_SCOPES.freebusy],
    allowedScopes: [GOOGLE_CALENDAR_SCOPES.events, GOOGLE_CALENDAR_SCOPES.freebusy],
  },
};

export const OAUTH_STATE_COOKIE = "nexuss_oauth_state";
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export function isOAuthPluginId(value: string): value is OAuthPluginId {
  return Object.prototype.hasOwnProperty.call(OAUTH_PLUGINS, value);
}

export function getOAuthPluginConfig(pluginId: string): OAuthPluginConfig {
  if (!isOAuthPluginId(pluginId)) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `OAuth is not configured for plugin: ${pluginId}`,
      recovery: "Use a configured Google or Microsoft plugin id.",
    });
  }
  return OAUTH_PLUGINS[pluginId];
}

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  tenant?: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 503,
      message: `${name} is not configured.`,
      recovery: "Set the OAuth configuration in the server environment and restart the Lab.",
    });
  }
  return value.trim();
}

function validatedRedirectUri(provider: OAuthProvider): string {
  const raw = requiredEnv(
    provider === "google" ? "GOOGLE_OAUTH_REDIRECT_URI" : "MICROSOFT_OAUTH_REDIRECT_URI"
  );

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw configError(provider, "redirect URI is not a valid absolute URL");
  }

  const development = process.env.NODE_ENV !== "production";
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(development && loopback && url.protocol === "http:")) {
    throw configError(provider, "redirect URI must use HTTPS, except HTTP on localhost outside production");
  }
  if (url.username || url.password) {
    throw configError(provider, "redirect URI must not contain credentials");
  }
  if (url.search || url.hash) {
    throw configError(provider, "redirect URI must not contain a query string or fragment");
  }
  if (url.pathname !== "/api/plugins/oauth/callback") {
    throw configError(provider, "redirect URI path must be /api/plugins/oauth/callback");
  }

  return raw;
}

function configError(provider: OAuthProvider, reason: string): LabError {
  return new LabError({
    code: "AUTH_FAILED",
    status: 503,
    message: `OAuth configuration is invalid for ${provider}.`,
    detail: reason,
    recovery: "Check the OAuth redirect URI configured in the server environment.",
  });
}

export function getOAuthClientConfig(provider: OAuthProvider): OAuthClientConfig {
  if (provider === "google") {
    return {
      clientId: requiredEnv("GOOGLE_CLIENT_ID"),
      clientSecret: requiredEnv("GOOGLE_CLIENT_SECRET"),
      redirectUri: validatedRedirectUri("google"),
    };
  }

  const tenant = (process.env.MICROSOFT_OAUTH_TENANT || "common").trim();
  if (!/^[A-Za-z0-9.-]+$/.test(tenant) || tenant.length > 128) {
    throw configError("microsoft", "tenant must be common, organizations, consumers, or a tenant id");
  }
  return {
    clientId: requiredEnv("MICROSOFT_CLIENT_ID"),
    clientSecret: requiredEnv("MICROSOFT_CLIENT_SECRET"),
    redirectUri: validatedRedirectUri("microsoft"),
    tenant,
  };
}

/** Verify an incoming callback URL belongs to the configured redirect URI. */
export function assertCallbackMatchesConfig(provider: OAuthProvider, requestUrl: string): void {
  const configured = validatedRedirectUri(provider);
  const expected = new URL(configured);
  const actual = new URL(requestUrl);

  if (
    expected.protocol !== actual.protocol ||
    expected.host !== actual.host ||
    expected.pathname !== actual.pathname
  ) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 400,
      message: `OAuth callback URL does not match the configured ${provider} redirect URI.`,
      recovery: "Open the callback from the configured redirect URI only.",
    });
  }
}

export function normalizeScopes(provider: OAuthProvider, scopeValue: string | undefined): string[] {
  if (!scopeValue) return [];
  const decoded = provider === "microsoft" ? safeDecode(scopeValue) : scopeValue;
  return decoded.split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function validateRequestedScopes(pluginId: OAuthPluginId, requested: string[]): string[] {
  const config = OAUTH_PLUGINS[pluginId];
  const unique = [...new Set(requested.map((scope) => scope.trim()).filter(Boolean))];
  const scopes = unique.length > 0 ? unique : [...config.defaultScopes];

  if (config.provider === "microsoft" && !scopes.includes(MICROSOFT_SCOPES.offlineAccess)) {
    scopes.unshift(MICROSOFT_SCOPES.offlineAccess);
  }

  const allowed = new Set(config.allowedScopes);
  const rejected = scopes.filter((scope) => !allowed.has(scope));
  if (rejected.length > 0) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "One or more requested OAuth scopes are not allowed for this plugin.",
      recovery: "Request only the documented scopes for this plugin.",
    });
  }

  return scopes;
}

export function assertGrantedScopes(
  pluginId: OAuthPluginId,
  grantedScopeValue: string | undefined,
  requiredScopes: string[]
): void {
  if (requiredScopes.length === 0) return;
  const config = OAUTH_PLUGINS[pluginId];
  const granted = normalizeScopes(config.provider, grantedScopeValue);
  const compare = (scope: string) => (config.provider === "microsoft" ? scope.toLowerCase() : scope);
  const grantedSet = new Set(granted.map(compare));
  // Microsoft returns resource scopes in `scope`; offline_access is an OAuth
  // flag that enables refresh tokens and is not normally echoed back.
  const missing = requiredScopes
    .filter((scope) => !(config.provider === "microsoft" && scope === MICROSOFT_SCOPES.offlineAccess))
    .filter((scope) => !grantedSet.has(compare(scope)));

  if (missing.length > 0) {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 403,
      message: `The connected ${config.provider} account has not granted all required scopes.`,
      recovery: "Disconnect and reconnect this plugin, granting the requested scopes.",
    });
  }
}
