import { createHash } from 'node:crypto'
import { ComputeBudgetProgram, PublicKey, SystemInstruction, SystemProgram, Transaction, type TransactionInstruction } from '@solana/web3.js'
import { expect, test, vi } from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {
  PROGRAM, DELEGATION, TOKEN, MINTS, roomAddress, choiceAddress, ata, setupMints, create, join, delegate,
  getReady, start, choose, cancel, finish, expire, settle, claim, periodAccounts,
} from './transactions'

// Public fixture addresses from scripts/e2e.mjs and the MagicBlock SDK.
const [a,b,sa,sb] = [1,3,6,9].map(i => new PublicKey(Buffer.alloc(32,i)))
const room = roomAddress(a,sa)
const stake = [123456789012n,987654321n] as const
const funds = 8_000_000
const created = 1797638400
const vault = (side:number) => PublicKey.findProgramAddressSync([Buffer.from('vault'),room.toBuffer(),Buffer.of(side)],PROGRAM)[0]
const system = SystemProgram.programId

function check(ix: TransactionInstruction, name: string, flags: string) {
  expect(ix.programId).toEqual(PROGRAM)
  expect(ix.data.subarray(0,8)).toEqual(createHash('sha256').update('global:'+name).digest().subarray(0,8))
  const actual = ix.keys.map(k => k.isSigner ? (k.isWritable ? 'S' : 's') : (k.isWritable ? 'w' : 'r'))
  expect(actual.join('')).toBe(flags)
  return ix.keys.map(k=>String(k.pubkey))
}

test('devnet mint addresses, caller-only faucet and session funding precede the stake', () => {
  expect(MINTS.slice(0,2).map(String)).toEqual(['4uy1XvcLqafpSLxu4EYufaf3wPScWgiZNSEF21gKLTtz','7uXD6Crp5rtxfrnn5pfBP1U1iLq3pmgCc6Ug7L5EBmsS'])
  expect(check(setupMints(a).at(-1)!,'init_test_mints','Swwrr').slice(1,3)).toEqual(MINTS.slice(0,2).map(String))
  expect(String(room)).toBe('AgY5zGJHysHBo5Bg1syvtReY67mg3GBhfLY4Tgr5JYVV')
  for (const [i,ixs] of [create(a,sa,stake,funds),join(b,sb,room,funds,MINTS[1],MINTS[0])].entries()) {
    const wallet = i ? b : a
    const session = i ? sb : sa
    const [,aa,ab,faucet,transfer,entry] = ixs
    for (const [index,ix] of [aa,ab].entries()) {
      expect(ix.data).toEqual(Buffer.of(1))
      expect(ix.keys[1].pubkey).toEqual(ata(wallet,MINTS[index]))
    }
    expect(check(faucet,'faucet','swwr').slice(0,3)).toEqual([wallet,MINTS[i],ata(wallet,MINTS[i])].map(String))
    expect(faucet.data[8]).toBe(i)
    expect(SystemInstruction.decodeTransfer(transfer)).toEqual({fromPubkey:wallet,toPubkey:session,lamports:BigInt(funds)})
    const keys = i ? check(entry,'join_room','Swrwwrr') : check(entry,'create_room','Swrrwwrr')
    expect(keys).toEqual([wallet,room,...(i ? [MINTS[1]] : MINTS.slice(0,2)),
      ata(wallet,MINTS[i]),vault(i),TOKEN,system].map(String))
    expect(entry.data.subarray(-32)).toEqual(session.toBuffer())
    if (!i) expect([entry.data.readBigUInt64LE(8),entry.data.readBigUInt64LE(16)]).toEqual(stake)
  }
  expect(() => create(a,sa,[0n,1n],funds)).toThrow()
})

test('join atomically delegates the room and fits one wallet signature', () => {
  const joinTx = join(b,sb,room,funds,MINTS[1],MINTS[0])
  expect(joinTx.at(-1)).toEqual(delegate(b,room).at(-1))
  const keys = check(joinTx.at(-1)!,'delegate_match','Swwwwrrr')
  expect(keys).toEqual([String(b),String(room),'AmNy7ghxx6v1d817h71LtKzi8ZNtGdDh3KctdKccNA32',
    '2F93HPqvefQjDhSoB8TNTnHt7VUnX1JZooewjgJx3P7o','71Z1kTrEtE9dMmUsmYptG9eCh2iC5zniQMwDsSKEFWPk',
    ...[PROGRAM,DELEGATION,system].map(String)])
  for (const [payer,ixs] of [[a,create(a,sa,stake,funds)],[b,joinTx],[sa,settle(sa,room,a,b,created,1,MINTS[0],MINTS[1])],[a,claim(a,10)]] as const) {
    const tx = new Transaction({feePayer:payer,recentBlockhash:String(PROGRAM)}).add(...ixs)
    expect(tx.compileMessage().header.numRequiredSignatures).toBe(1)
    expect(tx.serialize({requireAllSignatures:false,verifySignatures:false}).length).toBeLessThanOrEqual(1232)
  }
})

