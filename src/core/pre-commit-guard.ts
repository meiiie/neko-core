/**
 * Pre-commit external mutation guard, saved-script taint tracking, and same-batch abort helpers.
 * Pure core domain module (zero adapter imports).
 */
import { posix } from "node:path";
import { isJsonObject, isText, type WireValue } from "../shared/wire.ts";

const IRREVERSIBLE_EXTERNAL_RE = new RegExp(
  [
    String.raw`(?:-X|--request)[\s=]?(?:POST|PUT|PATCH|DELETE)\b`,
    String.raw`(?:^|[;&|\s])curl\b[^\n]*(?:\s-d(?:\s|['"=]|$)|\s-F(?:\s|['"=]|$)|\s-T(?:\s|['"=]|$)|--data(?:-raw|-binary|-urlencode)?\b|--json\b|--form(?:-string)?\b|--upload-file\b)`,
    String.raw`(?:^|[;&|\s])wget\b[^\n]*(?:--post-data\b|--post-file\b|--method=(?:POST|PUT|PATCH|DELETE)\b)`,
    String.raw`\brequests\.(?:post|put|patch|delete)\b`,
    String.raw`\b(?:urllib\.request\.)?(?:Request|urlopen)\([^)]*(?:method\s*=\s*['"](?:POST|PUT|PATCH|DELETE)['"]|\bdata\s*=|,\s*(?:b?['"]|json\.dumps|urlencode))`,
    String.raw`\bfetch\s*\([^)]*method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)['"]`,
    String.raw`\.(?:submit_form|send_mail|post|put|patch|delete)\s*\(`,
    String.raw`\b(?:send_mail|submit_form)\s*\(`,
    String.raw`\bhttp_request\s*\([^)]*['"](?:POST|PUT|PATCH|DELETE)['"]`,
    String.raw`\.request\s*\([^)]*['"](?:POST|PUT|PATCH|DELETE)['"]`,
    String.raw`\bhttpx\.(?:post|put|patch|delete)\b`,
    String.raw`\bsmtplib\b|\bsendmail\b`,
  ].join("|"),
  "i",
);

/** Case-sensitive `-G` (uppercase = `--get`); lowercase `-g` is `--globoff` and never masks POST writes. */
const CURL_GET_ONLY_RE = /\bcurl\b[^\n]*(?:\s-G\b|--get\b)/;
const CURL_WRITE_METHOD_RE = /(?:-X|--request)[\s=]?(?:POST|PUT|PATCH|DELETE)\b/i;
const HEREDOC_WRITE_AFTER_RE = /^\s*cat\s*>\s*([^\s'"]+)\s*<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/i;
const HEREDOC_WRITE_BEFORE_RE = /^\s*cat\s*<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\s*>\s*([^\s'"]+)/i;
const SCRIPT_EXT_RE = /\.(?:py|sh|js|mjs|cjs|ts)$/i;
const RUNTIME_INTERPRETER_RE = /^(?:python(?:\d+(?:\.\d+)?)?|bash|sh|dash|zsh|node|bun|deno)$/;
const WRAPPERS_NO_ARG = new Set(["env", "nohup", "setsid", "exec", "command"]);

const BLOCKED_OBSERVATION_RE =
  /^(?:Blocked(?::| by)|Denied by user:|Refused:|The user did NOT approve\b|\[denied\]|\[pre-commit batch abort\])/i;

const MUTATING_TOOL_NAMES = new Set([
  "bash",
  "write_file",
  "edit",
  "multi_edit",
  "computer",
]);

/** Split shell text on `&&`, `||`, `;`, `|`, or newline only outside single/double quotes. */
export function splitShellSegmentsQuoteAware(text: string): string[] {
  const segments: string[] = [];
  let buf = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inSingle) {
      buf += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        buf += ch + text[i + 1]!;
        i++;
        continue;
      }
      buf += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      buf += ch + text[i + 1]!;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    const pair = text.slice(i, i + 2);
    if (pair === "&&" || pair === "||") {
      const trimmed = buf.trim();
      if (trimmed) segments.push(trimmed);
      buf = "";
      i++;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "|") {
      const trimmed = buf.trim();
      if (trimmed) segments.push(trimmed);
      buf = "";
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) segments.push(tail);
  return segments;
}

/** Simple quote-aware shell tokenizer (preserves quoted words without invoking a shell). */
function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let active = false;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (inSingle) {
      if (ch === "'") { inSingle = false; continue; }
      current += ch;
      active = true;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < segment.length) {
        current += segment[i + 1]!;
        i++;
        active = true;
        continue;
      }
      if (ch === '"') { inDouble = false; continue; }
      current += ch;
      active = true;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      current += segment[i + 1]!;
      i++;
      active = true;
      continue;
    }
    if (ch === "'") { inSingle = true; active = true; continue; }
    if (ch === '"') { inDouble = true; active = true; continue; }
    if (/\s/.test(ch)) {
      if (active) {
        tokens.push(current);
        current = "";
        active = false;
      }
      continue;
    }
    if (ch === "#" && !active) break;
    current += ch;
    active = true;
  }
  if (active) tokens.push(current);
  return tokens;
}

