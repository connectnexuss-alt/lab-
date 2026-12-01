/**
 * WordPress REST API client using encrypted Application Password credentials.
 */

import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import { LabError } from "@/server/errors";
import { loadToken } from "@/server/plugins/token-store";
import type {
  WordPressConnectionResult,
  WordPressContentFields,
  WordPressContentListResult,
  WordPressContentSummary,
  WordPressCredentials,
  WordPressCreatePageInput,
  WordPressCreatePostInput,
  WordPressPaginationInput,
  WordPressStatus,
  WordPressUpdatePageInput,
  WordPressUpdatePostInput,
} from "./types";

const WORDPRESS_PLUGIN_ID = "wordpress";
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_PAGE = 1;
const DEFAULT_PER_PAGE = 10;
const MAX_PER_PAGE = 100;
const MAX_SEARCH_LENGTH = 200;
const MAX_SITE_URL_LENGTH = 2048;
const MAX_USERNAME_LENGTH = 255;
const MAX_APPLICATION_PASSWORD_LENGTH = 256;
const MAX_ERROR_MESSAGE_LENGTH = 320;
const MAX_CONTENT_FIELD_LENGTH = 100_000;
const MAX_TITLE_LENGTH = 300;
const MAX_EXCERPT_LENGTH = 20_000;
const MAX_SLUG_LENGTH = 200;

const WORDPRESS_STATUSES: WordPressStatus[] = ["draft", "pending", "private", "publish"];
const API_ERROR_CODE_PATTERN = /^[a-z0-9_-]{1,100}$/i;
const ROLE_PATTERN = /^[a-z0-9_-]{1,64}$/i;

interface ResolvedCredentials extends WordPressCredentials {
  apiRoot: string;
  origin: string;
}

interface WordPressApiErrorBody {
  code?: unknown;
  message?: unknown;
}

interface WordPressRenderedField {
  rendered?: unknown;
  raw?: unknown;
}

interface WordPressContentEntity {
  id?: unknown;
  type?: unknown;
  date?: unknown;
  slug?: unknown;
  status?: unknown;
  link?: unknown;
  parent?: unknown;
  title?: unknown;
  content?: unknown;
  excerpt?: unknown;
}

interface WordPressUserEntity {
  id?: unknown;
  roles?: unknown;
}

interface WordPressResponse<T> {
  data: T;
  headers: Headers;
  origin: string;
}

function invalidRequest(message: string, recovery: string): never {
  throw new LabError({
    code: "INVALID_REQUEST",
    status: 400,
    message,
    recovery,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function hostWithoutBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function normalizeSiteUrl(value: unknown): URL {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_SITE_URL_LENGTH) {
    invalidRequest(
      `siteUrl must be a non-empty URL up to ${MAX_SITE_URL_LENGTH} characters.`,
      "Provide the canonical WordPress site URL."
    );
  }

  const rawUrl = value.trim();
  if (rawUrl.includes("?") || rawUrl.includes("#")) {
    invalidRequest(
      "siteUrl must not include a query string or fragment.",
      "Provide only the WordPress site URL, including any installation subdirectory."
    );
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    invalidRequest("siteUrl must be a valid URL.", "Provide a full HTTPS URL for the WordPress site.");
  }

  if (url.username || url.password || url.search || url.hash) {
    invalidRequest(
      "siteUrl must not include credentials, a query string, or a fragment.",
      "Provide only the WordPress site URL, including any installation subdirectory."
    );
  }

  const hostname = hostWithoutBrackets(url.hostname.toLowerCase().replace(/\.$/, ""));
  if (!hostname || (hostname.endsWith(".localhost") && hostname !== "localhost")) {
    invalidRequest("siteUrl must use a supported host name.", "Use a public site or an approved loopback host.");
  }

  const loopbackHost = isLoopbackHostname(hostname);
  const developmentMode =
    process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && loopbackHost && developmentMode)
  ) {
    invalidRequest(
      "WordPress sites must use HTTPS; HTTP is allowed only for loopback development.",
      "Use an HTTPS site URL or a supported localhost URL."
    );
  }

  if (url.pathname.includes("\\") || /%(?:2f|5c)/i.test(url.pathname)) {
    invalidRequest("siteUrl contains an unsupported path.", "Use a normal WordPress installation path.");
  }

  const normalizedPath = url.pathname.replace(/\/+/g, "/").replace(/\/+$/, "");
  url.hostname = hostname;
  url.pathname = normalizedPath || "/";
  return url;
}

