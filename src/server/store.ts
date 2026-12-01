import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

/**
 * Lab-local metadata store using Node 24's built-in `node:sqlite`.
 * Holds ONLY Lab bookkeeping (chosen project, selected agent/model, execution
 * history index, settings). No OpenCode source code or transcripts are copied.
 */

export interface LabSessionRow {
  session_id: string;
  title: string;
  directory: string;
  agent: string | null;
  model: string | null;
  created_at: number;
  updated_at: number;
  last_used_at: number;
}

export interface LabExecutionRow {
  id: string;
  session_id: string;
  directory: string;
  prompt: string;
  status: string;
  started_at: number;
  ended_at: number | null;
  tools_used: number;
  files_changed: number;
  error: string | null;
}

export interface PluginConnectionRow {
  plugin_id: string;
  status: string;
  account_ref: string | null;
  connected_at: number | null;
  updated_at: number;
}

export interface PluginTokenRow {
  plugin_id: string;
  iv: string;
  tag: string;
  ciphertext: string;
  updated_at: number;
}

export interface PluginApprovalRow {
  id: string;
  plugin_id: string;
  tool_id: string;
  input_json: string;
  status: string;
  created_at: number;
  decided_at: number | null;
  result_json: string | null;
  error: string | null;
}

export interface PluginWebhookEventRow {
  id: string;
  plugin_id: string;
  kind: string;
  external_id: string | null;
  payload_json: string;
  received_at: number;
}

export interface OAuthStateRow {
  state_hash: string;
  plugin_id: string;
  provider: string;
  code_challenge: string | null;
  code_challenge_method: string | null;
  code_verifier: string | null;
  redirect_uri: string;
  scopes_json: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

function dbPath(): string {
  const dir = process.env.LAB_DATA_DIR || path.join(process.cwd(), ".lab");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "lab.sqlite");
}

class Store {
  private db: DatabaseSync;

