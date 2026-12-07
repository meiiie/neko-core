import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PSTACK_MANIFEST, pstackPlaybookIds, pstackTurnGuidance, selectPstackRoute } from "../src/adapters/plugins/pstack.ts";
import { matchedTurnContext } from "../src/adapters/turn-context.ts";
import { pstackSkill, pstackSkillIds, pstackSupports } from "../src/adapters/plugins/pstack-skills.ts";
import { configureToolRegistry } from "../src/adapters/tool-registry.ts";
import { loadConfig } from "../src/adapters/config.ts";
import { ToolRegistry } from "../src/core/tool-runtime.ts";

test("native routes cover the pinned Pstack playbook inventory without implicitly invoking agents", () => {
  expect(pstackPlaybookIds()).toEqual(PSTACK_MANIFEST.playbooks);
  expect(PSTACK_MANIFEST.playbooks).toHaveLength(22);
  expect(PSTACK_MANIFEST.skillCatalog).toHaveLength(60);
  const cases = [
    ["Giải thích vì sao Neko có hai lớp session.","investigation"],
    ["Sửa lỗi CLI bị crash khi Ctrl+C.","bug-fix"],
    ["Neko mở phiên lớn bị chậm, đo ở đâu?","perf-issue"],
    ["Tối ưu lặp đi lặp lại chỉ số latency của CLI.","hillclimb"],
    ["Neko rò rỉ bộ nhớ khi chạy lâu.","runtime-forensics"],
    ["Inspect this cpuprofile from the Node runtime.","trace-forensics"],
    ["Thêm tính năng chọn model cho Neko.","feature"],
    ["Refactor the runtime while keeping behavior.","refactoring"],
    ["Build a prototype of the CLI renderer.","prototype"],
    ["Làm UI giống ảnh mẫu.","visual-parity"],
    ["Viết skill thiết kế cho Neko.","authoring-a-skill"],
    ["Set up a blinded eval for the prompt changes in this repo.","eval"],
    ["Kiểm tra PR 121.","babysit"],
    ["Publish release v1.9.7 of Neko.","shipping"],
    ["Chạy qua đêm phần test CLI.","autonomous-run"],
    ["Autopilot full for these independent PRs.","autopilot-full"],
    ["Xếp chồng PR không merge.","autopilot-stack"],
    ["Tiếp tục phiên Neko đang dở.","session-pickup"],
    ["Lưu lại để tiếp tục phiên Neko.","pause-safely"],
    ["Lập kế hoạch nhiều giai đoạn cho migration server.","multi-phase-plan"],
    ["Dọn dẹp worktrees trong repo.","worktree-cleanup"],
    ["Mở PR cho bản sửa này.","opening-a-pr"],
    ["Tôi thiếu từ để mô tả vấn đề.","reframe"],
    ["Làm rõ brief này trước khi làm.","sharpen"],
    ["Nhắc lại mục tiêu bằng lời của bạn.","in-your-own-words"],
    ["Rà soát AGENTS.md và skill docs trong repo.","no-prose"],
  ] as const;
  for (const [prompt, expected] of cases) {
    const guide=pstackTurnGuidance(prompt);
    expect(guide?.route,prompt).toBe(expected);
    expect(guide?.text).toContain("does not authorize");
    expect(guide?.text.length).toBeLessThan(800);
  }
});

test("non-engineering conversation, quoted instructions, and command tokens do not auto-route", () => {
  for (const text of ["hôm nay ăn món gì", "Tôi tập nói tiếng Anh", "sửa lỗi ngữ pháp giúp tôi",
    "/reframe tốc độ mở Neko", "> Publish release v1.9.7 in Neko\n", "```\nPublish release v1.9.7 in Neko\n```"]) {
    expect(selectPstackRoute(text),text).toBeUndefined();
  }
  expect(selectPstackRoute("Explain why release v1.0 of the CLI failed; do not publish.")).toBe("investigation");
});

test("optional guidance does not change tools or persist in canonical prompt state", () => {
  const root=mkdtempSync(join(tmpdir(),"neko-pstack-context-"));
  try {
    const registry=new ToolRegistry(root,"plan");
    const base=registry.schemas();
    const out=matchedTurnContext("Sửa lỗi CLI bị crash khi Ctrl+C.",registry,root,3,{pstack:true});
    expect(out.pstackRoute).toBe("bug-fix");
    expect(registry.schemas()).toEqual(base);
    expect(registry.mode).toBe("plan");
    expect(matchedTurnContext("Sửa lỗi CLI bị crash khi Ctrl+C.",registry,root,3,{pstack:false}).pstackRoute).toBeUndefined();
    expect(matchedTurnContext("Hôm nay ăn gì?",registry,root,3,{pstack:true}).text).not.toContain("Pstack workflow");
    const lease=registry.enterTurn({name:"exact-file-edit",allowedTools:["read_file"],allowBackgroundBash:false});
    try {expect(matchedTurnContext("Sửa lỗi CLI bị crash.",registry,root,3,{pstack:true}).pstackRoute).toBeUndefined();}
    finally {lease.close();}
  } finally {rmSync(root,{recursive:true,force:true});}
});

