import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import sdk from "@magicblock-labs/ephemeral-rollups-sdk";
import bs58 from "bs58";
import { PROGRAM, addresses, periodAccounts, teeLogin } from "./e2e.mjs";
import { actionFor, main, parseOptions } from "./drain.mjs";

const program = new PublicKey(PROGRAM);
const delegated = sdk.DELEGATION_PROGRAM_ID;
const disc = Buffer.from([156,199,67,27,222,23,185,94]);
const fresh = () => Keypair.generate().publicKey;
const c = addresses(Array.from({ length: 7 }, fresh));
const second = addresses(Array.from({ length: 7 }, fresh));
const extra = second.room;
const tf = "1970-01-01T03:00:10+03:00"; // cutoff = Unix second 160
const measurement = {
  expect:"freeze-1", site:"https://wickwar.xyz", tf:"1970-01-01T00:00:10.000Z",
  local:"1970-01-01T00:00:09.000Z", httpDate:"1970-01-01T00:00:10.000Z",
  chainTime:"1970-01-01T00:00:08.000Z", chunks:["/assets/main.js"], hosts:[],
};
const payer = Keypair.generate();
function room(phase, createdAt = 10, owner = program, crank = PublicKey.default, keys = c) {
  const data = Buffer.alloc(1134);
  disc.copy(data);
  [keys.a,keys.b,keys.sessionA,keys.sessionB,keys.mintA,keys.mintB].forEach((k,i) => data.set(k.toBytes(),8+i*32));
  data.writeBigInt64LE(BigInt(createdAt),216);
  data[224] = phase;
  data.set(crank.toBytes(),225);
  data[260] = 2;
  data.writeBigInt64LE(85n,285);
  return { owner, data };
}
function fixture() {
  const accounts = new Map([[String(c.room), room(10)]]);
  const clock = { data: Buffer.alloc(40) };
  clock.data.writeBigInt64LE(200n,32);
  const outputs = [], sims = [], logins = [], owners = [];
  let saved, teeRoom, record;
  const simulate = async (tx, config) => {
    assert.equal(config.sigVerify, false);
    assert.ok(tx.signatures.every(sig => sig.every(b => b === 0)));
    sims.push(tx.message);
    return { value: { err: null } };
  };
  const rpc = {
    getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getBlockTime: async slot => { assert.equal(slot,77); return 200; },
    async getProgramAccounts(owner, { filters, withContext }) {
      owners.push(String(owner));
      assert.equal(withContext,true);
      assert.deepEqual(filters, [{dataSize:1134},{memcmp:{offset:0,bytes:bs58.encode(disc)}}]);
      return { context: { slot: 77 }, value: [...accounts]
        .filter(([,acc]) => acc.owner.equals(owner) && acc.data.length === 1134)
        .map(([key,account]) => ({pubkey:new PublicKey(key),account})) };
    },
    getMultipleAccountsInfo: async keys => keys.map(k => k.equals(SYSVAR_CLOCK_PUBKEY) ? clock :
      k.equals(c.delegationRecordRoom) ? record ?? null : accounts.get(String(k)) ?? null),
    simulateTransaction: simulate,
  };
  const deps = {
    rpc, log: line => outputs.push(line),
    write: async (_, value, opts) => { assert.equal(opts.flag,"wx"); saved = value; },
    read: async path => path === "freeze" ? JSON.stringify(measurement) : saved,
    fetch: async () => assert.fail("unexpected site probe"),
    loadPayer: async () => payer,
    login: async (key, url) => {
      logins.push([key.publicKey,url]);
      return { getAccountInfo: async () => teeRoom,
        getMultipleAccountsInfo: async () => [teeRoom,clock], simulateTransaction: simulate };
    },
  };
  const run = (command, ...args) => main([command, "--ag", "devnet",
    ...(command === "snapshot" ? ["--out","list","--tf-file","freeze"] : command === "scan-tee" ? [] : ["list"]),
    ...(command === "sweep" ? ["--payer","unused"] : []), ...args], deps);
  return { accounts, rpc, deps, outputs, sims, logins, owners, run, saved: () => JSON.parse(saved),
    tee: state => { teeRoom = state; }, record: state => { record = state; } };
}

