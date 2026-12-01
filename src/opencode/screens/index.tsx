"use client";

import type { MainView } from "@/store/viewStore";
import { useViewStore } from "@/store/viewStore";
import { useEffect } from "react";
import WorkspaceScreen from "./WorkspaceScreen";
import ProjectsScreen from "./ProjectsScreen";
import MonitorScreen from "./MonitorScreen";
import DiagnosticsScreen from "./DiagnosticsScreen";
import SettingsScreen from "./SettingsScreen";
import PluginsScreen from "./PluginsScreen";

interface OpenCodeScreenProps {
  view: Exclude<MainView, "chat">;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

/**
 * Dispatcher for the migrated Nexuss Lab surfaces. The Nexuss chat remains the
 * default main view; the sidebar "Agents" section switches between these.
 */
export default function OpenCodeScreen({ view, sidebarOpen, onToggleSidebar }: OpenCodeScreenProps) {
  const setView = useViewStore((s) => s.setView);
  const setSettingsView = useViewStore((s) => s.setSettingsView);
  const props = { sidebarOpen, onToggleSidebar };

  // Redirect legacy views to Settings
  useEffect(() => {
    const viewStr = view as string;
    if (viewStr === "monitor") {
      setView("settings");
      setSettingsView("monitor");
    } else if (viewStr === "diagnostics") {
      setView("settings");
      setSettingsView("diagnostics");
    }
  }, [view, setView, setSettingsView]);

  switch (view) {
    case "agent-workspace":
      return <WorkspaceScreen {...props} />;
    case "projects":
      return <ProjectsScreen {...props} />;
    case "plugins":
      return <PluginsScreen {...props} />;
    case "settings":
      return <SettingsScreen {...props} />;
    default:
      return <WorkspaceScreen {...props} />;
  }
}
