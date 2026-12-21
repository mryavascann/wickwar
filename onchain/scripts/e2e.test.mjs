import "./settlement.test.mjs";
import { readFeed, freshPair, summarize } from "./feeds.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import { decodeInitializeMint2Instruction, decodeMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { periodAccounts, checkClaim, checkClosed, claimTime, checkReplay, checkRoomFunding, delegationBalances } from "./e2e.mjs";
import bs58 from "bs58";
import { tickFreshness, checkDevnet, main, privacyProbe, checkPayout, transactionLink, PROGRAM, send, validatePlan, canFinish, fund, addresses } from "./e2e.mjs";

test("session reuse keeps the room but rotates private match accounts", async () => {
  for (const args of [[], ["--pair", "2,3"]]) {
    const { matches } = await main(["--kuru", "--reuse-session", ...args]);
    assert.equal(matches.length, 2);
    const [first, second] = matches.map(m => m.accounts);
    for (const field of ["a","sessionA","room"])
      assert.ok(first[field].equals(second[field]), field);
    for (const field of ["b","sessionB","crank","choiceA","choiceB","permissionA","permissionB"])
      assert.ok(!first[field].equals(second[field]), field);
    for (const m of matches) {
      assert.ok(m.flow.includes("TEE privacy probe") && m.flow.includes("settle"));
      for (const ix of ["tick","finish"])
        assert.deepEqual(m.instructions[ix].slice(-3), ["permissionA","permissionB","permissionProgram"]);
    }
    assert.doesNotMatch(JSON.stringify(matches), /secretKey/);
  }
});

test("each start passes a fresh seed and binds both picks and permissions to its crank", async () => {
  const { startInstruction, matchAccounts } = await import("./e2e.mjs");
  const { default: sdk } = await import("@magicblock-labs/ephemeral-rollups-sdk");
  const c = addresses(Array.from({ length: 7 }, () => Keypair.generate()));
  const ix = (name, [seed]) => {
    assert.equal(name, "start_match");
    assert.equal(seed.length, 32);
    const [crank] = PublicKey.findProgramAddressSync([Buffer.from("crank"), c.room.toBuffer(), Buffer.from(seed)], c.hydraProgram);
    assert.ok(c.crank.equals(crank));
    return crank;
  };
  const first = await startInstruction(ix, c);
  const second = await startInstruction(ix, c);
  assert.ok(!first.equals(second));
  for (const accounts of [c, matchAccounts(c.room, PublicKey.default)]) {
    for (const [seat, side] of ["A", "B"].entries()) {
      const [pick] = PublicKey.findProgramAddressSync([
        Buffer.from("choice"), c.room.toBuffer(), accounts.crank.toBuffer(), Buffer.from([seat]),
      ], c.ownerProgram);
      assert.ok(accounts["choice" + side].equals(pick));
      assert.ok(accounts["permission" + side].equals(sdk.permissionPdaFromAccount(pick)));
    }
  }
});

test("unstarted finish keeps uncreated crank, choices, and permissions read-only", async () => {
  const { finishPrivileges } = await import("./e2e.mjs");
  const { accounts } = await main(["--kuru"]);
  for (const live of [true, false]) {
    const ix = { keys: [accounts.crank, accounts.choiceA, accounts.choiceB, accounts.permissionA, accounts.permissionB].map(pubkey => ({ pubkey })) };
    finishPrivileges(ix, accounts, live);
    assert.deepEqual(ix.keys.map(m => m.isWritable), Array(5).fill(live));
  }
});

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
    assert.equal(minted.data.amount, [500_000_000n, 3_000_000n][i]);
    assert.ok(minted.keys.destination.pubkey.equals(i ? report.accounts.bb : report.accounts.aa));
  }
});