test("snapshot requires one measurement and a common scan slot within the allowed window", async () => {
  const base = ["snapshot","--ag","devnet","--out","list"];
  for (const flags of [[],["--tf",tf]]) assert.throws(() => parseOptions([...base,...flags]), /--tf-file/);
  const args = [...base,"--tf-file","freeze"];
  for (const flags of [["--tf-file","other"],["--tf","10"],["--tf","1970-01-01T00:00:00"],["--tf","2026-02-30T00:00:00Z"],
    ["--tf",tf,"--tf",tf]]) assert.throws(() => parseOptions([...args,...flags]), /--tf/);
  for (const [stamp, accepted] of [[null,false],[159,false],[160,false],[161,true],[760,true],[761,false]]) {
    const f = fixture();
    f.rpc.getBlockTime = async slot => {
      assert.deepEqual(f.owners.slice(-2).sort(),[PROGRAM,String(delegated)].sort());
      assert.equal(slot,77);
      return stamp;
    };
    if (!accepted) {
      await assert.rejects(f.run("snapshot"), /block time/i);
      assert.throws(f.saved);
    } else {
      assert.equal(await f.run("snapshot"),0);
      assert.equal(Date.parse(f.saved().tf),Date.parse(tf));
      assert.deepEqual(f.saved().tfFile, measurement);
      assert.equal(f.saved().blockTime,stamp);
    }
  }
  const f = fixture();
  f.rpc.getBlockTime = async () => 160;
  await assert.rejects(main([...args,"--tf","1970-01-01T00:00:10.001Z"],f.deps), /block time/i);
});

test("snapshot rejects freeze times beyond the local clock tolerance before contacting RPC", async t => {
  t.mock.method(Date, "now", () => 10000);
  const args = ["snapshot","--ag","devnet","--out","list","--tf-file","freeze","--tf"];
  assert.doesNotThrow(() => parseOptions([...args,"1970-01-01T03:00:15+03:00"]));
  const f = fixture();
  f.rpc.getGenesisHash = () => assert.fail("unexpected genesis lookup");
  await assert.rejects(main([...args,"1970-01-01T03:00:15.001+03:00"],f.deps), /--tf.*future/i);
  f.deps.read = async () => JSON.stringify({...measurement,tf:"1970-01-01T00:00:15.001Z"});
  await assert.rejects(f.run("snapshot"), /--tf.*future/i);
  assert.throws(f.saved);
});

test("recovery can only move T_F forward and retains the original evidence", async () => {
  const f = fixture();
  await assert.rejects(f.run("snapshot","--tf","1970-01-01T00:00:09.999Z"), /--tf/);
  assert.equal(f.owners.length,0);
  assert.equal(await f.run("snapshot","--tf",tf),0);
  f.rpc.getBlockTime = async () => 761;
  await assert.rejects(f.run("snapshot"), /block time/i);
  const later = "1970-01-01T00:00:11Z";
  assert.equal(await f.run("snapshot","--tf",later),0);
  assert.equal(f.saved().tf,later);
  assert.deepEqual(f.saved().tfFile,measurement);
  for (const cmd of ["status","sweep","scan-tee"])
    await assert.rejects(f.run(cmd,"--tf-file","freeze"), /--tf-file/);
});

test("snapshot rejects invalid measurements before scanning", async () => {
  const f = fixture();
  for (const fields of [{expect:"seed-1"},{expect:"other"},{tf:undefined},{tf:"1970-01-01"},{site:undefined}]) {
    f.deps.read = async () => JSON.stringify({...measurement,...fields});
    await assert.rejects(f.run("snapshot"), /--tf/);
  }
  assert.equal(f.owners.length,0);
});

