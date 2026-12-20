import { expect, test, vi } from 'vitest'
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import { action, stakeFor, winnings, acceptable, format } from './policy'
import {roomTier,scaleStakes} from './policy'

test('devnet allows only the single dollar tier',()=>{
  expect(roomTier(500n,100n)).toBeUndefined()
  expect(()=>scaleStakes([100n],5)).toThrow()
})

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
  const floors=[500_000_000n,3_000_000n,100_000n,400_000_000n,150_000n,4_000_000n]
  for(const [i,v] of floors.entries()){
    expect(acceptable(floors,floors,[i])).toBe(true)
    expect(acceptable(floors.map((x,j)=>i===j?v-1n:x),floors,[i])).toBe(false)
  }
  expect(acceptable([500_000_000n,9_000_000n],[500_000_000n,10_000_000n])).toBe(true)
  expect(acceptable([111n,100n],[100n,100n])).toBe(false)
  expect(acceptable([100n,1n],[100n,100n])).toBe(false)
  expect(acceptable([100n,10_000_000_001n],[100n,10_000_000_001n])).toBe(false)
  expect(format(12345000n,0)).toBe('123.45 dBONK')
  expect(winnings([100n,101n],1,0,1)).toContain('0.000098 dPENGU')
  expect(winnings([100n,101n],4,0,1)).toMatch(/refund/i)
})
test.each([0,1,2,3])('starts only with both ready before the 120-second cutoff (mask %i)',ready=>{
  const room={phase:12,ready,createdAt:10,game:{lastTime:20},settled:false}
  expect(action(room,129,true,false,0)).toBe(ready===3?'start':null)
  expect(action(room,130,true,false,0)).toBe('finish')
  expect(action(room,131,true,false,0)).toBe('finish')
  expect(action(room,130,false,true,0)).toBe(null)
})
test('uses chain time and waits for both choices before settlement',()=>{
  const next=(phase:number,now:number,tee=false,ready=true,delay=0)=>action({phase,ready:0,createdAt:10,game:{lastTime:20},settled:false},now,tee,ready,delay)
  expect(next(10,20)).toBe(null)
  expect(next(11,129)).toBe('delegate')
  expect(next(11,130)).toBe('expire')
  expect(next(1,35,true)).toBe(null)
  expect(next(4,36,true)).toBe('finish')
  expect(next(3,40,true,true,9999)).toBe(null)
  expect(next(3,40,true,true,10000)).toBe('finish')
  expect(next(3,40,false,false)).toBe(null)
  expect(next(3,40)).toBe('settle')
  expect(action({phase:3,ready:0,settled:true,createdAt:10,game:{lastTime:20}},50,false,true,0)).toBe('sweep')
})

test('a PENGU host receives the BONK prize in the correct units',()=>{
  expect(winnings([2000000n,100000n],1,1,0)).toBe('PENGU wins 0.97 dBONK + 2 dPENGU returned')
})
