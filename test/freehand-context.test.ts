import { expect, test } from "bun:test";
import { Agent } from "../src/core/agent.ts";
import { FreehandContext } from "../src/core/freehand.ts";
import type { Provider } from "../src/core/ports.ts";
import { ToolRegistry } from "../src/core/tool-runtime.ts";

const meter = () => ({ step: 4, maxSteps: 8, context: 100, contextLimit: 1000,
  elapsedMs: 30, input: 20, output: 10, cached: 0, calls: 3 });
const action = (id: string, name = "bash") => ({
  role: "assistant", tool_calls: [{ id, type: "function", function: { name, arguments: "{}" } }],
});
const observation = (id: string, content: string) => ({ role: "tool", tool_call_id: id, content });

test("Freehand projects only successful Bash outputs; retains call identities, errors and authority", () => {
  const context = new FreehandContext();
  const long = "x".repeat(180);
  const history = [{ role: "system", content: "policy" }, { role: "user", content: "requirement" },
    action("a"), observation("a", "(exit 0)\n" + long),
    action("bad"), observation("bad", "(exit 3 -- command FAILED)\ncritical error"),
    action("other", "unknown"), observation("other", "(exit 0)\n" + long),
    action("b"), observation("b", "(exit 0)\nsecond"),
    action("c"), observation("c", "(exit 0)\nthird")];
  const before = JSON.stringify(history);
  context.afterSuccess({ context_keep: 2, context_note: "local summary" });
  const projected = context.project(history, meter);
  expect(projected.map(({ role, tool_call_id }) => [role, tool_call_id]))
    .toEqual(history.map((m: any) => [m.role, m.tool_call_id]));
  expect(projected[0].content).toBe("policy");
  expect(projected[1].content).toBe("requirement");
  expect(projected[3].content).toContain("omitted");
  expect(projected[5].content).toContain("critical error");
  expect(projected[7].content).toContain(long);
  expect(projected.at(-1)?.content).toContain("[Model-authored working note;");
  expect(projected.at(-1)?.content).toContain('"billing":"not reported"');
  expect(JSON.stringify(history)).toBe(before);
  context.afterSuccess({ context_keep: 1, context_note: "rejected" });
  expect(context.project(history, meter).at(-1)?.content).not.toContain("rejected");
  context.afterSuccess({ context_keep: 5, context_note: "" });
  expect(context.project(history, meter)[3].content).toContain(long);
  expect(context.project(history, meter).at(-1)?.content).not.toContain("local summary");
});

test("actual Agent loop curates only after successful execution, while its history remains intact", async () => {
  const raw = "long data".repeat(30);
  const tool = new ToolRegistry(process.cwd());
  tool.freehandShell = "context";
  tool.allowOnlyTools(["bash"]);
  tool.execute = async (_name, args) => args.command === "failure" ? "(exit 1 -- command FAILED)" : "(exit 0)\n" + raw;
  let calls = 0;
  const provider: Provider = { async complete(messages, tools = []) {
    expect(tools.map(t => t.function.name)).toEqual(["bash"]);
    expect(messages.find(m => m.role === "user").content).toBe("original request");
    calls++;
    if (calls === 5) {
      expect(messages.find(m => m.tool_call_id === "call1").content).toContain("omitted");
      expect(messages.find(m => m.tool_call_id === "call2").content).toContain("FAILED");
      expect(messages.at(-1).content).toContain("success note");
      expect(JSON.stringify(messages)).not.toContain("fake note");
      return { content: "done", tool_calls: [], usage: { prompt_tokens: 5, completion_tokens: 3 } };
    }
    const arguments_ = { command: calls === 2 ? "failure" : "print-" + calls };
    if (calls === 2) Object.assign(arguments_, { context_keep: 2, context_note: "fake note" });
    if (calls === 4) Object.assign(arguments_, { context_keep: 2, context_note: "success note" });
    if (calls === 3) expect(messages.at(-1).content).not.toContain("[Model-authored working note;");
    return { content: "", tool_calls: [{ id: "call"+calls, name: "bash", arguments: arguments_ }],
      usage: { prompt_tokens: 5, completion_tokens: 3 } };
  } };
  const agent = new Agent({ provider, tools: tool, systemPrompt: "system", freehandContext: true, maxSteps: 7 });
  let projections = 0;
  const project = agent.providerHistory.bind(agent);
  agent.providerHistory = () => {
    projections++;
    return project();
  };
  expect(await agent.run("original request")).toBe("done");
  expect(calls).toBe(5);
  expect(projections).toBe(calls);
  expect(agent.messages.find(m => m.tool_call_id === "call1").content).toContain(raw);
  expect(agent.messages.find(m => m.tool_call_id === "call4").content).not.toContain("[Freehand host meter]");
});

test("shell-only policy refuses non-Bash, background, network and unsandboxed requests", async () => {
  const r = new ToolRegistry(process.cwd(), "plan");
  r.freehandShell = "context";
  r.allowOnlyTools(["bash"]);
  expect(r.schemas().map(s => s.function.name)).toEqual(["bash"]);
  expect(r.schemas()[0].function.parameters.properties.context_keep).toBeDefined();
  expect(r.schemas()[0].function.parameters.properties.network_domains).toBeUndefined();
  expect(String(await r.execute("bash", { command: ":" }))).toContain("no-network OS sandbox");
  r.sandboxBash = true;
  expect(String(await r.execute("write_file", { path: "no", content: "no" }))).toMatch(/not available|was not executed/);
  expect(String(await r.execute("bash", { command: ":", network_domains: ["example.com"] }))).toContain("not executed");
  expect(String(await r.execute("bash", { command: ":", run_in_background: true }))).toMatch(/unavailable|not executed/);
});

test("targeted pins keep specific old evidence without retaining the intervening bulk", () => {
  const context = new FreehandContext();
  const evidence = "(exit 0)\nEVIDENCE: first baseline " + "xyz ".repeat(2000);
  const bulk = "(exit 0)\nINTERMEDIATE " + "lines ".repeat(2000);
  const history = [
    { role: "system", content: "policy" }, { role: "user", content: "retain baseline" },
    action("a"), observation("a", evidence),
    action("b"), observation("b", bulk),
    action("bad"), observation("bad", "(exit 1 -- command FAILED)\nreason"),
    action("c"), observation("c", "(exit 0)\nlatest A"),
    action("d"), observation("d", "(exit 0)\nlatest B"),
  ];
  const initial = context.project(history, meter);
  expect(initial.at(-1)?.content).toContain('"recentSuccesses":[{"id":1');
  const original = JSON.stringify(history);
  context.afterSuccess({context_keep:2,context_pin:[1]});
  const pinned = context.project(history, meter);
  expect(pinned[3].content).toBe(evidence);
  expect(pinned[5].content).toContain("Success #2");
  expect(pinned[7].content).toBe("(exit 1 -- command FAILED)\nreason");
  expect(pinned.at(-1)?.content).toContain('"pinned":[1]');
  expect(JSON.stringify(pinned).length).toBeLessThan(original.length * 0.5);
  context.afterSuccess({context_keep:4,context_pin:[999],context_note:"REJECT"});
  const unchanged = context.project(history, meter);
  expect(unchanged[5].content).not.toContain("INTERMEDIATE");
  expect(unchanged.at(-1)?.content).not.toContain("REJECT");
  context.afterSuccess({context_keep:2,context_pin:[]});
  expect(context.project(history,meter)[3].content).toContain("Success #1");
  expect(JSON.stringify(history)).toBe(original);
});
