import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import anchor from "@anchor-lang/core";
import sdk from "@magicblock-labs/ephemeral-rollups-sdk";
import {
  Connection, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  SYSVAR_INSTRUCTIONS_PUBKEY, SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";
import {
  ACCOUNT_SIZE, createInitializeAccount3Instruction,
  TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, MINT_SIZE, getAssociatedTokenAddressSync, createInitializeMint2Instruction,
  createAssociatedTokenAccountInstruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, unpackAccount,
} from "@solana/spl-token";
import bs58 from "bs58";
import nacl from "tweetnacl";

export const PROGRAM = "B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ";
const L1 = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const VALIDATOR = "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo";
const HYDRA = new PublicKey("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");
const MINIMUMS = [500_000_000, 3_000_000, 100_000, 400_000_000, 150_000, 4_000_000];
export const STAKE = MINIMUMS.slice(0, 2);
const STRATEGIES = [[1, 2, 3, 0], [-2, -1, 0, -3]];
const FUND = 25_000_000; // Per player, in lamports.
const HOST_SHARE = 1_500_000;
const CHOICE_AND_PERMISSION_RENT = 19_072;
const NO_CHOICE = 9; // engine::NONE
export const RESULTS = new URL("../results/", import.meta.url);
export const IDL = new URL("../target-out/wickwar.json", import.meta.url);
const key = kp => kp instanceof PublicKey ? kp : kp.publicKey;
const camel = name => name.replace(/_(.)/g, (_, c) => c.toUpperCase());

class RunError extends Error {}
export function requireOk(condition, message) {
  if (!condition) throw new RunError(message);
}

export const RATE_LIMIT = "RPC rate limited (429)";

// Never persist RPC error text. It can contain credentials, payloads or local paths.
export function errorLabel(error) {
  const message = typeof error === "string" ? error : error?.message;
  if (/\btoo many requests\b|^\s*429\b|\b429:\s/i.test(message) ||
      /\b(?:http(?:\/[\d.]+)?|status(?: code)?|responded with):?\s+429\b/i.test(message)) {
    return RATE_LIMIT;
  }
  if (error instanceof RunError) return error.message;
  const code = error?.logs?.join(" ").match(/custom program error: 0x[\da-f]+/i);
  return code?.[0] ?? "RPC, signing or decoding failed";
}

export async function checkDevnet(rpc) {
  requireOk(await rpc.getGenesisHash() === "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    "Expected Solana devnet genesis");
}

function request(url, opts) {
  return fetch(url, { ...opts, redirect: "error", signal: AbortSignal.timeout(8000) });
}
function connection(url) {
  return new Connection(url, { commitment: "confirmed", fetch: request });
}
export async function teeLogin(player, endpoint = TEE, expectedIdentity = VALIDATOR) {
  const base = endpoint.replace(/\/+$/, "");
  const pubkey = String(key(player));
  const response = await request(`${base}/auth/challenge?pubkey=${pubkey}`);
  requireOk(response.ok, "Challenge request failed");
  const { challenge } = await response.json();
  requireOk(typeof challenge === "string" && challenge, "Challenge missing");
  const signature = bs58.encode(nacl.sign.detached(Buffer.from(challenge), player.secretKey));
  const post = (url, body) => request(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const login = await post(base + "/auth/login", { pubkey, challenge, signature });
  requireOk(login.ok, "TEE login failed");
  const { token } = await login.json();
  requireOk(typeof token === "string" && token, "No TEE token");
  const url = base + "/?" + new URLSearchParams({ token });
  const identity = await post(url, { jsonrpc: "2.0", id: 1, method: "getIdentity" });
  requireOk(identity.ok && (await identity.json()).result?.identity === expectedIdentity, "Unexpected TEE validator");
  return connection(url);
}

// The report keeps aggregate observations without private account data.
export function privacySummary(observation) {
  const flag = value => typeof value === "boolean" ? value : null;
  const choiceVisible = flag(observation?.choiceVisible);
  const readOnlyAccepted = flag(observation?.readOnlyAccepted);
  const status = !observation ? "not-run" :
    [choiceVisible, readOnlyAccepted].includes(null) ? "inconclusive" : "observed";
  return { choiceVisible, readOnlyAccepted, status };
}

const accessDenied = error => /permission denied|access denied|not authorized to access (?:this |the )?account/i
  .test(error?.message);

export async function privacyProbe({ readOwner, readRival, readPublic, readRivalOwn, readPublicRoom, roundOpen, validPending }) {
  const observe = async read => {
    try { return await read() === null ? "hidden" : "visible"; }
    catch (error) { return accessDenied(error) ? "denied" : "inconclusive"; }
  };
  const control = async read => {
    try { return Boolean(await read()); }
    catch { return false; }
  };
  const inconclusive = {
    aReadsChoiceA: false, bReadsChoiceA: "inconclusive", publicReadsChoiceA: "inconclusive",
    bReadsChoiceB: false, publicReadsRoom: false, roundOpen: false, status: "inconclusive", passed: false,
  };
  if (!await control(roundOpen)) return inconclusive;
  const [aReadsChoiceA, bReadsChoiceA, publicReadsChoiceA, bReadsChoiceB, publicReadsRoom] = await Promise.all([
    control(async () => validPending(await readOwner())), observe(readRival), observe(readPublic),
    control(readRivalOwn), control(readPublicRoom),
  ]);
  const open = await control(roundOpen);
  const reads = [bReadsChoiceA, publicReadsChoiceA];
  const valid = open && aReadsChoiceA;
  const failed = valid && reads.includes("visible");
  const passed = valid && bReadsChoiceB && publicReadsRoom && reads.every(s => s === "hidden" || s === "denied");
  return {
    aReadsChoiceA, bReadsChoiceA, publicReadsChoiceA, bReadsChoiceB, publicReadsRoom, roundOpen: open, passed,
    status: failed ? "failed" : passed ? "passed" : "inconclusive",
  };
}

export function transactionLink(chain, signature) {
  const cluster = chain === "L1" ? "devnet" : "custom&customUrl=" + encodeURIComponent(TEE);
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}

export async function waitFor(read, ms, label, delay = 350) {
  const until = Date.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await sleep(delay);
  } while (Date.now() < until);
  throw new RunError("Timeout waiting for " + label);
}

export async function send(report, chain, rpc, label, payer, instructions, ...signers) {
  const tx = new Transaction({ feePayer: key(payer), ...(await rpc.getLatestBlockhash()) });
  tx.add(...instructions);
  tx.sign(payer, ...signers);
  const raw = tx.serialize();
  const signature = bs58.encode(tx.signature);
  const record = { chain, label, bytes: raw.length, signature, link: transactionLink(chain, signature), status: "signed" };
  report.signatures.push(record);
  const received = await rpc.sendRawTransaction(raw, { preflightCommitment: "confirmed" });
  requireOk(received === signature, "RPC returned a different signature");
  record.status = "submitted";
  await waitFor(async () => {
    const { value: [status] } = await rpc.getSignatureStatuses([signature]);
    if (status?.err) {
      record.status = "failed";
      throw new RunError("Transaction failed on " + chain);
    }
    return ["confirmed", "finalized"].includes(status?.confirmationStatus);
  }, 40_000, "confirmation", chain === "L1" ? 750 : 150);
  record.status = "confirmed";
  return signature;
}

function pda(owner, ...seeds) {
  return PublicKey.findProgramAddressSync(seeds.map(s => s instanceof PublicKey ? s.toBuffer() : Buffer.from(s)), owner)[0];
}
// Keep the index order in programs/wickwar/src/coins.rs.
export const COINS = [
  ["BONK", 5, "4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss"],
  ["PENGU", 6, "4guYu7di8tSfFgt7hWntxr2v4ZJLf6yp4X8Dq7ECEbqW"],
  ["WIF", 6, "Cy6KSY9DCcJ5HiKL3H4ir6XiSC1PczCCJj7LEe9Y8A7x"],
  ["POPCAT", 9, "AuiyyRtjbTfrnoALr48n8yzXTNYN96Q2Rrh9bBirLHdc"],
  ["FARTCOIN", 6, "CVFcoSKcJZGMDv9xJWNERXxHjs7KcT3RYBPLCHdG2Jok"],
  ["MEW", 5, "2rJdmzvSY6AAH5DvE2rXsMtg8nfLkuwTmGz9eMTGu6BM"],
].map(([name, decimals, feed], i) => ({
  name: "d" + name, decimals, feed: new PublicKey(feed), mint: pda(new PublicKey(PROGRAM), "test_mint", [i]),
}));
const PERIOD = 900;
export const claimTime = week => (week + 1) * PERIOD + 60;

const MAINNET_LEGACY_PAIR = ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv"];
export function periodAccounts({ a, b, mintA, mintB }, createdAt, result, ag = "devnet") {
  // Devnet counts a wallet pair once per period, mainnet once per UTC day.
  const day = Math.floor(Number(createdAt) / (ag === "mainnet" ? 86400 : PERIOD));
  const program = new PublicKey(PROGRAM);
  const winner = result === 2 ? b : a;
  const [mintLo, mintHi] = [mintA, mintB].sort((x, y) => x.toBuffer().compare(y.toBuffer()));
  const wallets = [a, b].map(k => k.toBuffer()).sort(Buffer.compare);
  const le = n => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigInt64LE(BigInt(n));
    return bytes;
  };
  const week = le(Math.floor(Number(createdAt) / (ag === "mainnet" ? 604800 : PERIOD)));
  // funds::pool_pair_seed retains the legacy seeds for disposable and BONK/PENGU markets.
  const scoped = ag === "mainnet" ? ![mintA, mintB].every(m => MAINNET_LEGACY_PAIR.includes(String(m))) :
    COINS.slice(2).some(c => c.mint.equals(mintA) || c.mint.equals(mintB));
  const seeds = scoped ? [mintLo, mintHi] : [];
  const pool = mint => pda(program, "pool", week, ...seeds, mint);
  const player = pda(program, "player", week, mintLo, mintHi, winner);
  return {
    mintLo, mintHi, player, record: player,
    poolA: pool(mintA), poolB: pool(mintB), poolLo: pool(mintLo), poolHi: pool(mintHi),
    ataLo: getAssociatedTokenAddressSync(mintLo, winner), ataHi: getAssociatedTokenAddressSync(mintHi, winner),
    league: pda(program, "league", week, mintLo, mintHi),
    pair: pda(program, "pair", ...wallets, le(day)),
  };
}
export function matchAccounts(room, crank, { legacy = false } = {}) {
  const ownerProgram = new PublicKey(PROGRAM);
  const seeds = legacy ? ["choice", room] : ["choice", room, crank];
  const choiceA = pda(ownerProgram, ...seeds, [0]);
  const choiceB = pda(ownerProgram, ...seeds, [1]);
  return {
    crank, choiceA, choiceB,
    permissionA: sdk.permissionPdaFromAccount(choiceA), permissionB: sdk.permissionPdaFromAccount(choiceB),
  };
}

function prepareStart(acc) {
  const seed = randomBytes(32);
  Object.assign(acc, matchAccounts(acc.room, pda(HYDRA, "crank", acc.room, seed)));
  return [...seed];
}

export function startInstruction(ix, acc) {
  return ix("start_match", [prepareStart(acc)], { payer: acc.a });
}

export function addresses(keys, pair = [0, 1]) {
  const ownerProgram = new PublicKey(PROGRAM);
  const [a, b, mintA, mintB, sessionA, sessionB, payer] = keys.map(key);
  const room = pda(ownerProgram, "room", a, sessionA);
  const aa = getAssociatedTokenAddressSync(mintA, a);
  const bb = getAssociatedTokenAddressSync(mintB, b);
  const accounts = {
    a, b, payer, mintA, mintB, sessionA, sessionB, room, aa, bb,
    ab: getAssociatedTokenAddressSync(mintB, a), ba: getAssociatedTokenAddressSync(mintA, b),
    sourceA: aa, sourceB: bb,
    vaultA: pda(ownerProgram, "vault", room, [0]), vaultB: pda(ownerProgram, "vault", room, [1]),
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    ...periodAccounts({ a, b, mintA, mintB }, Date.now() / 1000),
    ownerProgram, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    ...matchAccounts(room, PublicKey.default), hydraProgram: HYDRA,
    magicProgram: sdk.MAGIC_PROGRAM_ID, magicContext: sdk.MAGIC_CONTEXT_ID,
    vault: sdk.EPHEMERAL_VAULT_ID, instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
    validator: new PublicKey(VALIDATOR), delegationProgram: sdk.DELEGATION_PROGRAM_ID,
    magicFeeVault: sdk.magicFeeVaultPdaFromValidator(new PublicKey(VALIDATOR)),
    permissionProgram: sdk.PERMISSION_PROGRAM_ID,
    feedA: COINS[Math.min(...pair)].feed,
    feedB: COINS[Math.max(...pair)].feed,
  };
  accounts.bufferRoom = sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(room, ownerProgram);
  accounts.delegationRecordRoom = sdk.delegationRecordPdaFromDelegatedAccount(room);
  accounts.delegationMetadataRoom = sdk.delegationMetadataPdaFromDelegatedAccount(room);
  return accounts;
}

const instructions = Object.fromEntries(Object.entries({
  create_room: "a room mintA mintB sourceA vaultA tokenProgram systemProgram",
  join_room: "b room mintB sourceB vaultB tokenProgram systemProgram",
  cancel_room: "a room vaultA sourceA tokenProgram",
  delegate_match: "payer room bufferRoom delegationRecordRoom delegationMetadataRoom ownerProgram delegationProgram systemProgram",
  get_ready: "signer room",
  start_match: "payer room choiceA choiceB crank vault magicProgram hydraProgram permissionA permissionB permissionProgram",
  choose: "signer room choice",
  tick: "room choiceA choiceB instructionsSysvar feedA feedB crank vault magicProgram hydraProgram magicContext magicFeeVault permissionA permissionB permissionProgram",
  expire: "room",
  finish: "payer room choiceA choiceB crank vault magicProgram hydraProgram magicContext magicFeeVault permissionA permissionB permissionProgram",
  settle: "payer room vaultA vaultB mintA mintB aa ab ba bb poolA poolB league pair a b player tokenProgram systemProgram",
  claim: "player mintLo mintHi league record poolLo poolHi ataLo ataHi tokenProgram associatedTokenProgram systemProgram",
}).map(([name, fields]) => [name, fields.split(" ")]));

export function builder(program, accounts) {
  for (const [name, expected] of Object.entries(instructions)) {
    const ix = program.idl.instructions.find(i => i.name === camel(name));
    requireOk(ix && isDeepStrictEqual(ix.accounts.map(a => a.name).sort(), [...expected].sort()),
      "IDL account mismatch for " + name);
  }
  return (name, args = [], overrides = {}) => {
    const fields = instructions[name].map(n => [n, overrides[n] ?? accounts[n]]);
    return program.methods[camel(name)](...args).accountsStrict(Object.fromEntries(fields)).instruction();
  };
}

export async function validatePlan(plan, idl) {
  requireOk(idl.address === PROGRAM, "IDL program mismatch");
  // Support the previous local IDL until the next build.
  if (idl.instructions.find(i => i.name === "start_match")?.args.length === 0) {
    idl = structuredClone(idl);
    idl.instructions.find(i => i.name === "start_match").args = [{ name: "seed", type: { array: ["u8", 32] } }];
    plan.warning = "Local IDL predates start_match(seed). Using the 32-byte argument in memory.";
  }
  const program = new anchor.Program(idl, { connection: connection(L1) });
  const acc = plan.accounts;
  const ix = builder(program, acc);
  const args = {
    create_room: [plan.stake.map(n => new anchor.BN(n)), acc.sessionA],
    join_room: [acc.sessionB], start_match: [prepareStart(acc)], choose: [-1], claim: [new anchor.BN(0)],
  };
  plan.transactionBytes = {};
  for (const name of Object.keys(instructions)) {
    const tee = ["get_ready", "start_match", "choose", "finish"].includes(name);
    const feePayer = tee || name === "cancel_room" || name === "claim" ? acc.a : acc.payer;
    const instruction = await ix(name, args[name], {
      payer: feePayer, signer: acc.sessionA, choice: acc.choiceA,
      ...(name === "claim" ? { player: acc.a } : {}),
    });
    // Model a budget instruction and all signature slots, with a dummy blockhash.
    // The Hydra Trigger itself is appended by the network, outside this estimate.
    const tx = new Transaction({ feePayer, recentBlockhash: PROGRAM });
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), instruction);
    plan.transactionBytes[name] = tx.serialize({
      requireAllSignatures: false, verifySignatures: false,
    }).length;
  }
  if (plan.pair) {
    const tx = new Transaction({ feePayer: acc.payer, recentBlockhash: PROGRAM });
    tx.add(...pairFunding(acc, plan.pair));
    plan.transactionBytes.pairFunding = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
  }
  return program;
}

