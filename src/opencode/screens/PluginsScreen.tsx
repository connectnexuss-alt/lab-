"use client";

import ScreenHeader from "../components/ScreenHeader";

interface PluginsScreenProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

/**
 * Plugins — empty page for managing plugins.
 * Team will implement plugin installation and management later.
 */
export default function PluginsScreen({ sidebarOpen, onToggleSidebar }: PluginsScreenProps) {
  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground dark:bg-[#0f0f0f]">
      <ScreenHeader
        title="Plugins"
        subtitle="Manage your Nexuss Lab plugins"
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-[1200px] space-y-4">
          <section className="rounded-xl border border-border bg-card p-6 shadow-xs">
            <div className="flex flex-col items-center justify-center gap-4 text-center py-8">
              <div className="flex h-16 w-16 items-center justify-center rounded-xl border border-border bg-muted">
                <svg className="h-8 w-8 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14Z" />
                  <path d="M9 9h.01" />
                  <path d="M15 9h.01" />
                  <path d="M9 15h.01" />
                  <path d="M15 15h.01" />
                </svg>
              </div>
              <div>
                <h2 className="text-lg font-semibold text-foreground">No plugins yet</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Plugin management will be available in a future update.
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-border bg-card p-6 shadow-xs">
            <h3 className="mb-4 text-sm font-semibold text-foreground">Coming Soon</h3>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                <span>Browse and install plugins from the marketplace</span>
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                <span>Manage installed plugins and their configurations</span>
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                <span>Update and remove plugins</span>
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                <span>Custom plugin development tools</span>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}