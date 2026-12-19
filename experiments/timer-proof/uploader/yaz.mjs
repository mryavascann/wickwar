import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout as bekle } from 'node:timers/promises';

const require = createRequire(new URL('../client/package.json', import.meta.url));
const { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction,
  TransactionInstruction, LAMPORTS_PER_SOL, SystemProgram,
  SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } = require('@solana/web3.js');

const DEVNET = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
// İmza dizisi, mesaj başlığı, dört adres, blok özeti, talimat sayısı,
// fiyat talimatı ve Write (iki hesap, iki baytlık veri boyu, 16 bayt başlık).
export const PARCA_BOYU = 1232 - (65 + 3 + 129 + 32 + 1 + 12 + 6 + 16);

export function yazTalimat(buffer, yetkili, offset, bytes) {
  const head = Buffer.alloc(16);
  head.writeUInt32LE(1);
  head.writeUInt32LE(offset, 4);
  head.writeBigUInt64LE(BigInt(bytes.length), 8);
  return new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: buffer, isSigner: false, isWritable: true },
      { pubkey: yetkili, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([head, bytes]),
  });
}

export function islem(buffer, yetkili, recentBlockhash, offset, bytes) {
  return new Transaction({ feePayer: yetkili, recentBlockhash }).add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    yazTalimat(buffer, yetkili, offset, bytes),
  );
}

export function programDataAdresi(program) {
  return PublicKey.findProgramAddressSync([program.toBuffer()], LOADER)[0];
}

function hesapAc(fromPubkey, newAccountPubkey, space, lamports) {
  return SystemProgram.createAccount({ fromPubkey, newAccountPubkey, space, lamports, programId: LOADER });
}

export function olusturIslem(buffer, yetkili, recentBlockhash, boy, kira) {
  return new Transaction({ feePayer: yetkili, recentBlockhash }).add(
    hesapAc(yetkili, buffer, 37 + boy, kira),
    new TransactionInstruction({
      programId: LOADER, data: Buffer.alloc(4),
      keys: [
        { pubkey: buffer, isSigner: false, isWritable: true },
        { pubkey: yetkili, isSigner: false, isWritable: false },
      ],
    }),
  );
}

export function dagitIslem(buffer, yetkili, recentBlockhash, program, boy, kira) {
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2);
  data.writeBigUInt64LE(BigInt(boy), 4);
  return new Transaction({ feePayer: yetkili, recentBlockhash }).add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    hesapAc(yetkili, program, 36, kira),
    new TransactionInstruction({
      programId: LOADER, data,
      keys: [
        { pubkey: yetkili, isSigner: true, isWritable: true },
        { pubkey: programDataAdresi(program), isSigner: false, isWritable: true },
        { pubkey: program, isSigner: false, isWritable: true },
        { pubkey: buffer, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: yetkili, isSigner: true, isWritable: false },
      ],
    }),
  );
}

function programIslem(yetkili, recentBlockhash, program, data, hesaplar) {
  return new Transaction({ feePayer: yetkili, recentBlockhash }).add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    new TransactionInstruction({
      programId: LOADER, data,
      keys: [
        { pubkey: programDataAdresi(program), isSigner: false, isWritable: true },
        { pubkey: program, isSigner: false, isWritable: true },
        ...hesaplar,
      ],
    }),
  );
}

export function uzatIslem(yetkili, hash, program, ek) {
  const data = Buffer.alloc(8);
  data.writeUInt32LE(6);
  data.writeUInt32LE(ek, 4);
  return programIslem(yetkili, hash, program, data, [
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: yetkili, isSigner: true, isWritable: true },
  ]);
}

export function yukseltIslem(buffer, yetkili, hash, program) {
  return programIslem(yetkili, hash, program, Buffer.from([3, 0, 0, 0]), [
    { pubkey: buffer, isSigner: false, isWritable: true },
    { pubkey: yetkili, isSigner: false, isWritable: true },
    { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: yetkili, isSigner: true, isWritable: false },
  ]);
}

async function imzalaVeOnayla(rpc, kur, ...imzacilar) {
  const { blockhash, lastValidBlockHeight } = await tekrar(() => rpc.getLatestBlockhash('confirmed'));
  const tx = kur(blockhash);
  tx.sign(...imzacilar);
  const signature = await rpc.sendRawTransaction(tx.serialize(), {
    skipPreflight: false, preflightCommitment: 'confirmed',
  });
  const { value } = await rpc.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
  if (value.err) throw Error(signature + ' başarısız ' + JSON.stringify(value.err));
}

