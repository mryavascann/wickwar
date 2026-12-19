import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { gonder, tekrar, calistir, PARCA_BOYU, eksikler, islem, parcalar, veri, yazTalimat,
  olusturIslem, dagitIslem, programDataAdresi, uzatIslem, yukseltIslem } from './yaz.mjs';

const require = createRequire(new URL('../client/package.json', import.meta.url));
const { ComputeBudgetProgram, PublicKey, Transaction } = require('@solana/web3.js');

const loader = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const tampon = new PublicKey(Buffer.alloc(32, 2));
const yetkili = new PublicKey(Buffer.alloc(32, 3));
const blokOzeti = new PublicKey(Buffer.alloc(32, 4)).toBase58();

function hesap(icerik) {
  return {
    owner: loader,
    data: Buffer.concat([Buffer.from([1, 0, 0, 0, 1]), yetkili.toBuffer(), icerik]),
  };
}

test('Write talimatı offset ve uzunluğu küçük uçlu kodlar', () => {
  const talimat = yazTalimat(tampon, yetkili, 0x01020304, Buffer.from([0xaa, 0xbc, 0x00]));
  assert.ok(talimat.programId.equals(loader));
  assert.equal(talimat.keys.length, 2);
  assert.deepEqual(talimat.keys[0], { pubkey: tampon, isSigner: false, isWritable: true });
  assert.deepEqual(talimat.keys[1], { pubkey: yetkili, isSigner: true, isWritable: false });
  assert.equal(talimat.data.toString('hex'), '01000000040302010300000000000000aabc00');
});

test('parça bölme kısa son parçayı ve boş girdiyi işler', () => {
  assert.deepEqual(parcalar(Buffer.from([1, 2, 3, 4, 5]), 2), [
    { offset: 0, bytes: Buffer.from([1, 2]) },
    { offset: 2, bytes: Buffer.from([3, 4]) },
    { offset: 4, bytes: Buffer.from([5]) },
  ]);
  assert.deepEqual(parcalar(Buffer.alloc(0), 2), []);
});

test('başlık geçerliyse veri 37. bayttan başlar', () => {
  const icerik = Buffer.from([0, 10, 20, 30]);
  assert.deepEqual(veri(hesap(icerik), yetkili, 4), icerik);
  assert.deepEqual(veri(hesap(icerik), yetkili, 2), icerik);
});

test('sahibi, türü, yetkilisi veya boyu geçersiz ara hesap reddedilir', () => {
  const icerik = Buffer.alloc(4);
  const yanlisSahip = { ...hesap(icerik), owner: tampon };
  const yanlisTur = hesap(icerik);
  yanlisTur.data.writeUInt32LE(2);
  const yetkisiz = hesap(icerik);
  yetkisiz.data[4] = 0;
  const kisaBaslik = { ...hesap(icerik), data: Buffer.alloc(36) };
  for (const gecersiz of [yanlisSahip, yanlisTur, yetkisiz, kisaBaslik]) {
    assert.throws(() => veri(gecersiz, yetkili, 4));
  }
  assert.throws(() => veri(hesap(icerik), tampon, 4));
  assert.throws(() => veri(hesap(icerik), yetkili, 5));
});

test('aynı parçaları atlar ve fark içeren parçaları sırasıyla verir', () => {
  const dosya = Buffer.from([1, 2, 3, 4, 5, 6, 7]);
  const zincir = Buffer.from([1, 0, 3, 4, 5, 6, 0, 99]);
  assert.deepEqual(eksikler(dosya, zincir, 2), [
    { offset: 0, bytes: Buffer.from([1, 2]) },
    { offset: 6, bytes: Buffer.from([7]) },
  ]);
  assert.deepEqual(eksikler(dosya, dosya, 2), []);
});

test('en büyük parça, fiyat talimatı ve tek imzayla 1232 bayta sığar', () => {
  const olustur = (boy) => islem(tampon, yetkili, blokOzeti, 0, Buffer.alloc(boy));
  const serialize = (tx) => tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const tx = olustur(PARCA_BOYU);
  assert.ok(tx instanceof Transaction);
  assert.equal(tx.instructions.length, 2);
  const fiyat = tx.instructions.find(({ programId }) => programId.equals(ComputeBudgetProgram.programId));
  assert.ok(fiyat);
  assert.deepEqual(fiyat.data, ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }).data);
  assert.equal(tx.compileMessage().header.numRequiredSignatures, 1);
  assert.equal(serialize(tx).length, 1232);
  assert.throws(() => serialize(olustur(PARCA_BOYU + 1)), /1233.*1232/);
});




