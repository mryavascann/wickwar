// Measure T_F with freeze-check.mjs --expect freeze-1 --out freeze.json.
// For late snapshot recovery only, --tf may move T_F forward (ISO with Z or an offset).
// Take ONE snapshot at a finalized block time in (T_F + 150s, T_F + 750s]. Reuse it until status exits 0.
// node scripts/drain.mjs snapshot --ag mainnet --tf-file freeze.json [--tf ISO-time] --out rooms.json [--rpc URL]
// node scripts/drain.mjs status --ag mainnet rooms.json
// node scripts/drain.mjs sweep --ag mainnet rooms.json --program old --payer KEYFILE [--gonder]
// node scripts/drain.mjs scan-tee --ag mainnet [--rpc URL]
// scan-tee is read-only. Exit 0 requires all current WickWar cranks to be default.
// Use --program old before the upgrade, --program seed for crank-scoped choices after it.
// A sweep takes one step per listed room. After expire or TEE finish, wait for
// DONE on L1 and sweep again for settle. Only status certifies closure.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import anchor from "@anchor-lang/core";
import sdk from "@magicblock-labs/ephemeral-rollups-sdk";
import bs58 from "bs58";
import { checkHeaderless } from "./freeze-check.mjs";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY,
  SystemProgram, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  PROGRAM, IDL, addresses, builder, checkDevnet, decode, errorLabel, finishPrivileges,
  matchAccounts, periodAccounts, requireOk, send, settlementAccounts, teeLogin,
} from "./e2e.mjs";

const owners = [new PublicKey(PROGRAM), sdk.DELEGATION_PROGRAM_ID];
const idlHash = "ec07b310eaf8787a7523efb46ea1aeefcbaf4666ad55fa9e6766714ec80a4b89";
const mainnetGenesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const roomSize = 1134;
const readySeconds = 120;
const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 });

function freezeCutoff(tf) {
  // Require an explicit zone and reject dates that Date.parse silently rolls into the next month.
  const iso = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
  requireOk(typeof tf === "string" && iso.test(tf) && Number.isFinite(Date.parse(tf)) &&
    new Date(tf.slice(0,10)).toISOString().slice(0,10) === tf.slice(0,10),
    "Expected --tf ISO time with timezone");
  return Date.parse(tf) / 1000 + 150;
}

function checkBlockTime(blockTime, cutoff) {
  requireOk(Number.isSafeInteger(blockTime) && blockTime > cutoff,
    "Snapshot block time unavailable or not strictly after T_F + 150s");
  requireOk(blockTime - cutoff <= 600, "Snapshot block time is more than 600s after the cutoff");
}

export function parseOptions(args) {
  const { values, positionals: [command, ...files] } = parseArgs({ args, allowPositionals: true, options: {
    ag: { type: "string", multiple: true }, rpc: { type: "string" }, out: { type: "string" },
    "tf-file": { type: "string", multiple: true }, tf: { type: "string", multiple: true },
    payer: { type: "string" }, gonder: { type: "boolean" }, program: { type: "string", multiple: true },
  } });
  requireOk(values.ag?.length === 1 && ["devnet","mainnet"].includes(values.ag[0]),
    "Specify exactly one --ag mainnet or --ag devnet");
  const ag = values.ag[0];
  const snapshot = command === "snapshot";
  const filesTF = values["tf-file"];
  requireOk(snapshot ? filesTF?.length === 1 && filesTF[0] && (values.tf?.length ?? 0) <= 1 :
    filesTF === undefined && values.tf === undefined,
    "Only snapshot takes --tf-file FILE (required once) and optional --tf ISO-time");
  const tf = values.tf?.[0];
  if (tf !== undefined) {
    freezeCutoff(tf);
    requireOk(Date.parse(tf) <= Date.now() + 5000, "--tf is more than 5s in the future");
  }
  requireOk(snapshot ? !files.length && values.out : values.out === undefined &&
    (command === "scan-tee" ? !files.length : ["status","sweep"].includes(command) && files.length === 1 && files[0]),
    "Expected snapshot --tf-file FILE [--tf ISO-time] --out FILE, status FILE, sweep FILE or scan-tee");
  requireOk(command === "sweep" ? values.payer : !values.gonder && values.payer === undefined,
    "Only sweep takes --payer KEYFILE and optional --gonder");
  requireOk(command === "sweep" ? values.program?.length === 1 && ["old","seed"].includes(values.program[0]) :
    values.program === undefined, "Only sweep takes --program and requires exactly one --program old or --program seed");
  return { ...values, command, ag, tf, tfPath: filesTF?.[0], program: values.program?.[0], file: snapshot ? values.out : files[0] };
}

