import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

const TEE = "https://devnet-tee.magicblock.app";
const VALIDATOR = "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo";
const ORACLE = "PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd";
const BONK = new PublicKey("4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss");
const PENGU = new PublicKey("4guYu7di8tSfFgt7hWntxr2v4ZJLf6yp4X8Dq7ECEbqW");
const DISCRIMINATOR = Buffer.from([234, 161, 14, 36, 172, 239, 15, 232]);
const DURATION_MS = 60_000;
const INTERVAL_MS = 250;
const RESULTS = new URL("../results/", import.meta.url);

class DiagnosticError extends Error {}

function requireValue(condition, message) {
  if (!condition) throw new DiagnosticError(message);
}

async function request(url, body) {
  const options = { redirect: "error", signal: AbortSignal.timeout(8000) };
  if (body !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  requireValue(response.ok, "TEE HTTP " + response.status);
  return response.json();
}

async function rpc(url, method, params = []) {
  const { result } = await request(url, { jsonrpc: "2.0", id: 1, method, params });
  requireValue(result, method + " failed");
  return result;
}

async function teeLogin() {
  const wallet = Keypair.generate();
  const pubkey = wallet.publicKey.toBase58();
  const { challenge } = await request(TEE + "/auth/challenge?" + new URLSearchParams({ pubkey }));
  requireValue(typeof challenge === "string" && challenge, "TEE challenge missing");
  const signature = bs58.encode(nacl.sign.detached(Buffer.from(challenge), wallet.secretKey));
  const { token } = await request(TEE + "/auth/login", { pubkey, challenge, signature });
  requireValue(typeof token === "string" && token, "TEE token missing");
  const url = TEE + "/?" + new URLSearchParams({ token });
  requireValue((await rpc(url, "getIdentity")).identity === VALIDATOR, "Unexpected TEE validator");
  return url;
}

function accountData(account, label) {
  requireValue(account?.data?.[1] === "base64", label + " account missing or unreadable");
  return Buffer.from(account.data[0], "base64");
}

export function readFeed(account, expected) {
  const label = expected.equals(BONK) ? "BONK" : "PENGU";
  const data = accountData(account, label);
  // PriceUpdateV2 with the one-byte Full variant.
  requireValue(account.owner === ORACLE, label + " owner");
  requireValue(data.length >= 133 && data.subarray(0, 8).equals(DISCRIMINATOR), label + " layout");
  requireValue(data[40] === 1, label + " verification");
  requireValue(data.subarray(41, 73).equals(expected.toBuffer()), label + " feed id");
  const price = data.readBigInt64LE(73);
  const exponent = data.readInt32LE(89);
  const publish = data.readBigInt64LE(93);
  requireValue(data.readBigUInt64LE(125) > 0n && publish > 0n, label + " timestamp or slot");
  let error;
  const decimals = Math.abs(exponent);
  if (price <= 0n || decimals > 12) {
    error = label + " price or exponent";
  } else if (price * 10n ** BigInt(12 - decimals) > (1n << 63n) - 1n) {
    error = label + " scaled price";
  }
  return { publish, price, exponent, error };
}

function abs(value) {
  return value < 0n ? -value : value;
}

export function freshPair(now, a, b) {
  return [a, b].every(publish => now - publish >= 0n && now - publish <= 3n) && abs(a - b) <= 2n;
}

function safeError(error) {
  return error instanceof DiagnosticError ? error.message : "TEE request or decoding failed";
}

async function readSample(url, elapsedMs) {
  const sample = { elapsedMs, fresh: null, errors: [] };
  try {
    const keys = [BONK, PENGU, SYSVAR_CLOCK_PUBKEY].map(key => key.toBase58());
    const { context, value } = await rpc(url, "getMultipleAccounts", [keys, {
      commitment: "confirmed", encoding: "base64",
    }]);
    requireValue(Array.isArray(value) && value.length === 3, "Unexpected account response");
    sample.slot = context?.slot;
    let now;
    try {
      const clock = accountData(value[2], "Clock");
      requireValue(clock.length >= 40, "Clock layout");
      now = clock.readBigInt64LE(32);
    } catch (error) {
      sample.errors.push(safeError(error));
    }
    sample.feeds = [BONK, PENGU].map((feed, index) => {
      try {
        const parsed = readFeed(value[index], feed);
        if (parsed.error) sample.errors.push(parsed.error);
        return parsed;
      } catch (error) {
        sample.errors.push(safeError(error));
        return null;
      }
    });
    const times = sample.feeds.map(feed => feed?.publish ?? null);
    const [a, b] = times;
    sample.ages = times.map(publish => now === undefined || publish === null ? null : now - publish);
    sample.skew = a === null || b === null ? null : abs(a - b);
    if (a !== null && b !== null && now !== undefined) {
      sample.pair = freshPair(now, a, b);
    }
    if (sample.feeds.some(feed => !feed || feed.error)) sample.fresh = false;
    else if (sample.pair !== undefined) sample.fresh = sample.pair;
    sample.deployed = sample.feeds.some(feed => feed?.exponent > 0) ? false : sample.fresh;
  } catch (error) {
    sample.errors.push(safeError(error));
  }
  return sample;
}

export function summarize(samples) {
  const fresh = samples.filter(sample => sample.fresh === true).length;
  const stale = samples.filter(sample => sample.fresh === false).length;
  let streak = 0;
  let longest = 0;
  for (const sample of samples) {
    streak = sample.fresh === false ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  return { fresh, stale, unknown: samples.length - fresh - stale, longestStale: longest * INTERVAL_MS / 1000 };
}

function ageStats(samples, index) {
  const ages = samples.map(sample => sample.ages?.[index]).filter(age => typeof age === "bigint");
  const sorted = ages.map(Number).sort((a, b) => a - b);
  if (!sorted.length) return "no data";
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return "median " + median + " s, max " + sorted.at(-1) + " s, " + sorted.length + " samples";
}

function renderReport(startedAt, samples, single = false) {
  const { fresh, stale, unknown, longestStale } = summarize(samples);
  const observed = fresh + stale;
  const rate = observed ? (100 * fresh / observed).toFixed(2) + "%" : "no data";
  const timestamps = summarize(samples.map(sample => ({ fresh: sample.pair })));
  const deployed = summarize(samples.map(sample => ({ fresh: sample.deployed })));
  const columns = samples.map(sample => [
    sample.elapsedMs.toFixed(0), sample.slot ?? "-", sample.ages?.[0] ?? "-",
    sample.ages?.[1] ?? "-", sample.skew ?? "-", sample.pair ?? "-", sample.fresh ?? "-",
    sample.deployed ?? "-",
    ...[0, 1].map(index => {
      const feed = sample.feeds?.[index];
      return feed ? String(feed.price) + " / " + feed.exponent : "-";
    }),
    sample.errors.join(", ") || "-",
  ].join(" | "));
  return [
    "# Devnet TEE price feeds",
    "",
    startedAt,
    "",
    single ? "- Single sample." : "- 60 s measurement, 250 ms target interval.",
    "- Pairs the fixed code accepts: " + fresh + "/" + observed + " (" + rate + "). Rejected: " + stale +
      ", unknown: " + unknown + ".",
    "- Pairs the previously deployed code accepts: " + deployed.fresh + "/" + (deployed.fresh + deployed.stale) + ".",
    ...(!single ? ["- Longest rejected run " + longestStale + " s (samples × 250 ms)."] : []),
    "- fresh_pair by publish time " + timestamps.fresh + "/" +
      (timestamps.fresh + timestamps.stale) +
      (single ? "." : ". Longest stale run " + timestamps.longestStale + " s."),
    "- BONK age " + ageStats(samples, 0) + ".",
    "- PENGU age " + ageStats(samples, 1) + ".",
    "",
    "| Request time (ms) | TEE slot | BONK age (s) | PENGU age (s) | Publish skew (s) | fresh_pair | Fixed code accepts | Old code accepts | BONK raw price / exp | PENGU raw price / exp | Error |",
    "| ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |",
    ...columns.map(row => "| " + row + " |"),
    "",
  ].join("\n");
}

async function main() {
  const url = await teeLogin();
  if (process.argv.includes("--once")) {
    console.log(renderReport(new Date().toISOString(), [await readSample(url, 0)], true));
    return;
  }
  const startedAt = new Date().toISOString();
  console.log("TEE connection verified. Sampling for 60 seconds.");
  const started = performance.now();
  const pending = [];
  for (let offset = 0; offset < DURATION_MS; offset += INTERVAL_MS) {
    const delay = started + offset - performance.now();
    if (delay > 0) await sleep(delay);
    pending.push(readSample(url, performance.now() - started));
  }
  await sleep(Math.max(0, started + DURATION_MS - performance.now()));
  const samples = await Promise.all(pending);
  await mkdir(RESULTS, { recursive: true });
  const name = "feeds-" + startedAt.replaceAll(":", "-") + ".md";
  await writeFile(new URL(name, RESULTS), renderReport(startedAt, samples));
  console.log("Wrote onchain/results/" + name);
  if (samples.every(sample => sample.fresh === null)) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch(error => {
    console.error(safeError(error));
    process.exitCode = 1;
  });
}
