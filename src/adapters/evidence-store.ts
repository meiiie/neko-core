/**
 * Zero-token SQLite FTS5 Evidence Store adapter using Bun's built-in SQLite driver (zero deps).
 * Indexes oversized/evicted tool observations so Agent can search them accurately without re-running commands.
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  containsConfiguredSecret,
  type EvidenceHit,
  type EvidenceStorePort,
} from "../core/evidence-index.ts";

const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_ENTRY_BYTES = 2 * 1024 * 1024;

interface EvidenceRow {
  id: string;
  tool_name: string;
  content: string;
  bytes: number;
}

interface SearchHitRow {
  id: string;
  tool_name: string;
  snippet: string;
  bytes: number;
}

interface ByteTotalRow {
  total: number | null;
}

interface OldestIdRow {
  id: string;
  bytes: number;
}

function buildSafeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((tok) => tok.replaceAll('"', "").trim())
    .filter((tok) => tok.length > 0)
    .slice(0, 12);
  if (!tokens.length) return "";
  return tokens.map((tok) => `"${tok}"`).join(" AND ");
}

export class SqliteEvidenceStore implements EvidenceStorePort {
  private db?: Database;
  private readonly dbPath: string;
  private readonly maxTotalBytes: number;
  private readonly secretProvider?: () => string | undefined;

  constructor(
    dbPath = ":memory:",
    options: { readonly maxTotalBytes?: number; readonly secretProvider?: () => string | undefined } = {},
  ) {
    this.dbPath = dbPath;
    this.maxTotalBytes = Math.max(256 * 1024, Math.floor(options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES));
    this.secretProvider = options.secretProvider;
  }

  private ensureDb(): Database {
    if (this.db) return this.db;
    if (this.dbPath !== ":memory:") mkdirSync(dirname(this.dbPath), { recursive: true });
    const db = new Database(this.dbPath, { create: true });
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec(`
      CREATE TABLE IF NOT EXISTS evidence_meta (
        id TEXT PRIMARY KEY,
        tool_name TEXT NOT NULL,
        call_id TEXT NOT NULL,
        content TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS evidence_fts USING fts5(
        id UNINDEXED,
        tool_name,
        content
      );
    `);
    this.db = db;
    return db;
  }

  index(toolName: string, callId: string, content: string): string | null {
    if (!content.trim()) return null;
    if (containsConfiguredSecret(content, this.secretProvider?.())) return null;
    const bounded = Buffer.byteLength(content, "utf8") > MAX_SINGLE_ENTRY_BYTES
      ? content.slice(0, MAX_SINGLE_ENTRY_BYTES)
      : content;
    const bytes = Buffer.byteLength(bounded, "utf8");
    const id = createHash("sha256").update(`${toolName}\0${callId}\0${bounded}`).digest("hex");
    const now = Date.now();
    const db = this.ensureDb();

    db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = db.query("SELECT id FROM evidence_meta WHERE id = ?1").get(id);
      if (!existing) {
        db.query(
          "INSERT INTO evidence_meta (id, tool_name, call_id, content, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        ).run(id, toolName, callId, bounded, bytes, now);
        db.query(
          "INSERT INTO evidence_fts (id, tool_name, content) VALUES (?1, ?2, ?3)",
        ).run(id, toolName, bounded);
        this.evictIfNeeded(db);
      }
      db.exec("COMMIT;");
      return id;
    } catch (error) {
      try { db.exec("ROLLBACK;"); } catch { /* ignore rollback error */ }
      throw error;
    }
  }

  private evictIfNeeded(db: Database): void {
    // SAFETY: aggregate SUM query returns a single row with numeric or null `total`.
    const sumRow = db.query("SELECT SUM(bytes) AS total FROM evidence_meta").get() as ByteTotalRow | null;
    let total = sumRow?.total ?? 0;
    if (total <= this.maxTotalBytes) return;
    // SAFETY: query matches exact columns of evidence_meta.
    const oldest = db.query("SELECT id, bytes FROM evidence_meta ORDER BY created_at ASC").all() as OldestIdRow[];
    for (const row of oldest) {
      if (total <= this.maxTotalBytes) break;
      db.query("DELETE FROM evidence_meta WHERE id = ?1").run(row.id);
      db.query("DELETE FROM evidence_fts WHERE id = ?1").run(row.id);
      total -= row.bytes;
    }
  }

  search(query: string, limit = 8): EvidenceHit[] {
    if (!this.db && this.dbPath === ":memory:") return [];
    const ftsQuery = buildSafeFtsQuery(query);
    if (!ftsQuery) return [];
    const cap = Math.max(1, Math.min(20, Math.floor(limit)));
    try {
      const db = this.ensureDb();
      // SAFETY: query columns match the explicit SELECT list below.
      const rows = db.query(
        "SELECT f.id AS id, f.tool_name AS tool_name, " +
        "snippet(evidence_fts, 2, '[', ']', '...', 24) AS snippet, m.bytes AS bytes " +
        "FROM evidence_fts f JOIN evidence_meta m ON m.id = f.id " +
        "WHERE evidence_fts MATCH ?1 ORDER BY bm25(evidence_fts) LIMIT ?2",
      ).all(ftsQuery, cap) as SearchHitRow[];
      return rows.map((row) => ({
        id: row.id,
        toolName: row.tool_name,
        snippet: row.snippet,
        chars: row.bytes,
      }));
    } catch {
      return [];
    }
  }

  get(id: string, offset = 0, maxChars = 8_000): string | null {
    if (!this.db && this.dbPath === ":memory:") return null;
    const db = this.ensureDb();
    // SAFETY: query matches exact columns of evidence_meta.
    const row = db.query("SELECT id, tool_name, content, bytes FROM evidence_meta WHERE id = ?1").get(id) as EvidenceRow | null;
    if (!row) return null;
    if (containsConfiguredSecret(row.content, this.secretProvider?.())) return null;
    const start = Math.max(0, Math.floor(offset));
    const cap = Math.max(256, Math.min(32_000, Math.floor(maxChars)));
    return row.content.slice(start, start + cap);
  }

  close(): void {
    if (!this.db) return;
    this.db.close();
    this.db = undefined;
  }
}
