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
  const { prepare, instructions, signers, destinations } = await settlementAccounts(rpc, acc);
  assert.equal(signers.length, 2);
  assert.equal(instructions.length, 4);
  assert.deepEqual(prepare.instructions[0].data, Buffer.of(1));
  assert.deepEqual(destinations, {aa: acc.aa, ab: signers[0].publicKey, ba: signers[1].publicKey, bb: acc.bb});
  for (const [i, owner] of [acc.a, acc.b].entries()) {
    assert.ok(SystemInstruction.decodeCreateAccount(instructions[i*2]).newAccountPubkey.equals(signers[i].publicKey));
    assert.ok(decodeInitializeAccount3Instruction(instructions[1+i*2]).data.owner.equals(owner));
  }
});
