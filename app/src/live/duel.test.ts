import {ROOM_SIZE} from './room'
import {afterEach,describe,expect,test,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {Keypair,PublicKey,type Connection,SYSVAR_CLOCK_PUBKEY,SystemProgram} from '@solana/web3.js'
import {Duel,sessionReserve} from './duel'
import * as ix from './transactions'
import * as net from './network'

vi.mock('./network',async load=>({
  ...await load<typeof net>(),login:vi.fn(),send:vi.fn(async()=> 'tx'), sweep:vi.fn(), quote:vi.fn(async()=>[1000000000n,200000000n,3000000n,400000000n,500000n,5000000n])
}))

function setup(){
  const wallet={name:'Phantom',publicKey:Keypair.generate().publicKey,sign:vi.fn()}
  const session=Keypair.generate()
  const addr=ix.roomAddress(wallet.publicKey,session.publicKey)
  const bytes=Buffer.alloc(ROOM_SIZE)
  bytes.set([156,199,67,27,222,23,185,94])
  bytes.set(wallet.publicKey.toBytes(),8)
  bytes.set(session.publicKey.toBytes(),72)
  bytes.set(ix.MINTS[0].toBytes(),136)
  bytes.set(ix.MINTS[1].toBytes(),168)
  bytes.writeBigUInt64LE(1000000000n,200)
  bytes.writeBigUInt64LE(200000000n,208)
  bytes.writeBigInt64LE(100n,216)
  bytes[224]=10
  let delegated=false
  const clock=Buffer.alloc(40)
  clock.writeBigInt64LE(101n,32)
  function rpc(tee:boolean){
    return {getMultipleAccountsInfo:async(keys:typeof addr[])=>keys.length===4 && !keys.some(k=>k.equals(addr)) ? keys.map(()=>null) : keys.map(key=>
      key.equals(SYSVAR_CLOCK_PUBKEY)?{data:clock}:{data:bytes,owner:delegated&&!tee?ix.DELEGATION:ix.PROGRAM})} as Connection
  }
  const l1=rpc(false), tee=rpc(true)
  const duel=new Duel(wallet,session,l1,tee,addr)
  return {duel,bytes,wallet,session,tee,l1,addr,clock,delegate:()=>delegated=true,restore:()=>delegated=false}
}

function expectStart(tee:Connection,payer:Parameters<typeof net.send>[1],addr:PublicKey){
  const seed=vi.mocked(net.send).mock.lastCall![2].at(-1)!.data.subarray(8)
  expect(seed).toHaveLength(32)
  expect(net.send).toHaveBeenLastCalledWith(tee,payer,ix.start(payer.publicKey,addr,seed),true,expect.any(Function))
  return seed
}

test('creator uses session for explicit readiness, private choice, settlement and sweep',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,wallet,session,tee,l1,addr,delegate,restore}=setup()
  await duel.tick()
  expect(duel.seat).toBe(0)
  expect(net.send).not.toHaveBeenCalled()
  delegate()
  bytes[224]=12
  await duel.tick()
  expect(net.send).not.toHaveBeenCalled()
  await Promise.all([duel.ready(),duel.ready()])
  await duel.tick()
  await duel.ready()
  expect(net.send).toHaveBeenCalledOnce()
  expect(net.send).toHaveBeenCalledWith(tee,session,ix.getReady(session.publicKey,addr),true,expect.any(Function))
  bytes[224]=1
  bytes.set(ix.PROGRAM.toBytes(),225)
  bytes.writeBigInt64LE(103n,269)
  bytes.writeBigInt64LE(100n,285)
  await duel.tick()
  await expect(duel.choose(1,0)).rejects.toThrow('Selection closed')
  bytes.writeBigInt64LE(103n,285)
  await duel.tick()
  await expect(duel.choose(1,2)).rejects.toThrow()
  Object.assign(duel.room!.game,{lastTime:109,lastSlot:600})
  await expect(duel.choose(1,0)).rejects.toThrow('Selection closed')
  expect(net.send).toHaveBeenCalledOnce()
  Object.assign(duel.room!.game,{lastTime:108,lastSlot:500})
  await duel.choose(1,0)
  expect(net.send).toHaveBeenCalledWith(tee,session,ix.choose(session.publicKey,addr,ix.PROGRAM,0,1),true,expect.any(Function))
  bytes[224]=3
  await duel.tick() // TEE reports DONE before the accounts return.
  restore()
  await duel.tick()
  expect(net.send).toHaveBeenCalledWith(l1,session,expect.any(Array),false,expect.any(Function))
  bytes[257]=1
  await duel.tick()
  expect(net.sweep).toHaveBeenCalledWith(l1,session,wallet.publicKey)
  expect(wallet.sign).not.toHaveBeenCalled()
})
test('guest can ready first, and a fresh client respects its on-chain bit',async()=>{
  vi.clearAllMocks()
  const {bytes,delegate,wallet,l1,tee,addr}=setup()
  const guest={...wallet,publicKey:Keypair.generate().publicKey}, session=Keypair.generate()
  bytes.set(guest.publicKey.toBytes(),40)
  bytes.set(session.publicKey.toBytes(),104)
  bytes[224]=12
  delegate()
  const d=new Duel(guest,session,l1,tee,addr)
  await d.tick()
  expect(net.send).not.toHaveBeenCalled()
  await d.ready()
  expect(net.send).toHaveBeenCalledWith(tee,session,ix.getReady(session.publicKey,addr),true,expect.any(Function))
  bytes[ROOM_SIZE-1]=2
  const reload=new Duel(guest,Keypair.generate(),l1,tee,addr)
  await reload.tick()
  expect(reload.recovery).toBeUndefined()
  await reload.ready()
  expect(net.send).toHaveBeenCalledOnce()
})

