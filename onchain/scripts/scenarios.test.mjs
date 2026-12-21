import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemInstruction, SystemProgram } from "@solana/web3.js";
import { addresses, errorLabel, matchAccounts, startInstruction } from "./e2e.mjs";
import { main, payout, compare, expectedLines, rejection, rejectionReason, shouldRetry, windowClosed, replay,
  predictable, fundMatchAccounts, checkMatchChoicesClosed, prefundPermissionB, checkPickPrivacy, doneFundingRpc } from "./scenarios.mjs";

test("winner retains own stake and receives the other less 3%", () => {
  assert.deepEqual(payout(1), [0, 2910000, 0, -3000000, 0, 90000]);
  assert.deepEqual(payout(2), [-500000000, 0, 485000000, 0, 15000000, 0]);
});
test("draw and expiry refund both stakes, unknown results fail", () => {
  for (const n of [3, 4]) assert.deepEqual(payout(n), Array(6).fill(0));
  assert.throws(() => payout(0));
});
test("compare requires evidence for every expected observation", () => {
  assert.deepEqual(compare({ result: 1, delta: payout(1) }, { result: 1, delta: payout(1), extra: true }), []);
  assert.deepEqual(compare({ result: 1, delta: payout(1) }, { delta: payout(2) }), ["result", "delta"]);
});
test("auto lines use positive tie break and never repeat", () => {
  assert.deepEqual(expectedLines("S1", [0,0,0,0]), [[0,0],[1,1],[-1,-1],[2,2]]);
});
test("only A picks, B trails after the opening point", () => {
  assert.deepEqual(expectedLines("S2", [1,1,1]), [[1,0],[2,1],[3,2]]);
});
test("replacement, late, burned and unauthorized picks preserve the accepted choice", () => {
  assert.equal(expectedLines("S4", [0])[0][0], 2);
  for (const id of ["S3","S5","S6"]) assert.deepEqual(expectedLines(id, [0,0]), [[1,0],[0,1]]);
});
test("late requires both thresholds", () => {
  const game = { startTime: 20, startSlot: 1000 };
  assert.equal(windowClosed(game, 1799, 28), false);
  assert.equal(windowClosed(game, 1800, 27), false);
  assert.equal(windowClosed(game, 1800, 28), true);
});
for (const [message, label] of [
  ["custom program error: 0x1771", "BadSigner"],
  ["custom program error: 0x1774", "Unavailable"],
  ["Error Number: 3012", "AccountNotInitialized"],
  ["Transfer: insufficient lamports 1, need 2", "InsufficientFunds"],
  ["Allocate: account Address already in use", "AccountAlreadyInUse"],
  ["Error processing Instruction 1: instruction requires an uninitialized account", "AccountAlreadyInUse"],
  ["transaction verification error: Error processing Instruction 1: invalid account data for instruction", "InvalidAccountData"],
  ["Program B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ failed: invalid account data for instruction", "ProgramRejected"],
]) {
  test("preflight message alone identifies " + label, async () => {
    assert.equal(await rejectionReason({ message: "Simulation failed: " + message }), label);
  });
}

test("preflight can fetch logs and tolerate a failed lookup", async () => {
  const client = {};
  const error = { getLogs: async rpc => rpc === client ? ["Error Number: 6004"] : [] };
  assert.equal(await rejectionReason(error, client), "Unavailable");
  error.getLogs = async () => { throw new Error("lookup failed"); };
  error.message = "custom program error: 0x1771";
  assert.equal(await rejectionReason(error, client), "BadSigner");
  error.message = "429 Too Many Requests";
  assert.equal(await rejectionReason(error, client), undefined);
});

test("rate limits get a fixed label without RPC details", () => {
  for (const message of ["429 Too Many Requests: private", "HTTP 429", "Too Many Requests", "429: {}"]) {
    assert.equal(errorLabel(new Error(message)), "RPC rate limited (429)");
  }
  assert.equal(errorLabel(new Error("slot 429 failed")), "RPC, signing or decoding failed");
});

test("only a failed row with exclusively rate limit errors retries once", () => {
  const limit = "RPC rate limited (429)";
  const row = { passed: false, errors: [limit, limit] };
  assert.equal(shouldRetry(row), true);
  assert.equal(shouldRetry({ ...row, retried: true }), false);
  assert.equal(shouldRetry({ ...row, passed: true }), false);
  assert.equal(shouldRetry({ ...row, errors: [] }), false);
  assert.equal(shouldRetry({ ...row, errors: [limit, "BadSigner"] }), false);
});

