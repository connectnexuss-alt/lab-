"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PuzzleIcon } from "@/components/icons";
import Modal from "@/components/Modal";
import ScreenHeader from "../components/ScreenHeader";
import { usePluginsStore } from "@/plugins/store";
import type { PluginConnectValues, PluginListItem } from "@/plugins/api";

interface PluginsScreenProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

const EMPTY_VALUES: PluginConnectValues = {
  token: "",
  keyId: "",
  keySecret: "",
  siteUrl: "",
  username: "",
  applicationPassword: "",
};

function credentialFields(plugin: PluginListItem): Array<{
  key: keyof PluginConnectValues;
  label: string;
  type: string;
  placeholder: string;
}> {
  if (plugin.id === "wordpress") {
    return [
      { key: "siteUrl", label: "WordPress site URL", type: "url", placeholder: "https://example.com" },
      { key: "username", label: "Username", type: "text", placeholder: "WordPress username" },
      {
        key: "applicationPassword",
        label: "Application Password",
        type: "password",
        placeholder: "WordPress Application Password",
      },
    ];
  }
  if (plugin.id === "razorpay") {
    return [
      { key: "keyId", label: "Razorpay Key ID", type: "password", placeholder: "rzp_test_..." },
      { key: "keySecret", label: "Razorpay Key Secret", type: "password", placeholder: "Key secret" },
    ];
  }
  const label = plugin.id === "stripe" ? "Stripe secret API key" : "Access token";
  return [{ key: "token", label, type: "password", placeholder: "Enter credential" }];
}

export default function PluginsScreen({ sidebarOpen, onToggleSidebar }: PluginsScreenProps) {
  const plugins = usePluginsStore((state) => state.plugins);
  const loading = usePluginsStore((state) => state.loading);
  const error = usePluginsStore((state) => state.error);
  const refresh = usePluginsStore((state) => state.refresh);
  const connect = usePluginsStore((state) => state.connect);
  const [selectedPlugin, setSelectedPlugin] = useState<PluginListItem | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const submitConnection = async (values: PluginConnectValues) => {
    if (!selectedPlugin) return;
    await connect(selectedPlugin.id, values);
    setSelectedPlugin(null);
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground dark:bg-[#0f0f0f]">
      <ScreenHeader
        title="Plugins"
        subtitle="Integrations"
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
        showConnectionStatus={false}
      />

      <main className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-[1200px] space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p className="text-[12.5px] text-muted-foreground">
              Connect services to use their tools from your Nexuss workspace.
            </p>
            <button type="button" className="btn" onClick={() => void refresh()} disabled={loading}>
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>

          {loading && plugins.length === 0 ? (
            <div
              className="flex items-center gap-2 rounded-lg border border-border bg-card p-4 text-[12.5px] text-muted-foreground"
              role="status"
            >
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-border border-t-primary" />
              Loading plugins...
            </div>
          ) : error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
              <p className="text-[12.5px] text-destructive">{error}</p>
              <button type="button" className="btn mt-3" onClick={() => void refresh()}>
                Try again
              </button>
            </div>
          ) : plugins.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-card px-4 py-10 text-center">
              <PuzzleIcon className="mx-auto h-6 w-6 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium text-foreground">No plugins available</p>
              <p className="mt-1 text-[12px] text-muted-foreground">
                Registered integrations will appear here.
              </p>
            </div>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {plugins.map((plugin) => {
                const connected = plugin.status === "connected";
                return (
                  <li
                    key={plugin.id}
                    className="flex flex-col justify-between gap-4 rounded-lg border border-border bg-card p-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <h2 className="text-sm font-semibold text-foreground">{plugin.name}</h2>
                        <span
                          className={`chip shrink-0 ${
                            connected ? "border-emerald-600/40 text-emerald-600 dark:text-emerald-400" : ""
                          }`}
                          aria-label={`${plugin.name}: ${connected ? "Connected" : "Not connected"}`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              connected ? "bg-emerald-500" : "bg-muted-foreground/50"
                            }`}
                          />
                          {connected ? "Connected" : "Not connected"}
                        </span>
                      </div>
                      <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                        {plugin.description}
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => setSelectedPlugin(plugin)}
                      >
                        {connected ? "Reconnect" : "Connect"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </main>

      {selectedPlugin && (
        <PluginConnectDialog
          plugin={selectedPlugin}
          onClose={() => setSelectedPlugin(null)}
          onSubmit={submitConnection}
        />
      )}
    </div>
  );
}

function PluginConnectDialog({
  plugin,
  onClose,
  onSubmit,
}: {
  plugin: PluginListItem;
  onClose: () => void;
  onSubmit: (values: PluginConnectValues) => Promise<void>;
}) {
  const [values, setValues] = useState(EMPTY_VALUES);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields = credentialFields(plugin);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(values);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not connect this plugin.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={`Connect ${plugin.name}`}>
      <div className="space-y-4">
        <p className="text-[11px] text-muted-foreground">
          Credentials are sent to Nexuss for encrypted server-side storage and are never shown again.
        </p>
        <form className="space-y-3" onSubmit={(event) => void submit(event)}>
          {fields.map((field) => (
            <label key={field.key} className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">{field.label}</span>
              <input
                type={field.type}
                value={values[field.key]}
                onChange={(event) =>
                  setValues((current) => ({ ...current, [field.key]: event.target.value }))
                }
                placeholder={field.placeholder}
                required
                autoComplete={field.type === "password" ? "new-password" : "off"}
                spellCheck={false}
                disabled={submitting}
                className="field font-mono"
              />
            </label>
          ))}
          {error && (
            <p className="text-[12px] text-destructive" role="alert">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? "Connecting..." : "Connect"}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