test('a reloaded tab needs an explicit ready click and can retry a refused signature',async()=>{
  vi.clearAllMocks()
  const {wallet,l1,tee,addr,bytes,delegate}=setup()
  bytes[224]=12
  bytes[ROOM_SIZE-1]=2
  delegate()
  const reload=new Duel(wallet,Keypair.generate(),l1,tee,addr)
  await reload.tick()
  await reload.recover()
  expect(net.send).not.toHaveBeenCalled()
  vi.mocked(net.send).mockRejectedValueOnce(Error('Refused'))
  await expect(reload.ready()).rejects.toThrow('Refused')
  expect(reload.isReady).toBe(false)
  await reload.ready()
  expect(net.send).toHaveBeenLastCalledWith(tee,wallet,ix.getReady(wallet.publicKey,addr),true,expect.any(Function))
  bytes[ROOM_SIZE-1]=3
  await reload.tick()
  expect(reload.recovery).toBe('start')
  await reload.recover()
  expectStart(tee,wallet,addr)
  expect(reload.isReady).toBe(true)
})

test('ready rechecks the deadline and leaves the refund path intact',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,delegate,clock,tee,session,addr}=setup()
  bytes[224]=12
  delegate()
  await duel.tick()
  clock.writeBigInt64LE(220n,32)
  await duel.ready()
  expect(net.send).not.toHaveBeenCalled()
  await duel.tick()
  expect(net.send).toHaveBeenCalledWith(tee,session,ix.finish(session.publicKey,addr,PublicKey.default),true,expect.any(Function))
})

test('the second ready persists after a failed start and the retry uses a fresh seed',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,delegate,tee,session,addr}=setup()
  bytes[224]=12
  delegate()
  await duel.tick()
  bytes[ROOM_SIZE-1]=2
  await duel.ready()
  expect(net.send).toHaveBeenCalledOnce()
  expect(net.send).toHaveBeenCalledWith(tee,session,ix.getReady(session.publicKey,addr),true,expect.any(Function))
  bytes[ROOM_SIZE-1]=3
  vi.mocked(net.send).mockRejectedValueOnce(Error('Crank unavailable'))
  await expect(duel.tick()).rejects.toThrow('Crank unavailable')
  expect(duel.isReady).toBe(true)
  const seed=expectStart(tee,session,addr)
  await duel.tick()
  expect(expectStart(tee,session,addr)).not.toEqual(seed)
})

