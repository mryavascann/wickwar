import { readFeed, freshPair, summarize } from "./feeds.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import { decodeInitializeMint2Instruction, decodeMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { periodAccounts, checkClaim, checkClosed, claimTime, checkReplay, checkRoomFunding, delegationBalances } from "./e2e.mjs";
import bs58 from "bs58";
import { tickFreshness, checkDevnet, main, privacyProbe, checkPayout, transactionLink, PROGRAM, send, validatePlan, canFinish, fund, addresses } from "./e2e.mjs";

test("mint setup signs real SPL transactions with capped transfers, correct units and no freeze authority", async () => {
  const keys = Array.from({ length: 7 }, () => Keypair.generate());
  const report = { accounts: addresses(keys), signatures: [] };
  const transactions = [];
  const rpc = {
    getMinimumBalanceForRentExemption: async () => 2_000_000,
    getLatestBlockhash: async () => ({ blockhash: PROGRAM, lastValidBlockHeight: 1 }),
    sendRawTransaction: async bytes => {
      const tx = Transaction.from(bytes);
      assert.ok(tx.verifySignatures());
      transactions.push(tx.instructions);
      return bs58.encode(tx.signature);
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed" }] }),
  };
  await fund(rpc, report, keys[6], keys.slice(2, 4));
  assert.equal(transactions.length, 3);
  assert.equal(report.signatures.length, 3);
  for (const [i, transfer] of transactions[0].entries()) {
    const amount = SystemInstruction.decodeTransfer(transfer);
    assert.ok(amount.toPubkey.equals(keys[i].publicKey));
    assert.equal(amount.lamports, 25_000_000n);
    const { data } = decodeInitializeMint2Instruction(transactions[i + 1][1]);
    assert.equal(data.decimals, 5 + i);
    assert.equal(data.freezeAuthority, null);
    const minted = decodeMintToInstruction(transactions[i + 1].at(-1));
    assert.equal(minted.data.amount, 10n ** BigInt(5 + i));
    assert.ok(minted.keys.destination.pubkey.equals(i ? report.accounts.bb : report.accounts.aa));
  }
});

test("offline Anchor encoding catches account schema changes before funding", async () => {
  const plan = await main(["--kuru"]);
  const types = { create_room: [{ array: ["u64", 2] }, "pubkey"], join_room: ["pubkey"], choose: ["i8"], claim: ["i64"] };
  const idl = {
    address: PROGRAM,
    instructions: Object.entries(plan.instructions).map(([name, accounts], idx) => ({
      name, accounts: accounts.map(name => ({ name, signer: name === "payer" || name === "player" && accounts.includes("record") })), discriminator: Array(8).fill(idx),
      args: (types[name] ?? []).map((type, i) => ({ name: "arg" + i, type })),
    })),
  };
  await validatePlan(plan, idl);
  for (const name of ["settle", "claim"]) {
    assert.ok(plan.transactionBytes[name] <= 1232);
    console.log(name, plan.transactionBytes[name], "bytes including compute budget");
  }
  idl.instructions[0].accounts.pop();
  await assert.rejects(validatePlan(plan, idl), /account mismatch/);
});

test("room holds rent, tick budget including Hydra rent, and the host share until delegation", () => {
  const rent = 3_000_000;
  const funded = rent + 1_019_840 + 4_500_000;
  checkRoomFunding(funded, rent);
  for (const delta of [-4_500_000, -19_840, -1, 1])
    assert.throws(() => checkRoomFunding(funded + delta, rent), /room funding/);
});

test("delegation separates the room reimbursement from the payer's net debit including fees", () => {
  const accounts = addresses(Array.from({ length: 7 }, () => Keypair.generate()));
  const tx = {
    transaction: { message: { accountKeys: [accounts.payer, accounts.choiceA, accounts.room] } },
    meta: { preBalances: [25_000_000, 0, 8_519_840], postBalances: [20_495_000, 9_000_000, 4_019_840] },
  };
  assert.deepEqual(delegationBalances(tx, accounts), {
    payerDeltaLamports: -4_505_000, hostShareLamports: 4_500_000, payerDeltaWithoutShareLamports: -9_005_000,
  });
  tx.meta.postBalances[2]++;
  assert.throws(() => delegationBalances(tx, accounts), /host share/);
});

test("fallback respects return grace, delegated timeout and last tick", () => {
  assert.equal(canFinish({ phase: 3 }, 50, 9999), false);
  assert.equal(canFinish({ phase: 3 }, 50, 10000), true);
  assert.equal(canFinish({ phase: 12, createdAt: 50 }, 100), false);
  assert.equal(canFinish({ phase: 12, createdAt: 50 }, 231), true);
  assert.equal(canFinish({ phase: 1, game: { lastTime: 150 } }, 160), false);
  assert.equal(canFinish({ phase: 2, game: { lastTime: 150 } }, 166), true);
});

test("offline plan needs no IDL, payer file or network", async t => {
  const requests = t.mock.method(globalThis, "fetch", () => { throw Error("offline"); });
  const plan = await main(["--kuru", "--payer", "missing.json", "--program", PROGRAM]);
  assert.equal(requests.mock.callCount(), 0);
  for (const name of ["create_room", "join_room", "cancel_room", "delegate_match", "start_match", "tick", "choose", "settle"])
    assert.ok(plan.instructions[name].length > 0);
  assert.notEqual(plan.accounts.choiceA.toString(), plan.accounts.choiceB.toString());
  assert.ok(plan.lamportsPerPlayer > 0 && 2 * plan.lamportsPerPlayer <= 50_000_000);
  for (const field of plan.instructions.delegate_match) assert.ok(plan.accounts[field]);
  for (const field of plan.instructions.start_match) assert.ok(plan.accounts[field]);
  assert.deepEqual(plan.instructions.tick.slice(4, 6), ["feedA", "feedB"]);
  assert.equal(plan.accounts.feedA.toString(), "4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss");
  assert.equal(plan.accounts.feedB.toString(), "4guYu7di8tSfFgt7hWntxr2v4ZJLf6yp4X8Dq7ECEbqW");
  assert.doesNotMatch(JSON.stringify(plan), /missing.json|secretKey/);
});

test("signature recording checks RPC identity and confirmation without network access", async () => {
  const payer = Keypair.generate();
  const ix = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 });
  const report = { signatures: [] };
  const rpc = {
    getLatestBlockhash: async () => ({ blockhash: PROGRAM, lastValidBlockHeight: 1 }),
    sendRawTransaction: async bytes => {
      const tx = Transaction.from(bytes);
      assert.ok(tx.verifySignatures());
      return bs58.encode(tx.signature);
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed" }] }),
  };
  await send(report, "TEE", rpc, "example", payer, [ix]);
  assert.equal(report.signatures[0].status, "confirmed");
  rpc.sendRawTransaction = async () => "mismatch";
  await assert.rejects(send(report, "TEE", rpc, "failed", payer, [ix]), /different signature/);
  assert.equal(report.signatures[1].status, "signed");
});

