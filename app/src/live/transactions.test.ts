import { createHash } from 'node:crypto'
import { PublicKey, SystemInstruction, Transaction, type TransactionInstruction } from '@solana/web3.js'
import { expect, test } from 'vitest'
import {
  PROGRAM, MINTS, roomAddress, choiceAddress, ata, setupMints, create, join, delegate,
  start, choose, cancel, finish, expire, settle,
} from './transactions'

// Public fixture addresses from scripts/e2e.mjs and the MagicBlock SDK.
const [a,b,sa,sb] = [1,3,6,9].map(i => new PublicKey(Buffer.alloc(32,i)))
const room = roomAddress(a,sa)
const stake = [123456789012n,987654321n] as const
const funds = 8_000_000
const created = 1797638400

function check(ix: TransactionInstruction, name: string, flags: string) {
  expect(ix.programId).toEqual(PROGRAM)
  expect(ix.data.subarray(0,8)).toEqual(createHash('sha256').update('global:'+name).digest().subarray(0,8))
  const actual = ix.keys.map(k => k.isSigner ? (k.isWritable ? 'S' : 's') : (k.isWritable ? 'w' : 'r'))
  expect(actual.join('')).toBe(flags)
  return ix.keys.map(k=>String(k.pubkey))
}

test('devnet mint addresses, caller-only faucet and session funding precede the stake', () => {
  expect(MINTS.map(String)).toEqual(['4uy1XvcLqafpSLxu4EYufaf3wPScWgiZNSEF21gKLTtz','7uXD6Crp5rtxfrnn5pfBP1U1iLq3pmgCc6Ug7L5EBmsS'])
  expect(check(setupMints(a).at(-1)!,'init_test_mints','Swwrr').slice(1,3)).toEqual(MINTS.map(String))
  expect(String(room)).toBe('AgY5zGJHysHBo5Bg1syvtReY67mg3GBhfLY4Tgr5JYVV')
  for (const [i,ixs] of [create(a,sa,stake,funds),join(b,sb,room,funds)].entries()) {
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
    const keys = i ? check(entry,'join_room','Swrwwwrr') : check(entry,'create_room','Swrrwwwrr')
    expect(keys[1]).toBe(String(room))
    expect(keys.at(-3)).toBe(String(choiceAddress(room,i ? 1 : 0)))
    expect(entry.data.subarray(-32)).toEqual(session.toBuffer())
    if (!i) expect([entry.data.readBigUInt64LE(8),entry.data.readBigUInt64LE(16)]).toEqual(stake)
  }
  expect(() => create(a,sa,[0n,1n],funds)).toThrow()
})

test('join atomically delegates all three PDAs and fits one wallet signature', () => {
  const joinTx = join(b,sb,room,funds)
  expect(joinTx.at(-1)).toEqual(delegate(b,room).at(-1))
  const keys = check(joinTx.at(-1)!,'delegate_match','Swwwwwwwwwwwwrrr')
  expect(keys.slice(4,7)).toEqual(['AmNy7ghxx6v1d817h71LtKzi8ZNtGdDh3KctdKccNA32',
    '2F93HPqvefQjDhSoB8TNTnHt7VUnX1JZooewjgJx3P7o','71Z1kTrEtE9dMmUsmYptG9eCh2iC5zniQMwDsSKEFWPk'])
  for (const [payer,ixs] of [[a,create(a,sa,stake,funds)],[b,joinTx],[sa,settle(sa,room,a,b,created)]] as const) {
    const tx = new Transaction({feePayer:payer,recentBlockhash:String(PROGRAM)}).add(...ixs)
    expect(tx.compileMessage().header.numRequiredSignatures).toBe(1)
    expect(tx.serialize({requireAllSignatures:false,verifySignatures:false}).length).toBeLessThanOrEqual(1232)
  }
})

test('TEE requests include both permission PDAs and only the chosen seat for a move', () => {
  const keys = check(start(sa,room)[0],'start_match','Swwwwwrrwwr')
  expect(keys[4]).toBe('FEQ3Evm9cTgno9HL4b57WsM41Kk8am5VnzGYTsnqYyaU')
  expect(keys.slice(8,10)).toEqual(['GyzmSYPCsNW867KJz84295mhRqQFmLArESPPeZzxEZei','9sPReqK6PArP6ERetHcmDcLqJoK66eUokocn74kHYuQr'])
  const [ix] = choose(sb,room,1,-3)
  expect(check(ix,'choose','srw')).toEqual([String(sb),String(room),'C72LLhgCTQc8KSZwe1a92N7oLNkjbC2W8JFHBGkZ8JgD'])
  expect(ix.data.readInt8(8)).toBe(-3)
  for (const line of [-4,4,1.1,256]) expect(() => choose(sa,room,0,line)).toThrow()
})

test('recovery and settlement pin destinations and use the original chain day', () => {
  expect(check(cancel(a,room).at(-1)!,'cancel_room','Swwwr')[3]).toBe('EheChdpV8mhdSxeHGD1omuxatJ2nPN8WsQvdB1iw7g6v')
  check(expire(room)[0],'expire','w')
  check(finish(sb,room)[0],'finish','Swwwwwrrw')
  const keys = check(settle(sa,room,a,b,created).at(-1)!,'settle','Swwwrrwwwwwwwwrr')
  expect(keys.slice(6,10)).toEqual(['EheChdpV8mhdSxeHGD1omuxatJ2nPN8WsQvdB1iw7g6v','5d9EfCjpVw9xREWQjXF9786v7r8h2xVN49axhv5aXtry',
    '5D7uK9vT1PJSuZCYNY4G5A38c2Ah8xy4C1Kwet1Dgjm5','63jrCP3Bq5p49smaNcRBbQ8HvpXHevHewd2w1gFfcogC'])
  expect(keys.slice(12,14)).toEqual(['9qnL3EzqU4hyY5vZcYRQhSBke7HLPD7mM8JBRiL8tYqD','6UWiL5pohs7UwQLakei5i4qD6xnyeg3qPSJy7JcokBP8'])
  expect(String(settle(sb,room,b,a,created).at(-1)!.keys[13].pubkey)).toBe(keys[13])
})