test("transport failures cannot pass as program rejections", () => {
  assert.equal(rejection(["Program log: Error Number: 6004."]), "Unavailable");
  assert.equal(rejection(["Transfer: insufficient lamports 1, need 2"]), "InsufficientFunds");
  assert.equal(rejection(["Allocate: account Address already in use"]), "AccountAlreadyInUse");
  assert.equal(rejection(["429"]), undefined);
});
test("offline plan ignores payer and never fetches", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error(); });
  assert.equal((await main(["--kuru"])).length, 17);
  assert.deepEqual((await main(["--payer","missing","--kuru","--only","S1,S4"])).map(x => x.id), ["S1","S4"]);
  assert.equal(fetch.mock.callCount(), 0);
});
test("reject unknown scenarios and other programs", async () => {
  await assert.rejects(main(["--kuru","--only","S18"]));
  await assert.rejects(main(["--kuru","--program","other"]));
});

test("market replay separates valid early wins from incomplete matches", () => {
  const high = [140,0,0,0], low = [0,0,0,0];
  assert.deepEqual(replay("S3", high, low), {
    result: 1, lines: [[1,0],[0,1],[-1,2]], winners: [1,1,0], delta: payout(1),
  });
  assert.equal(replay("S1",high,low).result, 3);
});
test("current IDL builds the host self-join and rival choice offline", async t => {
  const { readFile } = await import("node:fs/promises");
  const { validatePlan, builder, IDL, COINS, STAKE } = await import("./e2e.mjs");
  const { Transaction } = await import("@solana/web3.js");
  const raw = await readFile(IDL,"utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!raw) return t.skip("No local IDL");
  const keys = Array.from({length:7}, () => Keypair.generate());
  keys.splice(2,2,COINS[0].mint,COINS[1].mint);
  const c = addresses(keys);
  const program = await validatePlan({ accounts:c, stake:STAKE, pair:[0,1] },JSON.parse(raw));
  const ix = builder(program,c);
  const self = await ix("join_room",[c.sessionB],{b:c.a,sourceB:c.ab});
  const rival = await ix("choose",[-3],{signer:c.sessionB,choice:c.choiceA});
  for (const [action,payer,signer] of [[self,keys[6],keys[0]],[rival,keys[0],keys[5]]]) {
    const tx = new Transaction({ feePayer:payer.publicKey, recentBlockhash:String(c.room) }).add(action);
    tx.sign(payer,signer);
    assert.ok(tx.serialize().length <= 1232);
  }
});

test("prefund scenarios target the addresses derivable from the room alone", async () => {
  const room = addresses(Array.from({ length: 7 }, () => Keypair.generate())).room;
  const p = predictable(room);
  assert.notEqual(p.choiceA.toBase58(), p.crank.toBase58());
  const plans = await main(["--kuru","--only","S13,S14"]);
  assert.deepEqual(plans.map(x => [x.id, x.play, x.expected.prefundStart]), [["S13",true,"accepted"],["S14",true,"accepted"]]);
});

test("S15-S17 require normal replay, balances, closure and scenario-specific evidence", async () => {
  const [s1, ...plans] = await main(["--kuru", "--only", "S1,S15,S16,S17"]);
  const checks = {
    S15: { funded: 5, publicReadsChoiceA: ["hidden","denied"], publicReadsChoiceB: ["hidden","denied"],
      privacyPassed: true, choicesClosed: true },
    S16: { prefundStart: "rejected", freshStart: "accepted" },
    S17: { funded: 3, fundedBeforeFinalize: true, choicesClosed: true },
  };
  assert.deepEqual(plans.map(p => p.id), Object.keys(checks));
  for (const { id, play, expected } of plans) {
    assert.equal(play, true);
    assert.deepEqual(expected, { ...s1.expected, ...checks[id] });
    assert.deepEqual(replay(id, [140,0,0,0], [0,0,0,0]), replay("S1", [140,0,0,0], [0,0,0,0]));
  }
});

test("S16 requires program rejection evidence and a successful second start", () => {
  const expected = { prefundStart: "rejected", freshStart: "accepted" };
  const observed = { prefundStart: "AccountAlreadyInUse", freshStart: "accepted" };
  assert.deepEqual(compare(expected, observed), []);
  assert.deepEqual(compare(expected, { ...observed, prefundStart: "ProgramRejected" }), []);
  // Devnet TEE rejects the prefunded permission in preflight with this label.
  assert.deepEqual(compare(expected, { ...observed, prefundStart: "InvalidAccountData" }), []);
  for (const prefundStart of [undefined, "accepted", "RPC rate limited (429)"]) {
    assert.deepEqual(compare(expected, { ...observed, prefundStart }), ["prefundStart"]);
  }
  assert.deepEqual(compare(expected, { ...observed, freshStart: "BadSigner" }), ["freshStart"]);
  assert.equal(rejection(["custom program error: 0x1234"]), "custom program error: 0x1234");
});

test("S16 prefunds the exact permission B bound to the first instruction, then rotates it", async () => {
  const { default: sdk } = await import("@magicblock-labs/ephemeral-rollups-sdk");
  const c = addresses(Array.from({ length: 7 }, () => Keypair.generate()));
  const ix = (name, [seed]) => ({ name, seed, permissionB: c.permissionB });
  const rpc = { getMinimumBalanceForRentExemption: async size => { assert.equal(size, 0); return 890880; } };
  const transfers = [];
  const first = await prefundPermissionB(ix, c, rpc, async (_, [instruction]) => {
    transfers.push(SystemInstruction.decodeTransfer(instruction));
  });
  assert.equal(first.name, "start_match");
  const [crank] = PublicKey.findProgramAddressSync([Buffer.from("crank"), c.room.toBuffer(), Buffer.from(first.seed)], c.hydraProgram);
  const [choice] = PublicKey.findProgramAddressSync([
    Buffer.from("choice"), c.room.toBuffer(), crank.toBuffer(), Buffer.from([1]),
  ], c.ownerProgram);
  const target = sdk.permissionPdaFromAccount(choice);
  assert.ok(first.permissionB.equals(target));
  assert.deepEqual(transfers, [{ fromPubkey: c.payer, toPubkey: target, lamports: 890880n }]);
  const second = await startInstruction(ix, c);
  assert.notDeepEqual(second.seed, first.seed);
  assert.ok(!second.permissionB.equals(target));
});

test("S15 funds each L1 address from the TEE room crank after the first round", async () => {
  const [room, payer, crank] = Array.from({ length: 3 }, () => Keypair.generate().publicKey);
  const { choiceA, permissionA, choiceB, permissionB } = matchAccounts(room, crank);
  const accounts = { choiceA, permissionA, choiceB, permissionB, crank };
  const calls = [];
  let reads = 0;
  const readRoom = async () => {
    calls.push("TEE read");
    return { phase: 1, game: { round: reads++ }, crank };
  };
  const rpc = { getMinimumBalanceForRentExemption: async size => {
    calls.push("L1 rent");
    assert.equal(size, 0);
    return 890880;
  }};
  const transfers = [];
  const tx = async (label, instructions) => {
    calls.push("L1 transfer");
    transfers.push(...instructions.map(ix => SystemInstruction.decodeTransfer(ix)));
    return "sig";
  };
  assert.deepEqual(await fundMatchAccounts(readRoom, rpc, tx, { room, payer, crank: PublicKey.default }),
    Object.entries(accounts).map(([account, address]) => ({ account, address: address.toBase58(), signature: "sig" })));
  assert.deepEqual(calls, ["TEE read", "TEE read", "L1 rent", "L1 transfer"]);
  assert.deepEqual(transfers, Object.values(accounts).map(toPubkey => ({ fromPubkey: payer, toPubkey, lamports: 890880n })));
});

test("S15 refuses funding after the match ends or without a live crank", async () => {
  const room = Keypair.generate().publicKey;
  const rpc = { getMinimumBalanceForRentExemption: () => assert.fail("unexpected L1 rent query") };
  const tx = () => assert.fail("unexpected L1 transfer");
  await assert.rejects(fundMatchAccounts(async () => ({ phase: 3, game: { round: 2 } }), rpc, tx, { room }),
    /Missed funding after round one/);
  await assert.rejects(fundMatchAccounts(async () => ({ phase: 1, game: { round: 1 }, crank: PublicKey.default }), rpc, tx, { room }),
    /Missing live crank/);
});

test("S15 cannot count zero-value transfers as funding when the rent query fails", async () => {
  const [room, payer, crank] = Array.from({ length: 3 }, () => Keypair.generate().publicKey);
  const read = async () => ({ phase: 1, game: { round: 1 }, crank });
  const rpc = { getMinimumBalanceForRentExemption: async () => 0 };
  await assert.rejects(fundMatchAccounts(read, rpc, () => assert.fail("unexpected transfer"), { room, payer }),
    /Missing L1 rent/);
});

test("S15 distinguishes closed TEE choices from L1 system balances", () => {
  const funded = { owner: SystemProgram.programId, data: Buffer.alloc(0), lamports: 890880 };
  const live = { owner: Keypair.generate().publicKey, data: Buffer.alloc(44), lamports: 1000000 };
  assert.doesNotThrow(() => checkMatchChoicesClosed([null, null]));
  assert.doesNotThrow(() => checkMatchChoicesClosed([funded, null]));
  assert.throws(() => checkMatchChoicesClosed([funded, live]), /Account still open/);
  assert.throws(() => checkMatchChoicesClosed([{ ...funded, data: Buffer.alloc(1) }, null]), /Account still open/);
});

test("S15 checks two pending picks in the same open round with a working public reader", async () => {
  const c = addresses(Array.from({ length: 7 }, () => Keypair.generate()));
  const program = { programId: c.ownerProgram, coder: { accounts: { decode: (_, data) => data } } };
  const account = data => ({ owner: program.programId, data });
  const game = { round: 2, startSlot: 100, startTime: 10 };
  const room = account({ phase: 1, game });
  const clock = { data: Buffer.alloc(40) };
  clock.data.writeBigUInt64LE(101n);
  clock.data.writeBigInt64LE(11n, 32);
  const players = [c.a, c.b].map((player, seat) => ({
    getMultipleAccountsInfo: async () => [room, clock],
    getAccountInfo: async address => address.equals(seat ? c.choiceB : c.choiceA)
      ? account({ player, seat, pending: -1 }) : null,
  }));
  const anonymous = { getAccountInfo: async address => {
    if (address.equals(c.room)) return room;
    if (address.equals(c.choiceA)) return null;
    if (address.equals(c.choiceB)) throw Error("Permission denied");
    assert.fail();
  }};
  const probe = () => checkPickPrivacy(program, c, players, anonymous, game, [-1,-1]);
  const expected = { publicReadsChoiceA: ["hidden","denied"], publicReadsChoiceB: ["hidden","denied"], privacyPassed: true };
  const result = await probe();
  assert.deepEqual(result, { publicReadsChoiceA: "hidden", publicReadsChoiceB: "denied", privacyPassed: true });
  assert.deepEqual(compare(expected, result), []);
  const normal = anonymous.getAccountInfo;
  for (const address of [c.choiceA,c.choiceB]) {
    anonymous.getAccountInfo = async key => key.equals(address) ? account({ pending: -1 }) : normal(key);
    assert.equal((await probe()).privacyPassed, false);
  }
  anonymous.getAccountInfo = async key => key.equals(c.room) ? room : Promise.reject(Error("network error"));
  assert.equal((await probe()).privacyPassed, false);
  anonymous.getAccountInfo = normal;
  assert.equal((await checkPickPrivacy(program, c, players, anonymous, game, [-1,1])).privacyPassed, false);
  clock.data.writeBigUInt64LE(900n);
  clock.data.writeBigInt64LE(18n, 32);
  assert.equal((await probe()).privacyPassed, false);
});

test("S17 prepares one L1 batch and only submits near the end with this match still live", async () => {
  const [room, payer, crank] = Array.from({ length: 3 }, () => Keypair.generate().publicKey);
  const { choiceA, permissionA } = matchAccounts(room, crank);
  const live = { phase: 2, game: { round: 3, count: [40,40,40,32] }, crank };
  const done = { ...live, phase: 3 };
  const finalized = { ...done, crank: PublicKey.default };
  const states = [live, live, done, done];
  const read = async () => states.shift();
  const observed = {};
  const rpc = {
    getMinimumBalanceForRentExemption: async size => { assert.equal(size, 0); return 890880; },
    sendRawTransaction: async items => {
      assert.equal(states.length, 1);
      assert.deepEqual(items.map(ix => SystemInstruction.decodeTransfer(ix)),
        [choiceA, permissionA, crank].map(toPubkey => ({ fromPubkey: payer, toPubkey, lamports: 890880n })));
      return "sig";
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "processed", err: null }] }),
  };
  const client = doneFundingRpc(rpc, read, crank, observed);
  const funded = await fundMatchAccounts(read, rpc, (_, items) => client.sendRawTransaction(items), { room, payer }, "S17");
  assert.deepEqual(funded.map(f => f.account), ["choiceA","permissionA","crank"]);
  assert.equal(observed.fundedBeforeFinalize, true);
  await assert.rejects(doneFundingRpc(rpc, async () => finalized, crank, {}).sendRawTransaction([]), /Missed DONE/);
  const late = {};
  const race = [done, finalized];
  await doneFundingRpc({ ...rpc, sendRawTransaction: async () => "sig" }, async () => race.shift(), crank, late)
    .sendRawTransaction([]);
  assert.equal(late.fundedBeforeFinalize, false);
  // Submit in the last samples of the final candle so L1 confirms before Hydra finalizes.
  const near = { ...live, game: { round: 3, count: [40,40,40,37] } };
  const early = {};
  const order = [live, near, near];
  let sent = 0;
  await doneFundingRpc({ ...rpc, sendRawTransaction: async () => { sent = order.length; return "sig"; } },
    async () => order.shift(), crank, early).sendRawTransaction([]);
  assert.equal(sent, 1);
  assert.equal(early.fundedBeforeFinalize, true);
  assert.equal(early.fundedPhase, 2);
  const failed = {};
  await doneFundingRpc({ ...rpc, sendRawTransaction: async () => "sig",
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: { InstructionError: [0, "Custom"] } }] }) },
    async () => near, crank, failed).sendRawTransaction([]);
  assert.equal(failed.fundedBeforeFinalize, false);
});
