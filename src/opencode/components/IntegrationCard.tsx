"use client";

import { friendlyScope, oauthStartPath, type PluginIntegration, type PluginIntegrationId } from "@/services/pluginIntegrations";

interface IntegrationCardProps {
  integration: PluginIntegration;
  busy?: boolean;
  error?: string | null;
  onConnect?: (id: PluginIntegrationId) => void;
  onDisconnect?: (id: PluginIntegrationId) => void;
}

/**
 * Presentational card for one native integration. It renders only public
 * metadata from GET /api/plugins — never tokens, secrets, or raw credentials.
 */
export default function IntegrationCard({
  integration,
  busy = false,
  error = null,
  onConnect,
  onDisconnect,
}: IntegrationCardProps) {
  const connected = integration.status === "connected";
  const unavailable = !integration.available;
  const statusLabel = unavailable ? "unavailable" : connected ? "connected" : "disconnected";

  return (
    <article className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-[11px] font-bold text-foreground"
              aria-hidden="true"
            >
              {integration.name.slice(0, 1)}
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-[13px] font-semibold">{integration.name}</h3>
              <p className="truncate font-mono text-[10px] text-muted-foreground/70">{integration.id}</p>
            </div>
          </div>
          <p className="mt-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
            {integration.description}
          </p>
        </div>
        <span
          className={`chip shrink-0 ${
            connected ? "border-emerald-600/40" : unavailable ? "border-destructive/40" : ""
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              connected ? "bg-emerald-500" : unavailable ? "bg-destructive" : "bg-muted-foreground/40"
            }`}
          />
          {statusLabel}
        </span>
      </div>

      <div className="mt-3 rounded-lg border border-border/70 bg-background/40 p-3">
        <div className="label">Permissions</div>
        {integration.scopes.length > 0 ? (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {integration.scopes.map((scope) => (
              <li
                key={scope}
                className="rounded-md border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground"
              >
                {friendlyScope(scope)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-[10.5px] text-muted-foreground">No permissions are currently listed.</p>
        )}
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-2 text-[10.5px] text-muted-foreground">
        <div>
          <dt className="font-semibold text-foreground/80">Tools</dt>
          <dd className="font-mono">{integration.toolCount}</dd>
        </div>
        <div>
          <dt className="font-semibold text-foreground/80">Account</dt>
          <dd className="truncate font-mono" title={connected ? (integration.accountRef ?? undefined) : undefined}>
            {connected ? integration.accountRef || "Connected account" : "—"}
          </dd>
        </div>
      </dl>

      {error && (
        <p className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-[10.5px] text-destructive">
          {error}
        </p>
      )}

      <div className="mt-4 flex justify-end">
        {unavailable ? (
          <button type="button" disabled className="btn cursor-not-allowed opacity-60">
            Unavailable
          </button>
        ) : connected ? (
          <button
            type="button"
            onClick={() => onDisconnect?.(integration.id)}
            disabled={busy}
            className="btn btn-danger cursor-pointer disabled:cursor-wait disabled:opacity-70"
          >
            {busy ? "Disconnecting…" : "Disconnect"}
          </button>
        ) : (
          <a
            href={oauthStartPath(integration.id)}
            onClick={(event) => {
              if (busy) {
                event.preventDefault();
                return;
              }
              onConnect?.(integration.id);
            }}
            aria-disabled={busy}
            className="btn btn-primary cursor-pointer disabled:cursor-wait disabled:opacity-70"
          >
            {busy ? "Opening sign-in…" : "Connect"}
          </a>
        )}
      </div>
    </article>
  );
}
