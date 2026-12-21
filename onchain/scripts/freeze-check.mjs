// node scripts/freeze-check.mjs --expect freeze-1|seed-1|seed-freeze-1
//   [--site https://wickwar.xyz] [--rpc https://api.mainnet-beta.solana.com] [--watch SECONDS] [--out FILE]
// Read-only. Exit 0 only after the whole bundle, proxy and clock check passes.
import { lstat, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const versions = ["freeze-1","seed-1","seed-freeze-1"];
const header = "x-wickwar-client";
// Exact hosts only. The L1 mainnet client must use the same-origin /api/rpc.
const allowed = new Set([
  // app/src/live/{config,Live,WalletButton,jupiter}
  "api.devnet.solana.com", "explorer.solana.com", "faucet.solana.com", "jup.ag",
  "lite-api.jup.ag", "phantom.com", "solflare.com", "backpack.app",
  // Documentation and diagnostics embedded by the app's dependencies.
  "react.dev", "github.com", "rolldown.rs",
]);

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function options(args) {
  const {values} = parseArgs({args, options:{
    expect:{type:"string"}, site:{type:"string",default:"https://wickwar.xyz"},
    rpc:{type:"string",default:"https://api.mainnet-beta.solana.com"},
    watch:{type:"string"}, out:{type:"string"},
  }});
  check(versions.includes(values.expect),"--expect freeze-1|seed-1|seed-freeze-1 gerekli");
  const site = new URL(values.site);
  check(["https:","http:"].includes(site.protocol) && site.href === site.origin + "/","--site yalnızca site kökü olmalı");
  check(["https:","http:"].includes(new URL(values.rpc).protocol),"--rpc HTTP(S) olmalı");
  const interval = Number(values.watch) * 1000;
  if (values.watch !== undefined) check(Number.isSafeInteger(interval) && interval > 0 && interval <= 2147483647,
    "--watch pozitif saniye olmalı");
  check(values.out !== "", "--out dosya adı gerekli");
  return {...values, site:site.origin, interval};
}

function request(fetcher, url, init) {
  return fetcher(url,{...init,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
}

async function rpcCall(fetcher, url, method, params, site, version) {
  const headers = {"Content-Type":"application/json"};
  if (site) headers.Origin = site;
  if (version) headers[header] = version;
  const response = await request(fetcher,url,{
    method:"POST", headers, body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),
  });
  const data = await response.json().catch(() => null);
  return {status:response.status,data};
}

// A single zero byte cannot encode even a transaction message, let alone a signature.
const dummy = ["AA==",{encoding:"base64"}];
function proxy(fetcher, site, method, version) {
  return rpcCall(fetcher,site+"/api/rpc",method,method === "getSlot" ? [] : dummy,site,version);
}

export async function checkHeaderless(site, fetcher = fetch) {
  const {status,data} = await proxy(fetcher,site,"sendTransaction");
  check(status === 409 && data?.jsonrpc === "2.0" && data.error?.code === -32001,
    "409/-32001 bekleniyordu, HTTP " + status + " / " + (data?.error?.code ?? "kod yok"));
}

async function chainClock(fetcher, rpc) {
  async function read(method,params) {
    const {status,data} = await rpcCall(fetcher,rpc,method,params);
    check(status === 200 && data?.jsonrpc === "2.0" && Number.isSafeInteger(data.result) && data.result >= 0,
      method+" geçerli sonuç vermedi (HTTP "+status+")");
    return data.result;
  }
  const slot = await read("getSlot",[{commitment:"confirmed"}]);
  return (await read("getBlockTime",[slot])) * 1000;
}

function entries(html) {
  const scripts = html.replace(/<!--[\s\S]*?-->/g,"").matchAll(/<script\b([^>]*)>/gi);
  const urls = [];
  for (const [,attrs] of scripts) {
    const values = new Map();
    for (const [,key,dq,sq,bare] of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
      values.set(key.toLowerCase(),dq ?? sq ?? bare);
    if (values.get("type")?.toLowerCase() === "module") {
      check(values.get("src"),"src olmayan modül");
      urls.push(values.get("src"));
    }
  }
  check(urls.length,"Giriş modülü bulunamadı");
  return urls;
}

function collectHosts(text, hosts) {
  for (const [url] of text.matchAll(/https:\/\/[^\s"'<>/\\?#\x60$\{\}]+/gi)) {
    hosts.add(new URL(url).host);
  }
}

// Parse without executing remote code. TypeScript is already in onchain/package-lock.json.
function inspect(ts, path, source, expect, hosts, add, issues) {
  collectHosts(source,hosts);
  const ast = ts.createSourceFile(path,source,ts.ScriptTarget.Latest,false,ts.ScriptKind.JS);
  check(!ast.parseDiagnostics.length,path+" JS ayrıştırılamadı");
  const literals = new Set();
  let hasHeader = source.toLowerCase().includes(header);
  function visit(node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      if (ts.isStringLiteralLike(node) && versions.includes(node.text)) literals.add(node.text);
      if (node.text.toLowerCase().includes(header)) hasHeader = true;
      if (node.text.includes("://")) collectHosts(node.text,hosts);
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(node.moduleSpecifier.text,path);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const spec = node.arguments[0];
      if (spec && ts.isStringLiteralLike(spec)) add(spec.text,path);
      else issues.push(path+" çözülemeyen dinamik import");
    }
    ts.forEachChild(node,visit);
  }
  visit(ast);
  for (const version of literals) if (version !== expect) issues.push(path+" başka sürüm içeriyor ("+version+")");
  if (hasHeader && !literals.has(expect)) issues.push(path+" içinde "+header+" var ama "+expect+" yok");
  return hasHeader;
}

async function bundle(fetcher, {site,expect}, chunks, hosts, issues) {
  const {default:ts} = await import("typescript");
  async function get(path) {
    const res = await request(fetcher,site+path);
    check(res.ok,path+" HTTP "+res.status);
    return res.text();
  }
  function add(spec,parent) {
    const url = new URL(spec,site+parent);
    if (url.origin !== site || !/^\/assets\/.+\.js$/.test(url.pathname)) {
      issues.push(parent+" beklenmeyen import "+url.origin+url.pathname);
      return;
    }
    chunks.add(url.pathname+url.search);
  }
  const index = "/index.html";
  for (const entry of entries(await get(index))) add(entry,index);
  let hasHeader = false;
  // Set iteration visits newly discovered modules once, including cyclic graphs.
  for (const path of chunks) {
    try {
      const found = inspect(ts,path,await get(path),expect,hosts,add,issues);
      if (found) hasHeader = true;
    } catch (error) {
      issues.push(path+" — "+error.message);
    }
  }
  check(hasHeader,header+" hiçbir modülde bulunamadı");
}

async function measure(opts,{fetch:fetcher = fetch, now = Date.now, log}) {
  const {site,expect,rpc} = opts;
  const chunks = new Set(), hosts = new Set(), issues = [];
  let latest = -Infinity;
  async function timed(url,init) {
    const response = await fetcher(url,init);
    const date = Date.parse(response.headers.get("date"));
    if (Number.isFinite(date)) latest = Math.max(latest,date);
    return response;
  }
  async function probe(label,fn) {
    try { await fn(); }
    catch (error) { issues.push(label+" — "+error.message); }
  }
  await probe("JS",() => bundle(timed,opts,chunks,hosts,issues));
  log("JS ("+chunks.size+") "+[...chunks].sort().join(", "));
  log("HTTPS ("+hosts.size+") "+[...hosts].sort().join(", "));
  for (const host of hosts) if (!allowed.has(host)) issues.push("İzin verilmeyen HTTPS adresi "+host);

  // Report gate failures even when the deployed bundle is still missing its header.
  await probe("sendTransaction başlıksız",() => checkHeaderless(site,timed));
  for (const version of versions.filter(v => v !== expect)) {
    await probe("sendTransaction "+version,async () => {
      const {status} = await proxy(timed,site,"sendTransaction",version);
      check(status === 409,"409 bekleniyordu, HTTP "+status);
    });
  }
  await probe("simulateTransaction "+expect,async () => {
    const {status,data} = await proxy(timed,site,"simulateTransaction",expect);
    check(status !== 409 && data?.jsonrpc === "2.0" && ("result" in data || Number.isInteger(data.error?.code)),
      "409 dışında JSON-RPC yanıtı bekleniyordu, HTTP "+status);
  });
  await probe("getSlot başlıksız",async () => {
    const {status} = await proxy(timed,site,"getSlot");
    check(status === 200,"200 bekleniyordu, HTTP "+status);
  });
  check(!issues.length,issues.join("\n"));
  const chain = await chainClock(timed,rpc);
  check(Number.isFinite(latest),"HTTP Date alınamadı");
  const local = now();
  const iso = time => new Date(time).toISOString();
  return {expect,site,tf:iso(Math.max(local,latest,chain)),local:iso(local),httpDate:iso(latest),
    chainTime:iso(chain),chunks:[...chunks].sort(),hosts:[...hosts].sort()};
}

export async function main(args,deps = {}) {
  const {log = console.log, sleep:wait = sleep} = deps;
  try {
    const opts = options(args);
    if (opts.out) {
      try { await lstat(opts.out); throw new Error("Çıktı dosyası zaten var"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    let result;
    while (!result) {
      try { result = await measure(opts,{...deps,log}); }
      catch (error) {
        log(error.message);
        if (!opts.interval) return 1;
        await wait(opts.interval);
      }
    }
    const output = JSON.stringify(result,null,2);
    if (opts.out) await writeFile(opts.out,output+"\n",{flag:"wx"});
    log(output);
    return 0;
  } catch (error) {
    log(error.message);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
