/**
 * Frontend integration with the existing plugin API.
 *
 * This module only reads public plugin metadata and calls the server's OAuth
 * start / disconnect routes. It never handles OAuth tokens or secrets.
 */

export const PLUGIN_INTEGRATION_IDS = [
  "google_drive",
  "google_sheets",
  "gmail",
  "outlook",
] as const;

export type PluginIntegrationId = (typeof PLUGIN_INTEGRATION_IDS)[number];

export const PLUGIN_INTEGRATION_LABELS: Record<PluginIntegrationId, string> = {
  google_drive: "Google Drive",
  google_sheets: "Google Sheets",
  gmail: "Gmail",
  outlook: "Microsoft Outlook",
};

export interface PluginIntegration {
  id: PluginIntegrationId;
  name: string;
  description: string;
  auth: string;
  scopes: string[];
  toolCount: number;
  status: string;
  accountRef: string | null;
  connectedAt: number | null;
  available: boolean;
}

export type IntegrationsFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface ApiErrorPayload {
  error?: { message?: unknown };
  message?: unknown;
}

interface RawPlugin {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  auth?: unknown;
  scopes?: unknown;
  tools?: unknown;
  status?: unknown;
  accountRef?: unknown;
  connectedAt?: unknown;
}

const SCOPE_LABELS: Record<string, string> = {
  "https://www.googleapis.com/auth/drive.metadata.readonly": "View Drive file metadata",
  "https://www.googleapis.com/auth/drive.readonly": "Read Drive files",
  "https://www.googleapis.com/auth/spreadsheets.readonly": "Read Google Sheets",
  "https://www.googleapis.com/auth/gmail.readonly": "Read Gmail messages",
  offline_access: "Keep the connection active",
  "https://graph.microsoft.com/Mail.Read": "Read Outlook mail",
};

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  invalid_state: "The connection request expired or was changed. Please try again.",
  access_denied: "You cancelled sign-in or denied access. No connection was created.",
  insufficient_scopes: "The provider did not grant the required read-only permissions.",
  unknown_plugin: "That integration is not available on this server.",
  invalid_config: "The OAuth client is not configured on the server. Ask an administrator to check it.",
  token_exchange_failed: "The provider could not complete the connection. Please try again.",
  provider_error: "The provider rejected the connection. Please try again.",
};

export interface OAuthResultNotice {
  kind: "success" | "error";
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isIntegrationId(value: string): value is PluginIntegrationId {
  return (PLUGIN_INTEGRATION_IDS as readonly string[]).includes(value);
}

function readErrorMessage(response: Response, body: unknown): string {
  const payload = isRecord(body) ? (body as ApiErrorPayload) : undefined;
  const message = payload?.error?.message ?? payload?.message;
  if (typeof message === "string" && message.trim()) return message;
  return `Request failed (${response.status})`;
}

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => undefined);
}

export function oauthStartPath(id: PluginIntegrationId): string {
  return `/api/plugins/${encodeURIComponent(id)}/oauth/start`;
}

export function disconnectPath(id: PluginIntegrationId): string {
  return `/api/plugins/${encodeURIComponent(id)}/disconnect`;
}

export function friendlyScope(scope: string): string {
  return SCOPE_LABELS[scope] ?? "Additional read-only permission";
}

export function oauthResultNotice(search: string): OAuthResultNotice | null {
  const params = new URLSearchParams(search);
  const result = params.get("oauth");
  if (!result) return null;

  if (result === "connected") {
    const id = params.get("plugin");
    const name = id && isIntegrationId(id) ? PLUGIN_INTEGRATION_LABELS[id] : "The integration";
    return { kind: "success", message: `${name} connected successfully.` };
  }

  const reason = params.get("reason") ?? "provider_error";
  return {
    kind: "error",
    message: OAUTH_ERROR_MESSAGES[reason] ?? OAUTH_ERROR_MESSAGES.provider_error,
  };
}

function fallbackIntegration(id: PluginIntegrationId): PluginIntegration {
  return {
    id,
    name: PLUGIN_INTEGRATION_LABELS[id],
    description: "This integration is not available on the connected server.",
    auth: "oauth",
    scopes: [],
    toolCount: 0,
    status: "unavailable",
    accountRef: null,
    connectedAt: null,
    available: false,
  };
}

function toIntegration(raw: RawPlugin): PluginIntegration | null {
  if (typeof raw.id !== "string" || !isIntegrationId(raw.id)) return null;
  const id = raw.id;
  const scopes = Array.isArray(raw.scopes) ? raw.scopes.filter((s): s is string => typeof s === "string") : [];
  const tools = Array.isArray(raw.tools) ? raw.tools.filter(isRecord).length : 0;
  return {
    id,
    name: typeof raw.name === "string" && raw.name ? raw.name : PLUGIN_INTEGRATION_LABELS[id],
    description: typeof raw.description === "string" ? raw.description : "",
    auth: typeof raw.auth === "string" ? raw.auth : "oauth",
    scopes,
    toolCount: tools,
    status: typeof raw.status === "string" && raw.status ? raw.status : "disconnected",
    accountRef: typeof raw.accountRef === "string" && raw.accountRef ? raw.accountRef : null,
    connectedAt: typeof raw.connectedAt === "number" ? raw.connectedAt : null,
    available: true,
  };
}

/** Fetch public plugin metadata and keep only the four supported integrations. */
export async function fetchPluginIntegrations(
  fetchImpl: IntegrationsFetch = (...args) => fetch(...args)
): Promise<PluginIntegration[]> {
  const response = await fetchImpl("/api/plugins", { cache: "no-store" });
  const body = await readJson(response);
  if (!response.ok) throw new Error(readErrorMessage(response, body));

  const rawPlugins = isRecord(body) && Array.isArray(body.plugins) ? (body.plugins as RawPlugin[]) : [];
  const byId = new Map<PluginIntegrationId, PluginIntegration>();
  for (const raw of rawPlugins) {
    const integration = toIntegration(raw);
    if (integration) byId.set(integration.id, integration);
  }
  return PLUGIN_INTEGRATION_IDS.map((id) => byId.get(id) ?? fallbackIntegration(id));
}

/** Disconnect via the existing server route; no token is sent from the browser. */
export async function disconnectPlugin(
  id: PluginIntegrationId,
  fetchImpl: IntegrationsFetch = (...args) => fetch(...args)
): Promise<void> {
  const response = await fetchImpl(disconnectPath(id), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const body = await readJson(response);
  if (!response.ok) throw new Error(readErrorMessage(response, body));
}
