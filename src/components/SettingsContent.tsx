"use client";

import { useState, useEffect } from "react";
import { useChatStore } from "@/store";
import { useAuthStore } from "@/store/useAuthStore";
import UsageDashboard from "@/components/UsageDashboard";
import AccountPanel from "@/components/AccountPanel";
import OpenCodeSettingsPanel from "@/opencode/components/OpenCodeSettingsPanel";

export type SettingsTab = "account" | "usage" | "agents";

interface SettingsContentProps {
  initialTab?: SettingsTab;
}

export default function SettingsContent({ initialTab = "account" }: SettingsContentProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  return (
    <div className="space-y-4 font-sans text-xs text-foreground">
      {/* Segmented Tab Navigation */}
      <div className="flex rounded-xl bg-muted p-1 border border-border">
        <button
          type="button"
          onClick={() => setActiveTab("account")}
          className={`flex-1 rounded-lg py-1.5 font-mono text-[11px] font-medium transition-all ${
            activeTab === "account"
              ? "bg-card text-foreground border border-border shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Account
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("usage")}
          className={`flex-1 rounded-lg py-1.5 font-mono text-[11px] font-medium transition-all ${
            activeTab === "usage"
              ? "bg-card text-foreground border border-border shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Usage
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("agents")}
          className={`flex-1 rounded-lg py-1.5 font-mono text-[11px] font-medium transition-all ${
            activeTab === "agents"
              ? "bg-card text-foreground border border-border shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Agents
        </button>
      </div>

      {/* TAB: ACCOUNT */}
      {activeTab === "account" && <AccountPanel />}

      {/* TAB: USAGE */}
      {activeTab === "usage" && (
        <section>
          <UsageDashboard />
        </section>
      )}

      {/* TAB: AGENTS — OpenCode runtime (migrated Nexuss Lab) */}
      {activeTab === "agents" && <OpenCodeSettingsPanel />}
    </div>
  );
}