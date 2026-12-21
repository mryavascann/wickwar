import {coins} from '../coins'
import {net} from './config'
import {assertEntriesOpen} from './entryFreeze'
export {poolRules} from './config'
import { Buffer } from 'buffer'
import {
  ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type AccountMeta, type AccountInfo, type Connection,
} from '@solana/web3.js'

export const PROGRAM = new PublicKey('B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ')
export const VALIDATOR = new PublicKey('MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo')
export const DELEGATION = new PublicKey('DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh')
export const FEEDS=coins.map(c=>new PublicKey(c.feed))
const MAGIC = new PublicKey('Magic11111111111111111111111111111111111111')
const CONTEXT = new PublicKey('MagicContext1111111111111111111111111111111')
const VAULT = new PublicKey('MagicVau1t999999999999999999999999999999999')
const FEE_VAULT = new PublicKey('EUJssY6kG5fb35s9Lc6jyh6joRPo2e2MhJqoKCqcTt5b')
const HYDRA = new PublicKey('eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf')
const ACL = new PublicKey('ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1')
export const ASSOCIATED = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
export const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const SYSTEM = SystemProgram.programId

// Sending SOL to a closed PDA can leave a zero-data system account there.
export function emptyPda(info:AccountInfo<Buffer>|null){
  return !info || (info.owner.equals(SYSTEM) && !info.data.length)
}

type Seat = 0 | 1
function pda(program: PublicKey, ...seeds: (string | PublicKey | Uint8Array)[]) {
  return PublicKey.findProgramAddressSync(seeds.map(s =>
    typeof s === 'string' ? Buffer.from(s) : 'toBytes' in s ? s.toBytes() : s
  ),program)[0]
}

export const MINTS=coins.map(c=>net.mints?new PublicKey(c.mint):pda(PROGRAM,'test_mint',Uint8Array.of(c.index)))
export function coinIndex(mint:PublicKey){
  const index=MINTS.findIndex(m=>m.equals(mint))
  if(index<0) throw Error('Unknown mint')
  return index
}
export function validPair(a:PublicKey,b:PublicKey){
  return !a.equals(b) && [a,b].every(key=>MINTS.some(m=>m.equals(key)))
}
export const roomAddress = (wallet: PublicKey, session: PublicKey) => pda(PROGRAM,'room',wallet,session)
export const choiceAddress = (room: PublicKey, crank: PublicKey, side: Seat) => pda(PROGRAM,'choice',room,crank,Uint8Array.of(side))
export const ata = (wallet: PublicKey, mint: PublicKey) => pda(ASSOCIATED,wallet,TOKEN,mint)
const vault = (room: PublicKey, side: Seat) => pda(PROGRAM,'vault',room,Uint8Array.of(side))

// First eight bytes of sha256("global:<instruction>") from the Anchor ABI.
const discriminators = {
  init_test_mint: [198,133,84,4,251,120,196,183],
  create_quick: [197,209,180,167,186,147,18,28],
  init_test_mints: [98,134,132,253,65,197,247,16],
  faucet: [0,98,59,30,144,142,113,12],
  create_room: [130,166,32,2,247,120,178,53],
  join_room: [95,232,188,81,124,130,78,139],
  delegate_match: [30,116,9,69,147,61,133,238],
  get_ready: [1,199,37,96,77,105,46,215],
  start_match: [100,246,223,181,176,101,255,19],
  choose: [212,121,167,99,231,205,250,76],
  cancel_room: [91,107,215,178,200,224,241,237],
  expire: [243,83,205,58,57,201,247,146],
  finish: [67,74,170,132,125,233,182,37],
  settle: [175,42,185,87,144,131,102,212],
  claim: [62,198,214,193,213,159,108,210],
}

function instruction(name: keyof typeof discriminators, keys: AccountMeta[], ...args: Uint8Array[]) {
  const data = Buffer.concat([Buffer.from(discriminators[name]), ...args])
  return new TransactionInstruction({programId: PROGRAM, keys, data})
}
const read = (pubkey: PublicKey) => ({pubkey, isSigner:false, isWritable:false})
const write = (pubkey: PublicKey) => ({pubkey, isSigner:false, isWritable:true})
const signer = (pubkey: PublicKey, isWritable = true) => ({pubkey, isSigner:true, isWritable})
export const ENTRY_UNITS=800_000
const PRIORITY_MICROLAMPORTS=20_000
export const priorityFee=(units:number)=>net.mainnet?Math.ceil(units*PRIORITY_MICROLAMPORTS/1e6):0
export const isPrice=(ix:TransactionInstruction)=>ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0]===3
export function withPriority(items:TransactionInstruction[]){
  if(!net.mainnet || items.some(isPrice)) return items
  return [ComputeBudgetProgram.setComputeUnitPrice({microLamports:PRIORITY_MICROLAMPORTS}),...items]
}
export const budget=(units=ENTRY_UNITS)=>[
  ComputeBudgetProgram.setComputeUnitLimit({units}),...withPriority([])
]
function u64(value: bigint) {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) throw new Error('Invalid u64')
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0,value,true)
  return bytes
}

