import { expect, test } from 'vitest'
import { action, stakeFor, winnings, acceptable, format } from './policy'

test('matches the TEE oracle layout and signs, rejects stale and unverified prices',()=>{
  const feed=Buffer.alloc(134)
  feed.set([234,161,14,36,172,239,15,232])
  feed[40]=1
  feed.writeBigInt64LE(500n,73)
  feed.writeInt32LE(8,89)
  feed.writeBigInt64LE(100n,93)
  feed.writeBigUInt64LE(1n,125)
  expect(stakeFor(feed,5,103,Buffer.alloc(32))).toBe(20_000_000_000n)
  expect(stakeFor(Uint8Array.from(feed),5,103,new Uint8Array(32))).toBe(20_000_000_000n)
  feed.writeInt32LE(-8,89)
  expect(stakeFor(feed,6,103,Buffer.alloc(32))).toBe(200_000_000_000n)
  for(const t of [99,104]) expect(()=>stakeFor(feed,5,t,Buffer.alloc(32))).toThrow()
  feed[40]=0
  expect(()=>stakeFor(feed,5,100,Buffer.alloc(32))).toThrow()
})
test('bounds both sides of an invitation and rounds only the fee down',()=>{
  expect(acceptable([100n,90n],[100n,100n])).toBe(true)
  expect(acceptable([111n,100n],[100n,100n])).toBe(false)
  expect(acceptable([100n,1n],[100n,100n])).toBe(false)
  expect(acceptable([100n,10_000_000_001n],[100n,10_000_000_001n])).toBe(false)
  expect(format(12345000n,0)).toBe('123.45 dBONK')
  expect(winnings([100n,101n],1)).toContain('0.000098 dPENGU')
  expect(winnings([100n,101n],4)).toMatch(/refund/i)
})
test('uses chain time and waits for both choices before settlement',()=>{
  const next=(phase:number,now:number,tee=false,ready=true,delay=0)=>action({phase,createdAt:10,game:{lastTime:20},settled:false},now,tee,ready,delay)
  expect(next(10,20)).toBe(null)
  expect(next(11,129)).toBe('delegate')
  expect(next(11,130)).toBe('expire')
  expect(next(12,129,true)).toBe('start')
  expect(next(12,130,true)).toBe(null)
  expect(next(12,190,true)).toBe('finish')
  expect(next(1,35,true)).toBe(null)
  expect(next(4,36,true)).toBe('finish')
  expect(next(3,40,true,true,9999)).toBe(null)
  expect(next(3,40,true,true,10000)).toBe('finish')
  expect(next(3,40,false,false)).toBe(null)
  expect(next(3,40)).toBe('settle')
  expect(action({phase:3,settled:true,createdAt:10,game:{lastTime:20}},50,false,true,0)).toBe('sweep')
})

test('a PENGU host receives the BONK prize in the correct units',()=>{
  expect(winnings([2000000n,100000n],1,1)).toBe('PENGU wins 0.97 dBONK + 2 dPENGU returned')
})