test("offline Anchor encoding catches account schema changes before funding", async () => {
  const plan = await main(["--kuru"]);
  const types = { create_room: [{ array: ["u64", 2] }, "pubkey"], join_room: ["pubkey"],
    start_match: [{ array: ["u8", 32] }], choose: ["i8"], claim: ["i64"] };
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

test("room holds rent, tick budget, ephemeral rent, and the host share until delegation", () => {
  const rent = 3_000_000;
  const funded = rent + 1_023_008 + 19_072 + 1_500_000;
  checkRoomFunding(funded, rent);
  for (const delta of [-1_500_000, -19_072, -1, 1])
    assert.throws(() => checkRoomFunding(funded + delta, rent), /room funding/);
});

test("delegation separates the room reimbursement from the payer's net debit including fees", () => {
  const accounts = addresses(Array.from({ length: 7 }, () => Keypair.generate()));
  const tx = {
    transaction: { message: { accountKeys: [accounts.payer, accounts.room] } },
    meta: { preBalances: [25_000_000, 7_000_000], postBalances: [23_495_000, 5_500_000] },
  };
  assert.deepEqual(delegationBalances(tx, accounts), {
    payerDeltaLamports: -1_505_000, hostShareLamports: 1_500_000, payerDeltaWithoutShareLamports: -3_005_000,
  });
  tx.meta.postBalances[1]++;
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

test("privacy reports preserve unknowns and omit private transaction data", async () => {
  const { privacySummary } = await import("./e2e.mjs");
  assert.deepEqual(privacySummary(), { choiceVisible: null, readOnlyAccepted: null, status: "not-run" });
  const sample = privacySummary({ choiceVisible: true, readOnlyAccepted: false, line: -3, error: "private" });
  assert.deepEqual(sample, { choiceVisible: true, readOnlyAccepted: false, status: "observed" });
  assert.equal(privacySummary({ choiceVisible: false }).status, "inconclusive");
});

test("privacy requires the owner's pending choice and a round that remains open through the reads", async () => {
  const denied = async () => { throw Error("Permission denied"); };
  const hidden = async () => null;
  const open = async () => true;
  const ok = async () => ({ pending: 1 });
  const checks = {
    readOwner: ok, readRival: denied, readPublic: hidden,
    readRivalOwn: open, readPublicRoom: open, roundOpen: open,
    validPending: choice => choice?.pending === 1,
  };
  assert.equal((await privacyProbe(checks)).status, "passed");
  for (const field of ["readRival", "readPublic"]) {
    assert.equal((await privacyProbe({ ...checks, [field]: ok })).status, "failed");
    assert.equal((await privacyProbe({ ...checks, [field]: async () => { throw Error("timeout"); } })).status, "inconclusive");
  }
  assert.equal((await privacyProbe({ ...checks, readOwner: async () => ({ pending: 9 }) })).status, "inconclusive");
  assert.equal((await privacyProbe({ ...checks, readRivalOwn: hidden })).status, "inconclusive");
  assert.equal((await privacyProbe({ ...checks, readPublicRoom: hidden })).status, "inconclusive");
  let openReads = 0;
  assert.equal((await privacyProbe({ ...checks, roundOpen: async () => ++openReads === 1 })).status, "inconclusive");
});

test("period uses the room timestamp and byte-sorted mints, while pools follow the two seats", async () => {
  const plan = await main(["--kuru", "--claim"]);
  assert.deepEqual(plan.flow.slice(6,9), ["TEE get_ready B", "TEE get_ready A", "TEE start_match"]);
  assert.equal(plan.flow.at(-1), "claim");
  assert.ok(!(await main(["--kuru"])).flow.includes("claim"));
  assert.deepEqual(plan.instructions.settle.slice(10), [
    "poolA", "poolB", "league", "pair", "a", "b", "player", "tokenProgram", "systemProgram",
  ]);
  for (const name of ["create_room", "join_room", "cancel_room", "delegate_match", "expire", "settle"])
    assert.ok(plan.instructions[name].every(field => !/choice|permission/i.test(field)));
  assert.equal(Object.keys(plan.accounts).some(field => /(?:buffer|delegation)Choice/i.test(field)), false);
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

test("pair plans match all Rust test mints, decimals and ordered feeds", async () => {
  const { readFile } = await import("node:fs/promises");
  const rust = await readFile(new URL("../programs/wickwar/src/coins.rs", import.meta.url), "utf8");
  const coins = [...rust.matchAll(/test_mint: pubkey!\("([^"]+)"\)[\s\S]*?decimals: (\d+),\s+feed: pubkey!\("([^"]+)"\)/g)];
  assert.equal(coins.length, 6);
  for (const pair of [[2,3], [3,2], [1,0], [4,5]]) {
    const plan = await main(["--kuru", "--pair", pair.join(",")]);
    assert.deepEqual(plan.pair, pair);
    assert.equal(plan.idlChecked, true);
    const { mintA, mintB, feedA, feedB, mintLo, mintHi, poolA, poolLo, poolHi } = plan.accounts;
    assert.deepEqual([mintA, mintB].map(String), pair.map(i => coins[i][1]));
    assert.deepEqual(plan.stake, pair.map(i => Math.max(10 ** Number(coins[i][2]), [500_000_000,3_000_000,100_000,400_000_000,150_000,4_000_000][i])));
    assert.deepEqual([feedA, feedB].map(String), [...pair].sort().map(i => coins[i][3]));
    assert.ok(poolA.equals(mintA.equals(mintLo) ? poolLo : poolHi));
    if (pair[0] === 2) {
      assert.deepEqual(plan.flow.slice(1, 3), ["faucet dWIF (6)", "faucet dPOPCAT (9)"]);
      assert.deepEqual(plan.stake, [1_000_000, 1_000_000_000]);
      const fixed = periodAccounts(plan.accounts, 0);
      assert.ok(fixed.poolA.equals(PublicKey.findProgramAddressSync([
        Buffer.from("pool"), Buffer.alloc(8), mintLo.toBuffer(), mintHi.toBuffer(), mintA.toBuffer(),
      ], new PublicKey(PROGRAM))[0]));
    }
  }
});

test("pair input rejects invalid indices and leaves the disposable plan unchanged", async () => {
  for (const value of ["2,2", "0,6", "x,1", "-1,2", "2,", "1,2,3"])
    await assert.rejects(main(["--kuru", "--pair=" + value]), e => e.constructor.name === "RunError" && /pair/.test(e.message));
  const plan = await main(["--kuru"]);
  assert.ok(!("pair" in plan));
  assert.deepEqual(plan.stake, [500_000_000, 3_000_000]);
  assert.deepEqual(plan.flow.slice(0, 3), ["fund", "dBONK (5)", "dPENGU (6)"]);
});

test("pair funding creates four idempotent ATAs and requests each caller's own mint", async () => {
  const { pairFunding } = await import("./e2e.mjs");
  const { accounts: c, pair } = await main(["--kuru", "--pair", "3,2"]);
  const ixs = pairFunding(c, pair);
  assert.equal(ixs.length, 6);
  for (const [i, [owner, mint]] of [[c.a,c.mintA], [c.a,c.mintB], [c.b,c.mintA], [c.b,c.mintB]].entries()) {
    const ix = ixs[i];
    assert.ok(ix.programId.equals(c.associatedTokenProgram));
    assert.deepEqual([...ix.data], [1]);
    assert.deepEqual(ix.keys.map(k => String(k.pubkey)), [c.payer, getAssociatedTokenAddressSync(mint, owner),
      owner, mint, c.systemProgram, c.tokenProgram].map(String));
  }
  for (const [i, [caller, mint, ata]] of [[c.a,c.mintA,c.aa], [c.b,c.mintB,c.bb]].entries()) {
    const ix = ixs[4+i];
    assert.equal(String(ix.programId), PROGRAM);
    assert.deepEqual([...ix.data], [0,98,59,30,144,142,113,12,pair[i]]);
    assert.deepEqual(ix.keys.map(k => String(k.pubkey)), [caller, mint, ata, c.tokenProgram].map(String));
    assert.deepEqual(ix.keys.map(k => [k.isSigner,k.isWritable]), [[true,false],[false,true],[false,true],[false,false]]);
  }
});

test("settlement charges only the stake and claims respect shared pools", async () => {
  const before = { a: ["173000000","0"], b: ["0","818000000000"], pools: ["1","7"] };
  const after = { a: ["173000000","970000000"], b: ["0","817000000000"], pools: ["1","30000007"], vaults: ["0","0"] };
  checkPayout(before, after, "A", [1_000_000, 1_000_000_000]);
  const { claimShare } = await import("./e2e.mjs");
  const share = claimShare({ wins: [2,2], snapshot: true, pot: [400,8] }, { wins: [0,1] }, after.pools, true);
  assert.deepEqual(share, [2n,100n]);
  assert.deepEqual(claimShare({ wins: [2,3], snapshot: false }, { wins: [1,0] }, after.pools, false), [0n,0n]);
  checkClaim(after, { ...after, a: ["173000000","980000002"], pools: ["1","20000005"] }, "A", [0n,10000002n]);
});

test("pair funding signs with both players and the payer without creating mints", async () => {
  const plan = await main(["--kuru", "--pair", "2,3"]);
  const keys = Array.from({ length: 7 }, () => Keypair.generate());
  keys.splice(2, 2, plan.accounts.mintA, plan.accounts.mintB);
  const accounts = addresses(keys, plan.pair);
  const transactions = [];
  const rpc = {
    getLatestBlockhash: async () => ({ blockhash: PROGRAM, lastValidBlockHeight: 1 }),
    sendRawTransaction: async bytes => {
      const tx = Transaction.from(bytes);
      assert.ok(tx.verifySignatures());
      transactions.push(tx);
      return bs58.encode(tx.signature);
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed" }] }),
  };
  await fund(rpc, { accounts, signatures: [], pair: plan.pair }, keys[6], keys.slice(2,4), keys.slice(0,2));
  assert.deepEqual(transactions.map(tx => tx.instructions.length), [2,6]);
  assert.deepEqual(transactions[1].signatures.map(s => String(s.publicKey)).sort(),
    [accounts.a, accounts.b, accounts.payer].map(String).sort());
  assert.equal(transactions[1].serialize().length, plan.transactionBytes.pairFunding);
});

test("missing and negative pair arguments raise run errors", async () => {
  for (const args of [["--pair"], ["--pair", "-1,2"]])
    await assert.rejects(main(["--kuru", ...args]), e => e.constructor.name === "RunError");
});

test("leak probe reports a visible choose transaction and an accepted read-only load", async () => {
  const { leakProbe } = await import("./e2e.mjs");
  const programId = Keypair.generate().publicKey;
  const room = Keypair.generate().publicKey, choiceA = Keypair.generate().publicKey;
  const b = Keypair.generate(), sessionB = Keypair.generate();
  const blockhash = { blockhash: bs58.encode(Buffer.alloc(32, 7)), lastValidBlockHeight: 1 };
  const ix = async () => ({ programId, keys: [{ pubkey: sessionB.publicKey, isSigner: true, isWritable: false }], data: Buffer.alloc(8) });
  const visible = {
    getSignaturesForAddress: async () => [{ signature: "sigA" }],
    getTransaction: async () => ({ transaction: { message: {
      staticAccountKeys: [programId], compiledInstructions: [{ programIdIndex: 0, data: Uint8Array.from([...Array(8).fill(0), 1]) }],
    } } }),
    getLatestBlockhash: async () => blockhash,
    simulateTransaction: async () => ({ value: { err: { InstructionError: [0, { Custom: 6000 }] }, logs: [`Program ${programId} invoke [1]`] } }),
  };
  const report = { signatures: [{ label: "choose A #1", signature: "sigA" }] };
  const keys = [null, b, null, null, null, sessionB];
  const seen = await leakProbe(report, { programId }, ix, { room, choiceA, sessionB: sessionB.publicKey }, [null, visible], keys);
  assert.equal(seen.status, "observed");
  assert.equal(seen.choiceVisible, true);
  assert.equal(seen.readOnlyAccepted, true);
  assert.equal(seen.rivalListsChooseA, true);

  const hidden = { ...visible,
    getSignaturesForAddress: async () => [],
    getTransaction: async () => null,
    simulateTransaction: async () => { throw new Error("account access denied"); },
  };
  const blocked = await leakProbe(report, { programId }, ix, { room, choiceA, sessionB: sessionB.publicKey }, [null, hidden], keys);
  assert.equal(blocked.choiceVisible, false);
  assert.equal(blocked.readOnlyAccepted, false);
  assert.equal(blocked.rivalListsChooseA, false);
  assert.match(blocked.readOnlyError, /denied/);
});

test("leak probe compares the rival program's view of the host choice with the host's own read", async () => {
  const { leakProbe } = await import("./e2e.mjs");
  const programId = Keypair.generate().publicKey, probe = Keypair.generate().publicKey;
  const room = Keypair.generate().publicKey, choiceA = Keypair.generate().publicKey;
  const b = Keypair.generate(), sessionB = Keypair.generate();
  const blockhash = { blockhash: bs58.encode(Buffer.alloc(32, 7)), lastValidBlockHeight: 1 };
  const ix = async () => ({ programId, keys: [{ pubkey: sessionB.publicKey, isSigner: true, isWritable: false }], data: Buffer.alloc(8) });
  const secret = Buffer.alloc(44, 0); secret.fill(5, 8, 40); secret[40] = 1;
  const rival = returned => ({
    getSignaturesForAddress: async () => [], getTransaction: async () => null,
    getLatestBlockhash: async () => blockhash,
    simulateTransaction: async tx => tx.instructions[0].programId.equals(probe) ? returned :
      { value: { err: { InstructionError: [0, { Custom: 6002 }] }, logs: [] } },
  });
  const host = { getAccountInfo: async () => ({ data: secret }) };
  const report = { signatures: [] };
  const keys = [null, b, null, null, null, sessionB];
  const run = returned => leakProbe(report, { programId }, ix, { room, choiceA, sessionB: sessionB.publicKey }, [host, rival(returned)], keys, probe);
  const same = await run({ value: { err: null, returnData: { data: [secret.toString("base64"), "base64"] } } });
  assert.equal(same.rivalProgram, "same-bytes");
  assert.equal(same.readOnlyAccepted, true);
  assert.equal((await run({ value: { err: null, returnData: { data: [Buffer.alloc(44).toString("base64"), "base64"] } } })).rivalProgram, "zeroed");
  assert.equal((await run({ value: { err: { InstructionError: [0, "MissingAccount"] } } })).rivalProgram, "refused");
  assert.equal((await run({ value: { err: null, returnData: null } })).rivalProgram, "no-return-data");
  assert.equal(JSON.stringify(same).includes(secret.toString("base64")), false);
});

test("leak probe runs permitted controls so an access refusal is told apart from an unusable probe", async () => {
  const { leakProbe } = await import("./e2e.mjs");
  const programId = Keypair.generate().publicKey, probe = Keypair.generate().publicKey;
  const room = Keypair.generate().publicKey, choiceA = Keypair.generate().publicKey, choiceB = Keypair.generate().publicKey;
  const a = Keypair.generate(), b = Keypair.generate(), sessionB = Keypair.generate();
  const blockhash = { blockhash: bs58.encode(Buffer.alloc(32, 7)), lastValidBlockHeight: 1 };
  const ix = async () => ({ programId, keys: [{ pubkey: sessionB.publicKey, isSigner: true, isWritable: false }], data: Buffer.alloc(8) });
  const bytes = { [choiceA]: Buffer.alloc(44, 3), [choiceB]: Buffer.alloc(44, 9), [room]: Buffer.alloc(44, 4) };
  const echo = tx => {
    const target = tx.instructions[0].keys[0].pubkey;
    return { value: { err: null, returnData: { data: [bytes[target].toString("base64"), "base64"] } } };
  };
  const node = (allowed, denyProbe) => ({
    getSignaturesForAddress: async () => [], getTransaction: async () => null,
    getLatestBlockhash: async () => blockhash,
    getAccountInfo: async key => allowed.some(k => k.equals(key)) ? { data: bytes[key] } : null,
    simulateTransaction: async tx => {
      if (!tx.instructions[0].programId.equals(probe)) return { value: { err: { InstructionError: [0, { Custom: 6002 }] }, logs: [] } };
      const target = tx.instructions[0].keys[0].pubkey;
      if (denyProbe === "all" || !allowed.some(k => k.equals(target))) throw new Error('403 Forbidden: {"error":"Access denied"}');
      return echo(tx);
    },
  });
  const report = { signatures: [] };
  const keys = [a, b, null, null, null, sessionB];
  const acc = { room, choiceA, choiceB, sessionB: sessionB.publicKey };
  const run = (host, rival) => leakProbe(report, { programId }, ix, acc, [host, rival], keys, probe);

  const guarded = await run(node([choiceA]), node([choiceB, room]));
  assert.equal(guarded.rivalProgram, "denied");
  assert.equal(guarded.openProgram, "same-bytes");
  assert.equal(guarded.rivalOwnProgram, "same-bytes");
  assert.equal(guarded.hostProgram, "same-bytes");

  const unusable = await run(node([choiceA], "all"), node([choiceB], "all"));
  assert.equal(unusable.rivalProgram, "denied");
  assert.equal(unusable.rivalOwnProgram, "denied");
  assert.equal(unusable.hostProgram, "denied");
  assert.equal((await run(node([choiceA], "all"), node([choiceB, room], "all"))).openProgram, "denied");
  assert.equal(JSON.stringify(guarded).includes(bytes[choiceA].toString("base64")), false);
});