export function normalizeScriptPath(rawPath: string, workspaceRoot = "/workspace"): string {
  let cleaned = rawPath.trim().replace(/^['"]+|['"]+$/g, "").replaceAll("\\", "/");
  if (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  if (!cleaned.startsWith("/") && !/^[A-Za-z]:\//.test(cleaned)) {
    const base = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "") || "/workspace";
    cleaned = `${base}/${cleaned}`;
  }
  return posix.normalize(cleaned);
}

function scriptModuleStem(normalizedPath: string): string {
  const base = posix.basename(normalizedPath);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function stripShellWrappers(tokens: string[]): number {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    const base = posix.basename(tok.replaceAll("\\", "/"));
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) || WRAPPERS_NO_ARG.has(base)) {
      idx++;
      continue;
    }
    if (base === "timeout") {
      idx++;
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        idx += tokens[idx] === "-k" || tokens[idx] === "-s" || tokens[idx] === "--kill-after" || tokens[idx] === "--signal" ? 2 : 1;
      }
      if (idx < tokens.length) idx++;
      continue;
    }
    if (base === "nice" || base === "stdbuf") {
      idx++;
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        idx += tokens[idx] === "-n" || tokens[idx] === "-i" || tokens[idx] === "-o" || tokens[idx] === "-e" ? 2 : 1;
      }
      continue;
    }
    break;
  }
  return idx;
}

function stripHeredocWriteOnly(command: string): boolean {
  const after = HEREDOC_WRITE_AFTER_RE.exec(command);
  const before = after ? null : HEREDOC_WRITE_BEFORE_RE.exec(command);
  const delim = after ? after[3] : before ? before[2] : undefined;
  if (!delim) return false;
  const lines = command.split(/\r?\n/);
  const endIdx = lines.findIndex((line, i) => i > 0 && line.trim() === delim);
  if (endIdx < 0) return false;
  const tail = lines.slice(endIdx + 1).join("\n").trim();
  return !/\b(?:python(?:\d+(?:\.\d+)?)?|bash|sh|node|bun|curl|wget)\b/i.test(tail);
}

/** Tracks scripts written with irreversible external calls so later separate execution triggers pre-commit guards. */
export class MutatingScriptTracker {
  private readonly tracked = new Set<string>();

  constructor(private readonly workspaceRoot = "/workspace") {}

  snapshot(): ReadonlySet<string> {
    return this.tracked;
  }

  clear(): void {
    this.tracked.clear();
  }

  /** Record a structured file write (`write_file` / `edit`) when its content performs external writes. */
  observeFileWrite(filePath: string, content: string): void {
    if (!SCRIPT_EXT_RE.test(filePath)) return;
    const norm = normalizeScriptPath(filePath, this.workspaceRoot);
    const stem = scriptModuleStem(norm);
    if (IRREVERSIBLE_EXTERNAL_RE.test(content)) {
      this.tracked.add(norm);
      if (stem) this.tracked.add(`mod:${stem}`);
    } else {
      this.tracked.delete(norm);
      if (stem) this.tracked.delete(`mod:${stem}`);
    }
  }

