import {createHash} from 'node:crypto'
import {PublicKey,SYSVAR_CLOCK_PUBKEY,SystemProgram,type Connection} from '@solana/web3.js'
import {expect,test,vi} from 'vitest'
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {MINTS,PROGRAM,periodAccounts,TOKEN,poolRules} from './transactions'
import {readPools,readPool,share,duration,summarizePools,formatPoolAmount} from './poolData'

test('countdowns and claim delays use human units on both networks',()=>{
  const main=poolRules(true),dev=poolRules(false)
  expect(duration(main.seconds)).toBe('7d 0h 0m 0s')
  expect(duration(dev.seconds)).toBe('15m 0s')
  expect(duration(2*86400+4*3600+65)).toBe('2d 4h 1m 5s')
  expect(duration(-1)).toBe('0s')
  expect(duration(main.delay,true)).toBe('1 hour')
  expect(duration(dev.delay,true)).toBe('1 minute')
})

test('pool amounts group thousands and round to at most two decimal places',()=>{
  expect(formatPoolAmount(1_289_574_904n,3)).toBe('1.29 dPOPCAT')
  expect(formatPoolAmount(3_046_015_929n,0)).toBe('30,460.16 dBONK')
  expect(formatPoolAmount(100_000n,0)).toBe('1 dBONK')
  expect(formatPoolAmount(99_999_500n,0)).toBe('1,000 dBONK')
  expect(formatPoolAmount(18_446_744_073_709_551_615n,0)).toBe('184,467,440,737,095.52 dBONK')
})

test('small pool amounts keep four significant digits without exponents',()=>{
  expect(formatPoolAmount(0n,0)).toBe('0 dBONK')
  expect(formatPoolAmount(1n,3)).toBe('0.000000001 dPOPCAT')
  expect(formatPoolAmount(12_345n,3)).toBe('0.00001235 dPOPCAT')
  expect(formatPoolAmount(987_654n,1)).toBe('0.9877 dPENGU')
})

test('USD per token follows mint order and requires valid prices for all funded tokens',()=>{
  const rows=[{ordered:[MINTS[1],MINTS[0]],amounts:[4_000_000n,500_000_000n],wins:[0n,0n]}] as const
  const priced=summarizePools(rows,[.0001,.125])
  expect(priced.totals.slice(0,2)).toEqual([500_000_000n,4_000_000n])
  expect(priced.usd).toBe(1)
  for(const prices of [[.0001],[0,.125],[-1,.125],[Infinity,.125],[NaN,.125]])
    expect(summarizePools(rows,prices).usd).toBeUndefined()
})

test('periods use the chain clock, not the browser clock',()=>{
  expect(poolRules(false)).toEqual({title:'Pool · 15-minute periods on devnet',seconds:900,delay:60,day:900})
  expect(poolRules(true)).toEqual({title:'Weekly pool',seconds:604800,delay:3600,day:86400})
})

test('share rounds each token down, counts both leaders in ties and allows rent-only claims',()=>{
  expect(share([5n,3n],[2n,1n],[100n,72n])).toEqual([40n,28n])
  expect(share([5n,5n],[2n,1n],[100n,72n])).toEqual([30n,21n])
  expect(share([5n,4n],[0n,2n],[100n,72n])).toEqual([0n,0n])
  expect(share([0n,0n],[0n,0n],[100n,72n])).toBeUndefined()
})

test('only the last four periods with an open record after the delay can be claimed',async()=>{
  const owner=PROGRAM
  const data=new Map<string,{data:Buffer,owner:PublicKey}>()
  const clock=Buffer.alloc(40)
  data.set(String(SYSVAR_CLOCK_PUBKEY),{data:clock,owner})
  function fixture(key:PublicKey,name:string,size:number){
    const bytes=Buffer.alloc(size)
    bytes.set(createHash('sha256').update('account:'+name).digest().subarray(0,8))
    data.set(String(key),{data:bytes,owner})
    return bytes
  }
  for(let i=5;i<=10;i++){
    const {record,league,pools}=periodAccounts(i,owner)
    const l=fixture(league,'League',41)
    l.writeBigUInt64LE(4n,8)
    l.writeBigUInt64LE(3n,16)
    l.writeBigUInt64LE(100n,24)
    l[40]=Number(i===6)
    if(i!==8) fixture(record,'Player',16).writeUInt32LE(2,8)
    const token=Buffer.alloc(165)
    token.writeBigUInt64LE(40n,64)
    data.set(String(pools[0]),{data:token,owner:TOKEN})
  }
  const get=(key:PublicKey)=>data.get(String(key))??null
  const rpc={getAccountInfo:get,getMultipleAccountsInfo:(keys:PublicKey[])=>keys.map(get)} as unknown as Connection
  const extra=periodAccounts(7,owner,[MINTS[2],MINTS[3]])
  fixture(extra.league,'League',41).writeBigUInt64LE(1n,16)
  fixture(extra.record,'Player',16).writeUInt32LE(1,12)
  clock.writeBigInt64LE(9059n,32)
  const rows=await readPools(rpc,owner,[0,1,2,3])
  expect(rows).toHaveLength(6)
  expect(rows.filter(row=>row.claims.length).map(row=>row.pair)).toEqual([[MINTS[0],MINTS[1]],[MINTS[2],MINTS[3]]])
  const snapshot=await readPool(rpc,owner)
  expect(snapshot).toMatchObject({week:10,time:9059,settled:true,wins:[4n,3n],mine:[2n,0n],amounts:[40n,0n],
    pending:{week:9,pay:[20n,0n]}})
  expect(snapshot.claims).toEqual([{week:7,pay:[20n,0n]},{week:6,pay:[50n,0n]}])
  clock.writeBigInt64LE(9060n,32)
  expect((await readPool(rpc,owner)).pending).toBeUndefined()
  expect((await readPool(rpc,owner)).claims.map(c=>c.week)).toEqual([9,7,6])
  data.set(String(periodAccounts(9,owner).record),{data:Buffer.alloc(0),owner:SystemProgram.programId})
  expect((await readPool(rpc,owner)).claims.map(c=>c.week)).toEqual([7,6])
})