test('only two ready bits trigger automatic start, with a 1.5s guest fallback',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,delegate,tee,session,addr,wallet,l1}=setup()
  const key=Keypair.generate(), guest=new Duel({...wallet,publicKey:ix.PROGRAM},key,l1,tee,addr)
  bytes.set(ix.PROGRAM.toBytes(),40)
  bytes.set(key.publicKey.toBytes(),104)
  bytes[224]=12
  delegate()
  const time=vi.spyOn(Date,'now').mockReturnValue(100000)
  try{
    for(const bits of [0,1,2]){
      bytes[ROOM_SIZE-1]=bits
      await duel.tick()
      await guest.tick()
    }
    expect(net.send).not.toHaveBeenCalled()
    bytes[ROOM_SIZE-1]=3
    await duel.tick()
    await guest.tick()
    time.mockReturnValue(101499)
    await guest.tick()
    expect(net.send).toHaveBeenCalledOnce()
    expectStart(tee,session,addr)
    time.mockReturnValue(101500)
    await guest.tick()
    expectStart(tee,key,addr)
  }finally{time.mockRestore()}
})

test('wallet readiness retries transient failures at most three times and permits a new click',async()=>{
  vi.clearAllMocks()
  const {bytes,delegate,tee,addr,wallet,l1}=setup()
  const reload=new Duel(wallet,Keypair.generate(),l1,tee,addr)
  bytes[224]=12
  delegate()
  await reload.tick()
  vi.useFakeTimers()
  try{
    for(let i=0;i<3;i++) vi.mocked(net.send).mockRejectedValueOnce(Error('Failed to fetch'))
    const failed=expect(reload.ready()).rejects.toThrow('Failed to fetch')
    await vi.advanceTimersByTimeAsync(1999)
    expect(net.send).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    await failed
    expect(net.send).toHaveBeenCalledTimes(3)
    expect(reload.isReady).toBe(false)
    await reload.ready()
    expect(net.send).toHaveBeenLastCalledWith(tee,wallet,ix.getReady(wallet.publicKey,addr),true,expect.any(Function))
    expect(reload.isReady).toBe(true)
  }finally{vi.useRealTimers()}
})
test.each([1,5] as const)('mainnet invitation selects $%i before preview and rejects a changed guest amount',async tier=>{
  const {net:config}=await import('./config')
  const {bytes,l1,tee,addr,wallet}=setup()
  const visitor=new Duel({...wallet,publicKey:Keypair.generate().publicKey},Keypair.generate(),l1,tee,addr)
  const mainnet=config.mainnet
  config.mainnet=true
  try{
    bytes.writeBigUInt64LE(1000000000n*BigInt(tier),200)
    bytes.writeBigUInt64LE(200000000n*BigInt(tier),208)
    await visitor.tick()
    expect(visitor.tier).toBe(tier)
    expect(visitor.stakes?.[1]).toBe(200000000n*BigInt(tier))
    bytes.writeBigUInt64LE(tier===1?1000000000n:200000000n,208)
    await expect(visitor.enter()).rejects.toThrow('Invalid invitation')
    await expect(visitor.tick()).rejects.toThrow('Invalid invitation')
    expect(visitor.stakes).toBeUndefined()
    bytes.writeBigUInt64LE(3000000000n,200)
    const invalid=new Duel(visitor.wallet,Keypair.generate(),l1,tee,addr)
    await expect(invalid.tick()).rejects.toThrow('Invalid invitation')
    expect(invalid.stakes).toBeUndefined()
  }finally{config.mainnet=mainnet}
})