test("mainnet checks the exact site and live 409/-32001 immediately before scanning", async () => {
  const f = fixture(), calls = [];
  const snapshot = () => main(["snapshot","--ag","mainnet","--tf-file","freeze","--out","list"],f.deps);
  f.rpc.getGenesisHash = async () => {
    calls.push("genesis");
    return "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  };
  const scan = f.rpc.getProgramAccounts;
  f.rpc.getProgramAccounts = (...args) => { calls.push("scan"); return scan(...args); };
  f.deps.read = async () => JSON.stringify({...measurement,site:"https://wickwar.xyz.example"});
  await assert.rejects(snapshot(), /site|wickwar.xyz/i);
  f.deps.read = async () => JSON.stringify({...measurement,expect:"seed-freeze-1"});
  for (const [status,code] of [[200,-32001],[409,-32000],[409,-32001]]) {
    calls.length = 0;
    f.deps.fetch = async (url,opts) => {
      calls.push("gate");
      assert.equal(String(url),"https://wickwar.xyz/api/rpc");
      assert.equal(new Headers(opts.headers).has("x-wickwar-client"),false);
      assert.equal(JSON.parse(opts.body).method,"sendTransaction");
      return Response.json({jsonrpc:"2.0",id:null,error:{code}},{status});
    };
    if (status !== 409 || code !== -32001) {
      await assert.rejects(snapshot(), /409|-32001/);
      assert.deepEqual(calls,["genesis","gate"]);
      assert.throws(f.saved);
    } else {
      assert.equal(await snapshot(),0);
      assert.deepEqual(calls,["genesis","gate","scan","scan"]);
      assert.equal(f.saved().tfFile.expect,"seed-freeze-1");
    }
  }
});

test("all commands reject modified IDL bytes before network, scan or payer access", async () => {
  const f = fixture();
  f.deps.readIdl = async () => Buffer.from("{}");
  f.rpc.getGenesisHash = () => assert.fail("unexpected genesis lookup");
  f.deps.loadPayer = () => assert.fail("unexpected payer");
  for (const cmd of ["snapshot","status","scan-tee","sweep"])
    await assert.rejects(f.run(cmd,...(cmd === "sweep" ? ["--program","old"] : [])), /IDL.*sha256/i);
  assert.equal(f.owners.length,0);
});

test("snapshot prints cutoff and block time as UTC before writing", async () => {
  const f = fixture();
  const write = f.deps.write;
  f.deps.write = (...args) => {
    assert.match(f.outputs.join("\n"), /cutoff.*1970-01-01T00:02:40\.000Z/i);
    assert.match(f.outputs.join("\n"), /block(?: ?time).*1970-01-01T00:03:20\.000Z/i);
    return write(...args);
  };
  assert.equal(await f.run("snapshot"), 0);
});

test("status and sweep reject missing or stale snapshot timing before scanning or loading a payer", async () => {
  const f = fixture();
  await f.run("snapshot");
  const snapshot = f.saved();
  f.deps.loadPayer = () => assert.fail("unexpected payer");
  for (const fields of [{tf:undefined},{blockTime:undefined},{tf:"bad"},{blockTime:159},{blockTime:160},
    {blockTime:761},{blockTime:null}]) {
    f.deps.read = async () => JSON.stringify({...snapshot,...fields});
    await assert.rejects(f.run("status"), /snapshot|--tf|block time/i);
    await assert.rejects(f.run("sweep","--program","old"), /snapshot|--tf|block time/i);
  }
  assert.equal(f.owners.length,2);
});

test("status and sweep recheck the snapshot slot before scanning or loading a payer", async () => {
  const f = fixture();
  await f.run("snapshot");
  f.deps.loadPayer = () => assert.fail("unexpected payer");
  const lookedUp = [];
  for (const stamp of [null,201]) {
    f.rpc.getBlockTime = async slot => { lookedUp.push(slot); return stamp; };
    await assert.rejects(f.run("status"), /snapshot.*block time/i);
    await assert.rejects(f.run("sweep","--program","old"), /snapshot.*block time/i);
  }
  assert.deepEqual(lookedUp,[77,77,77,77]);
  assert.equal(f.owners.length,2);
});

test("snapshot scans both owners, retains public seats and never filters a changed join time", async () => {
  const f = fixture();
  assert.equal(await f.run("snapshot"),0);
  assert.deepEqual(f.owners.sort(),[PROGRAM,String(delegated)].sort());
  assert.equal(f.saved().slot,77);
  assert.deepEqual(f.saved().rooms,[{address:String(c.room),owner:PROGRAM,phase:10,createdAt:10,a:String(c.a),b:String(c.b)}]);
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/blocking.*10.*cancel.*host/i);
  f.accounts.set(String(c.room),room(11,150));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/blocking.*11.*wait.*270/i);
  assert.equal(f.saved().rooms[0].createdAt,10);
  f.accounts.set(String(c.room),room(11,80));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/expire/);
});