async function programOku(oku, program, yetkili) {
  const pda = programDataAdresi(program);
  const p = await oku(program);
  const d = await oku(pda);
  if (!p?.owner.equals(LOADER) || !p.executable || p.data.length !== 36 ||
      p.data.readUInt32LE() !== 2 || !p.data.subarray(4).equals(pda.toBuffer()))
    throw Error('Program hesabı doğrulanamadı.');
  if (!d?.owner.equals(LOADER) || d.data.length < 45 || d.data.readUInt32LE() !== 3)
    throw Error('ProgramData başlığı doğrulanamadı.');
  if (yetkili && (d.data[12] !== 1 || !d.data.subarray(13, 45).equals(yetkili.toBuffer())))
    throw Error('Yükseltme yetkilisi uyuşmuyor.');
  return { kod: d.data.subarray(45), lamports: d.lamports };
}

async function dagitimiDogrula(oku, program, so, yetkili) {
  const { kod } = await programOku(oku, program, yetkili);
  // Daha kısa bir yükseltmeden sonra kapasitenin kalanı sıfır olmalı.
  if (!kod.subarray(0, so.length).equals(so) ||
      (yetkili ? kod.subarray(so.length).some(b => b !== 0) : kod.length !== so.length))
    throw Error('ProgramData içeriği doğrulanamadı.');
  if (yetkili) console.log('YÜKSELTİLDİ', program.toBase58(), 'boy', so.length);
  else console.log('DAĞITILDI', program.toBase58(), 'programdata', programDataAdresi(program).toBase58(), 'boy', so.length);
}

export function veri(info, yetkili, min) {
  if (!info || !info.owner.equals(LOADER)) throw Error('Ara hesap yok veya sahibi yanlış.');
  const d = info.data;
  if (d.length < 37 || d.readUInt32LE() !== 1 || d[4] !== 1)
    throw Error('Geçersiz Buffer başlığı.');
  if (!d.subarray(5, 37).equals(yetkili.toBuffer())) throw Error('Yetkili uyuşmuyor.');
  if (d.length - 37 < min) throw Error('Ara hesap küçük.');
  return d.subarray(37);
}

export function parcalar(so, boy = PARCA_BOYU) {
  if (!Number.isSafeInteger(boy) || boy < 1) throw Error('Geçersiz parça boyu.');
  const liste = [];
  for (let offset = 0; offset < so.length; offset += boy)
    liste.push({ offset, bytes: so.subarray(offset, offset + boy) });
  return liste;
}

export function eksikler(so, data, boy = PARCA_BOYU) {
  return parcalar(so, boy).filter(({ offset, bytes }) =>
    !bytes.equals(data.subarray(offset, offset + bytes.length)));
}

export async function tekrar(fn, sleep = bekle) {
  for (let ms = 1000; ; ms = Math.min(ms * 2, 30000)) {
    try { return await fn(); }
    catch (e) {
      if (!/\b(429|50[0234])\b|fetch failed|network|socket|timeout|timed out|E(CONN|AI_|TIMEDOUT|NOTFOUND|PIPE|HOST|NET)|blockhash not found/i.test(e.message + ' ' + e.code))
        throw e;
      await sleep(ms);
    }
  }
}

export async function gonder(rpc, liste, imzala, {
  esz = 3, hiz = 3, now = () => performance.now(), sleep = bekle,
} = {}) {
  const aktif = [];
  let sira = 0, onay = 0, sonraki = 0;

  async function yolla(kayit) {
    await tekrar(async () => {
      const { blockhash } = await rpc.getLatestBlockhash('confirmed');
      if (kayit.hash === blockhash) throw Error('Blockhash not found (yenisi bekleniyor)');
      const raw = imzala(kayit.part, blockhash);
      while (now() < sonraki) await sleep(Math.ceil(sonraki - now()));
      sonraki = now() + 1000 / hiz;
      kayit.id = await rpc.sendRawTransaction(raw, {
        maxRetries: 0, skipPreflight: false, preflightCommitment: 'confirmed',
      });
      kayit.hash = blockhash;
      kayit.start = now();
    }, sleep);
  }

  while (sira < liste.length || aktif.length) {
    while (sira < liste.length && aktif.length < esz) {
      const kayit = { part: liste[sira++] };
      await yolla(kayit);
      aktif.push(kayit);
      if (now() - aktif[0].start >= 1000) break;
    }
    await sleep(1000);
    // RPC bir sorguda en çok 256 imza alır.
    for (let i = 0; i < aktif.length; i += 256) {
      const grup = aktif.slice(i, i + 256);
      const { value } = await tekrar(() => rpc.getSignatureStatuses(grup.map(k => k.id)), sleep);
      for (const [j, k] of grup.entries()) {
        const durum = value[j];
        if (durum?.err) throw Error(k.id + ' başarısız ' + JSON.stringify(durum.err));
        if (['confirmed', 'finalized'].includes(durum?.confirmationStatus)) {
          k.bitti = true;
          if (++onay % 20 === 0) console.log('Onaylanan', onay + '/' + liste.length);
        } else if (now() - k.start >= 30000) {
          await yolla(k);
        }
      }
    }
    for (let i = aktif.length - 1; i >= 0; i--) if (aktif[i].bitti) aktif.splice(i, 1);
  }
}