// The local IDL omits the devnet-only faucet. Encode global:faucet + index (u8)
// with the account order and privileges in drip::Faucet.
export function pairFunding(c, pair) {
  const ata = (address, owner, mint) =>
    createAssociatedTokenAccountIdempotentInstruction(c.payer, address, owner, mint);
  const faucet = (caller, mint, destination, index) => new TransactionInstruction({
    programId: c.ownerProgram,
    keys: [
      { pubkey: caller, isSigner: true, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: c.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0, 98, 59, 30, 144, 142, 113, 12, index]),
  });
  return [
    ata(c.aa, c.a, c.mintA), ata(c.ab, c.a, c.mintB),
    ata(c.ba, c.b, c.mintA), ata(c.bb, c.b, c.mintB),
    faucet(c.a, c.mintA, c.aa, pair[0]), faucet(c.b, c.mintB, c.bb, pair[1]),
  ];
}

export async function fund(rpc, report, payer, mints, players = []) {
  const { a, b, aa, ab, ba, bb } = report.accounts;
  const ix = [a, b].map(toPubkey => SystemProgram.transfer({ fromPubkey: key(payer), toPubkey, lamports: FUND }));
  await send(report, "L1", rpc, "fund players", payer, ix);
  if (report.pair) {
    await send(report, "L1", rpc, "pair faucets", payer, pairFunding(report.accounts, report.pair), ...players);
    return;
  }
  const lamports = await rpc.getMinimumBalanceForRentExemption(MINT_SIZE);
  for (const [i, mint] of mints.entries()) {
    const token = key(mint);
    const [ataA, ataB] = i ? [ab, bb] : [aa, ba];
    await send(report, "L1", rpc, i ? "dPENGU" : "dBONK", payer, [
      SystemProgram.createAccount({ fromPubkey: key(payer), newAccountPubkey: token,
        space: MINT_SIZE, lamports, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(token, i ? 6 : 5, key(payer), null),
      createAssociatedTokenAccountInstruction(key(payer), ataA, a, token),
      createAssociatedTokenAccountInstruction(key(payer), ataB, b, token),
      createMintToInstruction(token, i ? bb : aa, key(payer), STAKE[i]),
    ], mint);
  }
}

export async function settlementAccounts(rpc, acc, result) {
  const loser = result === 1 ? acc.b : result === 2 ? acc.a : undefined;
  const names = ["aa", "ab", "ba", "bb"];
  const infos = await rpc.getMultipleAccountsInfo(names.map(n => acc[n]));
  const destinations = {}, replacements = [], missing = [];
  let rent;
  for (const [i, name] of names.entries()) {
    const address = acc[name], owner = i < 2 ? acc.a : acc.b, mint = i % 2 ? acc.mintB : acc.mintA;
    const info = infos[i];
    destinations[name] = address;
    if (!info || (!info.data.length && info.owner.equals(SystemProgram.programId))) {
      missing.push({ owner, item: createAssociatedTokenAccountIdempotentInstruction(acc.payer, address, owner, mint) });
      continue;
    }
    const account = info.owner.equals(TOKEN_PROGRAM_ID) && info.data.length === ACCOUNT_SIZE && unpackAccount(address, info);
    if (account && account.isInitialized && !account.isFrozen && account.owner.equals(owner)
      && account.mint.equals(mint) && !account.delegate && !account.closeAuthority) continue;
    rent ??= await rpc.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
    const fresh = Keypair.generate();
    destinations[name] = fresh.publicKey;
    replacements.push({ owner, signer: fresh, instructions: [
      SystemProgram.createAccount({ fromPubkey: acc.payer, newAccountPubkey: fresh.publicKey,
        lamports: rent, space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(fresh.publicKey, mint, owner),
    ] });
  }
  // Two replacements fit only without ATA instructions. Keep all loser setup atomic.
  const instructions = [];
  const prepare = { instructions: [], signers: [] };
  for (const { owner, item } of missing) {
    if (replacements.length >= 2 && !loser?.equals(owner)) prepare.instructions.push(item);
    else instructions.push(item);
  }
  const limit = instructions.length ? 1 : 2;
  while (replacements.length > limit) {
    const index = replacements.findIndex(r => !loser?.equals(r.owner));
    requireOk(index >= 0, "Cannot fit losing recipients in the 1232-byte settlement packet");
    const [entry] = replacements.splice(index, 1);
    prepare.instructions.push(...entry.instructions);
    prepare.signers.push(entry.signer);
  }
  instructions.push(...replacements.flatMap(r => r.instructions));
  return { prepare, instructions, signers: replacements.map(r => r.signer), destinations };
}

export async function balances(rpc, acc) {
  const names = ["aa", "ab", "ba", "bb", "vaultA", "vaultB", "poolA", "poolB", "a", "b", "payer"];
  const data = await rpc.getMultipleAccountsInfo(names.map(k => acc[k]));
  const values = data.slice(0, 8).map((entry, i) => {
    requireOk(entry || i >= 4, "Player token account missing");
    return entry ? unpackAccount(acc[names[i]], entry).amount.toString() : "0";
  });
  return { a: values.slice(0, 2), b: values.slice(2, 4), vaults: values.slice(4, 6),
    pools: values.slice(6), lamports: data.slice(8).map(x => x?.lamports ?? 0) };
}

export function checkRoomFunding(lamports, rent) {
  // Hydra 0.2.2 crank header, serialized scheduled_tick and ephemeral account overhead.
  const crankBytes = 120 + 2 + 33 * instructions.tick.length + 32 + 2 + 8;
  const tickBudget = 1_000_000 + (crankBytes + 60) * 32;
  requireOk(lamports === rent + tickBudget + CHOICE_AND_PERMISSION_RENT + HOST_SHARE, "Unexpected room funding before delegation");
}

export function delegationBalances({ transaction, meta }, { payer, room }) {
  const delta = key => {
    const index = transaction.message.accountKeys.findIndex(k => k.equals(key));
    requireOk(index >= 0 && meta && !meta.err, "Missing delegation balances");
    return meta.postBalances[index] - meta.preBalances[index];
  };
  const hostShareLamports = -delta(room);
  requireOk(hostShareLamports === HOST_SHARE, "Unexpected host share at delegation");
  const payerDeltaLamports = delta(payer);
  return { payerDeltaLamports, hostShareLamports, payerDeltaWithoutShareLamports: payerDeltaLamports - hostShareLamports };
}

export function checkPayout(before, after, winner, stake = [before.a[0], before.b[1]]) {
  const [a, b] = stake.map(BigInt);
  const fee = n => n * 3n / 100n;
  const delta = {
    A: [0n, b - fee(b), 0n, -b, 0n, fee(b)],
    B: [-a, 0n, a - fee(a), 0n, fee(a), 0n],
    refund: [0n, 0n, 0n, 0n, 0n, 0n],
  }[winner];
  const prior = [...before.a, ...before.b, ...(before.pools ?? [0, 0])];
  const expected = delta && prior.map((n, i) => String(BigInt(n) + delta[i]));
  const actual = [...after.a, ...after.b, ...after.pools, ...after.vaults];
  requireOk(expected && isDeepStrictEqual(actual, [...expected, "0", "0"]), "Unexpected payout");
}

export function checkClosed(accounts) {
  requireOk(accounts.every(info => info === null), "Account still open");
}

export function checkReplay({ err, logs }) {
  requireOk(err?.InstructionError?.[1]?.Custom === 3012 &&
    logs?.some(line => line.includes("account: record. Error Code: AccountNotInitialized.")),
  "Replay did not fail on the closed record");
}

// League::share weights only the leading mint(s). Frozen pots are in mint byte order.
export function claimShare(league, record, pools, reversed) {
  const wins = league.wins.map(BigInt);
  const leaders = [0, 1].filter(i => wins[i] >= wins[1 - i]);
  const sum = counts => leaders.reduce((total, i) => total + BigInt(counts[i]), 0n);
  const total = sum(wins);
  requireOk(total > 0n, "No league wins");
  const pot = league.snapshot ? [...league.pot] : pools;
  if (league.snapshot && reversed) pot.reverse();
  return pot.map(n => BigInt(n) * sum(record.wins) / total);
}

export function checkClaim(before, after, winner, share = before.pools.map(BigInt)) {
  requireOk(["A", "B"].includes(winner), "Claim requires a decisive match");
  for (const side of ["a", "b"]) {
    const expected = before[side].map((amount, i) =>
      String(BigInt(amount) + (side === winner.toLowerCase() ? share[i] : 0n)));
    requireOk(isDeepStrictEqual(after[side], expected), "Unexpected claim payout");
  }
  const remaining = before.pools.map((n, i) => String(BigInt(n) - share[i]));
  requireOk(isDeepStrictEqual(after.pools, remaining), "Unexpected remaining pool");
}

export function decode(program, type, account) {
  requireOk(account?.owner.equals(program.programId), "Unexpected account owner");
  return program.coder.accounts.decode(type, account.data);
}

// F is a validated fresh pair. S includes failed feed validation.
export function tickFreshness({ tickCount, freshBits }) {
  if (tickCount == null || !freshBits) return null;
  let ticks = "", fresh = 0;
  for (let i = 0; i < tickCount; i++) {
    const valid = (freshBits[i >> 3] >> (i & 7)) & 1;
    ticks += valid ? "F" : "S";
    fresh += valid;
  }
  return { fresh, stale: tickCount - fresh, ticks };
}

export function canFinish(state, now, doneForMs) {
  if (state.phase === 3) return doneForMs >= 10_000;
  if (state.phase === 12) return Number(now) >= Number(state.createdAt) + 180;
  return [1, 2, 4].includes(state.phase) && Number(now) > Number(state.game.lastTime) + 15;
}

// Y-2: can the rival learn a pending choice? Runs after the host has chosen
// and before the guest chooses. Only booleans, labels and trimmed errors are
// stored, never account data.
// PROBE is a devnet-only program that returns the first 64 bytes of account 0.
export async function leakProbe(report, program, ix, acc, tee, keys, probeProgram) {
  const [a, b, , , , sessionB] = keys;
  const obs = { choiceVisible: null, readOnlyAccepted: null };
  const details = {};
  const sigA = report.signatures.find(s => s.label === "choose A #1")?.signature;
  const trim = e => accessDenied(e) ? "access denied" : errorLabel(e);
  try {
    const listed = await tee[1].getSignaturesForAddress(acc.room, { limit: 50 });
    details.rivalListsChooseA = Boolean(sigA && listed.some(x => x.signature === sigA));
  } catch (e) { details.listError = trim(e); }
  try {
    const tx = sigA && await tee[1].getTransaction(sigA, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!sigA) details.choiceNote = "no choose A signature";
    else if (!tx) obs.choiceVisible = false;
    else {
      const msg = tx.transaction.message;
      const keysList = msg.staticAccountKeys ?? msg.accountKeys;
      const line = STRATEGIES[0][0] & 0xff;
      obs.choiceVisible = msg.compiledInstructions.some(i =>
        keysList[i.programIdIndex].equals(program.programId) && i.data.length >= 9 && i.data[8] === line);
      details.rivalSeesTransaction = true;
    }
  } catch (e) {
    if (accessDenied(e)) obs.choiceVisible = false;
    details.choiceError = trim(e);
  }
  // The rival's own transaction lists the private account read-only. An
  // instruction-level error means the validator loaded the account and ran it.
  const simulate = async (instruction, conn = tee[1], payer = b) => {
    const tx = new Transaction({ feePayer: key(payer), ...(await conn.getLatestBlockhash()) }).add(instruction);
    tx.sign(payer, ...(instruction.keys.some(k => k.isSigner && k.pubkey.equals(key(sessionB))) ? [sessionB] : []));
    return (await conn.simulateTransaction(tx)).value;
  };
  try {
    const probeIx = await ix("get_ready", [], { signer: acc.sessionB });
    probeIx.keys.push({ pubkey: acc.choiceA, isSigner: false, isWritable: false });
    const sim = await simulate(probeIx);
    obs.readOnlyAccepted = !sim.err || Boolean(sim.err?.InstructionError);
    details.readOnlyError = sim.err ? JSON.stringify(sim.err).slice(0, 160) : null;
  } catch (e) {
    if (accessDenied(e)) obs.readOnlyAccepted = false;
    details.readOnlyError = trim(e);
  }
  // Run the probe program over a choice account and compare what it returns
  // with a read by someone allowed to see it. The two controls run the same
  // probe where access is permitted, and the last one over the public room,
  // so a refusal of the rival can be told apart from a probe program that the
  // TEE will not run at all.
  const view = async (name, account, conn, payer, reference) => {
    try {
      const own = await reference.getAccountInfo(account);
      const sim = await simulate(new TransactionInstruction({
        programId: probeProgram, keys: [{ pubkey: account, isSigner: false, isWritable: false }], data: Buffer.alloc(0),
      }), conn, payer);
      const got = sim.returnData?.data?.[0] ? Buffer.from(sim.returnData.data[0], "base64") : null;
      const want = own ? Buffer.from(own.data).subarray(0, 64) : null;
      details[name] = sim.err ? "refused" : !got ? "no-return-data" :
        want && got.equals(want) ? "same-bytes" : got.every(x => x === 0) ? "zeroed" : "different";
      if (sim.err) details[name + "Error"] = JSON.stringify(sim.err).slice(0, 160);
    } catch (e) {
      details[name] = accessDenied(e) ? "denied" : "error";
      details[name + "Error"] = trim(e);
    }
  };
  if (probeProgram) {
    await view("rivalProgram", acc.choiceA, tee[1], b, tee[0]);
    if (acc.choiceB) await view("rivalOwnProgram", acc.choiceB, tee[1], b, tee[1]);
    if (a) await view("hostProgram", acc.choiceA, tee[0], a, tee[0]);
    await view("openProgram", acc.room, tee[1], b, tee[1]);
  }
  return { ...privacySummary(obs), ...details };
}

async function match(report, program, ix, keys, l1, tee, privacyReaders, finish, probeProgram) {
  const acc = report.accounts;
  const [a, b, , , sessionA, sessionB] = keys;
  const read = async () => {
    const account = await tee[0].getAccountInfo(acc.room);
    return account?.owner.equals(program.programId) && decode(program, "room", account);
  };
  report.stage = "TEE delegation";
  await waitFor(async () => (await read())?.phase === 12, 45_000, "delegation");
  // Confirm both independent Ready transactions before creating the crank.
  report.stage = "get_ready";
  await send(report, "TEE", tee[1], "get_ready B", b,
    [await ix("get_ready", [], { signer: acc.sessionB })], sessionB);
  await send(report, "TEE", tee[0], "get_ready A", a,
    [await ix("get_ready", [], { signer: acc.sessionA })], sessionA);
  await waitFor(async () => (await read())?.ready === 3, 15_000, "both ready");
  report.stage = "start_match";
  await send(report, "TEE", tee[0], "start_match", a, [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), await startInstruction(ix, acc),
  ]);
  await checkChoicesAbsentOnL1(l1, acc);

  report.stage = "play";
  let next = 0;
  let doneAt;
  await waitFor(async () => {
    const room = await read();
    if (!room || room.phase === 3) {
      if ((await l1.getAccountInfo(acc.room))?.owner.equals(program.programId)) return true;
      doneAt ??= Date.now();
      if (room && canFinish(room, 0, Date.now() - doneAt)) {
        await finish();
        return true;
      }
      await sleep(900);
      return false;
    }
    if (room.phase !== 1 || room.game.round !== next || next >= 4) return false;
    // Each round opens with a short intro; the engine refuses picks before its start slot and time.
    if (BigInt(await tee[0].getSlot("confirmed")) < BigInt(String(room.game.startSlot)) ||
      Date.now() / 1000 < Number(String(room.game.startTime)) + 0.5) return false;
    const pick = async i => {
      const session = i ? sessionB : sessionA;
      const choice = i ? acc.choiceB : acc.choiceA;
      const choose = await ix("choose", [STRATEGIES[i][next]], { signer: key(session), choice });
      // The wallet pays, the session authorizes only this instruction.
      await send(report, "TEE", tee[i], "choose " + (i ? "B" : "A") + " #" + (next + 1),
        i ? b : a, [choose], session);
    };
    if (next === 0) {
      // Probe after the host's pick confirms and before the guest submits a choice.
      await pick(0);
      report.stage = "privacy";
      const [owner, rival, anonymous] = privacyReaders;
      const sameSelection = state => state.phase === 1 && state.game.round === 0
        && String(state.game.startSlot) === String(room.game.startSlot)
        && String(state.game.startTime) === String(room.game.startTime);
      const roundOpen = async () => {
        const [roomAccount, clock] = await owner.getMultipleAccountsInfo([acc.room, SYSVAR_CLOCK_PUBKEY]);
        const state = decode(program, "room", roomAccount);
        if (!sameSelection(state)) return false;
        const slot = clock.data.readBigUInt64LE(0) - BigInt(String(state.game.startSlot));
        const seconds = clock.data.readBigInt64LE(32) - BigInt(String(state.game.startTime));
        // The engine expires selection only once both limits are reached.
        return slot >= 0n && seconds >= 0n && (slot < 800n || seconds < 8n);
      };
      [report.privacy, report.additionalPrivacy] = await Promise.all([
        Promise.race([
          privacyProbe({
            roundOpen,
            readOwner: async () => decode(program, "choice", await owner.getAccountInfo(acc.choiceA)),
            readRival: () => rival.getAccountInfo(acc.choiceA),
            readPublic: () => anonymous.getAccountInfo(acc.choiceA),
            readRivalOwn: async () => {
              const choice = decode(program, "choice", await rival.getAccountInfo(acc.choiceB));
              return choice.player.equals(acc.b) && choice.seat === 1 && choice.pending === NO_CHOICE;
            },
            readPublicRoom: async () => sameSelection(decode(program, "room", await anonymous.getAccountInfo(acc.room))),
            validPending: choice => choice.player.equals(acc.a) && choice.seat === 0 && choice.pending === STRATEGIES[0][0],
          }),
          sleep(4000).then(() => ({ status: "inconclusive", passed: false, reason: "timeout" })),
        ]),
        Promise.race([
          leakProbe(report, program, ix, acc, tee, keys, probeProgram),
          sleep(4000).then(() => ({ ...privacySummary(), status: "timeout" })),
        ]),
      ]);
      requireOk(report.privacy.passed, "Pending choice privacy " + report.privacy.status);
      requireOk(report.additionalPrivacy.choiceVisible !== true && report.additionalPrivacy.rivalProgram !== "same-bytes",
        "Pending choice exposed through TEE transaction or simulation");
      report.stage = "play";
      await pick(1);
    } else {
      const turns = await Promise.allSettled([0, 1].map(pick));
      for (const result of turns) if (result.status === "rejected") throw result.reason;
    }
    report.roundsSubmitted = ++next;
    return false;
  }, 160_000, "Hydra completion and return to L1");
}

// Anchor's BN.toJSON() uses hex strings. Keep slot, time and price values decimal.
function reportJSON(report) {
  return JSON.stringify(report, function (field, value) {
    return anchor.BN.isBN(this[field]) ? this[field].toString(10) : value;
  }, 2);
}

async function writeReport(report) {
  const { signatures, ...summary } = report;
  const base = "e2e-" + report.startedAt.replaceAll(":", "-");
  const lines = [
    "# WickWar devnet", "",
    report.pair ? "Token arrays use raw units in " + report.pair.map(i => COINS[i].name).join(", ") +
      " order. Lamports use A, B, payer order." :
    "Token arrays use raw units in dBONK, dPENGU order. Lamports use A, B, payer order.",
    "TEE links use the public RPC address without a token. Private transactions may require login.", "",
    "| Network | Step | Status | Signature |", "|---|---|---|---|",
    ...signatures.map(s => `| ${s.chain} | ${s.label} | ${s.status} | [${s.signature}](${s.link}) |`),
    "", "Tick order: F = fresh pair, S = stale or invalid feed.\n\n## Result", "", "```json", reportJSON(summary), "```", "",
  ];
  await writeFile(new URL(base + ".json", RESULTS), reportJSON(report) + "\n");
  await writeFile(new URL(base + ".md", RESULTS), lines.join("\n"));
  console.log("results/" + base + ".{json,md}");
}


export function finishPrivileges(instruction, acc, live) {
  for (const key of [acc.crank, acc.choiceA, acc.choiceB, acc.permissionA, acc.permissionB])
    instruction.keys.find(meta => meta.pubkey.equals(key)).isWritable = live;
}

async function checkChoicesAbsentOnL1(l1, acc) {
  const accounts = await l1.getMultipleAccountsInfo([acc.choiceA, acc.choiceB, acc.permissionA, acc.permissionB]);
  requireOk(accounts.every(info => info === null), "Choice or permission exists on L1");
}

async function run(keys, plan, program, l1) {
  const [a, b, mintA, mintB, sessionA, sessionB, payer] = keys;
  const acc = plan.accounts;
  const ix = builder(program, acc);
  const report = {
    startedAt: new Date().toISOString(), accounts: acc, stake: plan.stake,
    ...(plan.pair && { pair: plan.pair }),
    additionalPrivacy: privacySummary(),
    signatures: [], stage: "preflight", roundsSubmitted: 0, passed: false,
  };
  const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 });
  const room = async () => decode(program, "room", await l1.getAccountInfo(acc.room));
  const restored = async () => (await l1.getAccountInfo(acc.room))?.owner.equals(program.programId);
  const settle = async () => {
    // Settlement closes the room. Preserve the final L1 game before submitting.
    const result = await room();
    report.week = Math.floor(Number(result.createdAt) / PERIOD);
    Object.assign(acc, periodAccounts(acc, result.createdAt, result.game.result));
    report.invalid_reason = result.game.invalidReason ?? null;
    report.tickFreshness = tickFreshness(result.game);
    report.room = { phase: result.phase, game: result.game };
    report.outcome = [null, "A", "B", "refund", "refund"][result.game.result];
    if (plan.pair) {
      const pools = [acc.poolA, acc.poolB];
      report.poolsBeforeSettle = (await l1.getMultipleAccountsInfo(pools))
        .map((info, i) => info ? unpackAccount(pools[i], info).amount.toString() : "0");
    }
    const payout = await settlementAccounts(l1, acc, result.game.result);
    const { prepare, destinations } = payout;
    const settlement = [budget, ...payout.instructions, await ix("settle", [], destinations)];
    // Check both packet sizes before paying rent for preparation.
    for (const items of [prepare.instructions, settlement]) {
      if (items.length) new Transaction({ feePayer: key(payer), recentBlockhash: PublicKey.default.toBase58() })
        .add(...items).serialize({ requireAllSignatures: false, verifySignatures: false });
    }
    if (prepare.instructions.length) {
      await send(report, "L1", l1, "prepare recipients", payer, prepare.instructions, ...prepare.signers);
    }
    report.destinations = destinations;
    await send(report, "L1", l1, "settle", payer, settlement, ...payout.signers);
    checkClosed(await l1.getMultipleAccountsInfo([acc.room, acc.vaultA, acc.vaultB]));
    report.room.settled = true;
    report.after = await balances(l1, { ...acc, ...destinations });
    const prior = plan.pair ? { ...report.before, pools: report.poolsBeforeSettle } : report.before;
    checkPayout(prior, report.after, report.outcome, plan.stake);
  };

  const claim = async () => {
    report.stage = "claim eligibility";
    requireOk(["A", "B"].includes(report.outcome), "Claim requires a decisive match");
    const winner = report.outcome === "A" ? a : b;
    report.claimAt = claimTime(report.week);
    await waitFor(async () => {
      const clock = await l1.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
      const remaining = report.claimAt - Number(clock.data.readBigInt64LE(32));
      if (remaining <= 0) return true;
      await sleep(Math.min(remaining, 60) * 1000);
      return false;
    }, (PERIOD + 120) * 1000, "claim eligibility");
    report.stage = "claim";
    let beforeClaim = report.after;
    let share;
    if (plan.pair) {
      beforeClaim = report.beforeClaim = await balances(l1, acc);
      const [league, record] = await l1.getMultipleAccountsInfo([acc.league, acc.record]);
      share = claimShare(decode(program, "league", league), decode(program, "player", record),
        beforeClaim.pools, acc.mintA.equals(acc.mintHi));
    }
    const instruction = await ix("claim", [new anchor.BN(report.week)], { player: key(winner) });
    await send(report, "L1", l1, "claim", winner, [budget, instruction]);
    checkClosed([await l1.getAccountInfo(acc.record)]);
    report.afterClaim = await balances(l1, acc);
    checkClaim(beforeClaim, report.afterClaim, report.outcome, share);
    // Different budget avoids duplicate-signature rejection. Never broadcast a second claim.
    report.stage = "simulate claim replay";
    const replay = new Transaction({ feePayer: key(winner) }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 799_999 }), instruction);
    checkReplay((await l1.simulateTransaction(replay)).value);
    report.replayRejected = true;
  };

  let opened = false;
  let tee;
  const finish = async () => {
    const state = decode(program, "room", await tee[0].getAccountInfo(acc.room));
    const accounts = matchAccounts(acc.room, state.crank);
    const instruction = await ix("finish", [], { payer: acc.a, ...accounts });
    finishPrivileges(instruction, accounts, !state.crank.equals(PublicKey.default));
    await send(report, "TEE", tee[0], "finish", a, [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), instruction,
    ]);
  };
  async function recover() {
    const info = await l1.getAccountInfo(acc.room);
    if (!info) return "Room not found";
    if (info.owner.equals(sdk.DELEGATION_PROGRAM_ID)) {
      report.recovery.push("Waiting for automatic return or finish timeout");
      let doneAt;
      await waitFor(async () => {
        if (await restored()) return true;
        const accounts = await tee[0].getMultipleAccountsInfo([acc.room, SYSVAR_CLOCK_PUBKEY]);
        if (!accounts[0]?.owner.equals(program.programId)) return false;
        const state = decode(program, "room", accounts[0]);
        const now = accounts[1].data.readBigInt64LE(32);
        if (state.phase === 3) doneAt ??= Date.now();
        if (!canFinish(state, now, Date.now() - doneAt)) return false;
        await finish();
        return true;
      }, 220_000, "finish", 3000);
      await waitFor(restored, 90_000, "return to L1", 2000);
    }
    const state = await room();
    if (state.phase === 10) {
      report.recovery.push("cancel_room");
      await send(report, "L1", l1, "cancel_room", a, [await ix("cancel_room")]);
      checkClosed(await l1.getMultipleAccountsInfo([acc.room, acc.vaultA]));
      report.after = await balances(l1, acc);
      // A cancelled room never touches the shared pools.
      const prior = plan.pair ? { ...report.before, pools: report.after.pools } : report.before;
      checkPayout(prior, report.after, "refund", plan.stake);
      return "Cancelled and refunded";
    }
    if (state.phase === 11) {
      report.recovery.push("Waiting for expire");
      await waitFor(async () => {
        const clock = await l1.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
        return clock.data.readBigInt64LE(32) >= BigInt(state.createdAt.toString()) + 120n;
      }, 160_000, "expiry", 3000);
      await send(report, "L1", l1, "expire", payer, [await ix("expire")]);
    }
    report.recovery.push("settle");
    await settle();
    return "Settled with outcome " + report.outcome;
  }

  await mkdir(RESULTS, { recursive: true });
  try {
    requireOk((await l1.getAccountInfo(program.programId))?.executable, "No devnet executable");
    report.stage = "login";
    const clients = await Promise.all([a, b, sessionA, sessionB].map(player => teeLogin(player)));
    tee = clients.slice(0, 2);
    const privacyReaders = [...clients.slice(2), connection(TEE)];
    report.stage = "fund";
    await fund(l1, report, payer, [mintA, mintB], [a, b]);
    report.before = await balances(l1, acc);
    report.stage = "create_room";
    opened = true;
    const create = await ix("create_room", [plan.stake.map(x => new anchor.BN(x)), acc.sessionA]);
    await send(report, "L1", l1, "create_room", payer, [budget, create], a);
    report.stage = "join_room";
    await send(report, "L1", l1, "join_room", payer, [budget, await ix("join_room", [acc.sessionB])], b);
    report.stage = "delegate_match";
    const joined = await l1.getAccountInfo(acc.room);
    requireOk(joined, "Missing room before delegation");
    checkRoomFunding(joined.lamports, await l1.getMinimumBalanceForRentExemption(joined.data.length));
    const signature = await send(report, "L1", l1, "delegate_match", payer, [budget, await ix("delegate_match")]);
    const transaction = await waitFor(() => l1.getTransaction(signature, { commitment: "confirmed" }),
      10_000, "delegation balances", 750);
    report.delegation = delegationBalances(transaction, acc);
    await match(report, program, ix, keys, l1, tee, privacyReaders, finish, plan.probe && new PublicKey(plan.probe));
    report.stage = "undelegate";
    await waitFor(restored, 90_000, "return of room to L1", 1500);
    await checkChoicesAbsentOnL1(l1, acc);
    report.choicesAbsentOnL1 = true;
    report.stage = "settle";
    await settle();
    opened = false;
    const { game } = report.room;
    requireOk(report.roundsSubmitted >= 3 && game.result !== 4 &&
      report.roundsSubmitted === game.round + 1, "Incomplete or invalid match");
    for (let i = 0; i < report.roundsSubmitted; i++) {
      requireOk(STRATEGIES.every((lines, side) => game.lines[i][side] === lines[i]), "Revealed line mismatch");
    }
    if (plan.claim) await claim();
    report.passed = true;
    report.stage = "done";
  } catch (error) {
    report.error = errorLabel(error);
    report.recovery = [];
    if (opened) {
      try { report.recovery.push(await recover()); }
      catch (e) { report.recovery.push("Recovery failed: " + errorLabel(e)); }
    } else report.recovery.push(report.room?.settled ? "Room already settled" : "No stake submitted");
    throw new RunError(report.stage + " / " + report.error);
  } finally {
    await writeReport(report);
  }
}