test('get_ready only needs the signer and writable room', () => {
  const items = getReady(sa,room)
  expect(items).toHaveLength(1)
  expect(check(items[0],'get_ready','sw')).toEqual([String(sa),String(room)])
  expect(items[0].data).toEqual(Buffer.of(1,199,37,96,77,105,46,215))
})

const hydra = new PublicKey('eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf')
const acl = new PublicKey('ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1')
const seed = Buffer.alloc(32,7)
const pickAccounts = (crank:PublicKey) => ([0,1] as const).map(side =>
  PublicKey.findProgramAddressSync([Buffer.from('choice'),room.toBuffer(),crank.toBuffer(),Buffer.of(side)],PROGRAM)[0])
const permissions = (picks:PublicKey[]) => picks.map(pick =>
  PublicKey.findProgramAddressSync([Buffer.from('permission:'),pick.toBuffer()],acl)[0])
const crankAddress = (seed:Uint8Array) => PublicKey.findProgramAddressSync([Buffer.from('crank'),room.toBuffer(),seed],hydra)[0]

test.each([false,true])('finish uses the room crank and makes temporary accounts writable only after start (%s)', live => {
  const crank = live ? crankAddress(seed) : PublicKey.default
  const picks = pickAccounts(crank)
  const items = finish(sb,room,crank)
  expect(items).toHaveLength(2)
  expect(items[0]).toEqual(ComputeBudgetProgram.setComputeUnitLimit({units:660_000}))
  const keys = check(items[1],'finish',live?'Swwwwwrrwwwwr':'Swrrrwrrwwrrr')
  expect(keys).toEqual([
    ...[sb,room,...picks,crank].map(String),
    'MagicVau1t999999999999999999999999999999999',
    'Magic11111111111111111111111111111111111111',
    String(hydra),
    'MagicContext1111111111111111111111111111111',
    'EUJssY6kG5fb35s9Lc6jyh6joRPo2e2MhJqoKCqcTt5b',
    ...[...permissions(picks),acl].map(String),
  ])
})

test('TEE requests include the seed, crank-derived permissions and only the chosen seat for a move', () => {
  const crank = crankAddress(seed)
  const picks = pickAccounts(crank)
  const items = start(sa,room,seed)
  expect(items).toHaveLength(2)
  expect(items[0]).toEqual(ComputeBudgetProgram.setComputeUnitLimit({units:880_000}))
  expect(items[1].data.subarray(8)).toEqual(seed)
  const keys = check(items[1],'start_match','Swwwwwrrwwr')
  expect(keys).toEqual([
    ...[sa,room,...picks,crank].map(String),
    'MagicVau1t999999999999999999999999999999999',
    'Magic11111111111111111111111111111111111111',
    ...[hydra,...permissions(picks),acl].map(String),
  ])
  expect([choiceAddress(room,crank,0),choiceAddress(room,crank,1)]).toEqual(picks)
  const [ix] = choose(sb,room,crank,1,-3)
  expect(check(ix,'choose','srw')).toEqual([sb,room,picks[1]].map(String))
  expect(ix.data.readInt8(8)).toBe(-3)
  for (const line of [-4,4,1.1,256]) expect(() => choose(sa,room,crank,0,line)).toThrow()
})

test('changing the start seed changes the crank, both picks and their permissions', () => {
  const first = start(sa,room,seed).at(-1)!
  const second = start(sa,room,Buffer.alloc(32,8)).at(-1)!
  for (const index of [2,3,4,8,9]) expect(second.keys[index].pubkey).not.toEqual(first.keys[index].pubkey)
})

