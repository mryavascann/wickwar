import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout as bekle } from 'node:timers/promises';

const require = createRequire(new URL('../client/package.json', import.meta.url));
const { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction,
  TransactionInstruction, LAMPORTS_PER_SOL, SystemProgram,
  SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } = require('@solana/web3.js');

const AGLAR = new Map([
  ['devnet', {
    genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    rpc: 'https://api.devnet.solana.com', esz: 3, hiz: 3,
  }],
  ['mainnet', {
    genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    rpc: 'https://api.mainnet-beta.solana.com', esz: 1, hiz: 1,
  }],
]);
const WICKWAR = new PublicKey('B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ');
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

async function imzalaVeOnayla(rpc, kur, sleep, ...imzacilar) {
  const { blockhash, lastValidBlockHeight } = await tekrar(() => rpc.getLatestBlockhash('confirmed'), sleep);
  const tx = kur(blockhash);
  tx.sign(...imzacilar);
  const raw = tx.serialize();
  const signature = await tekrar(() => rpc.sendRawTransaction(raw, {
    skipPreflight: false, preflightCommitment: 'confirmed',
  }), sleep, false);
  const { value } = await tekrar(() =>
    rpc.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed'), sleep, false);
  if (value.err) throw Error(signature + ' başarısız ' + JSON.stringify(value.err));
}

async function programOku(oku, program, yetkili, p) {
  const pda = programDataAdresi(program);
  p ??= await oku(program);
  if (!p?.owner.equals(LOADER) || !p.executable || p.data.length !== 36 ||
      p.data.readUInt32LE() !== 2 || !p.data.subarray(4).equals(pda.toBuffer()))
    throw Error('Program hesabı doğrulanamadı.');
  const d = await oku(pda);
  if (!d?.owner.equals(LOADER) || d.data.length < 45 || d.data.readUInt32LE() !== 3)
    throw Error('ProgramData başlığı doğrulanamadı.');
  if (yetkili && (d.data[12] !== 1 || !d.data.subarray(13, 45).equals(yetkili.toBuffer())))
    throw Error('Yükseltme yetkilisi uyuşmuyor.');
  return { kod: d.data.subarray(45), lamports: d.lamports, programLamports: p.lamports };
}

async function dagitimiDogrula(oku, program, so, yetkili, yukselt, mevcutProgram) {
  const durum = await programOku(oku, program, yetkili, mevcutProgram);
  const { kod } = durum;
  // Daha kısa bir yükseltmeden sonra kapasitenin kalanı sıfır olmalı.
  if (!kod.subarray(0, so.length).equals(so) ||
      (yukselt ? kod.subarray(so.length).some(b => b !== 0) : kod.length !== so.length))
    throw Error('ProgramData içeriği doğrulanamadı.');
  if (yukselt) console.log('YÜKSELTİLDİ', program.toBase58(), 'boy', so.length);
  else console.log('DAĞITILDI', program.toBase58(), 'programdata', programDataAdresi(program).toBase58(), 'boy', so.length);
  return durum;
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

export async function tekrar(fn, sleep = bekle, eskiBlokuDene = true) {
  for (let ms = 1000; ; ms = Math.min(ms * 2, 30000)) {
    try { return await fn(); }
    catch (e) {
      const hata = e.message + ' ' + e.code;
      if (!/\b(429|50[0234])\b|fetch failed|network|socket|timeout|timed out|E(CONN|AI_|TIMEDOUT|NOTFOUND|PIPE|HOST|NET)/i.test(hata) &&
          !(eskiBlokuDene && /blockhash not found/i.test(hata)))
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

function agBul(ag) {
  const ayar = AGLAR.get(ag);
  if (!ayar) throw Error('--ag devnet veya mainnet olmalı.');
  return ayar;
}

async function ucretTahmini(rpc, islemler, sleep) {
  if (!islemler.length) return { sayi: 0, ucret: 0 };
  const { blockhash } = await tekrar(() => rpc.getLatestBlockhash('confirmed'), sleep);
  let sayi = 0;
  let ucret = 0;
  for (const [kur, adet] of islemler) {
    const mesaj = kur(blockhash).compileMessage();
    const { value } = await tekrar(() => rpc.getFeeForMessage(mesaj, 'confirmed'), sleep);
    if (!Number.isSafeInteger(value) || value < 0) throw Error('İşlem ücreti RPC üzerinden tahmin edilemedi.');
    sayi += adet;
    ucret += value * adet;
  }
  return { sayi, ucret };
}

function kuruPlaniYaz({ araKira, veriKira, programKira, sayi, ucret, gereken, kilitli, bakiye, dagit, yukselt, gecici, artis }) {
  const tutar = (etiket, miktar) => console.log(etiket, miktar, 'lamport ·', miktar / LAMPORTS_PER_SOL, 'SOL');
  tutar('Ara hesap kirası', araKira);
  tutar('ProgramData kirası', veriKira);
  tutar('Program hesabı kirası', programKira);
  console.log('Tahmini işlem sayısı', sayi);
  tutar('Tahmini işlem ücretleri', ucret);
  if (yukselt) {
    tutar('Yükseltmede geçici ara hesap kirası', gecici);
    tutar('ProgramData kira artışı', artis);
  }
  tutar('En yüksek gereken bakiye', gereken);
  tutar(dagit ? 'Dağıtım sonrası kilitli' : yukselt ? 'Yükseltme sonrası kilitli' : 'Yazma sonrası kilitli', kilitli);
  tutar('Yetkili bakiyesi', bakiye);
  console.log('Sonuç', bakiye >= gereken ? 'yeter' : 'yetmez');
  return bakiye >= gereken ? 0 : 1;
}

function modKontrol({ yukselt, olustur }) {
  if (yukselt && olustur) throw Error('--yukselt ve --olustur birlikte kullanılamaz.');
}

export async function calistir(rpc, opts) {
  modKontrol(opts);
  const { so, yetkili, kuru, anahtar, dagit, yukselt, ag = 'devnet', sleep = bekle } = opts;
  const agAyar = agBul(ag);
  if (await tekrar(() => rpc.getGenesisHash(), sleep) !== agAyar.genesis)
    throw Error(`${ag} doğrulanamadı. RPC genesis karması uyuşmuyor.`);
  const bakiye = () => tekrar(() => rpc.getBalance(yetkili, 'confirmed'), sleep);
  const oku = adres => tekrar(() => rpc.getAccountInfo(adres, 'confirmed'), sleep);
  const kira = async boy => {
    const miktar = await tekrar(() => rpc.getMinimumBalanceForRentExemption(boy, 'confirmed'), sleep);
    if (!Number.isSafeInteger(miktar) || miktar <= 0) throw Error(`RPC ${boy} bayt için geçerli kira döndürmedi.`);
    return miktar;
  };
  const program = dagit ? opts.programAnahtar?.publicKey ?? opts.program ?? WICKWAR : opts.program;
  const kontrol = info => {
    const data = veri(info, yetkili, so.length);
    if (program && data.length !== so.length) throw Error('Dağıtım için ara hesap boyu dosyayla eşleşmeli.');
    return data;
  };
  const baslangic = await bakiye();
  const toplam = Math.ceil(so.length / PARCA_BOYU);
  if (!kuru) console.log('Başlangıç', baslangic / LAMPORTS_PER_SOL, 'SOL');
  try {
    const pay = !kuru && !program && ag === 'devnet' ? 0.05 * LAMPORTS_PER_SOL : 0;
    if (baslangic < pay) throw Error('Bakiye 0,05 SOL altında.');
    const mevcutProgram = dagit && await oku(program);
    if (mevcutProgram) {
      const durum = await dagitimiDogrula(oku, program, so, yetkili, false, mevcutProgram);
      console.log('Program hesabı zaten var, dağıtım atlandı.');
      if (!kuru) return 0;
      const [araKira, veriKira, programKira] = await Promise.all([kira(37 + so.length), kira(45 + so.length), kira(36)]);
      return kuruPlaniYaz({ araKira, veriKira, programKira, sayi: 0, ucret: 0, gereken: 0,
        kilitli: durum.lamports + durum.programLamports, bakiye: baslangic, dagit });
    }
    const mevcut = opts.buffer ? await oku(opts.buffer) : null;
    if (yukselt && !kuru && !mevcut)
      throw Error('Ara hesap yok; yükseltme ara hesap açmaz, önce --olustur.');
    const onceki = yukselt && await programOku(oku, program, yetkili);
    // ExtendProgram refuses growth below 10240 bytes, so round small growth up.
    const eksik = onceki ? Math.max(0, so.length - onceki.kod.length) : 0;
    const ek = eksik ? Math.max(eksik, 10240) : 0;
    const ac = !mevcut && (opts.olustur || (yukselt && kuru) || (dagit && (kuru || opts.bufferAnahtar)));
    const buffer = opts.buffer ?? (kuru && ac ? Keypair.generate().publicKey : null);
    const data = ac ? Buffer.alloc(so.length) : kontrol(mevcut);
    const liste = eksikler(so, data);
    const [araKira, veriKira, programKira] = await Promise.all([
      kira(37 + data.length),
      program ? kira(45 + (onceki ? onceki.kod.length + ek : so.length)) : 0,
      program ? kira(36) : 0,
    ]);
    const araBakiye = ac ? araKira : mevcut.lamports;
    const acma = hash => olusturIslem(buffer, yetkili, hash, so.length, araKira);
    const yazma = ({ offset, bytes }, hash) => islem(buffer, yetkili, hash, offset, bytes);
    const uzatma = hash => uzatIslem(yetkili, hash, program, ek);
    const bitirme = hash => dagit ? dagitIslem(buffer, yetkili, hash, program, so.length, programKira) :
      yukseltIslem(buffer, yetkili, hash, program);
    const islemler = [];
    if (ac) islemler.push([acma, 1]);
    if (liste.length) islemler.push([hash => yazma(liste[0], hash), liste.length]);
    if (ek) islemler.push([uzatma, 1]);
    if (program) islemler.push([bitirme, 1]);
    const { sayi, ucret } = await ucretTahmini(rpc, islemler, sleep);
    const artis = yukselt ? Math.max(0, veriKira - onceki.lamports) : 0;
    const uzatmaKirasi = ek ? artis : 0;
    if (yukselt && !ek && artis > araBakiye) throw Error('Ara hesap bakiyesi ProgramData kira farkına yetmiyor.');
    // Deploy creates the Program account before draining the buffer into the payer.
    const dagitimKirasi = dagit ? programKira + Math.max(0, veriKira - araBakiye) : 0;
    const gereken = Math.max(pay, ucret) + (ac ? araKira : 0) + dagitimKirasi + uzatmaKirasi;
    console.log('Toplam', toplam, '· Aynı', toplam - liste.length, '· Eksik', liste.length);
    if (kuru) {
      if (program) console.log('Program', program.toBase58());
      if (ek) console.log('ExtendProgram ek bayt', ek);
      const kilitli = program ? (onceki ? onceki.programLamports : programKira) + veriKira : araBakiye;
      const gecici = yukselt ? araBakiye - (ek ? 0 : artis) : 0;
      return kuruPlaniYaz({ araKira, veriKira, programKira, sayi, ucret, gereken, kilitli,
        bakiye: baslangic, dagit, yukselt, gecici, artis });
    }
    console.log('Gereken', gereken / LAMPORTS_PER_SOL, 'SOL');
    if (baslangic < gereken) throw Error('Bakiye yetersiz.');
    if (ac) {
      console.log('Ara hesap açılacak', buffer.toBase58(), 'boy', 37 + so.length);
      await imzalaVeOnayla(rpc, acma, sleep, anahtar, opts.bufferAnahtar);
    } else if (opts.olustur) console.log('Ara hesap geçerli, açılış atlandı.');
    // Re-read a newly opened buffer so a completed write can still be skipped on resume.
    const yazilacak = ac ? eksikler(so, kontrol(await oku(buffer))) : liste;
    await gonder(rpc, yazilacak, (parca, hash) => {
      const tx = yazma(parca, hash);
      tx.sign(anahtar);
      return tx.serialize();
    }, { esz: opts.esz ?? agAyar.esz, hiz: opts.hiz ?? agAyar.hiz, now: opts.now, sleep });
    const kalan = eksikler(so, kontrol(await oku(buffer))).length;
    console.log(kalan ? 'EKSİK' : 'TAMAM', kalan || toplam);
    if (kalan) return 1;
    if (ek) {
      await imzalaVeOnayla(rpc, uzatma, sleep, anahtar);
      // The loader refuses an upgrade in the same slot as the extension.
      await sleep(2000);
    }
    if (program) {
      const imzacilar = dagit ? [anahtar, opts.programAnahtar] : [anahtar];
      await imzalaVeOnayla(rpc, bitirme, sleep, ...imzacilar);
      await dagitimiDogrula(oku, program, so, yetkili, yukselt);
    }
    return 0;
  } finally {
    if (!kuru) console.log('Son', await bakiye() / LAMPORTS_PER_SOL, 'SOL');
  }
}

async function anahtarOku(yol, dosyaOku) {
  try {
    const d = JSON.parse(await dosyaOku(yol, 'utf8'));
    if (!Array.isArray(d) || d.length !== 64 || !d.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
      throw Error();
    return Keypair.fromSecretKey(Uint8Array.from(d));
  } catch { throw Error('Anahtar okunamadı veya geçersiz.'); }
}

export function komutAyarlari(args) {
  const metin = { type: 'string' };
  const { values: v } = parseArgs({ args, options: {
    ag: metin, rpc: metin,
    anahtar: metin, buffer: metin, so: metin, yetkili: metin,
    kuru: { type: 'boolean' }, esz: metin, hiz: metin,
    olustur: { type: 'boolean' }, 'buffer-anahtar': metin,
    dagit: { type: 'boolean' }, 'program-anahtar': metin,
    yukselt: { type: 'boolean' }, program: metin,
  } });
  const ag = v.ag ?? 'devnet';
  const ayar = agBul(ag);
  const esz = Number(v.esz ?? ayar.esz), hiz = Number(v.hiz ?? ayar.hiz);
  if (![esz, hiz].every(n => Number.isSafeInteger(n) && n > 0))
    throw Error('--esz ve --hiz pozitif tam sayı olmalı.');
  return { v, agAyar: { ag, rpc: v.rpc ?? ayar.rpc, esz, hiz } };
}

export async function main(args, {
  dosyaOku = readFile,
  rpcKur = adres => new Connection(adres, { commitment: 'confirmed', disableRetryOnRateLimit: true }),
} = {}) {
  const { v, agAyar } = komutAyarlari(args);
  modKontrol(v);
  const acikAdresleKuru = Boolean(v.kuru && v.yetkili);
  const dagit = v.dagit || (acikAdresleKuru && !v.yukselt && !v.olustur && !v.buffer && !v['buffer-anahtar']);
  if (v.yukselt && (dagit || v['program-anahtar'] || !v.program || (!v.kuru && !v['buffer-anahtar'])))
    throw Error('--yukselt için --program ve gönderimde --buffer-anahtar gerekli.');
  if (v.program && !v.yukselt && !(dagit && v.kuru))
    throw Error('--program, --yukselt veya --dagit --kuru ile kullanılabilir.');
  if (v.olustur && !v.kuru && !v['buffer-anahtar']) throw Error('--olustur için --buffer-anahtar gerekli.');
  if (dagit && !v.kuru && !v['program-anahtar']) throw Error('--dagit için --program-anahtar gerekli.');
  if (!v.so || (!v.anahtar && !acikAdresleKuru) || (v.yetkili && (!v.kuru || v.anahtar)))
    throw Error('--so ve --anahtar verin. --kuru için anahtar yerine --yetkili kullanılabilir.');
  if (!v.buffer && !v['buffer-anahtar'] && !dagit && !(v.kuru && (v.yukselt || v.olustur)))
    throw Error('--buffer veya --buffer-anahtar gerekli.');
  let bufferAnahtar;
  if (!acikAdresleKuru && v['buffer-anahtar']) bufferAnahtar = await anahtarOku(v['buffer-anahtar'], dosyaOku);
  else if (dagit && !v.kuru && !v.buffer) bufferAnahtar = Keypair.generate();
  const programAnahtar = !acikAdresleKuru && dagit && v['program-anahtar']
    ? await anahtarOku(v['program-anahtar'], dosyaOku) : undefined;
  const program = v.program ? new PublicKey(v.program) : undefined;
  const buffer = v.buffer ? new PublicKey(v.buffer) : bufferAnahtar?.publicKey;
  if (bufferAnahtar && !buffer.equals(bufferAnahtar.publicKey)) throw Error('--buffer ile --buffer-anahtar uyuşmuyor.');
  if (programAnahtar && program && !program.equals(programAnahtar.publicKey))
    throw Error('--program ile --program-anahtar uyuşmuyor.');
  const so = await dosyaOku(v.so);
  if (!so.length) throw Error('Boş program dosyası.');
  const anahtar = v.anahtar && await anahtarOku(v.anahtar, dosyaOku);
  const yetkili = anahtar?.publicKey ?? new PublicKey(v.yetkili);
  const rpc = rpcKur(agAyar.rpc);
  return calistir(rpc, { ...agAyar, so, buffer, yetkili, anahtar, kuru: v.kuru,
    olustur: v.olustur, dagit, yukselt: v.yukselt, program, bufferAnahtar, programAnahtar });
}

if (import.meta.main) {
  main().then(code => { process.exitCode = code; }).catch(e => {
    console.error(e.message);
    if (Array.isArray(e.logs)) console.error(e.logs.join('\n'));
    process.exitCode = 1;
  });
}
