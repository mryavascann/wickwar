import test from "node:test";
import assert from "node:assert/strict";
import { errorLabel } from "./e2e.mjs";
import { main, payout, compare, expectedLines, rejection, rejectionReason, shouldRetry, windowClosed, replay } from "./scenarios.mjs";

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
  assert.equal((await main(["--kuru"])).length, 12);
  assert.deepEqual((await main(["--payer","missing","--kuru","--only","S1,S4"])).map(x => x.id), ["S1","S4"]);
  assert.equal(fetch.mock.callCount(), 0);
});
test("reject unknown scenarios and other programs", async () => {
  await assert.rejects(main(["--kuru","--only","S13"]));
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
  const { addresses, validatePlan, builder, IDL, COINS, STAKE } = await import("./e2e.mjs");
  const { Keypair, Transaction } = await import("@solana/web3.js");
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