test('429 ve ağ hatalarında bekleme 30 saniyede sınırlanır', async () => {
  const waits = []
  let n = 0
  await tekrar(async () => {
    if (++n <= 7) throw new Error(n % 2 ? '429 Too Many Requests' : 'fetch failed')
  }, async ms => waits.push(ms))
  assert.deepEqual(waits, [1000,2000,4000,8000,16000,30000,30000])
  await assert.rejects(tekrar(async () => { throw Error('geçersiz') }), /geçersiz/)
})

test('toplu onay, hız, eşzamanlılık ve 30 saniyede yeni blok özeti', async () => {
  let t = 0, block = 0
  const sent = [], batches = []
  const rpc = {
    async getLatestBlockhash() { return { blockhash: ++block } },
    async sendRawTransaction(raw) {
      sent.push([t, ...raw])
      return String(sent.length)
    },
    async getSignatureStatuses(ids) {
      batches.push([...ids])
      return { value: ids.map(id => id === '1' ? null : {confirmationStatus:'confirmed'}) }
    }
  }
  await gonder(rpc, [0,1,2,3], (part, hash) => [part, hash], {
    esz: 2, hiz: 2, now: () => t, sleep: async ms => { t += ms }
  })
  assert.deepEqual(sent.map(s => s[1]), [0,1,2,3,0])
  assert.ok(sent[4][0] >= 30000 && sent[4][2] !== sent[0][2])
  assert.ok(batches.some(b => b.length === 2) && batches.every(b => b.length <= 2))
  for (let i=2; i<sent.length; i++) assert.ok(sent[i][0]-sent[i-2][0] >= 1000)
})

test('yanlış ağda hesap okunmadan durur', async () => {
  await assert.rejects(calistir({getGenesisHash: async () => 'yanlış'}, {}), /devnet/i)
})

const opts = { so: Buffer.from([1, 2]), buffer: tampon, yetkili };
function sahteRpc(miktar, veriler) {
  return {
    async getGenesisHash() { return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; },
    async getBalance() { return miktar; },
    async getAccountInfo() { return hesap(veriler.shift()); },
  };
}

test('kuru çalıştırma eksik parçada imzalamadan ve göndermeden çıkar', async () => {
  const rpc = sahteRpc(50_000_000, [Buffer.alloc(2)]);
  assert.equal(await calistir(rpc, { ...opts, kuru: true }), 0);
});

test('düşük bakiyede ara hesap bile okunmaz', async () => {
  await assert.rejects(calistir(sahteRpc(49_999_999, []), opts), /Bakiye/);
});

test('tamamlanmış hesap da tekrar okunur ve son fark çıkış kodunu belirler', async () => {
  for (const kod of [0, 1]) {
    const veriler = [opts.so, kod ? Buffer.from([1, 3]) : opts.so];
    assert.equal(await calistir(sahteRpc(50_000_000, veriler), opts), kod);
    assert.equal(veriler.length, 0);
  }
});

const { SystemProgram, SystemInstruction, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } =
  require('@solana/web3.js');
const ornekProgram = new PublicKey(Buffer.alloc(32, 5));
const ornekPda = new PublicKey('9afzZEezThweVRF8geaGKNqcqyqmk8eu38PMNTY8SUEq');

function hesapAcmaKontrolu(tx, hedef, space, lamports) {
  const ac = tx.instructions.at(-2);
  assert.deepEqual(SystemInstruction.decodeCreateAccount(ac), {
    fromPubkey: yetkili, newAccountPubkey: hedef, lamports, space, programId: loader,
  });
  const mesaj = tx.compileMessage();
  assert.equal(mesaj.header.numRequiredSignatures, 2);
  assert.deepEqual(mesaj.accountKeys.slice(0, 2), [yetkili, hedef]);
  assert.ok(tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length <= 1232);
}

test('InitializeBuffer baytları, hesapları ve iki imzalı açılış işleminin boyu', () => {
  const tx = olusturIslem(tampon, yetkili, blokOzeti, 315408, 123456);
  hesapAcmaKontrolu(tx, tampon, 315408 + 37, 123456);
  const baslat = tx.instructions.at(-1);
  assert.ok(baslat.programId.equals(loader));
  assert.equal(baslat.data.toString('hex'), '00000000');
  assert.deepEqual(baslat.keys, [
    { pubkey: tampon, isSigner: false, isWritable: true },
    { pubkey: yetkili, isSigner: false, isWritable: false },
  ]);
});