test("real source CLI routes natural language by default but supports the off switch", async () => {
  const home=mkdtempSync(join(tmpdir(),"neko-pstack-cli-"));const work=join(home,"work");
  mkdirSync(work);mkdirSync(join(home,".neko-core"));
  const configPath=join(home,".neko-core/config.json");
  const requests:any[]=[];
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    requests.push(await req.json());
    return new Response('data: {"choices":[{"index":0,"delta":{"content":"checked"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      {headers:{"content-type":"text/event-stream"}});
  }});
  const entry=join(import.meta.dir,"../bin/neko.ts");
  const run=async (...args:string[])=>{
    const p=Bun.spawn([process.execPath,"--no-env-file","--no-install",entry,...args],{cwd:work,
      env:{HOME:home,USERPROFILE:home,PATH:process.env.PATH,NEKO_AUTO_UPDATE:"0",NEKO_AUTO_UPDATE_CHECK:"0",NO_PROXY:"127.0.0.1,localhost"},
      stdin:"ignore",stdout:"pipe",stderr:"pipe",windowsHide:true});
    const timer=setTimeout(()=>p.kill(),12000);
    try {
      const [code,out,err]=await Promise.all([p.exited,new Response(p.stdout).text(),new Response(p.stderr).text()]);
      expect(code,err).toBe(0);return out;
    } finally {clearTimeout(timer);}
  };
  try {
    const config={active_profile:"fixture",profiles:{fixture:{provider:"openai_compat",auth:"none",model:"fixture",base_url:`http://127.0.0.1:${server.port}/v1`}},
      mode:"plan",dream_mode:"off",verify_before_exit:false,max_retries:0,offline_retry_seconds:0};
    writeFileSync(configPath,JSON.stringify(config));
    expect(await run("plugins")).toContain("60 prompt-only skills");
    expect((await run("plugins","pstack","list")).trim().split(/\r?\n/)).toHaveLength(60);
    expect(await run("plugins","pstack","skill","benchmark-checklist")).toContain("Pin command, build, workload");
    expect(await run("run","--once","Neko mở phiên lớn bị chậm, đo ở đâu?")).toContain("checked");
    writeFileSync(configPath,JSON.stringify({...config,pstack_enabled:false}));
    expect(await run("plugins")).toContain("disabled");
    expect(await run("run","--once","Neko mở phiên lớn bị chậm, đo ở đâu?")).toContain("checked");
    expect(requests).toHaveLength(2);
    expect(requests[0].messages[0].content).toContain("# Pstack workflow: perf-issue");
    expect(requests[1].messages[0].content).not.toContain("Pstack workflow");
    expect(requests[0].tools).toEqual(requests[1].tools);
  } finally {server.stop(true);rmSync(home,{recursive:true,force:true});}
},30000);

test("all pinned Pstack skills load real, distinct instructions without exposing executables", async () => {
  expect(pstackSkillIds()).toEqual(PSTACK_MANIFEST.skillCatalog);
  expect(pstackSkillIds()).toHaveLength(60);
  const bodies=new Set<string>();
  const root=mkdtempSync(join(tmpdir(),"neko-pstack-pack-"));
  try {
    const cfg=loadConfig({cwd:root,home:root,userOverlay:{pstack_enabled:true}});
    const registry=configureToolRegistry(new ToolRegistry(root,"plan"),cfg);
    for(const id of pstackSkillIds()){
      const body=pstackSkill(id);
      expect(body).toContain("host's existing permissions");
      expect(body).not.toBeNull();
      if(body) bodies.add(body.split("\n")[1]);
      expect(await registry.execute("skill",{name:"pstack/"+id})).toContain("no executable path");
    }
    expect(bodies.size).toBe(60);
    expect(pstackSkill("pstack/../../anything")).toBeNull();
    expect(pstackSkill("__proto__")).toBeNull();
    for(const id of Object.values(pstackSupports)) expect(pstackSkill(id)).not.toBeNull();
    const matched=matchedTurnContext("Diagnose latency in the Neko CLI.",registry,root,3,{pstack:true});
    expect(matched.text).toContain("pstack/benchmark-checklist");
    expect(matched.text).not.toContain("Pin command, build, workload");
    for (const prompt of [
      "Dùng Pstack statechart cho mô hình hiện tại.",
      "Bạn dùng Pstack Statechart cho mô hình này nhé",
      "Thử dùng Pstack Statechart cho mô hình này",
      "Bạn thử dùng Pstack Statechart cho mô hình này",
      "Could you please use Pstack Statechart for this model?",
    ]) {
      const named=matchedTurnContext(prompt,registry,root,3,{pstack:true});
      expect(named.skills,prompt).toContain("pstack/statechart");
      expect(named.text).toContain("invalid moves");
    }
    for (const prompt of [
      "> Bạn dùng Pstack Statechart cho mô hình này nhé",
      "Đừng dùng Pstack Statechart",
      "Dùng Pstack statechart.ts",
      "Dùng Pstack statechart/x",
    ]) {
      expect(matchedTurnContext(prompt,registry,root,3,{pstack:true}).skills,prompt).not.toContain("pstack/statechart");
    }
    const disabled=configureToolRegistry(new ToolRegistry(root,"plan"),loadConfig({cwd:root,home:root,userOverlay:{pstack_enabled:false}}));
    expect(await disabled.execute("skill",{name:"pstack/benchmark-checklist"})).toContain("no skill");
    const lease=registry.enterTurn({name:"limited",allowedTools:["read_file"],allowBackgroundBash:false});
    try {
      expect(matchedTurnContext("Neko mở phiên lớn bị chậm.",registry,root,3,{pstack:true}).text).not.toContain("pstack/benchmark-checklist");
      expect(await registry.execute("skill",{name:"pstack/benchmark-checklist"})).toContain("not available");
    } finally {lease.close();}
  } finally {rmSync(root,{recursive:true,force:true});}
});