export function setupMints(wallet: PublicKey) {
  if(net.mainnet) throw Error('Test mints disabled')
  return [...budget(),instruction('init_test_mints',[signer(wallet),...MINTS.slice(0,2).map(write),read(TOKEN),read(SYSTEM)])]
}

export function setupMint(wallet:PublicKey,index:number){
  if(net.mainnet || !coins[index]) throw Error('Test mint disabled')
  return [...budget(),instruction('init_test_mint',[signer(wallet),write(MINTS[index]),read(TOKEN),read(SYSTEM)],Uint8Array.of(index))]
}

// SPL Associated Token Account CreateIdempotent, including the receiving token.
function ensureAta(payer: PublicKey, owner: PublicKey, mint: PublicKey) {
  return new TransactionInstruction({
    programId: ASSOCIATED, data: Buffer.from([1]),
    keys: [signer(payer),write(ata(owner,mint)),read(owner),read(mint),read(SYSTEM),read(TOKEN)],
  })
}

export function hasEntryFaucet(items:TransactionInstruction[],wallet:PublicKey,mint:PublicKey){
  return items.some(item=>item.programId.equals(PROGRAM) &&
    item.data.subarray(0,8).equals(Buffer.from(discriminators.faucet)) &&
    item.keys[0]?.pubkey.equals(wallet) && item.keys[1]?.pubkey.equals(mint) && item.data[8]===coinIndex(mint))
}

function prepare(wallet: PublicKey, session: PublicKey, side: number, lamports: number, other:PublicKey) {
  const mint = MINTS[side]
  return [
    ...budget(), ...MINTS.filter(m=>m.equals(mint)||(!net.mainnet && m.equals(other))).map(m => ensureAta(wallet,wallet,m)),
    ...(net.mainnet?[]:[instruction('faucet',[signer(wallet,false),write(mint),write(ata(wallet,mint)),read(TOKEN)],Uint8Array.of(side))]),
    SystemProgram.transfer({fromPubkey:wallet,toPubkey:session,lamports}),
  ]
}

export function create(wallet: PublicKey, session: PublicKey, stake: readonly bigint[], lamports: number, hostMint=MINTS[0], preferredGuest?:PublicKey) {
  assertEntriesOpen()
  const host=coinIndex(hostMint)
  // A quick room needs one initial guest mint. Joining binds the actual pair.
  const guest=preferredGuest?coinIndex(preferredGuest):coins.findIndex(c=>c.playable && c.index!==host && stake[c.index]>0n)
  if(guest<0) throw Error('Invalid stake')
  const guestMint=MINTS[guest]
  const quick=stake.length>2
  const amounts=quick?coins.map(c=>stake[c.index]??0n):[stake[host],stake[guest]]
  if (host===guest || !stake[host] || !stake[guest] || amounts.some(n=>n<0n)) throw new Error('Invalid stake')
  const room = roomAddress(wallet,session)
  return [...prepare(wallet,session,host,lamports,guestMint),instruction(quick?'create_quick':'create_room',[
    signer(wallet),write(room),read(hostMint),read(guestMint),write(ata(wallet,hostMint)),
    write(vault(room,0)),read(TOKEN),read(SYSTEM),
  ],...amounts.map(u64),session.toBytes())]
}

export function join(wallet: PublicKey, session: PublicKey, room: PublicKey, lamports: number, guestMint:PublicKey, hostMint:PublicKey) {
  assertEntriesOpen()
  return [...prepare(wallet,session,coinIndex(guestMint),lamports,hostMint),instruction('join_room',[
    signer(wallet),write(room),read(guestMint),write(ata(wallet,guestMint)),
    write(vault(room,1)),read(TOKEN),read(SYSTEM),
  ],session.toBytes()),delegateInstruction(wallet,room)]
}

function delegateInstruction(payer: PublicKey, room: PublicKey) {
  return instruction('delegate_match',[
    signer(payer),write(room),write(pda(PROGRAM,'buffer',room)),
    write(pda(DELEGATION,'delegation',room)),write(pda(DELEGATION,'delegation-metadata',room)),
    read(PROGRAM),read(DELEGATION),read(SYSTEM),
  ])
}

export function delegate(payer: PublicKey, room: PublicKey) {
  return [...budget(),delegateInstruction(payer,room)]
}

