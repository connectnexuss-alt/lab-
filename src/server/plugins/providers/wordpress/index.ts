/**
 * WordPress content management plugin.
 * Content writes are held by the executor until a human approves them.
 */

import { registerPlugin } from "@/server/plugins/registry";
import type { PluginManifest } from "@/server/plugins/types";
import {
  createPage,
  createPost,
  getPage,
  getPost,
  listPages,
  listPosts,
  testConnection,
  updatePage,
  updatePost,
} from "./client";
import type {
  WordPressContentFields,
  WordPressStatus,
} from "./types";

export const WORDPRESS_PLUGIN_ID = "wordpress";

const idSchema = {
  type: "number" as const,
  description: "Positive WordPress post or page ID.",
  minimum: 1,
};

const paginationProperties = {
  page: {
    type: "number" as const,
    description: "One-based page number. Defaults to 1.",
    minimum: 1,
  },
  perPage: {
    type: "number" as const,
    description: "Items per page (1 to 100). Defaults to 10.",
    minimum: 1,
    maximum: 100,
  },
  search: {
    type: "string" as const,
    description: "Optional WordPress search query (up to 200 characters).",
    maxLength: 200,
  },
};

const contentProperties = {
  title: {
    type: "string" as const,
    description: "Post or page title.",
    maxLength: 300,
  },
  content: {
    type: "string" as const,
    description: "Post or page content.",
    maxLength: 100_000,
  },
  excerpt: {
    type: "string" as const,
    description: "Post or page excerpt.",
    maxLength: 20_000,
  },
  slug: {
    type: "string" as const,
    description: "URL slug.",
    maxLength: 200,
  },
  status: {
    type: "string" as const,
    description: "WordPress status. Defaults to draft on creation.",
    enum: ["draft", "pending", "private", "publish"],
  },
};

const pageContentProperties = {
  ...contentProperties,
  parent: {
    type: "number" as const,
    description: "Optional parent page ID; 0 makes the page a top-level page.",
    minimum: 0,
  },
};

function paginationInput(input: Record<string, unknown>) {
  return {
    page: input.page !== undefined ? Number(input.page) : undefined,
    perPage: input.perPage !== undefined ? Number(input.perPage) : undefined,
    search: input.search !== undefined ? String(input.search) : undefined,
  };
}

function contentInput(input: Record<string, unknown>): WordPressContentFields {
  return {
    title: input.title !== undefined ? String(input.title) : undefined,
    content: input.content !== undefined ? String(input.content) : undefined,
    excerpt: input.excerpt !== undefined ? String(input.excerpt) : undefined,
    slug: input.slug !== undefined ? String(input.slug) : undefined,
    status: input.status !== undefined ? (String(input.status) as WordPressStatus) : undefined,
  };
}

export const wordpressManifest: PluginManifest = {
  id: WORDPRESS_PLUGIN_ID,
  name: "WordPress",
  description:
    "Test WordPress connectivity and manage posts and pages through the WordPress REST API.",
  auth: "token",
  scopes: ["users:read", "posts:read", "posts:write", "pages:read", "pages:write"],
  tools: [
    {
      id: "wordpress.test_connection",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Test connection",
      description: "Verify WordPress authentication and return the user ID and permitted roles.",
      classification: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      outputSchema: {
        type: "object",
        description: "Connection status, authenticated user ID, and permitted roles.",
      },
      handler: async () => testConnection(),
    },
    {
      id: "wordpress.list_posts",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "List posts",
      description: "List WordPress posts with bounded pagination and optional search.",
      classification: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: paginationProperties,
      },
      outputSchema: {
        type: "object",
        description: "Post summaries and pagination totals.",
      },
      handler: async (input) => listPosts(paginationInput(input)),
    },
    {
      id: "wordpress.get_post",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Get post",
      description: "Retrieve a WordPress post by ID.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id: idSchema },
      },
      outputSchema: {
        type: "object",
        description: "Post summary and content.",
      },
      handler: async (input) => getPost(Number(input.id)),
    },
    {
      id: "wordpress.list_pages",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "List pages",
      description: "List WordPress pages with bounded pagination and optional search.",
      classification: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: paginationProperties,
      },
      outputSchema: {
        type: "object",
        description: "Page summaries and pagination totals.",
      },
      handler: async (input) => listPages(paginationInput(input)),
    },
    {
      id: "wordpress.get_page",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Get page",
      description: "Retrieve a WordPress page by ID.",
      classification: "read",
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id: idSchema },
      },
      outputSchema: {
        type: "object",
        description: "Page summary and content.",
      },
      handler: async (input) => getPage(Number(input.id)),
    },
    {
      id: "wordpress.create_post",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Create post",
      description: "Create a WordPress post. The default status is draft.",
      classification: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: contentProperties,
      },
      outputSchema: {
        type: "object",
        description: "Created post summary.",
      },
      handler: async (input) => createPost(contentInput(input)),
    },
    {
      id: "wordpress.update_post",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Update post",
      description: "Update explicitly supplied fields on a WordPress post.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: {
          id: idSchema,
          ...contentProperties,
        },
      },
      outputSchema: {
        type: "object",
        description: "Updated post summary.",
      },
      handler: async (input) =>
        updatePost({
          id: Number(input.id),
          ...contentInput(input),
        }),
    },
    {
      id: "wordpress.create_page",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Create page",
      description: "Create a WordPress page. The default status is draft.",
      classification: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: pageContentProperties,
      },
      outputSchema: {
        type: "object",
        description: "Created page summary.",
      },
      handler: async (input) =>
        createPage({
          ...contentInput(input),
          parent: input.parent !== undefined ? Number(input.parent) : undefined,
        }),
    },
    {
      id: "wordpress.update_page",
      pluginId: WORDPRESS_PLUGIN_ID,
      name: "Update page",
      description: "Update explicitly supplied fields on a WordPress page.",
      classification: "write",
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: {
          id: idSchema,
          ...pageContentProperties,
        },
      },
      outputSchema: {
        type: "object",
        description: "Updated page summary.",
      },
      handler: async (input) =>
        updatePage({
          id: Number(input.id),
          ...contentInput(input),
          parent: input.parent !== undefined ? Number(input.parent) : undefined,
        }),
    },
  ],
};

export function registerWordPress(): void {
  registerPlugin(wordpressManifest);
}
