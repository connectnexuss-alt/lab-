"use client";

import { useEffect, useState } from "react";
import { useViewStore, type SettingsView } from "@/store/viewStore";
import { useOpenCodeStore } from "../store";
import { useChatStore } from "@/store";
import SettingsContent, { SettingsTab } from "@/components/SettingsContent";
import DiagnosticsScreen from "./DiagnosticsScreen";
import MonitorScreen from "./MonitorScreen";
import ScreenHeader from "../components/ScreenHeader";
import { ChevronRightIcon, SettingsIcon, CpuIcon, MonitorIcon, PaletteIcon, LayoutIcon } from "@/components/icons";

interface CategoryItem {
  id: string;
  label: string;
  view: SettingsView;
}

interface Category {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  items: CategoryItem[];
}

const SETTINGS_CATEGORIES: Category[] = [
  {
    id: "general",
    label: "General",
    icon: SettingsIcon,
    items: [
      { id: "account", label: "Account", view: "account" },
      { id: "usage", label: "Usage", view: "usage" },
      { id: "agents", label: "Agents", view: "agents" },
    ],
  },
  {
    id: "system",
    label: "System",
    icon: CpuIcon,
    items: [
      { id: "diagnostics", label: "Diagnostics", view: "diagnostics" },
      { id: "monitor", label: "Execution Monitor", view: "monitor" },
    ],
  },
  {
    id: "ui-ux",
    label: "UI/UX",
    icon: PaletteIcon,
    items: [
      { id: "appearance", label: "Appearance", view: "appearance" },
      { id: "layout", label: "Layout", view: "layout" },
    ],
  },
];

type CategoryId = Category["id"];

interface SettingsScreenProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

