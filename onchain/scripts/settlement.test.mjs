import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, decodeInitializeAccount3Instruction } from "@solana/spl-token";
import { addresses, settlementAccounts } from "./e2e.mjs";

test("settlement opens a missing ATA, replaces delegated and reassigned accounts, and keeps a clean ATA", async () => {
  const acc = addresses(Array.from({length:7}, () => Keypair.generate()));
  function account(owner, mint, delegated = false) {
    const data = Buffer.alloc(165);
    data.set(mint.toBytes());
    data.set(owner.toBytes(), 32);
    data[72] = Number(delegated);
    data[108] = 1;
    return { data, owner: TOKEN_PROGRAM_ID };
  }
  const rpc = {
    getMultipleAccountsInfo: async () => [null, account(acc.a, acc.mintB, true),
      account(acc.a, acc.mintA), account(acc.b, acc.mintB)],
    getMinimumBalanceForRentExemption: async () => 2039280,
  };
  const { prepare, instructions, signers, destinations } = await settlementAccounts(rpc, acc, 1);
  assert.equal(signers.length, 2);
  assert.equal(instructions.length, 4);
  assert.deepEqual(prepare.instructions[0].data, Buffer.of(1));
  assert.deepEqual(destinations, {aa: acc.aa, ab: signers[0].publicKey, ba: signers[1].publicKey, bb: acc.bb});
  for (const [i, owner] of [acc.a, acc.b].entries()) {
    assert.ok(SystemInstruction.decodeCreateAccount(instructions[i*2]).newAccountPubkey.equals(signers[i].publicKey));
    assert.ok(decodeInitializeAccount3Instruction(instructions[1+i*2]).data.owner.equals(owner));
  }
});

for (const [result, bad, prepared] of [
  [3, "1111", ["aa", "ab"]], [4, "1110", ["aa"]],
  [2, "1100", []], [2, "1110", ["ba"]], [1, "1011", ["aa"]],
  [2, "1111", ["ba", "bb"]], [1, "1111", ["aa", "ab"]],
  [1, "11--", ["aa"]],
]) test(`settlement result ${result} keeps losing recipients atomic (${bad})`, async () => {
  const acc = addresses(Array.from({length:7}, () => Keypair.generate()));
  const rpc = {
    getMultipleAccountsInfo: async () => [...bad].map((flag, i) => {
      if (flag === "-") return null;
      const data = Buffer.alloc(165);
      data.set((i % 2 ? acc.mintB : acc.mintA).toBytes());
      data.set((i < 2 ? acc.a : acc.b).toBytes(), 32);
      data[72] = Number(flag);
      data[108] = 1;
      return { data, owner: TOKEN_PROGRAM_ID };
    }),
    getMinimumBalanceForRentExemption: async () => 2039280,
  };
  const { prepare, destinations, signers } = await settlementAccounts(rpc, acc, result);
  assert.equal(prepare.instructions.length, 2 * prepared.length);
  assert.deepEqual(prepare.signers.map(s => s.publicKey), prepared.map(n => destinations[n]));
  assert.deepEqual(signers.map(s => s.publicKey), Object.keys(destinations)
    .filter((n, i) => bad[i] === "1" && !prepared.includes(n)).map(n => destinations[n]));
});
