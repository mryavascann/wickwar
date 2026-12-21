import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "./freeze-check.mjs";

const site = "https://wickwar.xyz";
const rpc = "https://api.mainnet-beta.solana.com";
const iso = seconds => new Date(seconds * 1000).toISOString();
const header = "x-wickwar-client";
const args = ["--expect","seed-freeze-1"];

function fixture() {
  const files = new Map([
    ["/index.html", '<script type="module" crossorigin src="/assets/index.js"></script>' +
      "<script src='./assets/second.js' type='module'></script>"],
    ["/assets/index.js", 'import{a}from"./a.js"; import("/assets/lazy.js"); /* "freeze-1" */'],
    ["/assets/second.js", 'import "./a.js"; const url="https://explorer.solana.com/tx/";'],
    ["/assets/a.js", 'export{a}from"./nested.js"; const url="https://api.devnet.solana.com";'],
    ["/assets/lazy.js", 'import("./nested.js"); const headers={"x-wickwar-client":"seed-freeze-1"};'],
    ["/assets/nested.js", "import './index.js'; export const a='https://jup.ag/swap/';"],
  ]);
  const state = { local:10, http:12, chain:11, site, rpc };
  const calls = [], logs = [], sleeps = [];
  const deps = {
    log: line => logs.push(line), now: () => state.local * 1000,
    sleep: async ms => { sleeps.push(ms); assert.fail("unexpected retry"); },
    async fetch(url,options) {
      const u = new URL(url);
      const path = u.pathname;
      const headers = { date:new Date((path === "/assets/nested.js" ? state.http : 5) * 1000).toUTCString() };
      if (!options?.body) {
        calls.push(path);
        assert.equal(u.origin,state.site);
        return new Response(files.get(path),{status:files.has(path) ? 200 : 404,headers});
      }
      assert.equal(options.method,"POST");
      const request = new Headers(options.headers);
      assert.equal(request.get("content-type"),"application/json");
      const {jsonrpc,id,method,params} = JSON.parse(options.body);
      assert.equal(jsonrpc,"2.0");
      const version = request.get(header);
      calls.push([method,version]);
      const respond = (result,status=200) => Response.json({jsonrpc,id,...result},{status,headers});
      if (u.origin === state.rpc) {
        if (method === "getSlot") {
          assert.deepEqual(params,[{commitment:"confirmed"}]);
          return respond({result:127});
        }
        assert.equal(method,"getBlockTime");
        assert.deepEqual(params,[127]);
        return respond({result:state.chain});
      }
      assert.equal(String(url),state.site+"/api/rpc");
      assert.equal(request.get("origin"),state.site);
      if (state.override) {
        const response = state.override(method,version,respond);
        if (response) return response;
      }
      if (method === "getSlot") return respond({result:111});
      assert.ok(Buffer.from(params[0],"base64").length < 5);
      if (method === "simulateTransaction") return respond({error:{code:-32602}});
      return respond({error:{code:-32001}},409);
    },
  };
  return { files, calls, logs, state, deps, sleeps, run:(...flags) => main([...args,...flags],deps) };
}

test("static, lazy, re-export and cyclic modules, exact literals, requests and exclusive evidence", async t => {
  const f = fixture();
  const dir = await mkdtemp(join(tmpdir(),"freeze-check-"));
  const out = join(dir,"measurement.json");
  t.after(async () => { await unlink(out); await rmdir(dir); });
  assert.equal(await f.run("--out",out),0,f.logs.join("\n"));
  const data = JSON.parse(await readFile(out,"utf8"));
  assert.deepEqual(data,{
    expect:"seed-freeze-1", site, tf:iso(12), local:iso(10), httpDate:iso(12), chainTime:iso(11),
    chunks:[...f.files.keys()].filter(k => k.endsWith(".js")).sort(),
    hosts:["api.devnet.solana.com","explorer.solana.com","jup.ag"],
  });
  assert.deepEqual(JSON.parse(f.logs.at(-1)),data);
  assert.equal(f.calls.filter(c => typeof c === "string").length,6);
  assert.deepEqual(f.calls.filter(Array.isArray),[
    ["sendTransaction",null],["sendTransaction","freeze-1"],["sendTransaction","seed-1"],
    ["simulateTransaction","seed-freeze-1"],["getSlot",null],["getSlot",null],["getBlockTime",null],
  ]);
  f.state.local = 30;
  assert.equal(await f.run("--out",out,"--watch","3"),1);
  assert.deepEqual(JSON.parse(await readFile(out,"utf8")),data);
  assert.equal(f.sleeps.length,0);
});

test("local and confirmed chain clocks can each determine T_F, including on custom origins", async () => {
  for (const [local,chain] of [[19.125,17],[9,20]]) {
    const f = fixture();
    Object.assign(f.state,{local,chain,site:"https://test.example",rpc:"https://rpc.example"});
    assert.equal(await f.run("--site",f.state.site,"--rpc",f.state.rpc),0,f.logs.join("\n"));
    assert.equal(JSON.parse(f.logs.at(-1)).tf,iso(Math.max(local,chain)));
  }
});