function measurement(raw, { ag, tf: override }) {
  const tfFile = JSON.parse(raw);
  requireOk(["freeze-1","seed-freeze-1"].includes(tfFile?.expect), "--tf-file must record a freeze bundle");
  requireOk(typeof tfFile.site === "string" && tfFile.site &&
    (ag !== "mainnet" || tfFile.site === "https://wickwar.xyz"), "Invalid --tf-file site for this network");
  const measured = freezeCutoff(tfFile.tf);
  const tf = override ?? tfFile.tf;
  const cutoff = freezeCutoff(tf);
  requireOk(cutoff >= measured, "--tf cannot precede the --tf-file measurement");
  requireOk(Date.parse(tf) <= Date.now() + 5000, "--tf is more than 5s in the future");
  return { tfFile, tf, cutoff };
}

function connect({ ag, rpc }) {
  const url = rpc ?? (ag === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");
  return new Connection(url, {
    commitment: "confirmed", disableRetryOnRateLimit: true,
    fetch: (url, opts) => fetch(url, { ...opts, redirect: "error", signal: AbortSignal.timeout(20000) }),
  });
}

async function loadPayer(path) {
  const bytes = JSON.parse(await readFile(path, "utf8"));
  requireOk(Array.isArray(bytes) && bytes.length === 64 &&
    bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255), "Invalid payer");
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

function readList(raw, ag) {
  const list = JSON.parse(raw);
  requireOk(list.ag === ag && Number.isSafeInteger(list.slot) && list.slot >= 0 &&
    Number.isFinite(Date.parse(list.takenAt)) && Array.isArray(list.rooms), "Invalid snapshot or wrong network");
  const cutoff = freezeCutoff(list.tf);
  checkBlockTime(list.blockTime, cutoff);
  const keys = new Set();
  for (const { address } of list.rooms) {
    requireOk(typeof address === "string" && new PublicKey(address).toBase58() === address &&
      !keys.has(address), "Invalid or duplicate snapshot address");
    keys.add(address);
  }
  return { keys, slot: list.slot, cutoff, blockTime: list.blockTime };
}

function isRoomPda(pubkey, { a, sessionA }) {
  const [expected] = PublicKey.findProgramAddressSync(
    [Buffer.from("room"), a.toBuffer(), sessionA.toBuffer()], owners[0]);
  return pubkey.equals(expected);
}

function l1Room(program, pubkey, data) {
  const coder = program.coder.accounts;
  let state;
  try {
    state = coder.decode("room", data);
  } catch (error) {
    // Another delegated program can share the discriminator and size but use
    // a different layout. Decode just the fixed Room prefix (a, b, session_a).
    const disc = coder.accountDiscriminator("room");
    if (!data.subarray(0,disc.length).equals(disc)) throw error;
    const key = i => new PublicKey(data.subarray(disc.length + i*32, disc.length + (i+1)*32));
    if (isRoomPda(pubkey, { a: key(0), sessionA: key(2) })) throw error;
    return null;
  }
  return isRoomPda(pubkey, state) ? state : null;
}

function roomSummary({ pubkey, owner, state: { phase, createdAt, a, b } }) {
  return { address: String(pubkey), owner: String(owner), phase,
    createdAt: createdAt.toNumber(), a: String(a), b: String(b) };
}

// A room can change owners between calls. Accept only a common finalized bank,
// never a union of different slots that could miss a delegation or return.
async function scan(rpc, program, discriminator, minContextSlot, log) {
  const filters = [{ dataSize: roomSize }, { memcmp: { offset: 0, bytes: bs58.encode(discriminator) } }];
  for (let attempt = 0; attempt < 5; attempt++) {
    const pages = await Promise.all(owners.map(owner => rpc.getProgramAccounts(owner, {
      commitment: "finalized", withContext: true, filters, minContextSlot,
    })));
    const slot = pages[0].context.slot;
    requireOk(Number.isSafeInteger(slot) && slot >= minContextSlot, "Invalid scan slot");
    if (slot !== pages[1].context.slot) continue;
    const rooms = [];
    for (const [i,page] of pages.entries()) {
      for (const { pubkey, account } of page.value) {
        requireOk(account.owner.equals(owners[i]) && account.data.length === roomSize, "Invalid Room scan");
        const state = l1Room(program, pubkey, account.data);
        if (!state) {
          log(pubkey + " foreign Room ignored");
          continue;
        }
        rooms.push({ pubkey, owner: account.owner, state });
      }
    }
    requireOk(new Set(rooms.map(r => String(r.pubkey))).size === rooms.length, "Duplicate Room in scan");
    return { slot, rooms };
  }
  requireOk(false, "Owner scans disagree on slot. No snapshot or clearance issued.");
}

function liveRoom(program, room, info) {
  requireOk(info?.data.length === roomSize, "Missing Room data");
  const state = decode(program, "room", info);
  requireOk(isRoomPda(room, state), "TEE Room PDA mismatch");
  return state;
}

async function scanTee(rooms, program, login, log) {
  let failed = false;
  for (const { pubkey, owner, state } of rooms) {
    const label = pubkey + " owner " + owner;
    try {
      let current = state;
      if (owner.equals(sdk.DELEGATION_PROGRAM_ID)) {
        const client = await login();
        current = liveRoom(program, pubkey, await client.getAccountInfo(pubkey));
      }
      log(label + " phase " + current.phase + " crank " + current.crank);
      if (!current.crank.equals(PublicKey.default)) failed = true;
    } catch (error) {
      log(label + " phase unknown crank unknown " + errorLabel(error));
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

export function actionFor(state, tee, now) {
  const { phase, settled, createdAt, game } = state;
  const blocked = { action: "blocked" };
  if (settled) return blocked;
  if (phase === 3) return { action: tee ? "finish" : "settle" };
  if (!tee && phase === 10) return { action: "cancel", detail: "host only" };
  if (tee ? phase === 12 : phase === 11) {
    const deadline = Number(createdAt) + readySeconds;
    return now >= deadline ? { action: tee ? "finish" : "expire" } :
      { action: "wait", detail: "until " + deadline };
  }
  if (tee && [1,2,4].includes(phase)) {
    const deadline = Number(game.lastTime) + 16;
    return now >= deadline ? { action: "finish" } : { action: "wait", detail: "until " + deadline };
  }
  return blocked;
}

function closed(info) {
  return info === null || (info.owner.equals(SystemProgram.programId) && info.data.length === 0);
}

// Check the address and its delegation record directly. Absence from a filtered
// program scan alone cannot establish closure (owner or layout may have changed).
async function inspect(rpc, program, address, slot, login) {
  const room = new PublicKey(address);
  const record = sdk.delegationRecordPdaFromDelegatedAccount(room);
  const [info, delegation, clock] = await rpc.getMultipleAccountsInfo([room, record, SYSVAR_CLOCK_PUBKEY],
    { commitment: "finalized", minContextSlot: slot });
  if (closed(info) && closed(delegation)) return null;
  if (!info || !owners.some(owner => info.owner.equals(owner)) || info.data.length !== roomSize)
    return { action: "blocked", detail: "unknown account or remaining delegation" };
  const tee = info.owner.equals(sdk.DELEGATION_PROGRAM_ID);
  const chain = tee ? "TEE" : "L1";
  try {
    const base = l1Room(program, room, info.data);
    if (!base) return { action: "foreign" };
    const client = tee ? await login() : rpc;
    const [current, time] = tee ? await client.getMultipleAccountsInfo([room, SYSVAR_CLOCK_PUBKEY]) : [info, clock];
    const state = tee ? liveRoom(program, room, current) : base;
    const now = Number(time.data.readBigInt64LE(32));
    return { ...actionFor(state, tee, now), state, client, room, chain };
  } catch (error) {
    // The L1 account is still present even if its live phase cannot be read.
    return { action: "blocked", chain, detail: errorLabel(error) };
  }
}

async function packets(program, row, { ag, program: rule }, payer) {
  const { state: s, room, action, client } = row;
  if (action === "expire") {
    return [{ instructions: [await builder(program,{room})("expire")] }];
  }
  const acc = addresses([s.a,s.b,s.mintA,s.mintB,s.sessionA,s.sessionB,payer]);
  requireOk(acc.room.equals(room), "Room PDA mismatch");
  const ix = builder(program, acc);
  if (action === "finish") {
    const match = matchAccounts(room, s.crank, { legacy: rule === "old" });
    const finish = await ix("finish", [], match);
    finishPrivileges(finish, match, !s.crank.equals(PublicKey.default));
    return [{ instructions: [budget,finish] }];
  }
  requireOk(action === "settle", "No permissionless action");
  Object.assign(acc, periodAccounts(acc, s.createdAt, s.game.result, ag));
  const payout = await settlementAccounts(client, acc, s.game.result);
  const settle = await ix("settle", [], payout.destinations);
  return [payout.prepare, { instructions: [budget,...payout.instructions,settle], signers: payout.signers }]
    .filter(packet => packet.instructions.length);
}

async function sweep(program, row, options, payer, log) {
  const { chain, action, room, client } = row;
  const plan = await packets(program, row, options, payer.publicKey);
  // Size-check all packets before any recipient setup. A legacy message inside
  // VersionedTransaction uses web3's unsigned simulation API, even with signers.
  const transactions = plan.map(({instructions}) => {
    const message = new TransactionMessage({ payerKey: payer.publicKey, instructions,
      recentBlockhash: PublicKey.default.toBase58() }).compileToLegacyMessage();
    const tx = new VersionedTransaction(message);
    requireOk(tx.serialize().length <= 1232, "Packet too large");
    return tx;
  });
  for (const [i, tx] of transactions.entries()) {
    const label = i === plan.length - 1 ? action : "prepare recipients";
    const { instructions, signers = [] } = plan[i];
    log([options.gonder ? "send" : "simulate",chain,label,room,"program",options.program,"instructions",instructions.length].join(" "));
    if (options.gonder) {
      await send({signatures:[]},chain,client,label,payer,instructions,...signers);
      log("confirmed " + label + " " + room);
    } else {
      const result = await client.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
      requireOk(result.value.err === null, plan.length > 1 && i > 0 ?
        "Simulation failed. Prior simulated recipient setup does not persist." : "Simulation failed");
      log("simulation OK " + label + " " + room);
    }
  }
  if (action !== "settle") log("Next step after DONE on L1: settle " + room);
}

export async function main(args, deps = {}) {
  const options = parseOptions(args);
  const { command, ag, file } = options;
  const { rpc = connect(options), log = console.log, read = readFile, write = writeFile } = deps;
  const bytes = await (deps.readIdl ?? readFile)(IDL);
  requireOk(createHash("sha256").update(bytes).digest("hex") === idlHash, "IDL SHA256 mismatch");
  const idl = JSON.parse(bytes.toString("utf8"));
  const timing = command === "snapshot" ? measurement(await read(options.tfPath,"utf8"),options) : null;
  const list = ["status","sweep"].includes(command) ? readList(await read(file, "utf8"), ag) : null;
  if (ag === "devnet") await checkDevnet(rpc);
  else requireOk(await rpc.getGenesisHash() === mainnetGenesis, "Expected Solana mainnet genesis");
  if (list) requireOk(await rpc.getBlockTime(list.slot) === list.blockTime,
    "Snapshot block time does not match the RPC block time at the recorded slot");
  requireOk(idl.address === PROGRAM, "IDL program mismatch");
  const program = new anchor.Program(idl, { connection: rpc });
  requireOk(program.account.room.size === roomSize, "Unexpected Room size");
  const disc = idl.accounts.find(a => a.name === "Room").discriminator;
  if (timing && ag === "mainnet") {
    try {
      await checkHeaderless(timing.tfFile.site, deps.fetch);
    } catch {
      requireOk(false, "Freeze not confirmed: headerless sendTransaction must return 409/-32001");
    }
  }
  const { slot, rooms } = await scan(rpc, program, disc, list?.slot ?? 0, log);
  const login = () => (deps.login ?? teeLogin)(Keypair.generate(), "https://" + ag + "-tee.magicblock.app");
  if (command === "scan-tee") {
    log("scan-tee " + ag + " slot " + slot + " rooms " + rooms.length);
    return scanTee(rooms, program, login, log);
  }
  if (command === "snapshot") {
    const blockTime = await rpc.getBlockTime(slot);
    checkBlockTime(blockTime, timing.cutoff);
    const snapshot = { ag, takenAt: new Date().toISOString(), slot, tf: timing.tf, tfFile: timing.tfFile,
      blockTime, rooms: rooms.map(roomSummary) };
    log("snapshot cutoff " + new Date(Math.round(timing.cutoff * 1000)).toISOString() +
      " blockTime " + new Date(blockTime * 1000).toISOString());
    await write(file, JSON.stringify(snapshot,null,2) + "\n", { flag: "wx" });
    log("snapshot " + ag + " slot " + slot + " rooms " + rooms.length);
    for (const room of snapshot.rooms) log(JSON.stringify(room));
    return 0;
  }
  let open = 0, failed = false;
  for (const room of rooms) {
    if (list.keys.has(String(room.pubkey))) continue;
    const summary = roomSummary(room);
    const blocking = command === "status" && summary.createdAt <= list.cutoff;
    if (blocking) open++;
    log((blocking ? "unlisted blocking (incomplete snapshot) " : "unlisted (info only) ") + JSON.stringify(summary));
  }
  const payer = command === "sweep" ? await (deps.loadPayer ?? loadPayer)(options.payer) : null;
  for (const address of list.keys) {
    try {
      const row = await inspect(rpc,program,address,slot,login);
      if (!row) {
        log(address + " closed");
        continue;
      }
      if (row.action === "foreign") {
        log(address + " foreign Room ignored");
        continue;
      }
      if (command === "status" && row.state?.phase === 10 && row.state.createdAt.toNumber() > list.cutoff) {
        log(address + " WAITING script-only, not blocking");
        continue;
      }
      open++;
      log([address,"open blocking",row.chain ?? "L1","phase",row.state?.phase ?? "unknown",
        row.action,row.detail].filter(x => x !== undefined).join(" "));
      if (row.action === "blocked") failed = true;
      if (payer && ["expire","finish","settle"].includes(row.action)) await sweep(program,row,options,payer,log);
    } catch (error) {
      log(address + " blocking L1/TEE check or action failed: " + errorLabel(error));
      failed = true;
    }
  }
  if (command === "status") log("listed " + list.keys.size + " open " + open + (failed ? " checks failed" : ""));
  return failed || (command === "status" && open > 0) ? 1 : 0;
}

if (import.meta.main) main(process.argv.slice(2)).then(code => {
  process.exitCode = code;
}).catch(error => {
  console.error(error?.code === "EEXIST" ? "Snapshot already exists. Refusing to overwrite." : errorLabel(error));
  process.exitCode = 1;
});