test('recovery and settlement pin destinations and use the original chain day', () => {
  expect(check(cancel(a,room).at(-1)!,'cancel_room','Swwwr')).toEqual([a,room,vault(0),ata(a,MINTS[0]),TOKEN].map(String))
  expect(check(expire(room)[0],'expire','w')).toEqual([String(room)])
  const keys = check(settle(sa,room,a,b,created,2,MINTS[0],MINTS[1]).at(-1)!,'settle','Swwwrrwwwwwwwwwwwrr')
  expect(keys.slice(0,6)).toEqual([sa,room,vault(0),vault(1),...MINTS.slice(0,2)].map(String))
  expect(keys.slice(6,10)).toEqual(['EheChdpV8mhdSxeHGD1omuxatJ2nPN8WsQvdB1iw7g6v','5d9EfCjpVw9xREWQjXF9786v7r8h2xVN49axhv5aXtry',
    '5D7uK9vT1PJSuZCYNY4G5A38c2Ah8xy4C1Kwet1Dgjm5','63jrCP3Bq5p49smaNcRBbQ8HvpXHevHewd2w1gFfcogC'])
  // Devnet counts a wallet pair once per 900-second period.
  const day = Buffer.alloc(8); day.writeBigInt64LE(BigInt(Math.floor(created/900)))
  const wallets = [a,b].map(k=>k.toBuffer()).sort(Buffer.compare)
  expect(keys[13]).toBe(String(PublicKey.findProgramAddressSync([Buffer.from('pair'),...wallets,day],PROGRAM)[0]))
  expect(keys[13]).toBe('AjZGL7tcbU2KhX7tVFnE3d1LqWdGccjToM6on4MRwERN')
  expect(String(settle(sb,room,b,a,created,1,MINTS[0],MINTS[1]).at(-1)!.keys[13].pubkey)).toBe(keys[13])
  const {league,record,pools}=periodAccounts(Math.floor(created/900),b)
  expect(keys.slice(10,13)).toEqual([...pools,league].map(String))
  expect(keys.slice(14)).toEqual([a,b,record,TOKEN,system].map(String))
  expect(settle(sa,room,a,b,created,3,MINTS[0],MINTS[1]).at(-1)!.keys[16].pubkey).toEqual(periodAccounts(Math.floor(created/900),a).record)
})

test('claim uses canonical mint bytes, little-endian period and signer-owned destinations',()=>{
  const week=123456
  const bytes=Buffer.alloc(8)
  bytes.writeBigInt64LE(BigInt(week))
  const [lo,hi]=MINTS
  const derive=(name:string,...keys:PublicKey[])=>PublicKey.findProgramAddressSync(
    [Buffer.from(name),bytes,...keys.map(k=>k.toBuffer())],PROGRAM)[0]
  const league=derive('league',lo,hi), record=derive('player',lo,hi,b)
  const pools=[derive('pool',lo),derive('pool',hi)]
  expect(periodAccounts(week,b,[hi,lo])).toMatchObject({league,record,pools})
  const tx=claim(b,week).at(-1)!
  expect(check(tx,'claim','Srrwwwwwwrrr').slice(0,9)).toEqual([b,lo,hi,league,record,...pools,ata(b,lo),ata(b,hi)].map(String))
  expect(tx.data.subarray(8)).toEqual(bytes)
})

test('quick offer encodes six amounts and joins with just the actual two token accounts',()=>{
  const sparse=create(a,sa,[0n,0n,3n,4n],funds,MINTS[3]).at(-1)!
  expect(sparse.keys[3].pubkey).toEqual(MINTS[2])
  const amounts=[1n,2n,3n,4n,0n,0n]
  const ix=create(a,sa,amounts,funds,MINTS[3]).at(-1)!
  expect(check(ix,'create_quick','Swrrwwrr')).toEqual([a,room,MINTS[3],MINTS[0],ata(a,MINTS[3]),vault(0),TOKEN,system].map(String))
  expect(amounts.map((_,i)=>ix.data.readBigUInt64LE(8+i*8))).toEqual(amounts)
  expect(ix.data.subarray(56)).toEqual(sa.toBuffer())
  const items=join(b,sb,room,funds,MINTS[2],MINTS[3])
  expect(items.slice(1,3).map(i=>i.keys[1].pubkey)).toEqual([ata(b,MINTS[2]),ata(b,MINTS[3])])
  expect(new Transaction({feePayer:b,recentBlockhash:String(PROGRAM)}).add(...items).serialize({requireAllSignatures:false}).length).toBeLessThanOrEqual(1232)
})
