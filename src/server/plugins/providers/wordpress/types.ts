/**
 * WordPress provider types. Shared plugin contracts remain in the foundation.
 */

export type WordPressStatus = "draft" | "pending" | "private" | "publish";

export interface WordPressCredentials {
  siteUrl: string;
  username: string;
  applicationPassword: string;
}

export interface WordPressPaginationInput {
  page?: number;
  perPage?: number;
  search?: string;
}

export interface WordPressContentFields {
  title?: string;
  content?: string;
  excerpt?: string;
  slug?: string;
  status?: WordPressStatus;
}

export type WordPressCreatePostInput = WordPressContentFields;

export interface WordPressUpdatePostInput extends WordPressContentFields {
  id: number;
}

export type WordPressCreatePageInput = WordPressContentFields & {
  parent?: number;
};

export interface WordPressUpdatePageInput extends WordPressUpdatePostInput {
  parent?: number;
}

export interface WordPressConnectionResult {
  connected: true;
  userId: number;
  roles: string[];
}

export interface WordPressContentSummary {
  id: number;
  type: "post" | "page";
  title: string;
  slug: string;
  status: string;
  link: string | null;
  date: string | null;
  excerpt: string;
  content?: string;
  parent?: number;
}

export interface WordPressPaginationResult {
  page: number;
  perPage: number;
  total: number | null;
  totalPages: number | null;
  hasMore: boolean;
}

export interface WordPressContentListResult {
  items: WordPressContentSummary[];
  pagination: WordPressPaginationResult;
}