export function getReady(player: PublicKey, room: PublicKey) {
  return [instruction('get_ready',[signer(player,false),write(room)])]
}

function hydraAccounts(payer: PublicKey, room: PublicKey, crank: PublicKey, live: boolean) {
  const meta = live ? write : read
  return [
    signer(payer),write(room),meta(choiceAddress(room,crank,0)),meta(choiceAddress(room,crank,1)),
    meta(crank),write(VAULT),read(MAGIC),read(HYDRA),
  ]
}

function permissionAccounts(room:PublicKey,crank:PublicKey,live=true){
  const meta=live?write:read
  return [
    meta(pda(ACL,'permission:',choiceAddress(room,crank,0))),
    meta(pda(ACL,'permission:',choiceAddress(room,crank,1))),read(ACL),
  ]
}

// 10% above the reference e2e client's 800k start and 600k manual finish limits.
export function start(payer: PublicKey, room: PublicKey, seed: Uint8Array) {
  if (seed.length !== 32) throw new Error('Invalid start seed')
  const crank = pda(HYDRA,'crank',room,seed)
  return [ComputeBudgetProgram.setComputeUnitLimit({units:880_000}),
    instruction('start_match',[...hydraAccounts(payer,room,crank,true),...permissionAccounts(room,crank)],seed)]
}

export function choose(session: PublicKey, room: PublicKey, crank: PublicKey, side: Seat, line: number) {
  if (!Number.isInteger(line) || Math.abs(line) > 3) throw new Error('Invalid line')
  return [instruction('choose',[
    signer(session,false),read(room),write(choiceAddress(room,crank,side)),
  ],Uint8Array.of(line))]
}

export function finish(payer: PublicKey, room: PublicKey, crank: PublicKey) {
  const live = !crank.equals(PublicKey.default)
  return [ComputeBudgetProgram.setComputeUnitLimit({units:660_000}),
    instruction('finish',[...hydraAccounts(payer,room,crank,live),write(CONTEXT),write(FEE_VAULT),...permissionAccounts(room,crank,live)])]
}

export function expire(room: PublicKey) {
  return [instruction('expire',[write(room)])]
}

export function cancel(wallet: PublicKey, room: PublicKey, mint=MINTS[0]) {
  return [ensureAta(wallet,wallet,mint),instruction('cancel_room',[
    signer(wallet),write(room),write(vault(room,0)),write(ata(wallet,mint)),read(TOKEN),
  ])]
}

export const PERIOD = net.period
export function periodAccounts(week:number,owner:PublicKey,mints:readonly [PublicKey,PublicKey]=[MINTS[0],MINTS[1]]){
  const bytes=u64(BigInt(week))
  const ordered=[...mints].sort((a,b)=>Buffer.compare(a.toBuffer(),b.toBuffer()))
  const legacy=MINTS.slice(0,2).every(m=>ordered.some(n=>m.equals(n)))
  return {
    ordered,
    league:pda(PROGRAM,'league',bytes,...ordered),
    record:pda(PROGRAM,'player',bytes,...ordered,owner),
    pools:ordered.map(mint=>pda(PROGRAM,'pool',bytes,...(legacy?[]:ordered),mint)),
  }
}

export function claim(wallet:PublicKey,week:number,pair?:readonly [PublicKey,PublicKey]){
  const {ordered,league,record,pools}=periodAccounts(week,wallet,pair)
  return [...budget(),instruction('claim',[
    signer(wallet),...ordered.map(read),write(league),write(record),...pools.map(write),
    ...ordered.map(mint=>write(ata(wallet,mint))),read(TOKEN),read(ASSOCIATED),read(SYSTEM),
  ],u64(BigInt(week)))]
}

function payoutTargets(a:PublicKey,b:PublicKey,hostMint:PublicKey,guestMint:PublicKey) {
  return [a,b].flatMap(owner=>[hostMint,guestMint].map(mint=>({owner,mint,address:ata(owner,mint)})))
}

export function settle(payer: PublicKey, room: PublicKey, a: PublicKey, b: PublicKey, createdAt: number, result:number, hostMint:PublicKey,guestMint:PublicKey,
  recipients=payoutTargets(a,b,hostMint,guestMint), setup=recipients.map(({owner,mint})=>ensureAta(payer,owner,mint))) {
  const mints=[hostMint,guestMint] as const
  const day = Math.floor(createdAt / PERIOD.day)
  const period = periodAccounts(Math.floor(createdAt / PERIOD.seconds),result===2?b:a,mints)
  const ordered = [a.toBuffer(),b.toBuffer()].sort(Buffer.compare)
  return [...budget(), ...setup,instruction('settle',[
    signer(payer),write(room),write(vault(room,0)),write(vault(room,1)),...mints.map(read),
    ...recipients.map(({address}) => write(address)),
    ...mints.map(mint => write(period.pools[period.ordered.findIndex(m=>m.equals(mint))])),
    write(period.league),write(pda(PROGRAM,'pair',...ordered,u64(BigInt(day)))),
    write(a),write(b),write(period.record),
    read(TOKEN),read(SYSTEM),
  ])]
}

