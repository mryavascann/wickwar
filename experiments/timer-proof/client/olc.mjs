import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Program } from "@anchor-lang/core";
import sdk from "@magicblock-labs/ephemeral-rollups-sdk";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SYSVAR_CLOCK_PUBKEY,
  SystemProgram, Transaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";

const L1 = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const TEE_VALIDATOR = "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo";
const ORACLE = new PublicKey("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
const HYDRA_EPHEMERAL = new PublicKey("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");
const MEASURE_MS = 600_000;
const DEFAULT_INTERVAL_SLOTS = 200;
const SLOT_MS = 10;
const COMMITMENT = "confirmed";
const {
  DELEGATION_PROGRAM_ID, EPHEMERAL_VAULT_ID,
  MAGIC_CONTEXT_ID, MAGIC_PROGRAM_ID, delegateBufferPdaFromDelegatedAccountAndOwnerProgram,
  delegationMetadataPdaFromDelegatedAccount, delegationRecordPdaFromDelegatedAccount,
} = sdk;

function pda(program, ...seeds) {
  return PublicKey.findProgramAddressSync(seeds.map((seed) => Buffer.from(seed)), program)[0];
}

export const FEEDS = ["9", "97"].map((id) => pda(ORACLE, "price_feed", "pyth-lazer", id));

export function assertDevnetUrl(value) {
  const url = new URL(value);
  const teePath = ["/", "/auth/challenge", "/auth/login"].includes(url.pathname);
  if (url.username || url.password || url.hash ||
      !((url.origin === L1 && url.pathname === "/" && !url.search) ||
        (url.origin === TEE && teePath))) {
    throw new Error("Ağ adresi izinli devnet uçlarından biri değil.");
  }
  return value;
}

function devnetFetch(url, options) {
  return fetch(assertDevnetUrl(url), {
    ...options, redirect: "error", signal: AbortSignal.timeout(8_000),
  });
}

function connection(url) {
  return new Connection(assertDevnetUrl(url), {
    commitment: COMMITMENT,
    fetch: devnetFetch,
    disableRetryOnRateLimit: true,
  });
}

export async function connectTee(payer) {
  const pubkey = payer.publicKey.toBase58();
  const challengeResponse = await devnetFetch(`${TEE}/auth/challenge?${new URLSearchParams({ pubkey })}`);
  if (!challengeResponse.ok) throw new Error(`TEE challenge HTTP ${challengeResponse.status}`);
  const { challenge } = await challengeResponse.json();
  if (typeof challenge !== "string" || !challenge) throw new Error("TEE challenge alınamadı.");
  const signature = bs58.encode(nacl.sign.detached(Buffer.from(challenge), payer.secretKey));
  const login = await devnetFetch(`${TEE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pubkey, challenge, signature }),
  });
  if (!login.ok) throw new Error(`TEE giriş HTTP ${login.status}`);
  const { token, expiresAt } = await login.json();
  if (typeof token !== "string" || !token) throw new Error("TEE kimlik belirteci alınamadı.");
  const expiresMs = expiresAt >= 1e12 ? expiresAt : expiresAt * 1000;
  if (expiresAt != null && Number.isFinite(expiresMs) && expiresMs < Date.now() + MEASURE_MS + 180_000) {
    throw new Error("TEE kimlik belirtecinin ömrü ölçüm ve temizlik için yetersiz.");
  }
  const url = `${TEE}/?${new URLSearchParams({ token })}`;
  const response = await devnetFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getIdentity" }),
  });
  if (!response.ok || (await response.json()).result?.identity !== TEE_VALIDATOR) {
    throw new Error("TEE doğrulayıcısı eşleşmedi.");
  }
  return connection(url);
}

function integer(value) {
  const number = Number(value.toString());
  if (!Number.isSafeInteger(number)) throw new Error("Tamsayı güvenli sayı sınırının dışında.");
  return number;
}

export function decodePrice(account, address) {
  if (!account || !account.owner.equals(ORACLE)) throw new Error("Fiyat hesabı yok veya sahibi yanlış.");
  const data = Buffer.from(account.data);
  if (data.length < 133 || data[40] !== 1 ||
      !data.subarray(0,8).equals(Buffer.from([234,161,14,36,172,239,15,232]))) {
    throw new Error("Fiyat hesabı biçimi veya doğrulama düzeyi geçersiz.");
  }
  if (!data.subarray(41, 73).equals(address.toBuffer())) throw new Error("Fiyat hesabı kimliği yanlış.");
  const price = integer(data.readBigInt64LE(73));
  const publishTime = integer(data.readBigInt64LE(93));
  if (price <= 0 || publishTime <= 0 || data.readBigUInt64LE(125) === 0n) {
    throw new Error("Fiyat hesabında geçerli yayın yok.");
  }
  return { price, publishTime };
}

// The count is a sequence number. Use it rather than timestamps to deduplicate ring entries.
export function ringEntries(ring, count, previous) {
  const firstAvailable = count - ring.length + 1;
  const start = Math.max(previous + 1, firstAvailable);
  const entries = [];
  for (let n = start; n <= count; n++) entries.push([n, ring[(n - 1) % ring.length]]);
  return { entries, lost: Math.max(0, firstAvailable - previous - 1) };
}

function candleRecord(candle) {
  return {
    candleStart: integer(candle.startTimestamp),
    candleHigh: Number(candle.high.toString()) / 1e18,
    candleLow: Number(candle.low.toString()) / 1e18,
    sampleCount: integer(candle.sampleCount),
  };
}

function decodeState(program, data) {
  const stateAccount = program.idl.accounts.find(({ name }) => name.toLowerCase() === "state");
  if (!stateAccount) throw new Error("IDL içinde State hesabı bulunamadı.");
  return program.coder.accounts.decode(stateAccount.name, data);
}

function stateRecorder(raw) {
  let lastTick = 0;
  let lastCandle = 0;
  const candles = new Map();
  const storeCandle = (candle) => {
    if (candle.sampleCount > 0) candles.set(candle.candleStart, candle);
  };
  return (state, sampledAt, slot) => {
    const tickCount = integer(state.tickCount);
    const candleCount = integer(state.candleCount);
    if (tickCount < lastTick || candleCount < lastCandle) return;
    const ticks = ringEntries(state.ticks, tickCount, lastTick);
    const closed = ringEntries(state.candles, candleCount, lastCandle);
    for (const [sequence, tick] of ticks.entries) {
      raw.ticks.push({
        sequence, slot: integer(tick.slot), unixTimestamp: integer(tick.unixTimestamp),
        bonkPrice: integer(tick.bonkPrice), penguPrice: integer(tick.penguPrice),
        bonkPublishTime: integer(tick.bonkPublishTime), penguPublishTime: integer(tick.penguPublishTime),
        fresh: tick.fresh,
      });
    }
    for (const [, candle] of closed.entries) storeCandle(candleRecord(candle));
    const current = candleRecord(state.activeCandle);
    storeCandle(current);
    raw.candles = [...candles.values()].sort((a, b) => a.candleStart - b.candleStart);
    raw.states.push({ sampledAt, slot, tickCount, ...current });
    raw.lostTicks += ticks.lost;
    raw.lostCandles += closed.lost;
    lastTick = tickCount;
    lastCandle = candleCount;
  };
}

async function poll(period, deadline, signal, read, failure) {
  let next = performance.now();
  const pending = new Set();
  while (next < deadline && performance.now() < deadline && !signal.aborted) {
    // Geciken yanıtların sonraki örnekleri kaydırmasını önle.
    if (pending.size < 4) {
      const request = read().catch(failure).finally(() => pending.delete(request));
      pending.add(request);
    } else failure(new Error("Dört RPC isteği hâlâ bekliyor, örnek alınamadı."));
    const now = performance.now();
    next += period * Math.max(1, Math.ceil((now - next) / period));
    const delay = Math.min(next, deadline) - now;
    if (delay > 0 && !signal.aborted) await sleep(delay, undefined, { signal }).catch(() => {});
  }
  while (!signal.aborted && performance.now() < deadline) {
    await sleep(Math.ceil(deadline-performance.now()), undefined, {signal}).catch(()=>{});
  }
  await Promise.all(pending);
}

async function waitFor(read, timeout, message) {
  const end = performance.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await sleep(500);
  } while (performance.now() < end);
  throw new Error(message);
}

export async function send(rpc, payer, instruction, onSubmitted = () => {}) {
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash(COMMITMENT);
  const transaction = new Transaction({
    feePayer: payer.publicKey, blockhash, lastValidBlockHeight,
  }).add(instruction);
  transaction.sign(payer);
  const localSignature = bs58.encode(transaction.signature);
  onSubmitted(localSignature);
  const signature = await rpc.sendRawTransaction(transaction.serialize(), {
    skipPreflight: false, preflightCommitment: COMMITMENT,
  });
  if (signature !== localSignature) throw new Error("RPC işlem imzası yerel imzayla eşleşmedi.");
  await waitFor(async () => {
    const { value: [status] } = await rpc.getSignatureStatuses([signature]);
    if (status?.err) throw new Error("İşlem zincirde hata verdi.");
    return ["confirmed", "finalized"].includes(status?.confirmationStatus);
  }, 40_000, "İşlem onayı zaman aşımına uğradı.");
}

function safeError(error) {
  const message = typeof error?.message === "string" ? error.message : "Bilinmeyen hata";
  // Transport and server errors may echo query parameters or input.
  if (/https?:\/\/|token|signature|secret|challenge|auth|invalid json/i.test(message)) {
    return "Ağ veya kimlik doğrulama hatası.";
  }
  return message.slice(0, 300);
}

async function measure({ raw, tee, state, program, signal }) {
  const recordState = stateRecorder(raw);
  const deadline = performance.now() + MEASURE_MS;
  raw.startedAt = Date.now();
  const failure = (stage) => (error) => {
    raw.errors.push({ sampledAt: Date.now(), stage, message: safeError(error) });
  };
  await Promise.all([
    // Sayaçtan beri biriken 64 tiki birlikte okuruz. 50 slotta tampon 32 sn,
    // tek RPC zaman aşımı 8 sn. 65 veya üstü yeni tikte kayıp ayrıca sayılır.
    poll(500, deadline, signal, async () => {
      const { context, value } = await tee.getAccountInfoAndContext(state);
      if (!value) throw new Error("TEE durum hesabı okunamadı.");
      recordState(decodeState(program, value.data), Date.now(), context.slot);
    }, failure("durum")),
    poll(250, deadline, signal, async () => {
      const { context, value } = await tee.getMultipleAccountsInfoAndContext([...FEEDS, SYSVAR_CLOCK_PUBKEY]);
      const [bonk, pengu] = FEEDS.map((address, index) => decodePrice(value[index], address));
      const clock = value[2]?.data;
      if (!clock || clock.length < 40) throw new Error("TEE Clock hesabı okunamadı.");
      raw.samples.push({
        sampledAt: Date.now(), slot: context.slot, unixTimestamp: integer(clock.readBigInt64LE(32)),
        bonkPrice: bonk.price, penguPrice: pengu.price,
        bonkPublishTime: bonk.publishTime, penguPublishTime: pengu.publishTime,
      });
    }, failure("fiyat")),
  ]);
  raw.samples.sort((a,b)=>a.slot-b.slot);
  raw.endedAt = Date.now();
  raw.completed = !signal.aborted && performance.now() >= deadline;
  raw.interrupted = signal.aborted;
}

export function transactionInstructions(program, payer, state, seed) {
  const ownerProgram = program.programId;
  const systemProgram = SystemProgram.programId;
  const crank = pda(HYDRA_EPHEMERAL, "crank", state.toBuffer(), seed);
  const crankAccounts = {
    payer, state, crank, vault: EPHEMERAL_VAULT_ID,
    magicProgram: MAGIC_PROGRAM_ID, hydraProgram: HYDRA_EPHEMERAL,
  };
  return {
    crank,
    init: () => program.methods.init().accountsStrict({ payer, state, systemProgram }).instruction(),
    delegate: () => program.methods.delegate().accountsStrict({
      payer, pda: state, ownerProgram, systemProgram, delegationProgram: DELEGATION_PROGRAM_ID,
      bufferPda: delegateBufferPdaFromDelegatedAccountAndOwnerProgram(state, ownerProgram),
      delegationRecordPda: delegationRecordPdaFromDelegatedAccount(state),
      delegationMetadataPda: delegationMetadataPdaFromDelegatedAccount(state),
    }).instruction(),
    schedule: () => program.methods.schedule([...seed]).accountsStrict(crankAccounts).instruction(),
    cancel: (actualCrank) => program.methods.cancel().accountsStrict({
      ...crankAccounts, crank: actualCrank,
    }).instruction(),
    undelegate: () => program.methods.undelegate().accountsStrict({
      payer, state, magicProgram: MAGIC_PROGRAM_ID, magicContext: MAGIC_CONTEXT_ID,
    }).instruction(),
    close: () => program.methods.close().accountsStrict({ payer, state }).instruction(),
  };
}

async function run() {
  const { values } = parseArgs({
    options: {
      anahtar: { type: "string" }, program: { type: "string" }, idl: { type: "string" },
      temizle: { type: "boolean" },
      "aralik-slot": { type: "string", default: String(DEFAULT_INTERVAL_SLOTS) },
    },
  });
  if (!values.anahtar || !values.program) {
    throw new Error("Kullanım: node olc.mjs --anahtar <devnet anahtarı> --program <kimlik> [--idl <dosya>] [--aralik-slot <n>] [--temizle]");
  }
  const intervalSlots = Number(values["aralik-slot"]);
  if (!Number.isSafeInteger(intervalSlots) || intervalSlots <= 0) {
    throw new Error("--aralik-slot pozitif tam sayı olmalı.");
  }
  let programId;
  let idl;
  try {
    programId = new PublicKey(values.program);
    idl = JSON.parse(await readFile(values.idl ?? new URL("./idl/fitil_deneme.json", import.meta.url), "utf8"));
  } catch {
    throw new Error("Program kimliği veya IDL dosyası geçersiz.");
  }
  if (idl.address !== programId.toBase58()) throw new Error("IDL program kimliği --program ile eşleşmedi.");
  let payer;
  try {
    const numbers = JSON.parse(await readFile(values.anahtar, "utf8"));
    if (!Array.isArray(numbers) || numbers.length !== 64 ||
        numbers.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
      throw new Error();
    }
    payer = Keypair.fromSecretKey(Uint8Array.from(numbers));
  } catch {
    throw new Error("Anahtar dosyası okunamadı veya geçerli bir Solana anahtarı değil.");
  }
  const state = pda(programId, "state", payer.publicKey.toBuffer());
  const l1 = connection(L1);
  const program = new Program(idl, { connection: l1 });
  const instructions = transactionInstructions(program, payer.publicKey, state, randomBytes(32));
  const raw = {
    intervalSlots, startedAt: null, endedAt: null, interrupted: false,
    programId: programId.toBase58(), stateAddress: state.toBase58(), crankAddress: instructions.crank.toBase58(),
    teeAttested: false, lostTicks: 0, lostCandles: 0, ticks: [], samples: [], states: [], candles: [],
    errors: [], signatures: {},
  };
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const signal = new AbortController();
  const stop = () => signal.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let tee;
  let stage = "bakiye";
  let setupStarted = false;
  let failed = false;
  const reportError = (name, error) => {
    failed = true;
    const message = safeError(error);
    raw.errors.push({ sampledAt: Date.now(), stage: name, message });
    console.error(`${name} — ${message}`);
  };
  const submit = async (name, rpc, onSubmitted, crank) => {
    await send(rpc, payer, await instructions[name](crank), (signature) => {
      raw.signatures[name] = signature;
      onSubmitted?.();
    });
  };
  const stopIfRequested = () => {
    if (signal.signal.aborted) throw new Error("Ölçüm durduruldu.");
  };
  const clean = async () => {
    let account = await l1.getAccountInfo(state);
    if (!account) return;
    if (account.owner.equals(DELEGATION_PROGRAM_ID)) {
      tee ??= await connectTee(payer);
      const delegated = await waitFor(() => tee.getAccountInfo(state), 30_000, "Delegasyon TEE'de görünmedi.");
      const saved = decodeState(program, delegated.data);
      if (!saved.payer.equals(payer.publicKey)) throw new Error("Durum hesabı bu anahtara ait değil.");
      if (!saved.crank.equals(PublicKey.default)) await submit("cancel", tee, undefined, saved.crank);
      await submit("undelegate", tee);
      account = await waitFor(async () => {
        const restored = await l1.getAccountInfo(state);
        return restored?.owner.equals(programId) && restored;
      }, 90_000, "Durum hesabı devnet L1'e dönmedi.");
    }
    if (!account.owner.equals(programId)) throw new Error("Devnet durum hesabının sahibi beklenenden farklı.");
    const saved = decodeState(program, account.data);
    if (!saved.payer.equals(payer.publicKey)) throw new Error("Durum hesabı bu anahtara ait değil.");
    await submit("close", l1);
  };
  if (values.temizle) {
    try {
      await clean();
      console.log(`Devnet durum hesabı kapalı: ${state.toBase58()}`);
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    return;
  }
  try {
    const [balance, programAccount, existing] = await Promise.all([
      l1.getBalance(payer.publicKey), l1.getAccountInfo(programId), l1.getAccountInfo(state),
    ]);
    console.log(`Devnet bakiyesi ${balance / LAMPORTS_PER_SOL} SOL`);
    if (balance < 0.05 * LAMPORTS_PER_SOL) throw new Error("Ölçüm için en az 0,05 devnet SOL gerekli.");
    if (!programAccount?.executable) throw new Error("Devnet'te çalıştırılabilir program bulunamadı.");
    if (existing) throw new Error(`Önceki durum hesabı açık: ${state.toBase58()}. Aynı argümanlara --temizle ekleyin.`);
    stage = "TEE girişi";
    stopIfRequested();
    tee = await connectTee(payer);
    stage = "fiyat ön kontrol";
    const testPrices = await tee.getMultipleAccountsInfo(FEEDS);
    FEEDS.forEach((address, i) => decodePrice(testPrices[i], address));
    stage = "init";
    stopIfRequested();
    setupStarted = true;
    await submit("init", l1);
    stage = "delegate";
    stopIfRequested();
    await submit("delegate", l1);
    stage = "TEE durum bekleme";
    await waitFor(() => tee.getAccountInfo(state), 30_000, "Delegasyon TEE'de görünmedi.");
    stage = "schedule";
    stopIfRequested();
    let measurement;
    let measurementError;
    try {
      await submit("schedule", tee, () => {
        console.log("Zamanlayıcı işlemi gönderiliyor. Ölçüm süresi 10 dakika.");
        measurement = measure({ raw, tee, state, program, signal: signal.signal }).catch((error) => {
          measurementError = error;
        });
      });
    } catch (error) {
      signal.abort();
      await measurement;
      throw error;
    }
    stage = "ölçüm";
    await measurement;
    if (measurementError) throw measurementError;
    if (raw.interrupted) failed = true;
  } catch (error) {
    reportError(stage, error);
  } finally {
    if (setupStarted) {
      try {
        await clean();
      } catch (error) {
        reportError("temizlik", error);
      }
    }
    raw.interrupted ||= signal.signal.aborted;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
  const json = new URL(`../results/sonuc-${stamp}.json`, import.meta.url);
  const markdown = new URL(`../results/ozet-${stamp}.md`, import.meta.url);
  await writeFile(json, JSON.stringify(raw, null, 2) + "\n", { flag: "wx" });
  await writeFile(markdown, summary(raw), { flag: "wx" });
  console.log(`Kayıtlar results/sonuc-${stamp}.json ve results/ozet-${stamp}.md dosyalarına yazıldı.`);
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run().catch((error) => {
    console.error(safeError(error));
    process.exitCode = 1;
  });
}

function quantile(values, q) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a,b) => a-b);
  const i = (sorted.length-1)*q;
  const left = Math.floor(i);
  return sorted[left] + (sorted[Math.ceil(i)]-sorted[left])*(i-left);
}

export function summary(raw) {
  const {ticks, samples, candles, intervalSlots = DEFAULT_INTERVAL_SLOTS} = raw;
  const minTicks = intervalSlots === 200 ? 290 : intervalSlots === 50 ? 1160
    : Math.floor(97 * MEASURE_MS / (100 * intervalSlots * SLOT_MS));
  const maxMedian = 1.25 * intervalSlots;
  const seconds = slots => String(slots * SLOT_MS / 1000).replace(".", ",");
  const num = (x, digits=2) => Number.isFinite(x) ? x.toFixed(digits).replace(".", ",") : "—";
  const gaps = ticks.slice(1).map((t,i) => t.slot-ticks[i].slot);
  const [median,p90,max] = [0.5,0.9,1].map(q=>quantile(gaps,q));
  const duration = x => Number.isFinite(x) ? x+" slot ("+num(x*SLOT_MS/1000, Number.isInteger(x) ? 2 : 3)+" sn)" : "—";
  const ages = ["bonkPublishTime","penguPublishTime"].map(key=>ticks.map(t=>t.unixTimestamp-t[key]));
  const all = ages.flat();
  const worst = quantile(all,1);
  const direct = new Map();
  for (const s of samples) {
    const start = Math.floor(s.unixTimestamp/20)*20;
    const price = Number(BigInt(s.bonkPrice)*10n**18n/BigInt(s.penguPrice))/1e18;
    const d = direct.get(start) ?? {open:price, high:price, low:price, n:0};
    d.high = Math.max(d.high,price);
    d.low = Math.min(d.low,price);
    d.n++;
    direct.set(start,d);
  }
  const chain = new Map(candles.map(c=>[c.candleStart,c]));
  const keys = new Set([...chain.keys(),...direct.keys(),...ticks.map(t=>Math.floor(t.unixTimestamp/20)*20)]);
  const moves = (open,high,low) => [Math.log(high/open),Math.log(open/low)];
  const distribution = [...direct.values()].flatMap(d=>moves(d.open,d.high,d.low));
  const levels = [0.4,0.6,0.8].map(q=>quantile(distribution,q));
  const touches = paths => paths.flatMap(x=>levels.map(q=>x>0 && x>=q));
  let matches = 0;
  const rows = [];
  const ratio = x => Number.isFinite(x) ? x.toPrecision(10) : "—";
  for (const start of [...keys].sort((a,b)=>a-b)) {
    const d = direct.get(start), c = chain.get(start);
    let correct = 0;
    if (d && c) {
      const ref = touches(moves(d.open,d.high,d.low));
      const actual = touches(moves(d.open,c.candleHigh,c.candleLow));
      correct = actual.filter((x,i)=>x===ref[i]).length;
      matches += correct;
    }
    rows.push("| "+[start,d?.n??0,ratio(c?.candleHigh),ratio(d?.high),ratio(c?.candleHigh-d?.high),
      ratio(c?.candleLow),ratio(d?.low),ratio(c?.candleLow-d?.low),correct+"/6"].join(" | ")+" |");
  }
  const total = keys.size*6;
  const checks = [
    ["Tik ≥ "+minTicks, ticks.length, ticks.length>=minTicks],
    ["Ortanca ≤ "+seconds(maxMedian)+" sn",duration(median),median<=maxMedian],
    ["En uzun aralık ≤ 6 sn",duration(max),max*SLOT_MS<=6000],
    ["İki fiyatın yaşı 0–3 sn",num(worst)+" sn",worst<=3 && Math.min(...all)>=0],
    ["Değme uyumu ≥ %95",matches+"/"+total+" (%"+num(matches*100/total)+")",total>0 && matches*100>=95*total],
  ];
  const valid = !raw.interrupted && !raw.lostTicks && !raw.lostCandles && (raw.completed ?? (raw.endedAt-raw.startedAt>=600000))
    && gaps.every(x=>x>=0) && direct.size>0;
  const lines = [
    valid && checks.every(c=>c[2]) ? "geçti" : "kaldı", "",
    "Hedef aralık "+intervalSlots+" slot ("+seconds(intervalSlots)+" sn).", "",
    ...checks.map(([label,value,ok])=>"- "+(ok?"Tuttu":"Tutmadı")+" · "+label+" · "+value),
    "", valid ? "10 dakikalık kayıt tamamlandı." : "Kayıt eksik, kesildi veya zaman sırası bozuk.",
    "Aralık %90 · "+duration(p90)+". Fiyat örneği "+samples.length+". Hata sayısı "+raw.errors.length+".",
    "Kayıp tik "+(raw.lostTicks??0)+", kayıp mum "+(raw.lostCandles??0)+".",
    "", "| Fiyat yaşı | Ortanca (sn) | En kötü (sn) |","|---|---:|---:|",
    ...[...ages,all].map((a,i)=>"| "+["BONK","PENGU","Birlikte"][i]+" | "+num(quantile(a,.5))+" | "+num(quantile(a,1))+" |"),
    "", "## 20 saniyelik mumlar", "",
    "Ham BONK/PENGU oranı. Fark program eksi doğrudan örnek. İlk ve son mum kısmi olabilir.",
    "Açılış ilk doğrudan örnektir. ±1, ±2, ±3 log eşikleri "+levels.map(ratio).join(", ")+". Eksik çift 0/6 sayılır.",
    "", "| Unix sn | Örnek | Program üst | Doğrudan üst | Δ üst | Program alt | Doğrudan alt | Δ alt | Aynı |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|---:|", ...rows, ""
  ];
  if (raw.errors.length) lines.push("Hata aşamaları · "+[...new Set(raw.errors.map(e=>e.stage))].join(", "),"");
  return lines.join("\n");
}