test('visitor cannot join a substituted mint or oversized invitation',async()=>{
  vi.clearAllMocks()
  const {duel,bytes}=setup()
  const visitor=new Duel({...duel.wallet,publicKey:Keypair.generate().publicKey},Keypair.generate(),duel.l1,duel.tee,duel.address)
  bytes[136]++
  await expect(visitor.tick()).rejects.toThrow()
  bytes[136]--
  bytes.writeBigUInt64LE(10000000000n,208)
  await expect(visitor.enter()).rejects.toThrow()
  expect(net.send).not.toHaveBeenCalled()
  bytes.writeBigUInt64LE(200000000n,208)
  await visitor.enter()
  expect(net.send).toHaveBeenCalledWith(duel.l1,visitor.wallet,expect.any(Array),false,expect.any(Function))
})

test('creation respects the displayed amounts and cancellation belongs to the host',async()=>{
  vi.clearAllMocks()
  const {duel,wallet,session,l1,addr}=setup()
  duel.address=undefined
  duel.stakes=[990000000n,202000000n,3000000n,400000000n,500000n,5000000n]
  await duel.enter()
  expect(net.send).toHaveBeenCalledWith(l1,wallet,ix.create(wallet.publicKey,session.publicKey,[990000000n,202000000n,3000000n,400000000n,500000n,5000000n],8000000),false,expect.any(Function))
  await duel.tick()
  await duel.cancel()
  expect(net.send).toHaveBeenCalledWith(l1,wallet,ix.cancel(wallet.publicKey,addr),false,expect.any(Function))
})

test('a stalled candle is finished by the session without another wallet signature',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,delegate,tee,session,addr}=setup()
  bytes[224]=2
  bytes.set(ix.PROGRAM.toBytes(),225)
  delegate()
  await duel.tick()
  expect(net.send).toHaveBeenCalledWith(tee,session,ix.finish(session.publicKey,addr,ix.PROGRAM),true,expect.any(Function))
})

test('reserve covers the first settlement, four missing ATAs and a rent-exempt session',()=>{
  expect(sessionReserve(700000)).toBe(8000000)
  expect(sessionReserve(2039280)).toBeGreaterThan((6*293+137+144+169+128)*6960+100000)
})

test('guest winner settles immediately and the host waits before falling back',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,l1,tee,addr,session,wallet}=setup()
  const b=Keypair.generate().publicKey, sb=Keypair.generate()
  const guest=new Duel({...wallet,publicKey:b},sb,l1,tee,addr)
  bytes.set(b.toBytes(),40)
  bytes.set(sb.publicKey.toBytes(),104)
  bytes[224]=3
  bytes[260]=2
  const clock=vi.spyOn(Date,'now').mockReturnValue(100000)
  try {
    await duel.tick()
    expect(net.send).not.toHaveBeenCalled()
    await guest.tick()
    expect(net.send).toHaveBeenCalledWith(l1,sb,ix.settle(sb.publicKey,addr,wallet.publicKey,b,100,2,ix.MINTS[0],ix.MINTS[1]),false,expect.any(Function))
    clock.mockReturnValue(110000)
    await duel.tick()
    expect(net.send).toHaveBeenCalledWith(l1,session,ix.settle(session.publicKey,addr,wallet.publicKey,b,100,2,ix.MINTS[0],ix.MINTS[1]),false,expect.any(Function))
  } finally {clock.mockRestore()}
})

test.each([10,3])('a closed room after phase %i releases the session balance once',async phase=>{
  vi.clearAllMocks()
  const {duel,bytes,l1}=setup()
  bytes[224]=phase
  await duel.tick()
  vi.spyOn(l1,'getMultipleAccountsInfo').mockResolvedValue([null,null])
  await duel.tick()
  await duel.tick()
  expect(duel.complete).toBe(true)
  expect(duel.room?.settled).toBe(true)
  expect(net.sweep).toHaveBeenCalledTimes(1)
})