export async function main(args) {
  const pairFlag = args.indexOf("--pair");
  if (pairFlag !== -1) requireOk(args[pairFlag + 1] && !args[pairFlag + 1].startsWith("-"),
    "Expected --pair i,j with distinct indices from 0 to 5");
  const { values } = parseArgs({ args, options: {
    payer: { type: "string" }, program: { type: "string" }, kuru: { type: "boolean" },
    "reuse-session": { type: "boolean" }, claim: { type: "boolean" }, pair: { type: "string" }, probe: { type: "string" },
  } });
  requireOk((values.program ?? (values.kuru && PROGRAM)) === PROGRAM, "Expected WickWar devnet --program");
  let pair;
  if (values.pair !== undefined) {
    requireOk(/^[0-5],[0-5]$/.test(values.pair) && values.pair[0] !== values.pair[2],
      "Expected --pair i,j with distinct indices from 0 to 5");
    pair = values.pair.split(",").map(Number);
  }
  const keys = Array.from({ length: 7 }, (_, i) =>
    pair && (i === 2 || i === 3) ? COINS[pair[i - 2]].mint : Keypair.generate());
  if (!values.kuru) {
    requireOk(values.payer, "--payer <path-to-keypair.json> is required");
    try {
      const bytes = JSON.parse(await readFile(values.payer, "utf8"));
      requireOk(Array.isArray(bytes) && bytes.length === 64 &&
        bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255), "Invalid keypair");
      keys[6] = Keypair.fromSecretKey(Uint8Array.from(bytes));
    } catch { throw new RunError("Cannot load --payer"); }
  }
  const plan = {
    ...(pair && { pair }),
    instructions, accounts: addresses(keys, pair), stake: pair ? pair.map(i => Math.max(MINIMUMS[i], 10 ** COINS[i].decimals)) : STAKE,
    lamportsPerPlayer: FUND, claim: Boolean(values.claim),
    ...(values.probe && { probe: new PublicKey(values.probe).toBase58() }),
    flow: ["fund", "dBONK (5)", "dPENGU (6)", "create_room", "join_room", "delegate_match",
      "TEE get_ready B", "TEE get_ready A", "TEE start_match", "TEE choose A #1", "TEE privacy probe", "TEE choose B #1",
      "Hydra tick", "TEE choose x2 per remaining round", "undelegate room", "settle"],
    recovery: ["cancel_room", "expire or TEE finish", "settle"],
  };
  if (pair) plan.flow.splice(1, 2, ...pair.map(i => "faucet " + COINS[i].name + " (" + COINS[i].decimals + ")"));
  if (plan.claim) plan.flow.push("wait for period end + 60 seconds", "claim");
  const runs = [{ keys, plan }];
  if (values["reuse-session"]) {
    // Keep the host PDA seeds. Use a new guest and fresh disposable mints.
    const next = keys.map((k, i) => [1, 5].includes(i) || (!pair && [2, 3].includes(i)) ? Keypair.generate() : k);
    runs.push({ keys: next, plan: { ...plan, accounts: addresses(next, pair) } });
  }
  const raw = await readFile(IDL, "utf8").catch(error => {
    if (values.kuru && error.code === "ENOENT") return null;
    throw new RunError("Cannot read target-out/wickwar.json");
  });
  const idl = raw && JSON.parse(raw);
  if (values.kuru && idl && !idl.instructions.some(i => i.name === "claim")) {
    return { ...plan, idlChecked: false, warning: "Pre-pool IDL. Rebuild before validating or running live." };
  }
  for (const item of runs) {
    if (!idl) prepareStart(item.plan.accounts);
    item.program = idl && await validatePlan(item.plan, idl);
    item.plan.idlChecked = Boolean(item.program);
  }
  if (values.kuru) return runs.length === 1 ? plan : { matches: runs.map(r => r.plan) };
  await checkDevnet(runs[0].program.provider.connection);
  for (const item of runs) await run(item.keys, item.plan, item.program, item.program.provider.connection);
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(plan => {
    if (plan) console.log(JSON.stringify(plan, null, 2));
  }).catch(error => {
    console.error(errorLabel(error));
    process.exitCode = 1;
  });
}

