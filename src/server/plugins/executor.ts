/**
 * Plugin executor. Every plugin tool call passes through here.
 * Read tools run immediately. Write tools are held as pending approvals
 * until a human approves them. Every call writes an audit line under
 * the scope plugin.<id>, separate from the OpenCode surface.
 */

import { randomUUID } from "node:crypto";
import { audit } from "../audit-logger";
import { LabError } from "../errors";
import { store } from "../store";
import { getTool } from "./registry";
import type { JsonSchema, ToolDefinition } from "./types";

function scopeFor(tool: ToolDefinition): string {
  return `plugin.${tool.pluginId}`;
}

function fail(message: string, recovery: string): never {
  throw new LabError({ code: "INVALID_REQUEST", status: 400, message, recovery });
}

export function validateInput(schema: JsonSchema, value: unknown, path = "input"): void {
  if (schema.enum && !schema.enum.includes(value as string | number | boolean)) {
    fail(`${path} must be one of: ${schema.enum.join(", ")}.`, "Check the allowed values for this field.");
  }
  switch (schema.type) {
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        fail(`${path} must be an object.`, "Check the tool input shape.");
      }
      const obj = value as Record<string, unknown>;
      for (const key of schema.required ?? []) {
        if (!(key in obj)) {
          fail(`${path}.${key} is required.`, "Include every required field.");
        }
      }
      const props = schema.properties ?? {};
      for (const [key, v] of Object.entries(obj)) {
        const propSchema = props[key];
        if (!propSchema) {
          if (schema.additionalProperties === false) {
            fail(`${path}.${key} is not an allowed field.`, "Remove unknown fields.");
          }
          continue;
        }
        validateInput(propSchema, v, `${path}.${key}`);
      }
      break;
    }
    case "string": {
      if (typeof value !== "string") {
        fail(`${path} must be a string.`, "Check the tool input types.");
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        fail(`${path} must be at least ${schema.minLength} characters.`, "Provide a longer value.");
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        fail(`${path} must be at most ${schema.maxLength} characters.`, "Provide a shorter value.");
      }
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
        fail(`${path} does not match the expected format.`, "Check the field format.");
      }
      break;
    }
    case "number": {
      if (typeof value !== "number" || Number.isNaN(value)) {
        fail(`${path} must be a number.`, "Check the tool input types.");
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        fail(`${path} must be at least ${schema.minimum}.`, "Provide a larger value.");
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        fail(`${path} must be at most ${schema.maximum}.`, "Provide a smaller value.");
      }
      break;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        fail(`${path} must be a boolean.`, "Check the tool input types.");
      }
      break;
    }
    case "array": {
      if (!Array.isArray(value)) {
        fail(`${path} must be an array.`, "Check the tool input types.");
      }
      if (schema.items) {
        value.forEach((item, i) => validateInput(schema.items as JsonSchema, item, `${path}[${i}]`));
      }
      break;
    }
  }
}

async function runTool(tool: ToolDefinition, input: Record<string, unknown>): Promise<unknown> {
  const scope = scopeFor(tool);
  const started = Date.now();
  try {
    const result = await tool.handler(input);
    audit().info(scope, `tool completed: ${tool.id}`, { ms: Date.now() - started });
    return result;
  } catch (e) {
    audit().error(scope, `tool failed: ${tool.id}: ${(e as Error).message}`, {
      ms: Date.now() - started,
    });
    throw e;
  }
}

export type InvokeResult =
  | { status: "completed"; result: unknown }
  | { status: "approval_required"; approvalId: string };

export async function invokeTool(
  toolId: string,
  input: Record<string, unknown>
): Promise<InvokeResult> {
  const tool = getTool(toolId);
  if (!tool) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Unknown tool: ${toolId}`,
      recovery: "List tools first with GET /api/plugins/tools.",
    });
  }
  validateInput(tool.inputSchema, input);
  const scope = scopeFor(tool);

  if (tool.classification === "write") {
    const id = randomUUID();
    store().insertPluginApproval({
      id,
      plugin_id: tool.pluginId,
      tool_id: tool.id,
      input_json: JSON.stringify(input),
      status: "pending",
      created_at: Date.now(),
      decided_at: null,
      result_json: null,
      error: null,
    });
    audit().info(scope, `write tool held for approval: ${tool.id}`, { approvalId: id });
    return { status: "approval_required", approvalId: id };
  }

  const result = await runTool(tool, input);
  return { status: "completed", result };
}

export async function decideApproval(
  id: string,
  approve: boolean
): Promise<{ status: string; result?: unknown }> {
  const row = store().getPluginApproval(id);
  if (!row) {
    throw new LabError({
      code: "PERMISSION_NOT_FOUND",
      status: 404,
      message: `Approval not found: ${id}`,
      recovery: "List approvals with GET /api/plugins/approvals.",
    });
  }
  const scope = `plugin.${row.plugin_id}`;

  if (!approve) {
    const ok = store().rejectPluginApproval(id, Date.now());
    if (!ok) {
      throw new LabError({
        code: "INVALID_REQUEST",
        status: 409,
        message: "Approval was already decided.",
        recovery: "Refresh the approvals list.",
      });
    }
    audit().info(scope, `write rejected: ${row.tool_id}`, { approvalId: id });
    return { status: "rejected" };
  }

  const claimed = store().claimPluginApproval(id, Date.now());
  if (!claimed) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 409,
      message: "Approval was already decided.",
      recovery: "Refresh the approvals list.",
    });
  }

  const tool = getTool(row.tool_id);
  if (!tool) {
    store().finishPluginApproval(id, "failed", null, `Unknown tool: ${row.tool_id}`, Date.now());
    throw new LabError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Unknown tool: ${row.tool_id}`,
      recovery: "The tool is no longer registered.",
    });
  }

  const input = JSON.parse(row.input_json) as Record<string, unknown>;
  try {
    const result = await runTool(tool, input);
    store().finishPluginApproval(id, "completed", JSON.stringify(result ?? null), null, Date.now());
    return { status: "completed", result };
  } catch (e) {
    const errorMessage =
      row.plugin_id === "razorpay" &&
      e instanceof LabError &&
      typeof e.detail === "string" &&
      e.detail.trim().length > 0
        ? `${e.message}\n${e.detail}`
        : (e as Error).message;
    store().finishPluginApproval(id, "failed", null, errorMessage, Date.now());
    throw e;
  }
}