test('a prefunded closed PDA cannot block sweeping after a missed final round',async()=>{
  const {duel,bytes,l1}=setup()
  bytes[224]=1
  await duel.tick()
  const empty={owner:SystemProgram.programId,data:Buffer.alloc(0),lamports:1000000,executable:false}
  vi.spyOn(l1,'getMultipleAccountsInfo').mockResolvedValue([empty,null])
  await duel.tick()
  expect(duel.complete).toBe(true)
  await expect(duel.choose(1,0)).rejects.toThrow()
})

test('PENGU host and BONK guest keep coin quotes separate from room order',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,wallet,session,l1,tee,addr}=setup()
  const [bonk,pengu]=ix.MINTS
  duel.address=undefined
  duel.stakes=[990000000n,202000000n,3000000n,400000000n,500000n,5000000n]
  await duel.enter(pengu)
  const create=vi.mocked(net.send).mock.calls[0][2]
  expect(create[3].data[8]).toBe(1)
  expect(create.at(-1)!.keys.slice(2,5).map(k=>k.pubkey)).toEqual([pengu,bonk,ix.ata(wallet.publicKey,pengu)])
  expect([8,16,24,32,40,48].map(i=>create.at(-1)!.data.readBigUInt64LE(i))).toEqual([990000000n,202000000n,3000000n,400000000n,500000n,5000000n])
  bytes.set(pengu.toBytes(),136)
  bytes.set(bonk.toBytes(),168)
  bytes.writeBigUInt64LE(202000000n,200)
  bytes.writeBigUInt64LE(990000000n,208)
  await duel.tick()
  await duel.cancel()
  expect(vi.mocked(net.send).mock.calls[1][2].at(-1)!.keys[3].pubkey).toEqual(ix.ata(wallet.publicKey,pengu))
  const guest={...wallet,publicKey:ix.PROGRAM}
  const visitor=new Duel(guest,session,l1,tee,addr)
  await visitor.enter()
  const join=vi.mocked(net.send).mock.calls[2][2]
  expect(join[3].data[8]).toBe(0)
  expect(join.at(-2)!.keys.slice(2,4).map(k=>k.pubkey)).toEqual([bonk,ix.ata(guest.publicKey,bonk)])
  bytes[224]=3
  await duel.tick()
  const settle=vi.mocked(net.send).mock.calls[3][2].at(-1)!
  expect(settle.keys.slice(4,8).map(k=>k.pubkey)).toEqual([pengu,bonk,ix.ata(wallet.publicKey,pengu),ix.ata(wallet.publicKey,bonk)])
  bytes.set(pengu.toBytes(),168)
  await expect(visitor.tick()).rejects.toThrow('Invalid room')
})

test('a changed rival stake cannot be signed and leaves the lobby available',async()=>{
  vi.clearAllMocks()
  const {l1,tee,addr,session,wallet}=setup()
  const visitor=new Duel({...wallet,publicKey:ix.PROGRAM},session,l1,tee)
  visitor.stakes=[1000000000n,201000000n]
  await expect(visitor.joinRival(addr,ix.MINTS[1],201000000n)).rejects.toThrow('Invalid invitation')
  expect(visitor.address).toBeUndefined()
  expect(visitor.stakes).toEqual([1000000000n,201000000n])
  expect(net.send).not.toHaveBeenCalled()
  await visitor.joinRival(addr,ix.MINTS[1],200000000n)
  expect(visitor.address).toEqual(addr)
  expect(net.send).toHaveBeenCalledOnce()
})