test("an unlisted WickWar room through the cutoff blocks status, later rooms are informational", async () => {
  const f = fixture();
  await f.run("snapshot");
  f.accounts.clear();
  f.accounts.set(String(extra),room(12,160,delegated,undefined,second));
  assert.equal(await f.run("status"),1);
  assert.ok(f.outputs.some(s => /unlisted.*blocking/.test(s) && s.includes(String(extra))));
  assert.match(f.outputs.at(-1),/open 1/);
  f.accounts.set(String(extra),room(10,161,program,undefined,second));
  assert.equal(await f.run("status"),0);
  assert.ok(f.outputs.some(s => s.includes(String(extra)) && s.includes("info only")));
  assert.ok(f.outputs.some(s => s.includes(String(c.room)) && s.includes("closed")));
});

test("only listed WAITING rooms strictly after the cutoff are script-only", async () => {
  const f = fixture();
  f.accounts.set(String(c.room),room(10,161));
  await f.run("snapshot");
  assert.equal(await f.run("status"),0);
  assert.match(f.outputs.at(-2),/script-only, not blocking/);
  assert.match(f.outputs.at(-1),/listed 1 open 0/);
  f.accounts.set(String(c.room),room(11,161));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/blocking.*11/);
  f.accounts.set(String(c.room),room(10,160));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/blocking.*host only/);
});

test("only zero-data system dust is equivalent to absence at either closed address", async () => {
  const f = fixture();
  await f.run("snapshot");
  f.accounts.clear();
  const dust = {owner:PublicKey.default,data:Buffer.alloc(0),lamports:890880};
  f.record(dust);
  assert.equal(await f.run("status"),0);
  f.accounts.set(String(c.room),dust);
  assert.equal(await f.run("status"),0);
  f.record({owner:delegated});
  assert.equal(await f.run("status"),1);
  f.record(null);
  assert.equal(await f.run("status"),0);
  f.accounts.set(String(c.room),{...dust,data:Buffer.alloc(1)});
  assert.equal(await f.run("status"),1);
  f.accounts.set(String(c.room),{...dust,owner:program});
  assert.equal(await f.run("status"),1);
  assert.equal(f.sims.length,0);
});

test("foreign Room lookalikes are ignored in scans and direct checks, including delegated accounts", async () => {
  const f = fixture();
  f.accounts.set(String(extra),room(12,1,delegated,fresh()));
  await f.run("snapshot");
  assert.deepEqual(f.saved().rooms.map(r => r.address),[String(c.room)]);
  assert.ok(f.outputs.some(s => s.includes("foreign") && s.includes(String(extra))));
  f.accounts.set(String(c.room),room(11,1,program,fresh(),second));
  assert.equal(await f.run("status"),0);
  assert.ok(f.outputs.some(s => s.includes("foreign") && s.includes(String(c.room))));
  assert.equal(await f.run("scan-tee"),0);
  await f.run("sweep","--program","old");
  assert.equal(f.logins.length,0);
  assert.equal(f.sims.length,0);
});

