import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { assertDevnetUrl, connectTee, decodePrice, FEEDS, ringEntries, send } from "./olc.mjs";

test("ağ bağlantıları yalnız sabit devnet uçlarına açılır", () => {
  assert.equal(assertDevnetUrl("https://api.devnet.solana.com"), "https://api.devnet.solana.com");
  for (const url of [
    "https://api.mainnet-beta.solana.com",
    "https://devnet-tee.magicblock.app.attack.invalid",
    "https://api.devnet.solana.com@attack.invalid",
    "https://api.devnet.solana.com/redirect",
    "http://devnet-tee.magicblock.app",
  ]) {
    assert.throws(() => assertDevnetUrl(url), /devnet/);
  }
});

test("fiyat okuyucu tam doğrulamayı, kimliği ve yayını denetler", () => {
  const address = new PublicKey("4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss");
  const owner = new PublicKey("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
  const data = Buffer.alloc(133);
  data.set([234,161,14,36,172,239,15,232]);
  data[40] = 1;
  address.toBuffer().copy(data, 41);
  data.writeBigInt64LE(1500n, 73);
  data.writeBigInt64LE(1700000000n, 93);
  data.writeBigUInt64LE(1n, 125);
  assert.deepEqual(decodePrice({ owner, data }, address), { price: 1500, publishTime: 1700000000 });
  assert.throws(() => decodePrice({ owner: address, data }, address), /sahibi/);
  data[0] = 0;
  assert.throws(() => decodePrice({ owner, data }, address), /biçimi/);
  data[0] = 234;
  data[40] = 0;
  assert.throws(() => decodePrice({ owner, data }, address), /doğrulama/);
});

test("fiyat PDA'ları PnL Royale'de sabitlenen devnet hesaplarıyla eşleşir", () => {
  assert.deepEqual(FEEDS.map((pda) => pda.toBase58()), [
    "4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss",
    "4guYu7di8tSfFgt7hWntxr2v4ZJLf6yp4X8Dq7ECEbqW",
  ]);
});

test("TEE girişi challenge imzalar ve üç istekte de yönlendirmeyi engeller", async (t) => {
  const payer = Keypair.generate();
  const pubkey = payer.publicKey.toBase58();
  const challenge = "deneme-challenge";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([new URL(url), options]);
    switch (calls.length) {
      case 1: return Response.json({ challenge });
      case 2: return Response.json({ token: "deneme-token", expiresAt: Date.now() + 900_000 });
      case 3: return Response.json({ result: { identity: "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo" } });
      default: assert.fail("Beklenmeyen ağ çağrısı");
    }
  });
  const connection = await connectTee(payer);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([url, options]) => url.origin === "https://devnet-tee.magicblock.app" &&
    options.redirect === "error"));
  assert.equal(calls[0][0].pathname, "/auth/challenge");
  assert.equal(calls[0][0].searchParams.get("pubkey"), pubkey);
  assert.equal(calls[1][0].pathname, "/auth/login");
  assert.equal(calls[1][1].method, "POST");
  const body = JSON.parse(calls[1][1].body);
  assert.equal(body.pubkey, pubkey);
  assert.equal(body.challenge, challenge);
  assert.ok(nacl.sign.detached.verify(Buffer.from(challenge), bs58.decode(body.signature), payer.publicKey.toBytes()));
  assert.equal(JSON.parse(calls[2][1].body).method, "getIdentity");
  assert.equal(new URL(connection.rpcEndpoint).searchParams.get("token"), "deneme-token");
});

test("halka yeniden okunan kayıtları ve üzerine yazılanları ayırır", () => {
  assert.deepEqual(ringEntries(["d", "e", "c"], 5, 1), {
    entries: [[3, "c"], [4, "d"], [5, "e"]], lost: 1,
  });
  assert.deepEqual(ringEntries(["d", "e", "c"], 5, 5), { entries: [], lost: 0 });
  assert.deepEqual(ringEntries(["a", "b", ""], 2, 0), {
    entries: [[1, "a"], [2, "b"]], lost: 0,
  });
});

test("500 ms tikte 8 sn gecikme ve 32 sn sınırı geri okunur, 65. tikte kayıp sayılır", () => {
  const ring = Array.from({ length: 64 }, (_, i) => i + 1);
  for (const count of [1, 16, 64]) {
    const { entries, lost } = ringEntries(ring, 64 + count, 64);
    assert.equal(lost, 0);
    assert.deepEqual(entries, ring.slice(0, count).map(n => [64 + n, n]));
  }
  assert.equal(ringEntries(ring, 129, 64).lost, 1);
});

test("işlem son blok karmasıyla imzalanır ve RPC'den onay bekler", async () => {
  const payer = Keypair.generate();
  const blockhash = Keypair.generate().publicKey.toBase58();
  let submitted;
  let statusRead = false;
  const rpc = {
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 150 }),
    sendRawTransaction: async (bytes, options) => {
      const tx = Transaction.from(bytes);
      assert.equal(tx.recentBlockhash, blockhash);
      assert.ok(tx.verifySignatures());
      assert.equal(options.skipPreflight, false);
      const signature = bs58.encode(tx.signature);
      assert.equal(submitted, signature);
      return signature;
    },
    getSignatureStatuses: async (signatures) => {
      assert.deepEqual(signatures, [submitted]);
      statusRead = true;
      return { value: [{ confirmationStatus: "confirmed", err: null }] };
    },
  };
  const ix = SystemProgram.transfer({
    fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1,
  });
  await send(rpc, payer, ix, (signature) => { submitted = signature; });
  assert.equal(statusRead, true);
});
