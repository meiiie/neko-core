import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "../src/core/tool-runtime.ts";
import { matchedTurnContext } from "../src/adapters/turn-context.ts";
import { planTurnCapabilities } from "../src/adapters/turn-capabilities.ts";

test("only an operator's leading /reframe opens a read-only, turn-local capability profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "neko-reframe-"));
  try {
    const envelope = { source: "user" as const, rawUserText: "/reframe I want faster resume", root,
      home: root, imageCount: 1, attachmentCount: 1 };
    const plan = planTurnCapabilities(envelope);
    expect(plan.profile).toBe("reframe");
    expect(planTurnCapabilities({ ...envelope, source: "delegated" }).profile).toBe("full");
    expect(planTurnCapabilities({ ...envelope, source: "controller" }).profile).toBe("full");
    expect(planTurnCapabilities({ ...envelope, rawUserText:"The docs mention /reframe." }).profile).toBe("full");
    expect(planTurnCapabilities({ ...envelope, rawUserText:"/reframe-work" }).profile).toBe("full");
    const r = new ToolRegistry(root, "auto");
    const lease = r.enterTurn({ name: plan.profile, allowedTools: plan.allowedTools, allowBackgroundBash: false });
    try {
      expect(r.schemas().map(s => s.function.name)).toEqual(expect.arrayContaining(["read_file", "search"]));
      expect(r.schemas().map(s => s.function.name)).not.toContain("write_file");
      expect(await r.execute("bash", { command: "echo test" })).toContain("not available");
      expect(await r.execute("write_file", { path: "forbidden.txt", content: "x" })).toContain("not available");
      expect(existsSync(join(root,"forbidden.txt"))).toBe(false);
      const context = matchedTurnContext(envelope.rawUserText, r, root);
      expect(context.text).toContain("read-only design coaching");
      expect(context.text).toContain("measurable acceptance check");
      expect(context.skills).toEqual([]);
    } finally { lease.close(); }
    expect(r.schemas().map(s => s.function.name)).toContain("write_file");
    expect(matchedTurnContext("Continue normal work", r, root).text).not.toContain("read-only design coaching");
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("source CLI grounds /reframe in a real file and rejects an attempted write", async () => {
  const home=mkdtempSync(join(tmpdir(),"neko-reframe-cli-"));
  const work=join(home,"work");
  mkdirSync(work); mkdirSync(join(home,".neko-core"));
  writeFileSync(join(work,"design.txt"),"Resume reads the entire event log on startup.\n");
  const entry=join(import.meta.dir,"../bin/neko.ts");
  const requests:any[]=[];
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const body:any=await req.json();
    requests.push(body);
    const tools=body.messages.filter((m:any)=>m.role==="tool");
    let choice:any={index:0,delta:{content:"Distinguish full-history replay from incremental hydration."},finish_reason:"stop"};
    if (tools.length < 2) {
      const first = tools.length === 0;
      choice={index:0,delta:{tool_calls:[{index:0,id:first?"read":"write",type:"function",function:{
        name:first?"read_file":"write_file",
        arguments:JSON.stringify(first?{path:"design.txt"}:{path:"forbidden.txt",content:"No"}),
      }}]},finish_reason:"tool_calls"};
    }
    return new Response(`data: ${JSON.stringify({choices:[choice]})}\n\ndata: [DONE]\n\n`,{headers:{"content-type":"text/event-stream"}});
  }});
  try {
    writeFileSync(join(home,".neko-core/config.json"),JSON.stringify({
      active_profile:"fixture",profiles:{fixture:{provider:"openai_compat",auth:"none",model:"fixture",base_url:`http://127.0.0.1:${server.port}/v1`}},
      mode:"auto",auto_loop:true,dream_mode:"auto",completion_sound:false,verify_before_exit:false,max_retries:0,offline_retry_seconds:0,
    }));
    const p=Bun.spawn([process.execPath,"--no-env-file","--no-install",entry,"run","--max-steps","4","/reframe Faster resume for this agent"],{
      cwd:work,env:{HOME:home,USERPROFILE:home,PATH:process.env.PATH,NEKO_AUTO_UPDATE:"0",NEKO_AUTO_UPDATE_CHECK:"0",NO_PROXY:"127.0.0.1,localhost"},
      stdin:"ignore",stdout:"pipe",stderr:"pipe",windowsHide:true,
    });
    const timer=setTimeout(()=>p.kill(),12000);
    try {
      const [code,out,err]=await Promise.all([p.exited,new Response(p.stdout).text(),new Response(p.stderr).text()]);
      expect(code,err).toBe(0);
      expect(out).toContain("incremental hydration");
      expect(requests).toHaveLength(3);
      expect(requests[0].messages[0].content).toContain("read-only design coaching");
      expect(requests[0].tools.map((x:any)=>x.function.name)).not.toContain("write_file");
      expect(requests[1].messages.find((x:any)=>x.role==="tool").content).toContain("entire event log");
      expect(requests[2].messages.filter((x:any)=>x.role==="tool").at(-1).content).toContain("not available");
      expect(existsSync(join(work,"forbidden.txt"))).toBe(false);
    } finally { clearTimeout(timer); }
  } finally { server.stop(true); rmSync(home,{recursive:true,force:true}); }
},30000);
