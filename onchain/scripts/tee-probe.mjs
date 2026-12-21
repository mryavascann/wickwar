// Simulates unsigned start_match and checks both ProgramData and the TEE executable each run.
// Usage: node scripts/tee-probe.mjs <tee-url> --ag mainnet|devnet --so FILE [--runs N] [--sure S] [--auth] [--identity PUBKEY]
// Use https://mainnet-tee.magicblock.app for mainnet or https://devnet-tee.magicblock.app for devnet.
// With --auth, both the public and authenticated paths must agree on every run.
// Exit 0: all simulations return 102 and both accounts always match FILE.
// Exit 2: all simulations return 3005 and both accounts always match FILE.
// Exit 3: otherwise at least one simulation returns 3005 or a readable account differs from FILE.
// Exit 1: inconclusive.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Connection, PublicKey, Keypair, TransactionMessage, VersionedTransaction, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM, teeLogin } from "./e2e.mjs";
import { PROGRAM_DATA_ADDRESS, programMatches, teeProgramMatches } from "./tee-program.mjs";

export const DEFAULT_IDENTITY = "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo";
const programId = new PublicKey(PROGRAM);
const programData = new PublicKey(PROGRAM_DATA_ADDRESS);
const discriminator = createHash("sha256").update("global:start_match").digest().subarray(0, 8);
const usage = "Usage: node scripts/tee-probe.mjs <tee-url> --ag mainnet|devnet --so FILE [--runs N] [--sure S] [--auth] [--identity PUBKEY]";

function networkEndpoint(ag, endpoint) {
  if (!["mainnet", "devnet"].includes(ag) ||
      endpoint?.replace(/\/$/, "") !== `https://${ag}-tee.magicblock.app`) {
    throw new Error(usage);
  }
  return endpoint.replace(/\/$/, "");
}

export function parseProbeArgs(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    ag: { type: "string", multiple: true },
    so: { type: "string", multiple: true },
    runs: { type: "string", default: "10" },
    sure: { type: "string", default: "120" },
    auth: { type: "boolean", default: false },
    identity: { type: "string", default: DEFAULT_IDENTITY },
  } });
  const runs = Number(values.runs);
  const seconds = Number(values.sure);
  if (positionals.length !== 1 || values.ag?.length !== 1 || values.so?.length !== 1 || !values.so[0].trim() ||
      !Number.isSafeInteger(runs) || runs < 1 || values.sure.trim() === "" ||
      !Number.isFinite(seconds) || seconds < 0 || seconds * 1000 > 2_147_483_647) {
    throw new Error(usage);
  }
  const [ag] = values.ag;
  const [so] = values.so;
  return {
    endpoint: networkEndpoint(ag, positionals[0]), ag, so, runs, seconds,
    auth: values.auth, identity: new PublicKey(values.identity).toBase58(),
  };
}

function request(url, options) {
  return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(8000) });
}

async function getRpcIdentity(endpoint) {
  const response = await request(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getIdentity" }),
  });
  if (!response.ok) throw new Error("getIdentity failed");
  return (await response.json()).result?.identity;
}

async function simulate(connection) {
  try {
    const { blockhash } = await connection.getLatestBlockhash();
    const message = new TransactionMessage({
      payerKey: Keypair.generate().publicKey,
      recentBlockhash: blockhash,
      instructions: [new TransactionInstruction({ programId, keys: [], data: discriminator })],
    }).compileToV0Message();
    const { value } = await connection.simulateTransaction(new VersionedTransaction(message), {
      sigVerify: false, replaceRecentBlockhash: true,
    });
    const [index, error] = value.err?.InstructionError ?? [];
    const code = index === 0 && Number.isSafeInteger(error?.Custom) ? error.Custom : null;
    // Only log a known literal. RPC log text and error bodies can include credentials.
    const instruction = "Program log: Instruction: StartMatch";
    const logs = value.logs?.includes(instruction) ? instruction : "";
    return { code, logs };
  } catch {
    return { code: null, logs: "" };
  }
}