// Legacy SPL Token Account layout. Delegate and close authority are COption<Pubkey>.
const TOKEN_SPACE=165
function usableRecipient(info:AccountInfo<Buffer>,owner:PublicKey,mint:PublicKey){
  const {data}=info
  return info.owner.equals(TOKEN) && data.length===TOKEN_SPACE && data[108]===1
    && mint.equals(new PublicKey(data.subarray(0,32))) && owner.equals(new PublicKey(data.subarray(32,64)))
    && data.readUInt32LE(72)===0 && data.readUInt32LE(129)===0
}

export async function prepareSettlement(rpc:Connection,payer:PublicKey,room:PublicKey,a:PublicKey,b:PublicKey,
  createdAt:number,result:number,hostMint:PublicKey,guestMint:PublicKey,singleSigner=false){
  const targets=payoutTargets(a,b,hostMint,guestMint)
  const infos=await rpc.getMultipleAccountsInfo(targets.map(t=>t.address))
  const loser=result===1?b:result===2?a:undefined
  const missing:{owner:PublicKey,item:TransactionInstruction}[]=[]
  const seeded:TransactionInstruction[]=[]
  const replacements:{owner:PublicKey,signer:Keypair,items:TransactionInstruction[]}[]=[]
  let rent:number|undefined
  for(const [i,target] of targets.entries()){
    const {owner,mint}=target, info=infos[i]
    if(!info || emptyPda(info)){
      missing.push({owner,item:ensureAta(payer,owner,mint)})
    } else if(!usableRecipient(info,owner,mint)){
      rent??=await rpc.getMinimumBalanceForRentExemption(TOKEN_SPACE)
      // Wallet recovery creates replacement accounts atomically without extra signatures.
      if(singleSigner){
        const seed=Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')
        target.address=await PublicKey.createWithSeed(payer,seed,TOKEN)
        seeded.push(SystemProgram.createAccountWithSeed({fromPubkey:payer,basePubkey:payer,seed,
          newAccountPubkey:target.address,lamports:rent,space:TOKEN_SPACE,programId:TOKEN}),
          new TransactionInstruction({programId:TOKEN,keys:[write(target.address),read(mint)],
            data:Buffer.concat([Buffer.of(18),owner.toBuffer()])}))
        continue
      }
      const fresh=Keypair.generate()
      target.address=fresh.publicKey
      replacements.push({owner,signer:fresh,items:[
        SystemProgram.createAccount({fromPubkey:payer,newAccountPubkey:fresh.publicKey,lamports:rent,space:TOKEN_SPACE,programId:TOKEN}),
        new TransactionInstruction({programId:TOKEN,keys:[write(fresh.publicKey),read(mint)],
          data:Buffer.concat([Buffer.of(18),owner.toBuffer()])}), // InitializeAccount3
      ]})
    }
  }
  if(singleSigner) return [{items:settle(payer,room,a,b,createdAt,result,hostMint,guestMint,targets,
    [...missing.map(m=>m.item),...seeded]),signers:[] as Keypair[]}]
  // Two replacements fit only without ATA instructions. Keep all loser setup atomic.
  const setup:TransactionInstruction[]=[]
  const prepare={items:[] as TransactionInstruction[],signers:[] as Keypair[]}
  for(const {owner,item} of missing){
    if(replacements.length>=2 && !loser?.equals(owner)) prepare.items.push(item)
    else setup.push(item)
  }
  const limit=setup.length?1:2
  while(replacements.length>limit){
    const index=replacements.findIndex(r=>!loser?.equals(r.owner))
    if(index<0) throw Error('Cannot fit losing recipients in the 1232-byte settlement packet')
    const [entry]=replacements.splice(index,1)
    prepare.items.push(...entry.items)
    prepare.signers.push(entry.signer)
  }
  setup.push(...replacements.flatMap(r=>r.items))
  const items=settle(payer,room,a,b,createdAt,result,hostMint,guestMint,targets,setup)
  const batches=prepare.items.length?[prepare]:[]
  batches.push({items,signers:replacements.map(r=>r.signer)})
  // Validate both packets before paying rent. Serialization includes signature slots.
  for(const batch of batches){
    new Transaction({feePayer:payer,recentBlockhash:PublicKey.default.toBase58()})
      .add(...withPriority(batch.items)).serialize({requireAllSignatures:false,verifySignatures:false})
  }
  return batches
}
