/**
 * Encrypted token storage for plugins.
 * Tokens are encrypted with AES-256-GCM before they touch SQLite.
 * The key comes from PLUGIN_ENCRYPTION_KEY in .env.local (base64, 32 bytes).
 * Plaintext tokens never reach the database, the audit log, or lab_settings.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { store } from "../store";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;

function encryptionKey(): Buffer {
  const raw = process.env.PLUGIN_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error("PLUGIN_ENCRYPTION_KEY is not set. Add it to .env.local.");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("PLUGIN_ENCRYPTION_KEY must be a base64 encoded 32 byte key.");
  }
  return key;
}

export function saveToken(pluginId: string, plaintext: string): void {
  const key = encryptionKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  store().upsertPluginToken({
    plugin_id: pluginId,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    updated_at: Date.now(),
  });
}

export function loadToken(pluginId: string): string | undefined {
  const row = store().getPluginToken(pluginId);
  if (!row) return undefined;
  const key = encryptionKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(row.iv, "base64"));
  decipher.setAuthTag(Buffer.from(row.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(row.ciphertext, "base64")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

export function deleteToken(pluginId: string): void {
  store().deletePluginToken(pluginId);
}

export function hasToken(pluginId: string): boolean {
  return store().getPluginToken(pluginId) !== undefined;
}