test('DeployWithMaxDataLen baytları, PDA, hesap sırası, bütçe ve iki imzalı işlemin boyu', () => {
  assert.ok(programDataAdresi(ornekProgram).equals(ornekPda));
  const tx = dagitIslem(tampon, yetkili, blokOzeti, ornekProgram, 315408, 987654);
  hesapAcmaKontrolu(tx, ornekProgram, 36, 987654);
  assert.equal(tx.instructions.length, 4);
  for (const beklenen of [
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
  ]) assert.ok(tx.instructions.some(ix => ix.programId.equals(beklenen.programId) && ix.data.equals(beklenen.data)));
  const dagit = tx.instructions.at(-1);
  assert.ok(dagit.programId.equals(loader));
  assert.equal(dagit.data.toString('hex'), '0200000010d0040000000000');
  assert.deepEqual(dagit.keys, [
    { pubkey: yetkili, isSigner: true, isWritable: true },
    { pubkey: ornekPda, isSigner: false, isWritable: true },
    { pubkey: ornekProgram, isSigner: false, isWritable: true },
    { pubkey: tampon, isSigner: false, isWritable: true },
    { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: yetkili, isSigner: true, isWritable: false },
  ]);
});

function deneme() {
  const { Keypair } = require('@solana/web3.js');
  const [anahtar, bufferAnahtar, programAnahtar] = Array.from({ length: 3 }, () => Keypair.generate());
  const ayar = { so: opts.so, anahtar, bufferAnahtar, programAnahtar,
    yetkili: anahtar.publicKey, buffer: bufferAnahtar.publicKey,
    olustur: true, dagit: true, sleep: async () => {} };
  const kiralar = [], adimlar = [];
  const rpc = {
    ...sahteRpc(50_000_086),
    async getMinimumBalanceForRentExemption(n) { kiralar.push(n); return n; },
    async getAccountInfo() { return null; },
    async getLatestBlockhash() { return { blockhash: blokOzeti, lastValidBlockHeight: 100 }; },
    async sendRawTransaction(raw, config) {
      assert.equal(config.skipPreflight, false);
      const tx = Transaction.from(raw);
      assert.ok(tx.verifySignatures());
      adimlar.push(tx.instructions.at(-1).data.readUInt32LE());
      return 'imza';
    },
    async confirmTransaction() { adimlar.push('onay'); return { value: { err: null } }; },
  };
  return { rpc, ayar, kiralar, adimlar };
}

test('kuru planda kiralar ve ücret payı hesaplanır, işlem hazırlanmaz', async () => {
  const { rpc, ayar, kiralar } = deneme();
  delete rpc.getLatestBlockhash;
  assert.equal(await calistir(rpc, { ...ayar, kuru: true }), 0);
  assert.deepEqual(kiralar, [39, 47]);
  rpc.getBalance = async () => 50_000_085;
  await assert.rejects(calistir(rpc, ayar), /Bakiye/);
});

test('mevcut ara hesap yeniden açılmaz, son okumada fark varsa dağıtım yapılmaz', async () => {
  const { rpc, ayar, adimlar } = deneme();
  const veriler = [ayar.so, Buffer.alloc(2)];
  rpc.getAccountInfo = async adres => adres.equals(ayar.buffer) ? {
    owner: loader, data: Buffer.concat([Buffer.from([1,0,0,0,1]), ayar.yetkili.toBuffer(), veriler.shift()])
  } : null;
  assert.equal(await calistir(rpc, ayar), 1);
  assert.deepEqual(adimlar, []);
});

test('açılış ve dağıtım onaylanır, program ile programdata zincirden doğrulanır', async () => {
  const { rpc, ayar, adimlar } = deneme();
  const program = ayar.programAnahtar.publicKey;
  const [pda] = PublicKey.findProgramAddressSync([program.toBuffer()], loader);
  rpc.getAccountInfo = async adres => {
    if (!adimlar.length) return null;
    assert.equal(adimlar.at(-1), 'onay');
    if (adres.equals(ayar.buffer)) return { owner: loader,
      data: Buffer.concat([Buffer.from([1,0,0,0,1]), ayar.yetkili.toBuffer(), ayar.so]) };
    if (adres.equals(program)) return { owner: loader, executable: true,
      data: Buffer.concat([Buffer.from([2,0,0,0]), pda.toBuffer()]) };
    assert.ok(adres.equals(pda));
    return { owner: loader, data: Buffer.concat([Buffer.from([3]), Buffer.alloc(11),
      Buffer.from([1]), ayar.yetkili.toBuffer(), ayar.so]) };
  };
  assert.equal(await calistir(rpc, ayar), 0);
  assert.deepEqual(adimlar, [0, 'onay', 2, 'onay']);
  // Dağıtımdan sonra ara hesap kapanmış olsa da tekrar gönderme.
  assert.equal(await calistir(rpc, ayar), 0);
  assert.deepEqual(adimlar, [0, 'onay', 2, 'onay']);
  await assert.rejects(calistir(rpc, { ...ayar, so: Buffer.from([1, 3]) }), /ProgramData/);
});