function errorSummary(code) {
  return code === null ? "inconclusive" : JSON.stringify({ InstructionError: [0, { Custom: code }] });
}

async function checkAccount(connection, address, compare) {
  try {
    const account = await connection.getAccountInfo(address);
    return account ? compare(account) : null;
  } catch {
    return null;
  }
}

function checkProgram(connection, binary) {
  return Promise.all([
    checkAccount(connection, programData, account => programMatches(account.data, binary)),
    checkAccount(connection, programId, account => teeProgramMatches(account, binary)),
  ]);
}

function programSummary(match) {
  if (match === null) return "UNAVAILABLE";
  return match ? "MATCH" : "DIFFERENT";
}

export async function runProbe({ endpoint, ag, so, runs, seconds, auth, identity }, {
  connection, read = readFile,
  getIdentity = getRpcIdentity, login = teeLogin, now = Date.now, sleep: wait = sleep, log = console.log,
} = {}) {
  const url = networkEndpoint(ag, endpoint);
  const binary = await read(so);
  if (!binary.length) throw new Error("Local program file is empty");
  connection ??= new Connection(url, { commitment: "processed", fetch: request, disableRetryOnRateLimit: true });

  const codes = [];
  let allProgramsMatch = true;
  let anyProgramDiffers = false;
  const delay = Math.ceil(seconds * 1000 / Math.max(1, runs - 1));
  for (let run = 1; run <= runs; run++) {
    let observed = "unavailable";
    let publicResult = { code: null, logs: "" };
    let authResult = { code: null, logs: "" };
    let authData = null, authCode = null;
    try {
      const reported = await getIdentity(url);
      if (typeof reported === "string") observed = new PublicKey(reported).toBase58();
    } catch {
      // An unavailable or malformed identity leaves the run inconclusive.
    }

    if (observed === identity) publicResult = await simulate(connection);
    const [publicData, publicCode] = await checkProgram(connection, binary);
    if (observed === identity && auth) {
      try {
        const authenticated = await login(Keypair.generate(), url, identity);
        authResult = await simulate(authenticated);
        [authData, authCode] = await checkProgram(authenticated, binary);
      } catch {
        // teeLogin validates the authenticated identity before handing back the connection.
      }
    }

    codes.push(publicResult.code);
    const matches = [publicData, publicCode];
    if (auth) {
      codes.push(authResult.code);
      matches.push(authData, authCode);
    }
    allProgramsMatch &&= matches.every(match => match === true);
    anyProgramDiffers ||= matches.includes(false);
    const authOutput = auth ? [
      "auth err", errorSummary(authResult.code), "auth logs", authResult.logs,
      "auth ProgramData", programSummary(authData), "auth TEE code", programSummary(authCode),
    ] : [];
    log(new Date(now()).toISOString(), "run", run, "err", errorSummary(publicResult.code),
      "logs", publicResult.logs, "identity", observed,
      "ProgramData", programSummary(publicData), "TEE code", programSummary(publicCode), ...authOutput);
    if (delay > 0 && (run < runs || runs === 1)) await wait(delay);
  }

  if (allProgramsMatch && codes.length && codes.every(code => code === 102)) {
    log("NEW program (102 and matching ProgramData and TEE code on every run)");
    return 0;
  }
  if (allProgramsMatch && codes.length && codes.every(code => code === 3005)) {
    log("OLD program (3005 and matching ProgramData and TEE code on every run)");
    return 2;
  }
  if (codes.includes(3005)) {
    log("OLD OR DIFFERENT program (at least one simulation returned 3005)");
    return 3;
  }
  if (anyProgramDiffers) {
    log("DIFFERENT program (at least one account differs from --so)");
    return 3;
  }
  log("UNCLEAR (insufficient evidence)", JSON.stringify(codes));
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runProbe(parseProbeArgs(process.argv.slice(2)));
  } catch {
    console.error(usage);
    process.exitCode = 1;
  }
}
