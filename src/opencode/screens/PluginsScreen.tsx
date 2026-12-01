"use client";

import { useCallback, useEffect, useState } from "react";
import ScreenHeader from "../components/ScreenHeader";
import IntegrationCard from "../components/IntegrationCard";
import {
  disconnectPlugin,
  fetchPluginIntegrations,
  oauthResultNotice,
  PLUGIN_INTEGRATION_LABELS,
  type OAuthResultNotice,
  type PluginIntegration,
  type PluginIntegrationId,
} from "@/services/pluginIntegrations";

interface PluginsScreenProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

/**
 * Native plugin connections. Uses only the existing plugin API: public list
 * metadata, the OAuth start redirect, and the disconnect route.
 */
export default function PluginsScreen({ sidebarOpen, onToggleSidebar }: PluginsScreenProps) {
  const [integrations, setIntegrations] = useState<PluginIntegration[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Partial<Record<PluginIntegrationId, boolean>>>({});
  const [actionErrors, setActionErrors] = useState<Partial<Record<PluginIntegrationId, string>>>({});
  const [notice, setNotice] = useState<OAuthResultNotice | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setIntegrations(await fetchPluginIntegrations());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load plugin status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const result = oauthResultNotice(window.location.search);
    if (!result) return;
    setNotice(result);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const setBusyFor = (id: PluginIntegrationId, value: boolean) => {
    setBusy((current) => ({ ...current, [id]: value }));
  };

  const handleDisconnect = async (id: PluginIntegrationId) => {
    const integration = integrations.find((item) => item.id === id);
    const name = integration?.name ?? PLUGIN_INTEGRATION_LABELS[id];
    if (typeof window !== "undefined" && !window.confirm(`Disconnect ${name}? This removes its saved connection.`)) {
      return;
    }

    setActionErrors((current) => ({ ...current, [id]: undefined }));
    setNotice(null);
    setBusyFor(id, true);
    try {
      await disconnectPlugin(id);
      setIntegrations((current) =>
        current.map((item) =>
          item.id === id ? { ...item, status: "disconnected", accountRef: null, connectedAt: null } : item
        )
      );
      setNotice({ kind: "success", message: `${name} disconnected.` });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Disconnect failed. Please try again.";
      setActionErrors((current) => ({ ...current, [id]: message }));
    } finally {
      setBusyFor(id, false);
    }
  };

  const connectedCount = integrations.filter((item) => item.status === "connected").length;

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground dark:bg-[#0f0f0f]">
      <ScreenHeader
        title="Plugins"
        subtitle={`${connectedCount}/${integrations.length || 4} connected`}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-[1200px] space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-sm font-semibold">Native integrations</h1>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                Connect Google Drive, Google Sheets, Gmail and Microsoft Outlook with read-only access. The browser
                never receives or stores OAuth tokens.
              </p>
            </div>
            <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          {notice && (
            <div
              role="status"
              className={`rounded-lg border px-3 py-2 text-[11.5px] ${
                notice.kind === "success"
                  ? "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "border-destructive/40 bg-destructive/10 text-destructive"
              }`}
            >
              {notice.message}
            </div>
          )}

          {loadError && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11.5px] text-destructive"
            >
              Could not load integrations: {loadError}
            </div>
          )}

          {loading && integrations.length === 0 ? (
            <div className="flex items-center justify-center py-16" role="status" aria-label="Loading plugins">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-border border-t-primary" />
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              {integrations.map((integration) => (
                <IntegrationCard
                  key={integration.id}
                  integration={integration}
                  busy={!!busy[integration.id]}
                  error={actionErrors[integration.id] ?? null}
                  onConnect={(id) => {
                    setNotice(null);
                    setBusyFor(id, true);
                  }}
                  onDisconnect={(id) => void handleDisconnect(id)}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