export async function calistir(rpc, opts) {
  if (await tekrar(() => rpc.getGenesisHash()) !== DEVNET) throw Error('Devnet doğrulanamadı.');
  const { so, buffer, yetkili, kuru, anahtar } = opts;
  const bakiye = async etiket => {
    const miktar = await tekrar(() => rpc.getBalance(yetkili, 'confirmed'));
    console.log(etiket, miktar / LAMPORTS_PER_SOL, 'SOL');
    return miktar;
  };
  const oku = adres => tekrar(() => rpc.getAccountInfo(adres, 'confirmed'));
  const kira = boy => tekrar(() => rpc.getMinimumBalanceForRentExemption(boy, 'confirmed'));
  const program = opts.dagit ? opts.programAnahtar.publicKey : opts.yukselt ? opts.program : null;
  const kontrol = info => {
    const data = veri(info, yetkili, so.length);
    if (program && data.length !== so.length) throw Error('Dağıtım için ara hesap boyu dosyayla eşleşmeli.');
    return data;
  };
  const baslangic = await bakiye('Başlangıç');
  const toplam = Math.ceil(so.length / PARCA_BOYU);
  try {
    const pay = 0.05 * LAMPORTS_PER_SOL;
    if (baslangic < pay) throw Error('Bakiye 0,05 SOL altında.');
    if (opts.dagit && await oku(program)) {
      console.log('Program hesabı zaten var, dağıtım atlandı.');
      await dagitimiDogrula(oku, program, so);
      return 0;
    }
    const onceki = opts.yukselt && await programOku(oku, program, yetkili);
    // ExtendProgram refuses growth below 10240 bytes, so round small growth up.
    const eksik = onceki ? Math.max(0, so.length - onceki.kod.length) : 0;
    const ek = eksik ? Math.max(eksik, 10240) : 0;
    const mevcut = await oku(buffer);
    const ac = !mevcut && (opts.olustur || opts.yukselt);
    let data = ac ? Buffer.alloc(so.length) : kontrol(mevcut);
    const araKira = ac ? await kira(37 + so.length) : 0;
    const veriKira = opts.dagit ? await kira(45 + so.length) :
      ek ? Math.max(0, await kira(45 + onceki.kod.length + ek) - onceki.lamports) : 0;
    const gereken = araKira + veriKira + pay;
    console.log('Gereken', gereken / LAMPORTS_PER_SOL, 'SOL · ara hesap', araKira,
      '· programdata', veriKira, '· ücret payı', pay, 'lamport');
    if (baslangic < gereken) throw Error('Bakiye yetersiz.');
    if (ac) {
      console.log('Ara hesap açılacak', buffer.toBase58(), 'boy', 37 + so.length);
      if (!kuru) {
        await imzalaVeOnayla(rpc, hash => olusturIslem(buffer, yetkili, hash, so.length, araKira),
          anahtar, opts.bufferAnahtar);
        data = kontrol(await oku(buffer));
      }
    } else if (opts.olustur) console.log('Ara hesap geçerli, açılış atlandı.');
    const liste = eksikler(so, data);
    console.log('Toplam', toplam, '· Aynı', toplam - liste.length, '· Eksik', liste.length);
    if (kuru) {
      if (ek) console.log('ExtendProgram ek bayt', ek);
      if (opts.yukselt) console.log('Bayt doğrulamasından sonra yükseltilecek', program.toBase58());
      else if (program) console.log('Bayt doğrulamasından sonra dağıtılacak', program.toBase58(),
        'programdata', programDataAdresi(program).toBase58());
      return 0;
    }
    await gonder(rpc, liste, ({ offset, bytes }, hash) => {
      const tx = islem(buffer, yetkili, hash, offset, bytes);
      tx.sign(anahtar);
      return tx.serialize();
    }, opts);
    const kalan = eksikler(so, kontrol(await oku(buffer))).length;
    console.log(kalan ? 'EKSİK' : 'TAMAM', kalan || toplam);
    if (kalan) return 1;
    if (opts.yukselt) {
      if (ek) {
        await imzalaVeOnayla(rpc, hash => uzatIslem(yetkili, hash, program, ek), anahtar);
        // The loader refuses an upgrade in the same slot as the extension.
        await (opts.sleep ?? bekle)(2000);
      }
      await imzalaVeOnayla(rpc, hash => yukseltIslem(buffer, yetkili, hash, program), anahtar);
      await dagitimiDogrula(oku, program, so, yetkili);
    } else if (opts.dagit) {
      const programKira = await kira(36);
      await imzalaVeOnayla(rpc, hash => dagitIslem(buffer, yetkili, hash, program, so.length, programKira),
        anahtar, opts.programAnahtar);
      await dagitimiDogrula(oku, program, so);
    }
    return 0;
  } finally {
    await bakiye('Son');
  }
}