function ipv4Number(address: string): number | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  const octets = parts.map(Number);
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return undefined;
  }
  return octets[0] * 16_777_216 + octets[1] * 65_536 + octets[2] * 256 + octets[3];
}

function inIpv4Range(address: string, network: string, prefix: number): boolean {
  const value = ipv4Number(address);
  const base = ipv4Number(network);
  if (value === undefined || base === undefined) return false;
  const blockSize = 2 ** (32 - prefix);
  return Math.floor(value / blockSize) === Math.floor(base / blockSize);
}

function isIpv4Loopback(address: string): boolean {
  return inIpv4Range(address, "127.0.0.0", 8);
}

function isPublicIpv4(address: string): boolean {
  const blocked: Array<[string, number]> = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ];
  return !blocked.some(([network, prefix]) => inIpv4Range(address, network, prefix));
}

function parseIpv6Groups(address: string): number[] | undefined {
  let normalized = address.toLowerCase();
  if (normalized.includes(".")) {
    const separator = normalized.lastIndexOf(":");
    const ipv4 = normalized.slice(separator + 1);
    const value = ipv4Number(ipv4);
    if (separator < 0 || value === undefined) return undefined;
    const high = Math.floor(value / 65_536).toString(16);
    const low = (value % 65_536).toString(16);
    normalized = `${normalized.slice(0, separator)}:${high}:${low}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const groups = [...left, ...right];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;

  if (halves.length === 1) {
    return groups.length === 8 ? groups.map((group) => parseInt(group, 16)) : undefined;
  }

  const zeroCount = 8 - groups.length;
  if (zeroCount < 1) return undefined;
  return [
    ...left.map((group) => parseInt(group, 16)),
    ...Array<number>(zeroCount).fill(0),
    ...right.map((group) => parseInt(group, 16)),
  ];
}

function compareIpv6(left: number[], right: number[]): number {
  for (let index = 0; index < 8; index++) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

function isIpv6InRange(address: number[], start: number[], end: number[]): boolean {
  return compareIpv6(address, start) >= 0 && compareIpv6(address, end) < 0;
}

function isIpv6Loopback(address: number[]): boolean {
  return address.slice(0, 7).every((part) => part === 0) && address[7] === 1;
}

function isPublicIpv6(address: number[]): boolean {
  const globalStart = [0x2000, 0, 0, 0, 0, 0, 0, 0];
  const globalEnd = [0x4000, 0, 0, 0, 0, 0, 0, 0];
  if (!isIpv6InRange(address, globalStart, globalEnd)) return false;

  const reservedRanges = [
    [[0x2001, 0, 0, 0, 0, 0, 0, 0], [0x2001, 0x0200, 0, 0, 0, 0, 0, 0]],
    [[0x2001, 0x0db8, 0, 0, 0, 0, 0, 0], [0x2001, 0x0db9, 0, 0, 0, 0, 0, 0]],
    [[0x2002, 0, 0, 0, 0, 0, 0, 0], [0x2003, 0, 0, 0, 0, 0, 0, 0]],
    [[0x3fff, 0, 0, 0, 0, 0, 0, 0], [0x3fff, 0x1000, 0, 0, 0, 0, 0, 0]],
  ];
  return !reservedRanges.some(([start, end]) =>
    isIpv6InRange(address, start, end)
  );
}

function classifyAddress(address: string): "loopback" | "public" | "blocked" {
  const family = isIP(address);
  if (family === 4) {
    if (isIpv4Loopback(address)) return "loopback";
    return isPublicIpv4(address) ? "public" : "blocked";
  }
  if (family === 6) {
    const groups = parseIpv6Groups(address);
    if (!groups) return "blocked";
    if (isIpv6Loopback(groups)) return "loopback";
    return isPublicIpv6(groups) ? "public" : "blocked";
  }
  return "blocked";
}

type ResolveAllAddresses = (
  hostname: string,
  options: { all: true; verbatim: true }
) => Promise<Array<{ address: string; family: number }>>;

async function validateDnsDestination(
  url: URL,
  resolve: ResolveAllAddresses = lookup
): Promise<string[]> {
  const hostname = hostWithoutBrackets(url.hostname.toLowerCase().replace(/\.$/, ""));
  const loopbackHost = isLoopbackHostname(hostname);
  let addresses: string[];
  if (isIP(hostname)) {
    addresses = [hostname];
  } else {
    try {
      addresses = (await resolve(hostname, { all: true, verbatim: true })).map(
        (entry) => entry.address
      );
    } catch {
      invalidRequest("WordPress site host could not be resolved.", "Check the configured site URL.");
    }
  }

  if (addresses.length === 0) {
    invalidRequest("WordPress site host has no usable DNS addresses.", "Check the configured site URL.");
  }

  const classes = addresses.map(classifyAddress);
  if (loopbackHost) {
    if (classes.every((addressClass) => addressClass === "loopback")) return addresses;
    invalidRequest(
      "The configured loopback host did not resolve only to loopback addresses.",
      "Use an approved localhost, 127.0.0.1, or ::1 development URL."
    );
  }

  if (classes.some((addressClass) => addressClass !== "public")) {
    invalidRequest(
      "WordPress site resolves to a private, reserved, or unsupported network address.",
      "Use a publicly routable HTTPS WordPress site or an approved loopback development URL."
    );
  }
  return addresses;
}

interface WordPressHttpResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  text: () => Promise<string>;
}

interface WordPressRequestInit {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

function requestWithPinnedAddress(
  url: URL,
  init: WordPressRequestInit,
  address: string
): Promise<WordPressHttpResponse> {
  return new Promise((resolve, reject) => {
    const hostname = hostWithoutBrackets(url.hostname);
    const family = isIP(address);
    const lookupPinned = (
      _requestedHostname: string,
      options: number | { all?: boolean },
      callback: (
        error: NodeJS.ErrnoException | null,
        address: string | Array<{ address: string; family: number }>,
        family?: number
      ) => void
    ) => {
      if (typeof options === "object" && options.all) {
        callback(null, [{ address, family }]);
      } else {
        callback(null, address, family);
      }
    };

    const onResponse = (response: import("node:http").IncomingMessage) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      response.on("error", reject);
      response.on("end", () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) headers.append(name, item);
          } else {
            headers.set(name, value);
          }
        }
        const status = response.statusCode ?? 502;
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status,
          ok: status >= 200 && status < 300,
          headers,
          text: async () => text,
        });
      });
    };

    const requestOptions = {
      method: init.method,
      headers: init.headers,
      signal: init.signal,
      agent: false as const,
      lookup: lookupPinned,
    };
    const request =
      url.protocol === "https:"
        ? httpsRequest(
            url,
            isIP(hostname) ? requestOptions : { ...requestOptions, servername: hostname },
            onResponse
          )
        : httpRequest(url, requestOptions, onResponse);
    request.on("error", reject);
    if (init.body === undefined) request.end();
    else request.end(init.body);
  });
}

export async function requestWordPressWithDnsPin(
  url: string,
  init: WordPressRequestInit,
  resolve: ResolveAllAddresses = lookup
): Promise<WordPressHttpResponse> {
  const parsedUrl = new URL(url);
  const addresses = await validateDnsDestination(parsedUrl, resolve);
  return requestWithPinnedAddress(parsedUrl, init, addresses[0]);
}

function parseCredentialObject(value: unknown): {
  credentials: WordPressCredentials;
  url: URL;
  rawPassword: string;
} {
  const parsed = value;
  if (!isRecord(parsed)) {
    invalidRequest(
      "WordPress credentials must be an object.",
      "Provide siteUrl, username, and applicationPassword."
    );
  }

  const allowedFields = new Set(["siteUrl", "username", "applicationPassword"]);
  if (Object.keys(parsed).some((key) => !allowedFields.has(key))) {
    invalidRequest(
      "WordPress credentials contain unsupported fields.",
      "Provide only siteUrl, username, and applicationPassword."
    );
  }

  const url = normalizeSiteUrl(parsed.siteUrl);
  const username =
    typeof parsed.username === "string" ? parsed.username.trim() : "";
  const rawPassword =
    typeof parsed.applicationPassword === "string" ? parsed.applicationPassword.trim() : "";
  const normalizedApplicationPassword = rawPassword.replace(/\s+/g, "");

  if (
    !username ||
    username.length > MAX_USERNAME_LENGTH ||
    username.includes(":") ||
    /[\u0000-\u001f\u007f]/.test(username)
  ) {
    invalidRequest(
      `username must be 1 to ${MAX_USERNAME_LENGTH} characters and cannot contain a colon or control character.`,
      "Reconnect with the WordPress username used to create the Application Password."
    );
  }
  if (
    normalizedApplicationPassword.length < 16 ||
    normalizedApplicationPassword.length > MAX_APPLICATION_PASSWORD_LENGTH ||
    !/^[A-Za-z0-9]+$/.test(normalizedApplicationPassword)
  ) {
    invalidRequest(
      "applicationPassword is not in the expected WordPress Application Password format.",
      "Use a WordPress-generated Application Password, not the account password."
    );
  }

  return {
    credentials: {
      siteUrl: `${url.origin}${url.pathname === "/" ? "" : url.pathname}`,
      username,
      applicationPassword: normalizedApplicationPassword,
    },
    url,
    rawPassword,
  };
}

export function normalizeWordPressCredentials(value: unknown): WordPressCredentials {
  return parseCredentialObject(value).credentials;
}

function parseCredentials(): {
  credentials: WordPressCredentials;
  url: URL;
  rawPassword: string;
} {
  let rawToken: string | undefined;
  try {
    rawToken = loadToken(WORDPRESS_PLUGIN_ID);
  } catch {
    throw new LabError({
      code: "AUTH_FAILED",
      status: 500,
      message: "Unable to load the stored WordPress credentials.",
      recovery: "Check plugin encryption configuration and reconnect WordPress.",
    });
  }

  if (!rawToken?.trim()) {
    throw new LabError({
      code: "NOT_CONNECTED",
      status: 400,
      message: "WordPress is not connected.",
      recovery: "Connect WordPress with a site URL, username, and Application Password.",
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawToken);
  } catch {
    invalidRequest(
      "Stored WordPress credentials are malformed.",
      "Reconnect WordPress using the documented JSON credential object."
    );
  }
  return parseCredentialObject(parsed);
}

function sanitizeWordPressText(
  value: string | undefined,
  credentials: ResolvedCredentials,
  rawPassword: string
): string | undefined {
  if (!value) return undefined;
  let text = value;
  const applicationPassword = credentials.applicationPassword.replace(/\s+/g, "");
  const passwordPattern = applicationPassword
    ? new RegExp(
        [...applicationPassword].map((character) => character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*"),
        "gi"
      )
    : undefined;
  if (passwordPattern) text = text.replace(passwordPattern, "[redacted]");
  for (const secret of [
    rawPassword,
    credentials.username,
    credentials.siteUrl,
    credentials.origin,
  ]) {
    if (secret) text = text.split(secret).join("[redacted]");
  }

  return text
    .replace(/\bAuthorization(?:\s+header)?\s*:\s*[^\r\n,;]+/gi, "[redacted]")
    .replace(/\b(?:Basic|Bearer)\s+[A-Za-z0-9+/=_~.-]+/gi, "[redacted]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted]")
    .replace(/\+?\d[\d().\s-]{7,}\d/g, "[redacted]")
    .replace(
      /\b(customer(?:\s+(?:name|email|phone))?|name|email|phone|mobile|address|account(?:\s+number)?|card(?:\s+number)?|token)\s*[:=]\s*[^,;\n]*/gi,
      "$1=[redacted]"
    )
    .slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function getWordPressErrorBody(text: string): WordPressApiErrorBody | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return undefined;
    return {
      code: parsed.code,
      message: parsed.message,
    };
  } catch {
    return undefined;
  }
}

function mapWordPressError(
  status: number,
  text: string,
  credentials: ResolvedCredentials,
  rawPassword: string
): never {
  const upstream = getWordPressErrorBody(text);
  const code =
    typeof upstream?.code === "string" && API_ERROR_CODE_PATTERN.test(upstream.code)
      ? upstream.code
      : undefined;
  const description =
    typeof upstream?.message === "string"
      ? sanitizeWordPressText(upstream.message, credentials, rawPassword)
      : undefined;
  const detail =
    code || description
      ? JSON.stringify({
          ...(code ? { wordpressCode: code } : {}),
          ...(description ? { description } : {}),
        })
      : undefined;

  if (status === 401) {
    throw new LabError({
      code: "AUTH_FAILED",
      status,
      message: "WordPress rejected the Application Password.",
      detail,
      recovery: "Verify the WordPress username and Application Password, then reconnect.",
    });
  }
  if (status === 403) {
    throw new LabError({
      code: "PERMISSION_REJECTED",
      status,
      message: "The WordPress user lacks permission for this operation.",
      detail,
      recovery: "Check the WordPress user's role and capabilities for this resource.",
    });
  }
  if (status === 404) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: description || "The WordPress resource was not found.",
      detail,
      recovery: "Check the WordPress resource ID and site URL.",
    });
  }
  if (status === 400) {
    throw new LabError({
      code: "INVALID_REQUEST",
      status,
      message: description || "WordPress rejected the request.",
      detail,
      recovery: "Check the request fields and WordPress REST API validation message.",
    });
  }
  if (status === 429) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status,
      message: "WordPress rate limit exceeded.",
      detail,
      recovery: "Wait briefly before making another request.",
    });
  }

  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: status >= 500 ? status : 502,
    message: `WordPress returned HTTP ${status} while processing the request.`,
    detail,
    recovery: "Check WordPress availability and try again later.",
  });
}

function invalidResponse(): never {
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: 502,
    message: "WordPress returned an invalid response.",
    recovery: "Check the WordPress REST API response and try again.",
  });
}

async function requestWordPress<T>(
  method: "GET" | "POST",
  path: string,
  query?: URLSearchParams,
  body?: Record<string, unknown>
): Promise<WordPressResponse<T>> {
  const parsed = parseCredentials();
  const credentials: ResolvedCredentials = {
    ...parsed.credentials,
    apiRoot: `${parsed.credentials.siteUrl}/wp-json/wp/v2`,
    origin: parsed.url.origin,
  };
  const auth = Buffer.from(
    `${credentials.username}:${credentials.applicationPassword}`,
    "utf8"
  ).toString("base64");
  const url = `${credentials.apiRoot}${path}${query ? `?${query.toString()}` : ""}`;

  let response: WordPressHttpResponse;
  try {
    response = await requestWordPressWithDnsPin(url, {
      method,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throwRequestError(error);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new LabError({
      code: "UPSTREAM_ERROR",
      status: 502,
      message: "WordPress redirected the API request; configure the canonical site URL.",
      recovery: "Update siteUrl to the final HTTPS WordPress address and reconnect.",
    });
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throwRequestError(error);
  }
  if (!response.ok) {
    mapWordPressError(response.status, text, credentials, parsed.rawPassword);
  }

  try {
    return {
      data: (text ? JSON.parse(text) : {}) as T,
      headers: response.headers,
      origin: credentials.origin,
    };
  } catch {
    invalidResponse();
  }
}

function throwRequestError(error: unknown): never {
  const timedOut =
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
  throw new LabError({
    code: "UPSTREAM_ERROR",
    status: timedOut ? 504 : 502,
    message: timedOut
      ? "The WordPress REST API request timed out."
      : "Could not reach the WordPress REST API.",
    recovery: "Check the site URL, network connectivity, and request timeout.",
  });
}

function assertPositiveInteger(value: number, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    invalidRequest(`${field} must be a positive integer.`, `Provide a positive integer for ${field}.`);
  }
  return value;
}

function assertNonNegativeInteger(value: number, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalidRequest(`${field} must be a non-negative integer.`, `Provide a non-negative integer for ${field}.`);
  }
  return value;
}

function normalizePagination(input: WordPressPaginationInput): {
  page: number;
  perPage: number;
  search?: string;
} {
  const page = input.page ?? DEFAULT_PAGE;
  const perPage = input.perPage ?? DEFAULT_PER_PAGE;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) {
    invalidRequest("page must be a positive integer.", "Provide a page number of 1 or greater.");
  }
  if (
    typeof perPage !== "number" ||
    !Number.isSafeInteger(perPage) ||
    perPage < 1 ||
    perPage > MAX_PER_PAGE
  ) {
    invalidRequest(
      `perPage must be an integer between 1 and ${MAX_PER_PAGE}.`,
      `Provide a perPage value between 1 and ${MAX_PER_PAGE}.`
    );
  }

  let search: string | undefined;
  if (input.search !== undefined) {
    if (typeof input.search !== "string" || input.search.length > MAX_SEARCH_LENGTH) {
      invalidRequest(
        `search must be a string up to ${MAX_SEARCH_LENGTH} characters.`,
        "Shorten the WordPress search query."
      );
    }
    search = input.search.trim();
  }
  return { page, perPage, search };
}

function normalizeContentFields(
  input: WordPressContentFields,
  includeParent = false
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const stringFields: Array<[keyof WordPressContentFields, number]> = [
    ["title", MAX_TITLE_LENGTH],
    ["content", MAX_CONTENT_FIELD_LENGTH],
    ["excerpt", MAX_EXCERPT_LENGTH],
    ["slug", MAX_SLUG_LENGTH],
  ];
  for (const [field, maxLength] of stringFields) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > maxLength) {
      invalidRequest(
        `${field} must be a string up to ${maxLength} characters.`,
        `Provide a valid ${field} value.`
      );
    }
    payload[field] = field === "content" ? value : value.trim();
  }

  if (input.status !== undefined) {
    if (!WORDPRESS_STATUSES.includes(input.status)) {
      invalidRequest(
        "status must be draft, pending, private, or publish.",
        "Choose a supported WordPress post status."
      );
    }
    payload.status = input.status;
  }

  if (includeParent) {
    const parent = (input as WordPressCreatePageInput | WordPressUpdatePageInput).parent;
    if (parent !== undefined) payload.parent = assertNonNegativeInteger(parent, "parent");
  }
  return payload;
}

function assertHasWritableFields(payload: Record<string, unknown>): void {
  if (Object.keys(payload).length === 0) {
    invalidRequest(
      "At least one supported field must be provided.",
      "Provide a title, content, excerpt, slug, status, or parent value."
    );
  }
}

function renderedText(value: unknown, fieldName: string): string {
  if (!isRecord(value) || typeof value.rendered !== "string") {
    invalidResponse();
  }
  return value.rendered.slice(0, fieldName === "excerpt" ? MAX_EXCERPT_LENGTH : MAX_CONTENT_FIELD_LENGTH);
}

function optionalRenderedText(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.raw === "string") {
    return value.raw.slice(0, MAX_CONTENT_FIELD_LENGTH);
  }
  if (typeof value.rendered === "string") {
    return value.rendered.slice(0, MAX_CONTENT_FIELD_LENGTH);
  }
  return undefined;
}

function safeLink(value: unknown, origin: string): string | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return parsed.origin === origin ? parsed.toString().slice(0, 2048) : null;
  } catch {
    return null;
  }
}

function toContentSummary(
  value: unknown,
  type: "post" | "page",
  origin: string,
  includeContent: boolean
): WordPressContentSummary {
  if (!isRecord(value)) invalidResponse();
  const entity = value as WordPressContentEntity;
  if (
    typeof entity.id !== "number" ||
    !Number.isSafeInteger(entity.id) ||
    entity.id < 1 ||
    typeof entity.slug !== "string" ||
    typeof entity.status !== "string" ||
    typeof entity.date !== "string" && entity.date !== null
  ) {
    invalidResponse();
  }

  const summary: WordPressContentSummary = {
    id: entity.id,
    type,
    title: renderedText(entity.title, "title"),
    slug: entity.slug.slice(0, MAX_SLUG_LENGTH),
    status: entity.status.slice(0, 80),
    link: safeLink(entity.link, origin),
    date: entity.date,
    excerpt: renderedText(entity.excerpt, "excerpt"),
  };
  if (includeContent) {
    const content = optionalRenderedText(entity.content);
    if (content === undefined) invalidResponse();
    summary.content = content;
  }
  if (type === "page" && entity.parent !== undefined) {
    if (typeof entity.parent !== "number" || !Number.isSafeInteger(entity.parent) || entity.parent < 0) {
      invalidResponse();
    }
    summary.parent = entity.parent;
  }
  return summary;
}

export async function testConnection(): Promise<WordPressConnectionResult> {
  const response = await requestWordPress<unknown>(
    "GET",
    "/users/me",
    new URLSearchParams({ context: "edit" })
  );
  if (!isRecord(response.data)) invalidResponse();
  const user = response.data as WordPressUserEntity;
  if (
    typeof user.id !== "number" ||
    !Number.isSafeInteger(user.id) ||
    user.id < 1 ||
    !Array.isArray(user.roles)
  ) {
    invalidResponse();
  }
  const roles = user.roles.filter(
    (role): role is string => typeof role === "string" && ROLE_PATTERN.test(role)
  );
  return { connected: true, userId: user.id, roles };
}

async function listContent(
  type: "post" | "page",
  input: WordPressPaginationInput
): Promise<WordPressContentListResult> {
  const { page, perPage, search } = normalizePagination(input);
  const query = new URLSearchParams({
    page: String(page),
    per_page: String(perPage),
    _fields: "id,date,slug,status,link,title,excerpt,parent",
  });
  if (search) query.set("search", search);

  const response = await requestWordPress<unknown>("GET", `/${type}s`, query);
  if (!Array.isArray(response.data)) invalidResponse();

  const items = response.data.map((item) =>
    toContentSummary(item, type, response.origin, false)
  );
  const total = parseNonNegativeHeader(response.headers.get("X-WP-Total"));
  const totalPages = parseNonNegativeHeader(response.headers.get("X-WP-TotalPages"));
  return {
    items,
    pagination: {
      page,
      perPage,
      total,
      totalPages,
      hasMore: totalPages !== null ? page < totalPages : items.length === perPage,
    },
  };
}

function parseNonNegativeHeader(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function getContent(
  type: "post" | "page",
  id: number
): Promise<WordPressContentSummary> {
  const validId = assertPositiveInteger(id, "id");
  const response = await requestWordPress<unknown>(
    "GET",
    `/${type}s/${validId}`,
    new URLSearchParams({ context: "view" })
  );
  return toContentSummary(response.data, type, response.origin, true);
}

export async function listPosts(
  input: WordPressPaginationInput
): Promise<WordPressContentListResult> {
  return listContent("post", input);
}

export async function getPost(id: number): Promise<WordPressContentSummary> {
  return getContent("post", id);
}

export async function listPages(
  input: WordPressPaginationInput
): Promise<WordPressContentListResult> {
  return listContent("page", input);
}

export async function getPage(id: number): Promise<WordPressContentSummary> {
  return getContent("page", id);
}

async function writeContent(
  type: "post" | "page",
  path: string,
  fields: WordPressContentFields,
  includeParent: boolean,
  creating: boolean
): Promise<WordPressContentSummary> {
  const payload = normalizeContentFields(fields, includeParent);
  if (creating) {
    if (payload.status === undefined) payload.status = "draft";
    if (!(payload.title || payload.content)) {
      invalidRequest(
        "A title or content value is required to create WordPress content.",
        "Provide a non-empty title or content value."
      );
    }
  }
  assertHasWritableFields(payload);

  const response = await requestWordPress<unknown>("POST", path, undefined, payload);
  return toContentSummary(response.data, type, response.origin, true);
}

export async function createPost(
  input: WordPressCreatePostInput
): Promise<WordPressContentSummary> {
  return writeContent("post", "/posts", input, false, true);
}

export async function updatePost(
  input: WordPressUpdatePostInput
): Promise<WordPressContentSummary> {
  const id = assertPositiveInteger(input.id, "id");
  return writeContent(
    "post",
    `/posts/${id}`,
    input,
    false,
    false
  );
}

export async function createPage(
  input: WordPressCreatePageInput
): Promise<WordPressContentSummary> {
  return writeContent("page", "/pages", input, true, true);
}

export async function updatePage(
  input: WordPressUpdatePageInput
): Promise<WordPressContentSummary> {
  const id = assertPositiveInteger(input.id, "id");
  return writeContent("page", `/pages/${id}`, input, true, false);
}
