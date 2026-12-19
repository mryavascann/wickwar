import { readFeed, freshPair, summarize } from "./feeds.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import { decodeInitializeMint2Instruction, decodeMintToInstruction } from "@solana/spl-token";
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
  const types = { create_room: [{ array: ["u64", 2] }, "pubkey"], join_room: ["pubkey"], choose: ["i8"] };
  const idl = {
    address: PROGRAM,
    instructions: Object.entries(plan.instructions).map(([name, accounts], idx) => ({
      name, accounts: accounts.map(name => ({ name })), discriminator: [idx],
      args: (types[name] ?? []).map((type, i) => ({ name: "arg" + i, type })),
    })),
  };
  await validatePlan(plan, idl);
  idl.instructions[0].accounts.pop();
  await assert.rejects(validatePlan(plan, idl), /account mismatch/);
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

test("settlement checks each mint, each player, community and both vaults", () => {
  const prior = { a: ["100", "0"], b: ["0", "200"] };
  const after = { a: ["100", "194"], b: ["0", "0"], community: ["0", "6"], vaults: ["0", "0"] };
  checkPayout(prior, after, "A");
  checkPayout(prior, { ...prior, community: ["0", "0"], vaults: ["0", "0"] }, "refund");
  checkPayout(prior, { ...after, a: ["0","0"], b: ["97","200"], community: ["3","0"] }, "B");
  assert.throws(() => checkPayout(prior, { ...after, community: ["1", "5"] }, "A"));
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