test("devnet genesis and program id are mandatory for a live run", async () => {
  await assert.rejects(checkDevnet({ getGenesisHash: async () => "wrong" }), /devnet/i);
  await checkDevnet({ getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" });
  await assert.rejects(main(["--program", Keypair.generate().publicKey.toString(), "--payer", "missing.json"]), /program/i);
});

test("privacy requires a valid A read and rejects leaks or inconclusive network errors", async () => {
  const valid = { owner: "program", data: Buffer.of(1) };
  const ok = async () => valid;
  const validate = x => x === valid;
  const denied = async () => { throw Error("Permission denied"); };
  assert.equal((await privacyProbe(ok, denied, validate)).passed, true);
  assert.equal((await privacyProbe(ok, async () => null, validate)).passed, true);
  assert.equal((await privacyProbe(ok, ok, validate)).passed, false);
  assert.equal((await privacyProbe(ok, async () => { throw Error("timeout"); }, validate)).passed, false);
  assert.equal((await privacyProbe(async () => null, denied, validate)).passed, false);
});

test("period uses the room timestamp and byte-sorted mints, while pools follow the two seats", async () => {
  const plan = await main(["--kuru", "--claim"]);
  assert.equal(plan.flow.at(-1), "claim");
  assert.ok(!(await main(["--kuru"])).flow.includes("claim"));
  assert.deepEqual(plan.instructions.settle.slice(10), [
    "poolA", "poolB", "league", "pair", "a", "b", "choiceA", "choiceB", "player", "tokenProgram", "systemProgram",
  ]);
  assert.ok(plan.instructions.cancel_room.includes("choiceA"));
  assert.deepEqual(plan.instructions.claim, [
    "player", "mintLo", "mintHi", "league", "record", "poolLo", "poolHi", "ataLo", "ataHi",
    "tokenProgram", "associatedTokenProgram", "systemProgram",
  ]);
  const { a, b, mintA, mintB, ownerProgram } = plan.accounts;
  const [lo, hi] = [mintA, mintB].map(k => k.toBuffer()).sort(Buffer.compare);
  const week = Buffer.alloc(8);
  week.writeBigInt64LE(257n);
  const derive = (name, ...keys) => PublicKey.findProgramAddressSync([Buffer.from(name), week, ...keys], ownerProgram)[0];
  for (const result of [1, 2, 3, 4]) {
    const winner = result === 2 ? b : a;
    const acc = periodAccounts({ a, b, mintA: new PublicKey(hi), mintB: new PublicKey(lo) }, 257 * 900 + 899, result);
    assert.ok(acc.league.equals(derive("league", lo, hi)));
    assert.ok(acc.player.equals(derive("player", lo, hi, winner.toBuffer())));
    assert.ok(acc.poolA.equals(derive("pool", hi)) && acc.poolHi.equals(acc.poolA));
    assert.ok(acc.poolB.equals(derive("pool", lo)) && acc.poolLo.equals(acc.poolB));
    assert.ok(acc.ataLo.equals(getAssociatedTokenAddressSync(new PublicKey(lo), winner)));
    assert.ok(acc.ataHi.equals(getAssociatedTokenAddressSync(new PublicKey(hi), winner)));
  }
  assert.equal(claimTime(257), 258 * 900 + 60);
});

test("a fresh pair's only winner gets both pools", () => {
  const before = { a: ["0","0"], b: ["97","200"], pools: ["3","0"] };
  const after = { a: ["0","0"], b: ["100","200"], pools: ["0","0"] };
  checkClaim(before, after, "B");
  assert.throws(() => checkClaim(before, after, "refund"));
  assert.throws(() => checkClaim(before, after, "A"));
  assert.throws(() => checkClaim(before, { ...after, pools: ["1","0"] }, "B"));
  assert.throws(() => checkClaim(before, { ...after, b: ["99","200"] }, "B"));
});

test("cancel, settle and claim require account removal, not just zero token balances", () => {
  for (const length of [3, 5, 1]) {
    const accounts = Array(length).fill(null);
    checkClosed(accounts);
    for (let i = 0; i < length; i++)
      assert.throws(() => checkClosed(accounts.with(i, { lamports: 1, amount: 0 })));
  }
});

test("claim replay must fail specifically on the closed player record", () => {
  const err = { InstructionError: [1, { Custom: 3012 }] };
  const logs = ["Program log: AnchorError caused by account: record. Error Code: AccountNotInitialized. Error Number: 3012."];
  checkReplay({ err, logs });
  assert.throws(() => checkReplay({ err: null, logs }));
  assert.throws(() => checkReplay({ err, logs: [logs[0].replace("record", "league")] }));
  assert.throws(() => checkReplay({ err: "BlockhashNotFound", logs: null }));
});

test("settlement checks each mint, each player, pools and both vaults", () => {
  const prior = { a: ["100", "0"], b: ["0", "200"] };
  const after = { a: ["100", "194"], b: ["0", "0"], pools: ["0", "6"], vaults: ["0", "0"] };
  checkPayout(prior, after, "A");
  checkPayout(prior, { ...prior, pools: ["0", "0"], vaults: ["0", "0"] }, "refund");
  checkPayout(prior, { ...after, a: ["0","0"], b: ["97","200"], pools: ["3","0"] }, "B");
  assert.throws(() => checkPayout(prior, { ...after, pools: ["1", "5"] }, "A"));
  assert.throws(() => checkPayout(prior, { ...after, vaults: ["1", "0"] }, "A"));
});

test("TEE links cannot expose login tokens or point to L1 devnet", () => {
  assert.match(transactionLink("L1", "abc"), /abc\?cluster=devnet$/);
  assert.doesNotMatch(transactionLink("TEE", "def"), /token=|cluster=devnet/);
});
test("offline transaction envelopes fit the Solana packet size", async () => {
  const plan = await main(["--kuru"]);
  if (!plan.idlChecked) return;
  for (const name of Object.keys(plan.instructions)) {
    assert.ok(plan.transactionBytes[name] > 0 && plan.transactionBytes[name] <= 1232, name);
  }
});

test("report preserves tick order across bytes and distinguishes missing data", () => {
  assert.equal(tickFreshness({}), null);
  assert.deepEqual(tickFreshness({ tickCount: 9, freshBits: [129, 1] }), {
    fresh: 3, stale: 6, ticks: "FSSSSSSFF",
  });
  assert.equal(canFinish({ phase: 4, game: { lastTime: 150 } }, 166), true);
});

test("TEE feed layout, signed precision and freshness match the oracle", () => {
  const key = Keypair.generate().publicKey;
  const data = Buffer.alloc(133);
  data.set([234, 161, 14, 36, 172, 239, 15, 232]);
  data[40] = 1;
  data.set(key.toBuffer(), 41);
  data.writeBigInt64LE(20422n, 73);
  data.writeBigInt64LE(97n, 93);
  data.writeBigUInt64LE(1n, 125);
  const parse = () => readFeed({
    data: [data.toString("base64"), "base64"],
    owner: "PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd",
  }, key);
  for (const exp of [10, 8, -10, -8]) {
    data.writeInt32LE(exp, 89);
    assert.equal(parse().error, undefined);
  }
  data.writeInt32LE(13, 89);
  assert.ok(parse().error);
  for (const offset of [0, 40, 41, 125]) {
    data[offset] ^= 1;
    assert.throws(parse);
    data[offset] ^= 1;
  }
  assert.equal(freshPair(100n, 97n, 99n), true);
  assert.equal(freshPair(100n, 97n, 100n), false);
  assert.equal(freshPair(100n, 101n, 101n), false);
  assert.equal(summarize([false, null, false, false].map(fresh => ({ fresh }))).longestStale, 0.5);
});