test("a foreign layout need not decode as Room, but unreadable WickWar data cannot pass", async () => {
  const f = fixture();
  const lookalike = room(12,10,delegated);
  lookalike.data[257] = 254; // Not a valid Borsh bool in WickWar's settled field.
  f.accounts.set(String(extra),lookalike);
  await f.run("snapshot");
  assert.deepEqual(f.saved().rooms.map(r => r.address),[String(c.room)]);
  assert.ok(f.outputs.some(s => s.includes("foreign") && s.includes(String(extra))));
  f.accounts.set(String(c.room),lookalike);
  await assert.rejects(f.run("scan-tee"));
  await assert.rejects(f.run("status"));
  f.accounts.delete(String(c.room));
  f.deps.read = async () => JSON.stringify({...f.saved(),rooms:[{address:String(extra)}]});
  assert.equal(await f.run("status"),0);
  assert.match(f.outputs.at(-2),/foreign/);
  lookalike.data[0] ^= 1;
  const scan = f.rpc.getProgramAccounts;
  f.rpc.getProgramAccounts = async (...args) => ({...await scan(...args),value:[]});
  assert.equal(await f.run("status"),1);
});

test("scan-tee checks every crank including live TEE state without a snapshot or payer", async () => {
  const f = fixture();
  for (const flags of [["list"],["--payer","unused"],["--tf",tf],["--out","list"]])
    await assert.rejects(f.run("scan-tee",...flags));
  const crank = fresh();
  f.accounts.set(String(c.room),room(12,0,delegated));
  f.accounts.set(String(extra),room(10,1,program,undefined,second));
  f.tee(room(2,0,program,crank));
  assert.equal(await f.run("scan-tee"),1);
  assert.ok(f.outputs.some(s => s.includes(String(c.room)) && s.includes(String(delegated)) &&
    /phase 2 crank/.test(s) && s.includes(String(crank))));
  assert.ok(f.outputs.some(s => s.includes(String(extra)) && s.includes(PROGRAM) && /phase 10 crank/.test(s)));
  f.tee(room(12));
  assert.equal(await f.run("scan-tee"),0);
  assert.equal(f.logins.length,2);
  assert.ok(f.logins.every(([key,url]) => !key.equals(payer.publicKey) && url === "https://devnet-tee.magicblock.app"));
  f.accounts.set(String(extra),room(3,0,program,crank,second));
  assert.equal(await f.run("scan-tee"),1);
  f.accounts.clear();
  assert.equal(await f.run("scan-tee"),0);
  assert.equal(f.sims.length,0);
  assert.throws(f.saved);
});

test("scan-tee cannot certify a missing, mismatched or inaccessible live room", async () => {
  const f = fixture();
  f.accounts.set(String(c.room),room(12,0,delegated));
  assert.equal(await f.run("scan-tee"),1);
  f.tee(room(12,0,program,undefined,second));
  assert.equal(await f.run("scan-tee"),1);
  f.deps.login = async () => { throw new Error("private RPC body"); };
  assert.equal(await f.run("scan-tee"),1);
  assert.ok(f.outputs.every(s => !s.includes("private RPC body")));
});

test("L1 and TEE follow expire and finish boundaries from state.rs and lib.rs", () => {
  for (const [phase,tee,now,want] of [
    [10,false,999,"cancel"], [11,false,129,"wait"], [11,false,130,"expire"],
    [3,false,0,"settle"], [12,false,999,"blocked"], [12,true,129,"wait"],
    [12,true,130,"finish"], [3,true,0,"finish"], [99,true,300,"blocked"],
    ...[1,2,4].flatMap(p => [[p,true,100,"wait"], [p,true,101,"finish"]]),
  ]) assert.equal(actionFor({phase,createdAt:10,game:{lastTime:85}},tee,now).action,want, String([phase,tee,now]));
  assert.equal(actionFor({phase:3,settled:true},true,1).action,"blocked");
});

