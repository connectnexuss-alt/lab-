/**
 * Shared plugin contracts. Business integrations register these objects.
 * OpenCode sessions, permissions, and executions are a separate system.
 */

export type AuthMode = "oauth" | "token";

export type ToolClass = "read" | "write";

export type JsonType = "object" | "string" | "number" | "boolean" | "array";

/** Subset of JSON Schema used to validate tool inputs and describe outputs. */
export interface JsonSchema {
  type: JsonType;
  description?: string;
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: Array<string | number | boolean>;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}

export interface ToolDefinition {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  classification: ToolClass;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  handler: (input: Record<string, unknown>) => Promise<unknown>;
}

export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  auth: AuthMode;
  /** Minimum access the credential must grant. Declared, not requested from the user at runtime. */
  scopes: string[];
  tools: ToolDefinition[];
}

export interface PublicTool {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  classification: ToolClass;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
}

export interface PublicPlugin {
  id: string;
  name: string;
  description: string;
  auth: AuthMode;
  scopes: string[];
  tools: PublicTool[];
}
