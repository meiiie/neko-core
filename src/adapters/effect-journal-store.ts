/**
 * SQLite WAL implementation of EffectJournalPort using Bun's built-in SQLite driver (zero deps).
 * Uses BEGIN IMMEDIATE transactions so concurrent retries or subagents cannot double-reserve an effect.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  EffectJournalPort,
  EffectRecord,
  EffectReservation,
  EffectState,
  TerminalEffectState,
} from "../core/effect-journal.ts";

interface JournalRow {
  channel: string;
  method: string;
  target: string;
  intent_hash: string;
  state: string;
  status: number;
  summary: string;
  updated_at: number;
}

function toEffectState(raw: string): EffectState {
  if (raw === "acknowledged" || raw === "unknown" || raw === "rejected") return raw;
  return "in_flight";
}

function rowToEffect(row: JournalRow): EffectRecord {
  return {
    channel: row.channel,
    method: row.method,
    target: row.target,
    intentHash: row.intent_hash,
    state: toEffectState(row.state),
    status: row.status,
    summary: row.summary,
    updatedAt: row.updated_at,
  };
}

export class SqliteEffectJournal implements EffectJournalPort {
  private readonly db: Database;

  constructor(dbPath = ":memory:") {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS effect_journal (
        channel TEXT NOT NULL,
        method TEXT NOT NULL,
        target TEXT NOT NULL,
        intent_hash TEXT NOT NULL,
        state TEXT NOT NULL,
        status INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (channel, method, target, intent_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_effect_journal_state_time
        ON effect_journal (state, updated_at DESC);
    `);
  }

  reserve(channel: string, method: string, target: string, intentHash: string): EffectReservation {
    const normMethod = method.trim().toUpperCase();
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      // SAFETY: SQLite SELECT matches the exact column schema created in constructor.
      const existing = this.db.query(
        "SELECT channel, method, target, intent_hash, state, status, summary, updated_at " +
        "FROM effect_journal WHERE channel = ?1 AND method = ?2 AND target = ?3 AND intent_hash = ?4",
      ).get(channel, normMethod, target, intentHash) as JournalRow | null;

      if (existing) {
        const entry = rowToEffect(existing);
        if (entry.state === "acknowledged") {
          this.db.exec("COMMIT;");
          return { decision: "already_acknowledged", existing: entry };
        }
        if (entry.state === "in_flight" || entry.state === "unknown") {
          this.db.exec("COMMIT;");
          return { decision: "needs_reconciliation", existing: entry };
        }
      }

      this.db.query(
        "INSERT INTO effect_journal (channel, method, target, intent_hash, state, status, summary, updated_at) " +
        "VALUES (?1, ?2, ?3, ?4, 'in_flight', 0, '', ?5) " +
        "ON CONFLICT(channel, method, target, intent_hash) DO UPDATE SET state = 'in_flight', status = 0, summary = '', updated_at = ?5",
      ).run(channel, normMethod, target, intentHash, now);
      this.db.exec("COMMIT;");
      return { decision: "reserved" };
    } catch (error) {
      try { this.db.exec("ROLLBACK;"); } catch { /* ignore rollback failure */ }
      throw error;
    }
  }

  finalize(
    channel: string,
    method: string,
    target: string,
    intentHash: string,
    state: TerminalEffectState,
    status: number,
    summary: string,
  ): void {
    const normMethod = method.trim().toUpperCase();
    const now = Date.now();
    const safeSummary = summary.slice(0, 512);
    this.db.query(
      "INSERT INTO effect_journal (channel, method, target, intent_hash, state, status, summary, updated_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) " +
      "ON CONFLICT(channel, method, target, intent_hash) DO UPDATE SET state = ?5, status = ?6, summary = ?7, updated_at = ?8",
    ).run(channel, normMethod, target, intentHash, state, Math.trunc(status), safeSummary, now);
  }

  recentUnresolved(limit = 20): EffectRecord[] {
    const cap = Math.max(1, Math.min(200, Math.floor(limit)));
    // SAFETY: SQLite SELECT matches the exact column schema created in constructor.
    const rows = this.db.query(
      "SELECT channel, method, target, intent_hash, state, status, summary, updated_at " +
      "FROM effect_journal WHERE state != 'acknowledged' ORDER BY updated_at DESC LIMIT ?1",
    ).all(cap) as JournalRow[];
    return rows.map((row) => rowToEffect(row));
  }

  close(): void {
    this.db.close();
  }
}