test("only sweep takes --program and requires exactly one old or seed rule", async () => {
  const f = fixture();
  await assert.rejects(f.run("sweep"), /--program/);
  await assert.rejects(f.run("sweep","--program","other"), /--program/);
  await assert.rejects(f.run("sweep","--program","old","--program","seed"), /--program/);
  await assert.rejects(f.run("status","--program","old"), /--program/);
  await assert.rejects(f.run("snapshot","--program","seed"), /--program/);
  assert.equal(f.owners.length,0);
});

for (const rule of ["old","seed"]) {
  test(`sweep --program ${rule} builds finish with the expected choices, permissions and account order`, async () => {
    const f = fixture();
    const crank = fresh();
    f.accounts.set(String(c.room),room(12,0,delegated));
    await f.run("snapshot");
    f.tee(room(2,0,program,crank));
    assert.equal(await f.run("sweep","--program",rule),0);
    assert.equal(f.sims.length,1);
    const message = f.sims[0];
    const ix = message.compiledInstructions.at(-1);
    assert.ok(message.staticAccountKeys[ix.programIdIndex].equals(program));
    assert.deepEqual([...ix.data],[67,74,170,132,125,233,182,37]); // finish
    const [choiceA,choiceB] = [0,1].map(seat => PublicKey.findProgramAddressSync([
      Buffer.from("choice"), c.room.toBuffer(), ...(rule === "seed" ? [crank.toBuffer()] : []), Buffer.from([seat]),
    ],program)[0]);
    const expected = [
      payer.publicKey, c.room, choiceA, choiceB, crank, c.vault, c.magicProgram, c.hydraProgram,
      c.magicContext, c.magicFeeVault, sdk.permissionPdaFromAccount(choiceA),
      sdk.permissionPdaFromAccount(choiceB), c.permissionProgram,
    ];
    assert.deepEqual(Array.from(ix.accountKeyIndexes, i => String(message.staticAccountKeys[i])),expected.map(String));
    assert.ok(f.outputs.some(line => line.startsWith("simulate TEE finish ") && line.includes("program " + rule)));
  });
}

test("delegated snapshot reads the live phase via a throwaway login and refuses a missing TEE room", async () => {
  const f = fixture();
  f.accounts.set(String(c.room),room(12,0,delegated));
  await f.run("snapshot");
  assert.equal(f.saved().rooms[0].owner,String(delegated));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/blocking.*TEE/i);
  assert.match(f.outputs.at(-1),/listed 1 open 1/);
  const crank = fresh();
  f.tee(room(2,0,program,crank));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/blocking.*2.*finish/);
  assert.equal(await f.run("sweep","--program","seed"),0);
  assert.equal(f.logins.length,3);
  assert.equal(new Set(f.logins.map(([key]) => String(key))).size,3);
  assert.ok(f.logins.every(([key,url]) => !key.equals(payer.publicKey) && url === "https://devnet-tee.magicblock.app"));
  assert.equal(f.sims.length,1);
  assert.ok(f.sims[0].isAccountWritable(f.sims[0].staticAccountKeys.findIndex(k => k.equals(crank))));
  f.accounts.set(String(c.room),room(3));
  assert.equal(await f.run("status"),1);
  assert.match(f.outputs.at(-2),/L1 phase 3 settle/);
  f.accounts.clear();
  assert.equal(await f.run("status"),0);
  assert.equal(f.logins.length,3);
});

test("TEE access errors never expose the login or permit a sweep", async () => {
  const f = fixture();
  f.accounts.set(String(c.room),room(12,0,delegated));
  await f.run("snapshot");
  f.deps.login = async () => { throw new Error("private RPC body with token"); };
  assert.equal(await f.run("status"),1);
  assert.equal(await f.run("sweep","--program","seed"),1);
  assert.ok(f.outputs.some(s => s.includes("TEE phase unknown")));
  assert.ok(f.outputs.every(s => !s.includes("private RPC body")));
  assert.equal(f.sims.length,0);
});