test("the 11 production hosts pass for all three bundles, but the headerless deployment fails", async () => {
  const hosts = ["api.devnet.solana.com","backpack.app","explorer.solana.com","faucet.solana.com",
    "github.com","jup.ag","lite-api.jup.ag","phantom.com","react.dev","rolldown.rs","solflare.com"];
  const versions = ["freeze-1","seed-1","seed-freeze-1"];
  for (const expect of versions) {
    const f = fixture();
    f.files.set("/assets/second.js","const links="+JSON.stringify(hosts.map(host => "https://"+host+"/")));
    f.files.set("/assets/lazy.js","const h=['x-wickwar-client','"+expect+"']");
    assert.equal(await main(["--expect",expect],f.deps),0,f.logs.join("\n"));
    assert.deepEqual(JSON.parse(f.logs.at(-1)).hosts,hosts);
    assert.deepEqual(f.calls.filter(c => c[0] === "sendTransaction").map(c => c[1]),
      [null,...versions.filter(v => v !== expect)]);
    assert.ok(f.calls.some(c => c[0] === "simulateTransaction" && c[1] === expect));
  }
  const f = fixture();
  f.files.set("/assets/lazy.js","export const legacy=true");
  f.state.override = (method,v,respond) => method === "sendTransaction" ? respond({error:{code:-32602}}) : null;
  assert.equal(await main(["--expect","freeze-1"],f.deps),1);
  assert.match(f.logs.join("\n"),/x-wickwar-client.*\nsendTransaction .*409.*200.*-32602/);
  assert.ok(!f.calls.some(c => c[0] === "getBlockTime"));
});

test("a missing module does not hide bad hosts or version literals in other reachable chunks", async () => {
  const f = fixture();
  f.files.delete("/assets/second.js");
  f.files.set("/assets/nested.js",'const v="seed-1",endpoint="https://rpc.example.org"');
  assert.equal(await f.run(),1);
  const messages = f.logs.join("\n");
  assert.match(messages,/404/);
  assert.match(messages,/nested.js.*seed-1/);
  assert.match(messages,/rpc\.example\.org/);
});

test("incomplete or ambiguous deployments and disallowed hosts cannot pass", async () => {
  for (const [path,body,pattern] of [
    ["/index.html","<html/>",/mod/i],
    ["/assets/nested.js",null,/404/],
    ["/assets/nested.js","const v='freeze-1'",/freeze-1/],
    ["/assets/nested.js","const v="+String.fromCharCode(96)+"seed-1"+String.fromCharCode(96),/seed-1/],
    ["/assets/lazy.js","const h='x-wickwar-client'",/x-wickwar-client/],
    ["/assets/lazy.js","const h=42",/x-wickwar-client/],
    ["/assets/nested.js",'const rpc="https://api.mainnet-beta.solana.com"',/api\.mainnet-beta\.solana\.com/],
    ["/assets/nested.js",'const rpc="https://jup.ag.example/path"',/jup\.ag\.example/],
    ["/assets/nested.js",'const rpc="https://jup.ag@rpc.example/path"',/rpc\.example/],
    ["/assets/nested.js",'const rpc="https:\\/\\/rpc.example/path"',/rpc\.example/],
    ["/assets/nested.js",'import("https://other.example/assets/file.js")',/other\.example/],
    ["/assets/nested.js",'import(name)',/import/],
  ]) {
    const f = fixture();
    if (body === null) f.files.delete(path);
    else f.files.set(path,body);
    assert.equal(await f.run(),1,body);
    assert.match(f.logs.join("\n"),pattern);
  }
});

test("each gate requirement fails independently, including a non-JSON simulation", async () => {
  for (const [target,version,status,code] of [
    ["sendTransaction",null,200,-32001], ["sendTransaction",null,409,-32600],
    ["sendTransaction","freeze-1",200,-32600], ["sendTransaction","seed-1",400,-32600],
    ["simulateTransaction","seed-freeze-1",409,-32001], ["simulateTransaction","seed-freeze-1",200,null],
    ["getSlot",null,503,-32600],
  ]) {
    const f = fixture();
    f.state.override = (method,v,respond) => method === target && v === version ?
      (code === null ? new Response("html") : respond({error:{code}},status)) : null;
    assert.equal(await f.run(),1);
    assert.match(f.logs.join("\n"),new RegExp(target));
  }
});

test("watch retries failed checks, ignores dates from failed passes and stops at the first full pass", async () => {
  const f = fixture();
  f.state.chain = null;
  f.state.http = 50;
  f.deps.sleep = async ms => {
    f.sleeps.push(ms);
    assert.equal(f.sleeps.length,1);
    f.state.chain = 19;
    f.state.http = 10;
  };
  assert.equal(await f.run("--watch","3"),0);
  assert.deepEqual(f.sleeps,[3000]);
  assert.equal(f.calls.filter(c => c === "/index.html").length,2);
  assert.equal(JSON.parse(f.logs.at(-1)).tf,iso(19));
});

test("invalid arguments fail without polling or fetching", async () => {
  const f = fixture();
  for (const flags of [[],["--expect","other"],[...args,"--watch","0"],[...args,"--watch","bad"]])
    assert.equal(await main(flags,f.deps),1);
  assert.equal(f.calls.length,0);
});