  constructor() {
    this.db = new DatabaseSync(dbPath());
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS lab_sessions (
        session_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        directory TEXT NOT NULL,
        agent TEXT,
        model TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lab_executions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        directory TEXT NOT NULL,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        tools_used INTEGER NOT NULL DEFAULT 0,
        files_changed INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS lab_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lab_exec_session ON lab_executions(session_id);
      CREATE INDEX IF NOT EXISTS idx_lab_exec_started ON lab_executions(started_at DESC);

      CREATE TABLE IF NOT EXISTS lab_plugin_connections (
        plugin_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        account_ref TEXT,
        connected_at INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lab_plugin_tokens (
        plugin_id TEXT PRIMARY KEY,
        iv TEXT NOT NULL,
        tag TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lab_plugin_approvals (
        id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        input_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        decided_at INTEGER,
        result_json TEXT,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS lab_plugin_webhook_events (
        id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        external_id TEXT,
        payload_json TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lab_plugin_oauth_states (
        state_hash TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        code_challenge TEXT,
        code_challenge_method TEXT,
        code_verifier TEXT,
        redirect_uri TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_plugin_approvals_status ON lab_plugin_approvals(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_plugin_oauth_states_expiry ON lab_plugin_oauth_states(expires_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_webhook_ext
        ON lab_plugin_webhook_events(plugin_id, kind, external_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  // --- sessions -----------------------------------------------------------
  upsertSession(row: Omit<LabSessionRow, "last_used_at"> & { last_used_at?: number }) {
    this.db
      .prepare(
        `INSERT INTO lab_sessions (session_id,title,directory,agent,model,created_at,updated_at,last_used_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(session_id) DO UPDATE SET
           title=excluded.title, agent=excluded.agent, model=excluded.model,
           updated_at=excluded.updated_at, last_used_at=excluded.last_used_at`
      )
      .run(
        row.session_id,
        row.title,
        row.directory,
        row.agent,
        row.model,
        row.created_at,
        row.updated_at,
        row.last_used_at ?? row.updated_at
      );
  }

  touchSession(sessionId: string, agent?: string, model?: string) {
    this.db
      .prepare(`UPDATE lab_sessions SET last_used_at=?, agent=COALESCE(?,agent), model=COALESCE(?,model) WHERE session_id=?`)
      .run(Date.now(), agent ?? null, model ?? null, sessionId);
  }

  listSessions(limit = 100): LabSessionRow[] {
    return this.db
      .prepare(`SELECT * FROM lab_sessions ORDER BY last_used_at DESC LIMIT ?`)
      .all(limit) as unknown as LabSessionRow[];
  }

  getSession(sessionId: string): LabSessionRow | undefined {
    return this.db.prepare(`SELECT * FROM lab_sessions WHERE session_id=?`).get(sessionId) as
      | LabSessionRow
      | undefined;
  }

  deleteSession(sessionId: string) {
    this.db.prepare(`DELETE FROM lab_sessions WHERE session_id=?`).run(sessionId);
    this.db.prepare(`DELETE FROM lab_executions WHERE session_id=?`).run(sessionId);
  }

  // --- executions ---------------------------------------------------------
  insertExecution(row: LabExecutionRow) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO lab_executions
         (id,session_id,directory,prompt,status,started_at,ended_at,tools_used,files_changed,error)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        row.id,
        row.session_id,
        row.directory,
        row.prompt,
        row.status,
        row.started_at,
        row.ended_at,
        row.tools_used,
        row.files_changed,
        row.error
      );
  }

  listExecutions(limit = 50): LabExecutionRow[] {
    return this.db
      .prepare(`SELECT * FROM lab_executions ORDER BY started_at DESC LIMIT ?`)
      .all(limit) as unknown as LabExecutionRow[];
  }

  // --- settings -----------------------------------------------------------
  setSetting(key: string, value: unknown) {
    this.db
      .prepare(`INSERT INTO lab_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(key, JSON.stringify(value));
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare(`SELECT value FROM lab_settings WHERE key=?`).get(key) as
      | { value: string }
      | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  // --- plugins --------------------------------------------------------------
  upsertPluginConnection(row: PluginConnectionRow) {
    this.db
      .prepare(
        `INSERT INTO lab_plugin_connections (plugin_id,status,account_ref,connected_at,updated_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           status=excluded.status,
           account_ref=excluded.account_ref,
           connected_at=excluded.connected_at,
           updated_at=excluded.updated_at`
      )
      .run(row.plugin_id, row.status, row.account_ref, row.connected_at, row.updated_at);
  }

  getPluginConnection(pluginId: string): PluginConnectionRow | undefined {
    return this.db.prepare(`SELECT * FROM lab_plugin_connections WHERE plugin_id=?`).get(pluginId) as
      | PluginConnectionRow
      | undefined;
  }

  upsertPluginToken(row: PluginTokenRow) {
    this.db
      .prepare(
        `INSERT INTO lab_plugin_tokens (plugin_id,iv,tag,ciphertext,updated_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           iv=excluded.iv, tag=excluded.tag, ciphertext=excluded.ciphertext, updated_at=excluded.updated_at`
      )
      .run(row.plugin_id, row.iv, row.tag, row.ciphertext, row.updated_at);
  }

  getPluginToken(pluginId: string): PluginTokenRow | undefined {
    return this.db.prepare(`SELECT * FROM lab_plugin_tokens WHERE plugin_id=?`).get(pluginId) as
      | PluginTokenRow
      | undefined;
  }

  deletePluginToken(pluginId: string) {
    this.db.prepare(`DELETE FROM lab_plugin_tokens WHERE plugin_id=?`).run(pluginId);
  }

  insertPluginApproval(row: PluginApprovalRow) {
    this.db
      .prepare(
        `INSERT INTO lab_plugin_approvals
         (id,plugin_id,tool_id,input_json,status,created_at,decided_at,result_json,error)
         VALUES (?,?,?,?,?,?,?,?,?)`
      )
      .run(
        row.id,
        row.plugin_id,
        row.tool_id,
        row.input_json,
        row.status,
        row.created_at,
        row.decided_at,
        row.result_json,
        row.error
      );
  }

  getPluginApproval(id: string): PluginApprovalRow | undefined {
    return this.db.prepare(`SELECT * FROM lab_plugin_approvals WHERE id=?`).get(id) as
      | PluginApprovalRow
      | undefined;
  }

  listPluginApprovals(status?: string): PluginApprovalRow[] {
    if (status) {
      return this.db
        .prepare(`SELECT * FROM lab_plugin_approvals WHERE status=? ORDER BY created_at DESC`)
        .all(status) as unknown as PluginApprovalRow[];
    }
    return this.db
      .prepare(`SELECT * FROM lab_plugin_approvals ORDER BY created_at DESC`)
      .all() as unknown as PluginApprovalRow[];
  }

  /** Move pending -> running. Returns false when the row is missing or already decided. */
  claimPluginApproval(id: string, now: number): boolean {
    const result = this.db
      .prepare(`UPDATE lab_plugin_approvals SET status='running', decided_at=? WHERE id=? AND status='pending'`)
      .run(now, id);
    return Number(result.changes) > 0;
  }

  rejectPluginApproval(id: string, now: number): boolean {
    const result = this.db
      .prepare(`UPDATE lab_plugin_approvals SET status='rejected', decided_at=? WHERE id=? AND status='pending'`)
      .run(now, id);
    return Number(result.changes) > 0;
  }

  finishPluginApproval(id: string, status: string, resultJson: string | null, error: string | null, now: number) {
    this.db
      .prepare(
        `UPDATE lab_plugin_approvals
         SET status=?, result_json=?, error=?, decided_at=?
         WHERE id=?`
      )
      .run(status, resultJson, error, now, id);
  }

  /** Returns false when the same plugin, kind, and external id was already stored. */
  insertPluginWebhookEvent(row: PluginWebhookEventRow): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO lab_plugin_webhook_events
         (id,plugin_id,kind,external_id,payload_json,received_at)
         VALUES (?,?,?,?,?,?)`
      )
      .run(row.id, row.plugin_id, row.kind, row.external_id, row.payload_json, row.received_at);
    return Number(result.changes) > 0;
  }

  listPluginWebhookEvents(pluginId: string): PluginWebhookEventRow[] {
    return this.db
      .prepare(`SELECT * FROM lab_plugin_webhook_events WHERE plugin_id=? ORDER BY received_at ASC`)
      .all(pluginId) as unknown as PluginWebhookEventRow[];
  }

  // --- OAuth states ---------------------------------------------------------
  insertOAuthState(row: OAuthStateRow) {
    this.db
      .prepare(
        `INSERT INTO lab_plugin_oauth_states
         (state_hash,plugin_id,provider,code_challenge,code_challenge_method,code_verifier,redirect_uri,scopes_json,created_at,expires_at,used_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        row.state_hash,
        row.plugin_id,
        row.provider,
        row.code_challenge,
        row.code_challenge_method,
        row.code_verifier,
        row.redirect_uri,
        row.scopes_json,
        row.created_at,
        row.expires_at,
        row.used_at
      );
  }

  /**
   * Atomically claim an unexpired, unused state. Returns undefined when the
   * state is unknown, expired, or already consumed.
   */
  consumeOAuthState(stateHash: string, now: number): OAuthStateRow | undefined {
    const claim = this.db
      .prepare(
        `UPDATE lab_plugin_oauth_states SET used_at=?
         WHERE state_hash=? AND used_at IS NULL AND expires_at>?`
      )
      .run(now, stateHash, now);
    if (Number(claim.changes) !== 1) return undefined;

    return this.db
      .prepare(`SELECT * FROM lab_plugin_oauth_states WHERE state_hash=?`)
      .get(stateHash) as OAuthStateRow | undefined;
  }

  deleteExpiredOAuthStates(now: number) {
    this.db.prepare(`DELETE FROM lab_plugin_oauth_states WHERE expires_at<=?`).run(now);
  }

  stats() {
    const sessions = (this.db.prepare(`SELECT COUNT(*) c FROM lab_sessions`).get() as { c: number }).c;
    const executions = (this.db.prepare(`SELECT COUNT(*) c FROM lab_executions`).get() as { c: number }).c;
    const failed = (
      this.db.prepare(`SELECT COUNT(*) c FROM lab_executions WHERE status='failed'`).get() as { c: number }
    ).c;
    return { sessions, executions, failed };
  }
}

const g = globalThis as unknown as { __nexussLabStore?: Store };

export function store(): Store {
  if (!g.__nexussLabStore) g.__nexussLabStore = new Store();
  return g.__nexussLabStore;
}

/** Test hook. Closes the open database so a later store() honors a new LAB_DATA_DIR. */
export function resetStoreForTests(): void {
  const current = g.__nexussLabStore;
  g.__nexussLabStore = undefined;
  if (!current) return;
  try {
    current.close();
  } catch {
    /* already closed */
  }
}

export { Store };
