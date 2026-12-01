import { create } from "zustand";
import {
  connectPlugin,
  fetchPlugins,
  type PluginConnectValues,
  type PluginListItem,
} from "./api";

interface PluginsState {
  plugins: PluginListItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  connect: (pluginId: string, values: PluginConnectValues) => Promise<void>;
}

export const usePluginsStore = create<PluginsState>((set, get) => ({
  plugins: [],
  loading: true,
  error: null,

  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const plugins = await fetchPlugins();
      set({ plugins });
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : "Could not load plugins.",
      });
    } finally {
      set({ loading: false });
    }
  },

  connect: async (pluginId, values) => {
    await connectPlugin(pluginId, values);
    await get().refresh();
  },
}));