test('a WIF guest joins a POPCAT quick offer without using its default BONK stake',async()=>{
  vi.clearAllMocks()
  const {bytes,session,wallet,l1,tee,addr}=setup()
  bytes.set(ix.MINTS[3].toBytes(),136)
  bytes.set(ix.MINTS[0].toBytes(),168)
  bytes.writeBigUInt64LE(400000000n,200)
  bytes.writeBigUInt64LE(1000000000n,208)
  bytes.writeBigUInt64LE(3000000n,297+16)
  const host=new Duel(wallet,session,l1,tee,addr)
  await host.tick()
  expect(host.stakes).toEqual([1000000000n,undefined,3000000n,400000000n])
  const visitor=new Duel({...wallet,publicKey:ix.PROGRAM},session,l1,tee)
  await visitor.joinRival(addr,ix.MINTS[2],3000000n)
  const items=vi.mocked(net.send).mock.calls[0][2]
  expect(items.at(-2)!.keys[2].pubkey).toEqual(ix.MINTS[2])
  expect(items.slice(1,3).map(i=>i.keys[3].pubkey)).toEqual(ix.MINTS.slice(2,4))
})


test.each([11,3])('wallet recovery in phase %i needs only the L1 room and clock',async phase=>{
  vi.clearAllMocks()
  const {bytes,wallet,l1,tee,addr,clock}=setup()
  bytes[224]=phase
  clock.writeBigInt64LE(221n,32)
  const read=vi.spyOn(l1,'getMultipleAccountsInfo')
  const reload=new Duel(wallet,Keypair.generate(),l1,tee,addr)
  await reload.tick()
  expect(read).toHaveBeenCalledWith([addr,SYSVAR_CLOCK_PUBKEY])
  expect(reload.recovery).toBe(phase===11?'expire':'settle')
  await reload.recover()
  expect(net.send).toHaveBeenCalledWith(l1,wallet,expect.any(Array),false,expect.any(Function))
})

test('only an active session reads its own open pick on the TEE and can recover lost confirmation',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,wallet,l1,tee,addr,delegate,clock:setupClock}=setup()
  const data=Buffer.alloc(44)
  data.set([220,136,1,221,134,178,41,92])
  data.set(wallet.publicKey.toBytes(),8)
  data.writeInt8(-2,41)
  const read=vi.spyOn(tee,'getMultipleAccountsInfo')
  delegate()
  bytes[224]=12
  await duel.tick()
  expect(read).toHaveBeenCalledWith([addr,SYSVAR_CLOCK_PUBKEY])
  bytes[224]=1
  bytes.set(ix.PROGRAM.toBytes(),225)
  bytes.writeBigInt64LE(101n,269)
  bytes.writeBigInt64LE(101n,285)
  await duel.tick()
  const reload=new Duel(wallet,Keypair.generate(),l1,tee,addr)
  await reload.tick()
  await reload.tick()
  expect(read.mock.calls.every(([keys])=>keys.length===2)).toBe(true)
  const response=[{owner:ix.PROGRAM,data:bytes},{owner:ix.PROGRAM,data}]
  const pick=PublicKey.findProgramAddressSync([Buffer.from('choice'),addr.toBuffer(),ix.PROGRAM.toBuffer(),Buffer.of(0)],ix.PROGRAM)[0]
  read.mockResolvedValueOnce([response[0],{data:setupClock},response[1]] as never)
  await duel.tick()
  expect(read).toHaveBeenLastCalledWith([addr,SYSVAR_CLOCK_PUBKEY,pick])
  expect(duel.privatePick).toBe(-2)
  read.mockResolvedValue(response as never)
  vi.mocked(net.send).mockRejectedValueOnce(Error('Confirmation timeout'))
  await duel.choose(-2,0)
  expect(read).toHaveBeenLastCalledWith([addr,pick])
  for(const offset of [0,8,40,41]){
    data[offset]^=1
    vi.mocked(net.send).mockRejectedValueOnce(Error('Confirmation timeout'))
    await expect(duel.choose(-2,0)).rejects.toThrow('Confirmation timeout')
    data[offset]^=1
  }
  bytes[259]=1
  vi.mocked(net.send).mockRejectedValueOnce(Error('Confirmation timeout'))
  await expect(duel.choose(-2,0)).rejects.toThrow('Confirmation timeout')
})