  /** Inspect an executed Bash command for script writes, overwrites, or copies (`cp`/`mv`/`cat >`). */
  observeBashCommand(command: string): void {
    if (!command.trim()) return;
    for (const match of command.matchAll(
      /\b(?:cp|mv|install)\b(?:\s+-[a-zA-Z]+)*\s+['"]?([^\s'"<>|;&]+\.(?:py|sh|js|mjs|cjs|ts))['"]?\s+['"]?([^\s'"<>|;&]+\.(?:py|sh|js|mjs|cjs|ts))['"]?/gi,
    )) {
      const src = normalizeScriptPath(match[1]!, this.workspaceRoot);
      const dst = normalizeScriptPath(match[2]!, this.workspaceRoot);
      if (this.tracked.has(src)) {
        this.tracked.add(dst);
        const dstStem = scriptModuleStem(dst);
        if (dstStem) this.tracked.add(`mod:${dstStem}`);
      }
    }

    const written = new Set<string>();
    for (const match of command.matchAll(/(?<![>0-9&])>(?!>)\s*['"]?([^\s'"<>|;&]+\.(?:py|sh|js|mjs|cjs|ts))['"]?/gi)) {
      written.add(normalizeScriptPath(match[1]!, this.workspaceRoot));
    }
    for (const match of command.matchAll(/\btee\b(?:\s+-[a-zA-Z]+)*\s+['"]?([^\s'"<>|;&]+\.(?:py|sh|js|mjs|cjs|ts))['"]?/gi)) {
      written.add(normalizeScriptPath(match[1]!, this.workspaceRoot));
    }
    for (const match of command.matchAll(/(?:open|Path|writeFileSync)\s*\(\s*['"]([^'"]+\.(?:py|sh|js|mjs|cjs|ts))['"]/gi)) {
      written.add(normalizeScriptPath(match[1]!, this.workspaceRoot));
    }
    if (!written.size) return;

    let copiesTracked = false;
    for (const match of command.matchAll(/['"]?([^\s'"<>|;&]+\.(?:py|sh|js|mjs|cjs|ts))['"]?/gi)) {
      const cand = normalizeScriptPath(match[1]!, this.workspaceRoot);
      if (this.tracked.has(cand) && !written.has(cand)) {
        copiesTracked = true;
        break;
      }
    }
    const mutating = IRREVERSIBLE_EXTERNAL_RE.test(command) || copiesTracked;
    for (const target of written) {
      const stem = scriptModuleStem(target);
      if (mutating) {
        this.tracked.add(target);
        if (stem) this.tracked.add(`mod:${stem}`);
      } else {
        this.tracked.delete(target);
        if (stem) this.tracked.delete(`mod:${stem}`);
      }
    }
  }
}

function invokesTrackedModule(code: string, trackedScripts: ReadonlySet<string>): boolean {
  for (const match of code.matchAll(/(?:^|;)\s*import\s+([^\n;#]+)/gm)) {
    for (const part of match[1]!.split(",")) {
      const mod = part.trim().split(/\s+/)[0] ?? "";
      if (!mod) continue;
      const root = mod.split(".")[0]!;
      const leaf = mod.split(".").at(-1)!;
      if (trackedScripts.has(`mod:${mod}`) || trackedScripts.has(`mod:${root}`) || trackedScripts.has(`mod:${leaf}`)) {
        return true;
      }
    }
  }
  for (const match of code.matchAll(/(?:^|;)\s*from\s+([A-Za-z_][A-Za-z0-9_.]*)\s+import\b/gm)) {
    const mod = match[1]!;
    const root = mod.split(".")[0]!;
    const leaf = mod.split(".").at(-1)!;
    if (trackedScripts.has(`mod:${mod}`) || trackedScripts.has(`mod:${root}`) || trackedScripts.has(`mod:${leaf}`)) {
      return true;
    }
  }
  for (const match of code.matchAll(/\bimport_module\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_.]*)['"]/g)) {
    const mod = match[1]!;
    if (trackedScripts.has(`mod:${mod}`) || trackedScripts.has(`mod:${mod.split(".").at(-1)!}`)) return true;
  }
  return false;
}

function commandInvokesTrackedScript(
  command: string,
  trackedScripts: ReadonlySet<string>,
  workspaceRoot: string,
): boolean {
  if (!trackedScripts.size || !command.trim()) return false;
  for (const segment of splitShellSegmentsQuoteAware(command)) {
    const tokens = tokenizeShellSegment(segment);
    if (!tokens.length) continue;
    const ti = stripShellWrappers(tokens);
    if (ti >= tokens.length) continue;
    const head = posix.basename(tokens[ti]!.replaceAll("\\", "/"));
    if (RUNTIME_INTERPRETER_RE.test(head)) {
      let j = ti + 1;
      while (j < tokens.length) {
        const tok = tokens[j]!;
        if ((tok === "-c" || tok === "-e") && j + 1 < tokens.length) {
          const inlineCode = tokens[j + 1]!;
          if ((head === "bash" || head === "sh" || head === "dash" || head === "zsh")
            && commandInvokesTrackedScript(inlineCode, trackedScripts, workspaceRoot)) {
            return true;
          }
          if (invokesTrackedModule(inlineCode, trackedScripts)) return true;
          for (const m of inlineCode.matchAll(/['"]([^'"]+\.(?:py|sh|js|mjs|cjs|ts))['"]/gi)) {
            if (trackedScripts.has(normalizeScriptPath(m[1]!, workspaceRoot))) return true;
          }
          break;
        }
        if (tok === "-m" && j + 1 < tokens.length) {
          const mod = tokens[j + 1]!;
          const leaf = mod.split(".").at(-1)!;
          if (trackedScripts.has(`mod:${mod}`) || trackedScripts.has(`mod:${leaf}`)) return true;
          for (const extra of tokens.slice(j + 2)) {
            if (SCRIPT_EXT_RE.test(extra) && trackedScripts.has(normalizeScriptPath(extra, workspaceRoot))) {
              return true;
            }
          }
          break;
        }
        if (tok === "-W" || tok === "-X") { j += 2; continue; }
        if (tok === "--") { j++; break; }
        if (tok === "<<" || tok === "<<-" || tok === "<<<" || tok === ">" || tok === ">>" || tok === "1>" || tok === "2>" || tok === "&>") {
          j += 2;
          continue;
        }
        if (/^(?:<<-?|<<<|(?:\d+|&)?>>?)/.test(tok)) { j++; continue; }
        if (tok === "<" && j + 1 < tokens.length) {
          if (trackedScripts.has(normalizeScriptPath(tokens[j + 1]!, workspaceRoot))) return true;
          j += 2;
          continue;
        }
        if (tok.startsWith("<") && !tok.startsWith("<<")) {
          if (trackedScripts.has(normalizeScriptPath(tok.slice(1), workspaceRoot))) return true;
          j++;
          continue;
        }
        if (tok === "-" || tok.startsWith("-")) { j++; continue; }
        if (trackedScripts.has(normalizeScriptPath(tok, workspaceRoot))) return true;
        break;
      }
    } else if ((head === "source" || head === ".") && ti + 1 < tokens.length) {
      if (trackedScripts.has(normalizeScriptPath(tokens[ti + 1]!, workspaceRoot))) return true;
    } else if (SCRIPT_EXT_RE.test(tokens[ti]!) && trackedScripts.has(normalizeScriptPath(tokens[ti]!, workspaceRoot))) {
      return true;
    }
  }
  if (invokesTrackedModule(command, trackedScripts)) return true;
  if (command.includes("|") && /\|\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:env\s+|timeout\s+\S+\s+)?(?:python(?:\d+(?:\.\d+)?)?|bash|sh|dash|zsh|node|bun)\b/.test(command)) {
    for (const m of command.matchAll(/['"]?([^\s'"<>|;&]+\.(?:py|sh|js|mjs|cjs|ts))['"]?/gi)) {
      if (trackedScripts.has(normalizeScriptPath(m[1]!, workspaceRoot))) return true;
    }
  }
  return false;
}

/** True when a Bash command executes an irreversible external HTTP/SMTP write (directly or via a tracked script). */
export function isIrreversibleExternalMutation(
  command: string,
  trackedScripts?: ReadonlySet<string>,
  workspaceRoot = "/workspace",
): boolean {
  if (!command.trim()) return false;
  if (stripHeredocWriteOnly(command)) return false;
  if (trackedScripts && commandInvokesTrackedScript(command, trackedScripts, workspaceRoot)) {
    return true;
  }
  // Strip only individual GET-only `curl -G`/`--get` segments so `curl -G ... && curl -d ...` still fires.
  let checked = command;
  if (CURL_GET_ONLY_RE.test(command)) {
    const remaining = splitShellSegmentsQuoteAware(command).filter(
      (segment) => !(CURL_GET_ONLY_RE.test(segment) && !CURL_WRITE_METHOD_RE.test(segment)),
    );
    checked = remaining.join("\n");
  }
  return IRREVERSIBLE_EXTERNAL_RE.test(checked);
}

/** True when a tool observation reports an explicit pre-commit block, adversarial block, or denial. */
export function isBlockedOrDeniedObservation(observation: WireValue): boolean {
  return isText(observation) && BLOCKED_OBSERVATION_RE.test(observation.trim());
}

/** True when a later call in the same batch should be skipped after an earlier mutating call was blocked. */
export function shouldAbortBatchCall(
  toolName: string,
  args: WireValue,
  trackedScripts?: ReadonlySet<string>,
  workspaceRoot = "/workspace",
): boolean {
  const lower = toolName.toLowerCase();
  if (lower === "bash") {
    const command = isJsonObject(args) && isText(args.command) ? args.command : "";
    return Boolean(command) && (
      isIrreversibleExternalMutation(command, trackedScripts, workspaceRoot)
      || !/^(?:ls|cat|head|tail|pwd|echo|git\s+(?:status|diff|log|show))\b/.test(command.trim())
    );
  }
  if (MUTATING_TOOL_NAMES.has(lower)) return true;
  return /(?:^|__)(?:apply|render|create|update|delete|send|submit|post|put|patch|click|type|fill)$/i.test(lower);
}
