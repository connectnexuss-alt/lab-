/**
 * Plugin registry. Providers register a manifest here at server startup.
 * The registry is the single source of truth for which plugins and tools exist.
 * OpenCode tools are a separate system and never register here.
 */

import type { PluginManifest, PublicPlugin, PublicTool, ToolDefinition } from "./types";

const plugins = new Map<string, PluginManifest>();

export function registerPlugin(manifest: PluginManifest): void {
  if (plugins.has(manifest.id)) {
    throw new Error(`Plugin already registered: ${manifest.id}`);
  }
  for (const tool of manifest.tools) {
    if (tool.pluginId !== manifest.id) {
      throw new Error(`Tool ${tool.id} declares pluginId ${tool.pluginId}, expected ${manifest.id}`);
    }
  }
  plugins.set(manifest.id, manifest);
}

export function getPlugin(id: string): PluginManifest | undefined {
  return plugins.get(id);
}

export function listPlugins(): PluginManifest[] {
  return [...plugins.values()];
}

export function getTool(toolId: string): ToolDefinition | undefined {
  for (const plugin of plugins.values()) {
    const tool = plugin.tools.find((t) => t.id === toolId);
    if (tool) return tool;
  }
  return undefined;
}

export function listTools(): ToolDefinition[] {
  return listPlugins().flatMap((p) => p.tools);
}

export function toPublicTool(tool: ToolDefinition): PublicTool {
  return {
    id: tool.id,
    pluginId: tool.pluginId,
    name: tool.name,
    description: tool.description,
    classification: tool.classification,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
  };
}

export function toPublicPlugin(manifest: PluginManifest): PublicPlugin {
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    auth: manifest.auth,
    scopes: manifest.scopes,
    tools: manifest.tools.map(toPublicTool),
  };
}