export default function SettingsScreen({ sidebarOpen, onToggleSidebar }: SettingsScreenProps) {
  const view = useViewStore((s) => s.view);
  const settingsView = useViewStore((s) => s.settingsView);
  const setSettingsView = useViewStore((s) => s.setSettingsView);
  const setView = useViewStore((s) => s.setView);
  const connected = useOpenCodeStore((s) => s.status?.connected ?? false);
  const theme = useChatStore((s) => s.theme);
  const setTheme = useChatStore((s) => s.setTheme);

  const [expandedCategories, setExpandedCategories] = useState<Set<CategoryId>>(new Set(["general", "system"]));
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const handleCategoryClick = (categoryId: CategoryId) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) {
        next.delete(categoryId);
      } else {
        next.add(categoryId);
      }
      return next;
    });
  };

  const handleItemClick = (itemView: SettingsView) => {
    setSettingsView(itemView);
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setIsMobileSidebarOpen(false);
    }
  };

  const getCategoryForView = (view: SettingsView): CategoryId | null => {
    for (const cat of SETTINGS_CATEGORIES) {
      if (cat.items.some((item) => item.view === view)) {
        return cat.id;
      }
    }
    return null;
  };

  const activeCategory = getCategoryForView(settingsView);
  const isCategoryExpanded = (catId: CategoryId) => expandedCategories.has(catId);

  useEffect(() => {
    if (activeCategory && !expandedCategories.has(activeCategory)) {
      setExpandedCategories((prev) => new Set([...prev, activeCategory]));
    }
  }, [activeCategory, expandedCategories]);

  const renderSettingsContent = () => {
    switch (settingsView) {
      case "account":
      case "usage":
      case "agents":
        return <SettingsContent initialTab={settingsView as SettingsTab} />;
      case "diagnostics":
        return <DiagnosticsScreen sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar} />;
      case "monitor":
        return <MonitorScreen sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar} />;
      case "appearance":
        return <AppearanceSettings theme={theme} setTheme={setTheme} />;
      case "layout":
        return <LayoutSettings />;
      default:
        return <SettingsContent initialTab="account" />;
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground dark:bg-[#0f0f0f]">
      <ScreenHeader
        title="Settings"
        subtitle="Manage your Nexuss Lab preferences and configuration"
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
      />

      <div className="min-h-0 flex-1 overflow-hidden">
        {/* Desktop: Sidebar + Content */}
        <div className="hidden lg:flex h-full">
          {/* Settings Sidebar Navigation */}
          <aside className="w-[260px] shrink-0 flex-col border-r border-border bg-card overflow-y-auto">
            <nav className="p-3 space-y-1" aria-label="Settings categories">
              {SETTINGS_CATEGORIES.map((category) => {
                const isActive = activeCategory === category.id;
                const isExpanded = isCategoryExpanded(category.id);
                const hasActiveItem = category.items.some((item) => item.view === settingsView);

                return (
                  <div key={category.id} className="group">
                    <button
                      type="button"
                      onClick={() => handleCategoryClick(category.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        isActive || hasActiveItem
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                      aria-expanded={isExpanded}
                    >
                      <category.icon className="h-4 w-4 shrink-0" />
                      <span className="flex-1 truncate font-medium text-xs">{category.label}</span>
                      <ChevronRightIcon
                        className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
                          isExpanded ? "rotate-90" : ""
                        }`}
                      />
                    </button>

                    {isExpanded && (
                      <ul className="mt-1 ml-6 space-y-0.5 animate-in slide-in-from-top duration-150" role="menu">
                        {category.items.map((item) => {
                          const isItemActive = settingsView === item.view;
                          return (
                            <li key={item.id}>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => handleItemClick(item.view)}
                                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                                  isItemActive
                                    ? "bg-primary/10 text-primary border-l-2 border-primary"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                                aria-current={isItemActive ? "page" : undefined}
                              >
                                <span className="truncate">{item.label}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </nav>
          </aside>

          {/* Settings Content Area */}
          <main className="flex-1 min-w-0 overflow-y-auto">
            <div className="p-5 max-w-[1200px] mx-auto w-full">
              {renderSettingsContent()}
            </div>
          </main>
        </div>

        {/* Mobile: Collapsible sidebar + Content */}
        <div className="lg:hidden">
          <button
            type="button"
            className="btn btn-ghost m-3"
            onClick={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
          >
            {isMobileSidebarOpen ? "Close sidebar" : "Open settings menu"}
          </button>

          {isMobileSidebarOpen && (
            <div className="fixed inset-0 z-40 lg:hidden">
              <div className="fixed inset-0 bg-black/50" onClick={() => setIsMobileSidebarOpen(false)} />
              <aside className="fixed inset-y-0 left-0 z-50 w-[280px] bg-card border-r border-border overflow-y-auto p-4 animate-in slide-in-from-left">
                <nav className="space-y-1" aria-label="Settings categories">
                  {SETTINGS_CATEGORIES.map((category) => {
                    const isActive = activeCategory === category.id;
                    const isExpanded = isCategoryExpanded(category.id);
                    const hasActiveItem = category.items.some((item) => item.view === settingsView);

                    return (
                      <div key={category.id} className="group">
                        <button
                          type="button"
                          onClick={() => handleCategoryClick(category.id)}
                          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            isActive || hasActiveItem
                              ? "bg-accent text-foreground"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground"
                          }`}
                          aria-expanded={isExpanded}
                        >
                          <category.icon className="h-4 w-4 shrink-0" />
                          <span className="flex-1 truncate font-medium text-xs">{category.label}</span>
                          <ChevronRightIcon
                            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
                              isExpanded ? "rotate-90" : ""
                            }`}
                          />
                        </button>

                        {isExpanded && (
                          <ul className="mt-1 ml-6 space-y-0.5" role="menu">
                            {category.items.map((item) => {
                              const isItemActive = settingsView === item.view;
                              return (
                                <li key={item.id}>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleItemClick(item.view)}
                                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                                      isItemActive
                                        ? "bg-primary/10 text-primary border-l-2 border-primary"
                                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                    }`}
                                    aria-current={isItemActive ? "page" : undefined}
                                  >
                                    <span className="truncate">{item.label}</span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </nav>
              </aside>
            </div>
          )}

          <main className="flex-1 overflow-y-auto">
            <div className="p-5 max-w-[1200px] mx-auto w-full">
              {renderSettingsContent()}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

function AppearanceSettings({
  theme,
  setTheme,
}: {
  theme: string;
  setTheme: (theme: "light" | "dark") => void;
}) {
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card p-4 space-y-4 shadow-xs">
        <h3 className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
          Theme
        </h3>
        <p className="text-[12.5px] text-muted-foreground">
          Choose your preferred color scheme. This applies globally across Nexuss Lab.
        </p>
        <div className="flex gap-3">
          {(["light", "dark"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => void setTheme(t)}
              className={`flex-1 flex flex-col items-center gap-2 rounded-xl border-2 p-4 transition-all ${
                theme === t
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-primary/50"
              }`}
            >
              <div className={`rounded-lg p-3 text-center font-mono text-xs ${
                t === "light" ? "bg-white border border-gray-200" : "bg-gray-900 border border-gray-700"
              }`}>
                {t === "light" ? "☀" : "🌙"}
              </div>
              <span className="font-medium capitalize">{t}</span>
              <span className={`text-[10px] ${theme === t ? "text-primary" : "text-muted-foreground"}`}>
                {theme === t ? "Active" : "Select"}
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-4 space-y-4 shadow-xs">
        <h3 className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
          Density
        </h3>
        <p className="text-[12.5px] text-muted-foreground">
          Adjust the visual density of the interface. Compact mode reduces spacing for more content on screen.
        </p>
        <div className="flex gap-3">
          {["comfortable", "compact"].map((d) => (
            <button
              key={d}
              type="button"
              className={`flex-1 flex flex-col items-center gap-2 rounded-xl border-2 p-4 transition-all ${
                d === "comfortable"
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-primary/50"
              }`}
            >
              <div className="rounded-lg p-3 text-center font-mono text-xs border border-border bg-background">
                {d === "comfortable" ? "☐ ☐" : "■ ■"}
              </div>
              <span className="font-medium capitalize">{d}</span>
              <span className={`text-[10px] ${d === "comfortable" ? "text-primary" : "text-muted-foreground"}`}>
                {d === "comfortable" ? "Active" : "Select"}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function LayoutSettings() {
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card p-4 space-y-4 shadow-xs">
        <h3 className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
          Sidebar Behavior
        </h3>
        <p className="text-[12.5px] text-muted-foreground">
          Configure how the sidebar behaves on different screen sizes.
        </p>
        <div className="space-y-3">
          <label className="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" className="h-4 w-4 rounded border-border text-primary focus:ring-primary" defaultChecked />
            <span className="text-xs">Auto-open sidebar on desktop</span>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" className="h-4 w-4 rounded border-border text-primary focus:ring-primary" />
            <span className="text-xs">Show recent chats in sidebar</span>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" className="h-4 w-4 rounded border-border text-primary focus:ring-primary" defaultChecked />
            <span className="text-xs">Show agent status indicator</span>
          </label>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-4 space-y-4 shadow-xs">
        <h3 className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
          Panel Layout
        </h3>
        <p className="text-[12.5px] text-muted-foreground">
          Choose the default panel arrangement for the Agent Workspace.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {["three-panel", "two-panel", "chat-only"].map((layout) => (
            <button
              key={layout}
              type="button"
              className="flex items-center gap-3 rounded-xl border border-border bg-background p-3 hover:border-primary/50 transition-colors"
            >
              <div className="w-16 h-10 rounded border border-border bg-muted flex items-center justify-center font-mono text-[9px]">
                {layout}
              </div>
              <span className="text-xs font-medium capitalize">{layout.replace("-", " ")}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}