test('a pick refused by a rate limit is sent once more while the window is open',async()=>{
  vi.clearAllMocks()
  const {duel,bytes,delegate,restore}=setup()
  await duel.tick()
  delegate()
  bytes[224]=1
  bytes.writeBigInt64LE(103n,269)
  bytes.writeBigInt64LE(103n,285)
  await duel.tick()
  Object.assign(duel.room!.game,{lastTime:108,lastSlot:500})
  vi.mocked(net.send).mockRejectedValueOnce(Error('429 Too Many Requests'))
  await duel.choose(1,0)
  expect(net.send).toHaveBeenCalledTimes(2)
  vi.mocked(net.send).mockClear()
  vi.mocked(net.send).mockRejectedValueOnce(Error('429 Too Many Requests')).mockRejectedValueOnce(Error('429 Too Many Requests'))
  await expect(duel.choose(-1,0)).rejects.toThrow('429')
  expect(net.send).toHaveBeenCalledTimes(2)
  vi.mocked(net.send).mockClear()
  // No retry once the window has closed.
  vi.mocked(net.send).mockImplementationOnce(async()=>{Object.assign(duel.room!.game,{lastTime:109,lastSlot:600});throw Error('fetch failed')})
  await expect(duel.choose(2,0)).rejects.toThrow('fetch failed')
  expect(net.send).toHaveBeenCalledOnce()
  // A program error is not retried.
  Object.assign(duel.room!.game,{lastTime:108,lastSlot:500})
  vi.mocked(net.send).mockClear()
  vi.mocked(net.send).mockRejectedValueOnce(Error('custom program error: 0x1774'))
  await expect(duel.choose(3,0)).rejects.toThrow('0x1774')
  expect(net.send).toHaveBeenCalledOnce()
  restore()
})