test('ExtendProgram ve Upgrade baytları, hesap sırası, imzalar ve boyut', () => {
  const w = pubkey => ({ pubkey, isSigner: false, isWritable: true });
  const r = pubkey => ({ pubkey, isSigner: false, isWritable: false });
  const ortak = [w(ornekPda), w(ornekProgram)];
  const uzat = uzatIslem(yetkili, blokOzeti, ornekProgram, 0x01020304);
  const yukselt = yukseltIslem(tampon, yetkili, blokOzeti, ornekProgram);
  for (const [tx, hex, keys] of [
    [uzat, '0600000004030201', [...ortak, r(SystemProgram.programId), { ...w(yetkili), isSigner: true }]],
    [yukselt, '03000000', [...ortak, w(tampon), w(yetkili), r(SYSVAR_RENT_PUBKEY),
      r(SYSVAR_CLOCK_PUBKEY), { ...r(yetkili), isSigner: true }]],
  ]) {
    const ix = tx.instructions.at(-1);
    assert.ok(ix.programId.equals(loader));
    assert.equal(ix.data.toString('hex'), hex);
    assert.deepEqual(ix.keys, keys);
    assert.equal(tx.compileMessage().header.numRequiredSignatures, 1);
    assert.ok(tx.serialize({ requireAllSignatures: false }).length <= 1232);
  }
});

function yukseltmeDenemesi(boy) {
  const d = deneme();
  const { rpc, ayar, adimlar } = d;
  Object.assign(ayar, { dagit: false, olustur: false, yukselt: true, program: ornekProgram });
  rpc.getBalance = async () => 1_000_000_000; // extension rent covers the 10240-byte minimum
  rpc.getSignatureStatuses = async () => ({ value: [{ confirmationStatus: 'confirmed' }] });
  rpc.getAccountInfo = async adres => {
    if (adres.equals(ornekProgram)) return { owner: loader, executable: true,
      data: Buffer.concat([Buffer.from([2,0,0,0]), ornekPda.toBuffer()]) };
    if (adres.equals(ayar.buffer)) return adimlar.length ? { owner: loader,
      data: Buffer.concat([Buffer.from([1,0,0,0,1]), ayar.yetkili.toBuffer(),
        adimlar.includes(1) ? ayar.so : Buffer.alloc(ayar.so.length)]) } : null;
    assert.ok(adres.equals(ornekPda));
    const veri = Buffer.alloc(adimlar.includes(6) ? ayar.so.length : boy);
    if (adimlar.includes(3)) ayar.so.copy(veri);
    return { owner: loader, lamports: 45 + boy, data: Buffer.concat([Buffer.from([3]),
      Buffer.alloc(11), Buffer.from([1]), ayar.yetkili.toBuffer(), veri]) };
  };
  return d;
}

test('yükseltme yalnız kapasite yetmezse uzatır, kuru planda imzalamaz', async () => {
  for (const boy of [1, 2, 3]) {
    const { rpc, ayar, adimlar } = yukseltmeDenemesi(boy);
    assert.equal(await calistir(rpc, { ...ayar, kuru: true }), 0);
    assert.deepEqual(adimlar, []);
    assert.equal(await calistir(rpc, ayar), 0);
    assert.deepEqual(adimlar, [0, 'onay', 1, ...(boy < 2 ? [6, 'onay'] : []), 3, 'onay']);
  }
});

test('yazma sonrası ara hesapta fark kalırsa uzatma ve yükseltme durur', async () => {
  const { rpc, ayar, adimlar } = yukseltmeDenemesi(1);
  const oku = rpc.getAccountInfo;
  rpc.getAccountInfo = async adres => {
    const info = await oku(adres);
    if (adres.equals(ayar.buffer) && adimlar.includes(1)) info.data[37] ^= 1;
    return info;
  };
  assert.equal(await calistir(rpc, ayar), 1);
  assert.deepEqual(adimlar, [0, 'onay', 1]);
});

test('yanlış yetki veya yükseltmeden sonra bozuk içerik reddedilir', async () => {
  for (const yetki of [true, false]) {
    const { rpc, ayar, adimlar } = yukseltmeDenemesi(3);
    const oku = rpc.getAccountInfo;
    rpc.getAccountInfo = async adres => {
      const info = await oku(adres);
      if (adres.equals(ornekPda)) info.data[yetki ? 13 : 45] ^= 1;
      return info;
    };
    await assert.rejects(calistir(rpc, ayar), yetki ? /yetkili/i : /ProgramData/);
    if (yetki) assert.deepEqual(adimlar, []);
  }
});
