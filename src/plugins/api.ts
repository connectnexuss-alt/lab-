import { apiGet, apiSend } from "@/opencode/api";

export interface PluginListItem {
  id: string;
  name: string;
  description: string;
  auth: "oauth" | "token";
  status: "connected" | "disconnected";
}

export interface PluginConnectValues {
  token: string;
  keyId: string;
  keySecret: string;
  siteUrl: string;
  username: string;
  applicationPassword: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePlugin(value: unknown): PluginListItem {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    (value.auth !== "oauth" && value.auth !== "token") ||
    (value.status !== "connected" && value.status !== "disconnected")
  ) {
    throw new Error("The plugins response contained an invalid plugin entry.");
  }
  return {
    id: value.id,
    name: value.name,
    description: value.description,
    auth: value.auth,
    status: value.status,
  };
}

export async function fetchPlugins(): Promise<PluginListItem[]> {
  const response = await apiGet<unknown>("/api/plugins");
  if (!isRecord(response) || !Array.isArray(response.plugins)) {
    throw new Error("The plugins response did not contain a plugins list.");
  }
  return response.plugins.map(parsePlugin);
}

export function createConnectBody(
  pluginId: string,
  values: PluginConnectValues
): { token: string } | { siteUrl: string; username: string; applicationPassword: string } {
  if (pluginId === "wordpress") {
    return {
      siteUrl: values.siteUrl,
      username: values.username,
      applicationPassword: values.applicationPassword,
    };
  }
  if (pluginId === "razorpay") {
    return {
      token: JSON.stringify({ key_id: values.keyId, key_secret: values.keySecret }),
    };
  }
  return { token: values.token };
}

export async function connectPlugin(
  pluginId: string,
  values: PluginConnectValues
): Promise<void> {
  await apiSend(
    `/api/plugins/${encodeURIComponent(pluginId)}/connect`,
    "POST",
    createConnectBody(pluginId, values)
  );
}