describe('persistent duel sessions',()=>{
  afterEach(()=>{vi.unstubAllGlobals()})
  function setupStorage(){
    const values=new Map<string,string>()
    vi.stubGlobal('localStorage',{
      get length(){return values.size},key:(i:number)=>[...values.keys()][i],
      getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),
      removeItem:(k:string)=>values.delete(k)
    })
    return values
  }
  async function create(game=setup()){
    const {duel,tee,addr,wallet}=game
    vi.mocked(net.login).mockResolvedValue(tee)
    duel.address=undefined
    duel.stakes=await net.quote(tee)
    vi.mocked(net.send).mockImplementationOnce(async(_rpc,_payer,_items,_tee,submitted)=>{
      submitted!('tx')
      return 'tx'
    })
    await duel.enter()
    return {...game,key:'wickwar:session:devnet:'+addr+':'+wallet.publicKey}
  }
  test('reload authenticates with the original session and can choose',async()=>{
    setupStorage()
    const {wallet,l1,tee,session,addr,delegate,bytes}=await create()
    const d=await Duel.open(wallet,l1,addr)
    expect(net.login).toHaveBeenLastCalledWith(session)
    delegate()
    bytes[224]=1
    bytes.set(ix.PROGRAM.toBytes(),225)
    bytes.writeBigInt64LE(103n,269)
    bytes.writeBigInt64LE(103n,285)
    await d.tick()
    expect(d.active).toBe(true)
    await d.choose(1,0)
    expect(net.send).toHaveBeenLastCalledWith(tee,session,ix.choose(session.publicKey,addr,ix.PROGRAM,0,1),true,expect.any(Function))
  })
  test('guest reloads only with the same wallet, room and network',async()=>{
    const values=setupStorage()
    const {wallet,l1,tee,addr,bytes}=setup()
    const guest={...wallet,publicKey:Keypair.generate().publicKey},session=Keypair.generate()
    vi.mocked(net.login).mockResolvedValue(tee)
    vi.mocked(net.send).mockImplementationOnce(async(_rpc,_payer,_items,_tee,submitted)=>{
      submitted!('tx')
      throw Error('Confirmation timeout')
    })
    await expect(new Duel(guest,session,l1,tee,addr).enter()).rejects.toThrow('Confirmation timeout')
    bytes.set(guest.publicKey.toBytes(),40)
    bytes.set(session.publicKey.toBytes(),104)
    const d=await Duel.open(guest,l1,addr)
    await d.tick()
    expect(d.active).toBe(true)
    await Duel.open(wallet,l1,addr)
    expect(net.login).not.toHaveBeenLastCalledWith(session)
    await Duel.open(guest,l1,Keypair.generate().publicKey)
    expect(net.login).not.toHaveBeenLastCalledWith(session)
    const [[key,value]]=[...values]
    values.clear()
    values.set(key.replace('devnet','mainnet'),value)
    await Duel.open(guest,l1,addr)
    expect(net.login).not.toHaveBeenLastCalledWith(session)
  })
  test.each(['signature',undefined])('removes only after sweep succeeds (%s)',async sig=>{
    const values=setupStorage()
    const {wallet,l1,addr,bytes,key}=await create()
    const d=await Duel.open(wallet,l1,addr)
    bytes[257]=1
    vi.mocked(net.sweep).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(sig)
    await expect(d.tick()).rejects.toThrow('offline')
    expect(values.has(key)).toBe(true)
    await d.tick()
    expect(d.complete).toBe(true)
    expect(values.has(key)).toBe(false)
  })
  test('keeps a pending create until the room is observed, then clears it after closure',async()=>{
    const values=setupStorage()
    const {wallet,l1,addr,duel,tee}=setup()
    vi.mocked(net.login).mockResolvedValue(tee)
    duel.address=undefined
    duel.stakes=await net.quote(tee)
    vi.mocked(net.send).mockImplementationOnce(async(_rpc,_payer,_items,_tee,submitted)=>{
      submitted!('tx')
      throw Error('Confirmation timeout')
    })
    await expect(duel.enter()).rejects.toThrow('Confirmation timeout')
    const rpc=vi.spyOn(l1,'getMultipleAccountsInfo').mockResolvedValueOnce([null,null])
    Object.assign(l1,{getBalance:async()=>0})
    const d=await Duel.open(wallet,l1,addr)
    await expect(d.tick()).rejects.toThrow('Missing room')
    expect(values.size).toBe(1)
    await d.tick()
    expect(d.active).toBe(true)
    rpc.mockResolvedValueOnce([null,null])
    await (await Duel.open(wallet,l1,addr)).tick()
    expect(values.size).toBe(0)
  })
  test('reload after closure clears a confirmed empty session',async()=>{
    const values=setupStorage()
    const {wallet,l1,addr,key}=await create()
    vi.spyOn(l1,'getMultipleAccountsInfo').mockResolvedValue([null,null])
    Object.assign(l1,{getBalance:async()=>0})
    const d=await Duel.open(wallet,l1,addr)
    await d.tick()
    expect(d.complete).toBe(true)
    expect(values.has(key)).toBe(false)
  })
  test('prunes only old rooms for this network and wallet',async()=>{
    const values=setupStorage()
    const game=setup()
    const old=JSON.stringify({timestamp:Date.now()-86400001})
    const key='wickwar:session:devnet:'+Keypair.generate().publicKey+':'+game.wallet.publicKey
    values.set(key,old)
    values.set(key.replace('devnet','mainnet'),old)
    values.set(key.replace(String(game.wallet.publicKey),String(game.addr)),old)
    values.set(key.replace('devnet:', 'devnet:1'),JSON.stringify({timestamp:Date.now()}))
    await create(game)
    expect(values.has(key)).toBe(false)
    expect(values.size).toBe(4)
  })
  test('blocked storage still allows opening and playing in memory',async()=>{
    const blocked=()=>{throw Error('blocked')}
    vi.stubGlobal('localStorage',{getItem:blocked,setItem:blocked,removeItem:blocked})
    const {duel,wallet,l1,addr}=await create()
    await duel.tick()
    expect(duel.active).toBe(true)
    const reload=await Duel.open(wallet,l1,addr)
    await reload.tick()
    expect(reload.active).toBe(false)
  })
})
