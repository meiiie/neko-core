import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const src = join(root, "src");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return files(path);
  return entry.isFile() && /\.tsx?$/.test(entry.name) ? [path] : [];
});
const ts = new Bun.Transpiler({ loader: "ts" });
const tsx = new Bun.Transpiler({ loader: "tsx" });
function forbiddenImports(layer: "core" | "adapters", path: string, source: string): string[] {
  const runtime = (path.endsWith(".tsx") ? tsx : ts).scanImports(source).map((entry) => entry.path);
  // The transpiler discards type-only edges; preserve the existing static-from check for them.
  const staticFrom = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
  return [...new Set([...runtime, ...staticFrom])].filter((spec) => {
    if (/^(?:ink|react)(?:\/|$)/.test(spec)) return true;
    if (!spec.startsWith(".")) return false;
    const targetLayer = relative(src, resolve(dirname(path), spec)).replaceAll("\\", "/").split("/")[0];
    return targetLayer === "ui" || (layer === "core" && targetLayer === "adapters");
  });
}

test("core and adapters respect inward dependencies throughout nested source directories", () => {
  for (const layer of ["core", "adapters"] as const) {
    for (const path of files(join(src, layer))) {
      expect(forbiddenImports(layer, path, readFileSync(path, "utf8")), relative(root, path)).toEqual([]);
    }
  }
});

test("architecture check sees dynamic, side-effect, re-export and type-only edges", () => {
  const core = join(src, "core", "nested", "fixture.ts");
  expect(forbiddenImports("core", core, 'const x = import("../../adapters/f.ts");')).toEqual(["../../adapters/f.ts"]);
  expect(forbiddenImports("core", core, 'import "../../ui/style.ts";')).toEqual(["../../ui/style.ts"]);
  expect(forbiddenImports("core", core, 'export type { X } from "../../adapters/types.ts";')).toEqual(["../../adapters/types.ts"]);
  expect(forbiddenImports("adapters", join(src, "adapters", "nested", "fixture.ts"), 'const x = require("ink");')).toEqual(["ink"]);
  expect(forbiddenImports("adapters", join(src, "adapters", "nested", "fixture.ts"), 'import { ok } from "../../core/ok.ts";')).toEqual([]);
});

test("developer scripts have no broken relative imports", () => {
  const dir = join(root, "scripts");
  for (const f of readdirSync(dir).filter((name) => name.endsWith(".ts"))) {
    const code = readFileSync(join(dir, f), "utf8");
    const imports = [...code.matchAll(/(?:from\s+|import\()\s*["'](\.[^"']+)["']/g)];
    for (const match of imports) {
      const target = resolve(dir, match[1]);
      expect(existsSync(target), `${f}: missing relative import ${match[1]}`).toBe(true);
    }
  }
});
