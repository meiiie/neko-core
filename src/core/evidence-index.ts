/**
 * Structured observation projection, CSV delimiter inference, and Evidence Store port.
 * Preserves high-signal diagnostic keys/errors when shrinking old tool outputs while keeping
 * assistant tool_calls 100% immutable. Pure core domain module (zero adapter imports).
 */
import { isJsonArray, isJsonObject, isText, type JsonValue } from "../shared/wire.ts";

export interface EvidenceEntry {
  readonly id: string;
  readonly toolName: string;
  readonly callId: string;
  readonly content: string;
  readonly createdAt: number;
}

export interface EvidenceHit {
  readonly id: string;
  readonly toolName: string;
  readonly snippet: string;
  readonly chars: number;
}

/** Inward port for zero-token local evidence search (implemented by SQLite FTS5 adapter). */
export interface EvidenceStorePort {
  index(toolName: string, callId: string, content: string): string | null;
  search(query: string, limit?: number): EvidenceHit[];
  get(id: string, offset?: number, maxChars?: number): string | null;
  close?(): void;
}

const ERROR_LINE_RE = /\b(?:error|failed|exception|traceback|fatal|denied|refused|blocked|panic|assert|warn(?:ing)?)\b/i;

/** Structure-aware observation projection for oversized or compacted tool results. */
export function projectCompactToolObservation(
  content: string,
  maxChars = 1200,
  evidenceId?: string,
): string {
  const safeCap = Math.max(240, Math.floor(maxChars));
  if (content.length <= safeCap + 80) return content;
  const omitted = Math.max(0, content.length - safeCap);
  const suffix = evidenceId
    ? `\n... [${omitted} chars elided to fit context; archived as ${evidenceId}] ...`
    : `\n... [${omitted} chars elided to fit context] ...`;

  const trimmed = content.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: JsonValue = JSON.parse(content);
      if (isJsonObject(parsed)) {
        const summary: { [key: string]: JsonValue } = {};
        const priorityKeys = ["ok", "status", "error", "errors", "warnings", "count", "total", "path", "url", "verdict"];
        for (const key of priorityKeys) {
          if (key in parsed) summary[key] = parsed[key]!;
        }
        const allKeys = Object.keys(parsed);
        summary._keys = allKeys.slice(0, 24);
        if (allKeys.length > 24) summary._moreKeys = allKeys.length - 24;
        const compactJson = JSON.stringify(summary);
        if (compactJson.length <= safeCap) {
          return `${compactJson}${suffix}`;
        }
      } else if (isJsonArray(parsed)) {
        const headPreview = JSON.stringify(parsed.slice(0, 2)).slice(0, Math.max(160, safeCap - 160));
        return `[JSON array length=${parsed.length}] ${headPreview}${suffix}`;
      }
    } catch {
      /* fall through to text projection */
    }
  }

  const lines = content.split(/\r?\n/);
  const errorLines: string[] = [];
  for (const line of lines) {
    if (ERROR_LINE_RE.test(line)) {
      errorLines.push(line.slice(0, 220));
      if (errorLines.length >= 6) break;
    }
  }
  const headBudget = Math.floor(safeCap * 0.55);
  const tailBudget = Math.floor(safeCap * 0.25);
  const head = content.slice(0, headBudget);
  const tail = content.slice(Math.max(headBudget, content.length - tailBudget));
  const diag = errorLines.length ? `\n[diagnostics]\n${errorLines.join("\n")}` : "";
  const combined = `${head}${diag}\n...\n${tail}`;
  const bounded = combined.length > safeCap ? combined.slice(0, safeCap) : combined;
  return `${bounded}${suffix}`;
}

/** Infer CSV/TSV delimiter (`,`, `;`, or `\t`) quote-aware from sample lines. */
export function inferCsvDelimiter(sample: string): "," | ";" | "\t" {
  const lines = sample.split(/\r?\n/).filter((line) => line.trim().length > 0).slice(0, 12);
  if (!lines.length) return ",";
  const candidates: ReadonlyArray<"," | ";" | "\t"> = [",", ";", "\t"];
  let best: "," | ";" | "\t" = ",";
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = lines.map((line) => countUnquotedDelimiter(line, delim));
    const nonZero = counts.filter((c) => c > 0);
    if (!nonZero.length) continue;
    const consistent = counts.every((c) => c === counts[0]);
    const avg = nonZero.reduce((a, b) => a + b, 0) / lines.length;
    const score = avg * (consistent ? 2 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

function countUnquotedDelimiter(line: string, delim: string): number {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { i++; continue; }
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === delim) count++;
  }
  return count;
}

export interface ParsedCsv {
  readonly delimiter: "," | ";" | "\t";
  readonly rows: string[][];
}

/** Parse delimited text as raw strings (preserving leading zeros and European/Vietnamese comma decimals). */
export function parseCsvRows(
  text: string,
  maxRows = 1000,
): ParsedCsv {
  const delimiter = inferCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
      if (rows.length >= maxRows) return { delimiter, rows };
      continue;
    }
    field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return { delimiter, rows };
}

/** Guard against indexing configured secrets into an ephemeral evidence store. */
export function containsConfiguredSecret(text: string, secret: string | undefined): boolean {
  return Boolean(secret && secret.length >= 8 && isText(text) && text.includes(secret));
}