test("a failed simulation stays unsigned and does not leak its RPC diagnostics", async () => {
  const f = fixture();
  f.accounts.set(String(c.room),room(11,0));
  await f.run("snapshot");
  f.rpc.simulateTransaction = async tx => {
    assert.ok(tx.signatures.every(sig => sig.every(b => b === 0)));
    return {value:{err:"private RPC body",logs:["private RPC body"]}};
  };
  assert.equal(await f.run("sweep","--program","seed"),1);
  assert.ok(f.outputs.some(s => s.includes("Simulation failed")));
  assert.ok(f.outputs.every(s => !s.includes("private RPC body")));
});

test("dry sweep simulates unsigned expire and settle, skipping host-only and unlisted accounts", async () => {
  const f = fixture();
  await f.run("snapshot");
  f.accounts.set(String(extra),room(11,10,program,undefined,second));
  await f.run("sweep","--program","old");
  assert.equal(f.sims.length,0);
  for (const phase of [11,3]) {
    f.accounts.set(String(c.room),room(phase));
    assert.equal(await f.run("sweep","--program","old"),0);
    const keys = f.sims.at(-1).staticAccountKeys;
    assert.ok(keys[0].equals(payer.publicKey));
    assert.ok(keys.some(k => k.equals(c.room)));
    assert.ok(!keys.some(k => k.equals(extra)));
  }
  assert.equal(f.sims.length,2);
  assert.ok(f.outputs.some(s => /simulate.*expire/.test(s)));
  assert.ok(f.outputs.some(s => /simulate.*settle/.test(s)));
});

test("mainnet uses UTC days, seven-day weeks and pair-specific pools outside BONK/PENGU", () => {
  const mintA = new PublicKey("EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm");
  const mintB = new PublicKey("2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv");
  const stamp = 604800*2 + 86400;
  const actual = periodAccounts({...c,mintA,mintB},stamp,2,"mainnet");
  const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds,program)[0];
  const week = Buffer.of(2,0,0,0,0,0,0,0), day = Buffer.of(15,0,0,0,0,0,0,0);
  const sorted = (a,b) => [a.toBuffer(),b.toBuffer()].sort(Buffer.compare);
  assert.ok(actual.pair.equals(pda(Buffer.from("pair"),...sorted(c.a,c.b),day)));
  assert.ok(actual.player.equals(pda(Buffer.from("player"),week,...sorted(mintA,mintB),c.b.toBuffer())));
  assert.ok(actual.poolA.equals(pda(Buffer.from("pool"),week,...sorted(mintA,mintB),mintA.toBuffer())));
  const bonk = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  const legacy = periodAccounts({...c,mintA:mintB,mintB:bonk},stamp,1,"mainnet");
  assert.ok(legacy.poolB.equals(pda(Buffer.from("pool"),week,bonk.toBuffer())));
});

test("network must be explicit, match genesis and match the snapshot", async () => {
  assert.throws(() => parseOptions(["sweep","list","--payer","unused","--program","seed"]));
  assert.throws(() => parseOptions(["status","list","--ag","devnet","--ag","mainnet"]));
  const f = fixture();
  await f.run("snapshot");
  f.rpc.getGenesisHash = async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  await assert.rejects(f.run("status"));
  await assert.rejects(main(["status","--ag","mainnet","list"],f.deps));
});

test("owner scans from different slots cannot silently omit a migrating room", async () => {
  const f = fixture();
  let n = 0;
  f.rpc.getProgramAccounts = async () => ({context:{slot:++n},value:[]});
  await assert.rejects(f.run("snapshot"));
  assert.throws(f.saved);
});

test("teeLogin uses the selected endpoint and verifies its identity even when authenticated", async t => {
  const urls = [];
  t.mock.method(globalThis, "fetch", async url => {
    urls.push(new URL(url));
    return Response.json({challenge:"test", token:"unused",result:{identity:PROGRAM}});
  });
  await teeLogin(Keypair.generate(),"https://tee.example",PROGRAM);
  assert.ok(urls.length === 3 && urls.every(u => u.origin === "https://tee.example"));
  await assert.rejects(teeLogin(Keypair.generate(),"https://tee.example"));
});