async function anahtarOku(yol) {
  try {
    const d = JSON.parse(await readFile(yol, 'utf8'));
    if (!Array.isArray(d) || d.length !== 64 || !d.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
      throw Error();
    return Keypair.fromSecretKey(Uint8Array.from(d));
  } catch { throw Error('Anahtar okunamadı veya geçersiz.'); }
}

async function main() {
  const metin = { type: 'string' };
  const { values: v } = parseArgs({ options: {
    anahtar: metin, buffer: metin, so: metin, yetkili: metin,
    kuru: { type: 'boolean' }, esz: metin, hiz: metin,
    olustur: { type: 'boolean' }, 'buffer-anahtar': metin,
    dagit: { type: 'boolean' }, 'program-anahtar': metin,
    yukselt: { type: 'boolean' }, program: metin,
  } });
  if (v.yukselt && (v.dagit || v['program-anahtar'] || !v.program || !v['buffer-anahtar']))
    throw Error('--yukselt için --program ve --buffer-anahtar gerekli, dağıtım seçenekleri kullanılamaz.');
  if (v.program && !v.yukselt) throw Error('--program yalnız --yukselt ile kullanılabilir.');
  const program = v.yukselt && new PublicKey(v.program);
  if (v.olustur && !v['buffer-anahtar']) throw Error('--olustur için --buffer-anahtar gerekli.');
  if (v.dagit && !v['program-anahtar']) throw Error('--dagit için --program-anahtar gerekli.');
  if ((!v.buffer && !v['buffer-anahtar']) || !v.so || (!v.anahtar && !(v.kuru && v.yetkili)) ||
      (v.yetkili && (!v.kuru || v.anahtar)))
    throw Error('--buffer ve --so ile --anahtar verin. --kuru için anahtar yerine --yetkili kullanılabilir.');
  const esz = Number(v.esz ?? 3), hiz = Number(v.hiz ?? 3);
  if (![esz, hiz].every(n => Number.isSafeInteger(n) && n > 0))
    throw Error('--esz ve --hiz pozitif tam sayı olmalı.');
  const bufferAnahtar = v['buffer-anahtar'] && await anahtarOku(v['buffer-anahtar']);
  const programAnahtar = v.dagit && await anahtarOku(v['program-anahtar']);
  const buffer = v.buffer ? new PublicKey(v.buffer) : bufferAnahtar.publicKey;
  if (bufferAnahtar && !buffer.equals(bufferAnahtar.publicKey)) throw Error('--buffer ile --buffer-anahtar uyuşmuyor.');
  const so = await readFile(v.so);
  if (!so.length) throw Error('Boş program dosyası.');
  const anahtar = v.anahtar && await anahtarOku(v.anahtar);
  const yetkili = anahtar?.publicKey ?? new PublicKey(v.yetkili);
  const rpc = new Connection('https://api.devnet.solana.com', {
    commitment: 'confirmed', disableRetryOnRateLimit: true,
  });
  return calistir(rpc, { so, buffer, yetkili, anahtar, kuru: v.kuru, esz, hiz,
    olustur: v.olustur, dagit: v.dagit, yukselt: v.yukselt, program, bufferAnahtar, programAnahtar });
}

if (import.meta.main) {
  main().then(code => { process.exitCode = code; }).catch(e => {
    console.error(e.message);
    if (Array.isArray(e.logs)) console.error(e.logs.join('\n'));
    process.exitCode = 1;
  });
}
