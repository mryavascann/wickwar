// @vitest-environment jsdom
import {Keypair,PublicKey,SYSVAR_CLOCK_PUBKEY,type Connection} from '@solana/web3.js'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach,expect,test,vi} from 'vitest'
import {discriminator,ROOM_SIZE} from './room'
import type {Ticket} from './entry'

// Use the shipped freeze here. Only external services and playback are fakes.
vi.mock('./network',()=>({
  verifiedRpc:vi.fn(),validateMints:vi.fn(),login:vi.fn(),connectWallet:vi.fn(),
  localWalletChoices:async()=>[],walletChoices:()=>[{name:'Phantom',icon:''}],watchWallets:()=>()=>{},
  quote:vi.fn(async()=>[1000000000n,200000000n]),send:vi.fn(),sweep:vi.fn(),reason:String
}))
vi.mock('./Battle',()=>({Battle:()=>null}))

const banner='WickWar is paused for a fix. New duels are closed for now. Matches already running finish normally.'
const button=(label:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)
const networks=['mainnet','devnet']
afterEach(()=>{
  localStorage.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function fixture(network:string){
  vi.resetModules()
  // web3.js checks Node Buffers against Uint8Array across the jsdom realm.
  vi.stubGlobal('Uint8Array',Object.getPrototypeOf(Buffer))
  history.replaceState(null,'','?live&mute=1&net='+network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('Unexpected fetch')}))
  const ix=await import('./transactions')
  const net=await import('./network')
  const {Duel}=await import('./duel')
  const wallet={name:'Phantom',publicKey:Keypair.generate().publicKey,sign:vi.fn(),signBatch:vi.fn(),signV1:undefined}
  const session=Keypair.generate(),addr=ix.roomAddress(wallet.publicKey,session.publicKey)
  const bytes=Buffer.alloc(ROOM_SIZE),clock=Buffer.alloc(40)
  bytes.set(discriminator)
  bytes.set(wallet.publicKey.toBytes(),8)
  bytes.set(session.publicKey.toBytes(),72)
  bytes.set(ix.MINTS[0].toBytes(),136)
  bytes.set(ix.MINTS[1].toBytes(),168)
  bytes.writeBigUInt64LE(1000000000n,200)
  bytes.writeBigUInt64LE(200000000n,208)
  bytes.writeBigInt64LE(100n,216)
  bytes[224]=10
  clock.writeBigInt64LE(101n,32)
  const read=vi.fn(async(keys:PublicKey[])=>keys.map(k=>k.equals(addr)?{data:bytes,owner:ix.PROGRAM}:
    k.equals(SYSVAR_CLOCK_PUBKEY)?{data:clock}:ix.MINTS.some(m=>m.equals(k))?{}:null))
  const rpc={getMultipleAccountsInfo:read,getMinimumBalanceForRentExemption:async()=>700000} as unknown as Connection
  vi.mocked(net.verifiedRpc).mockResolvedValue(rpc)
  vi.mocked(net.connectWallet).mockResolvedValue(wallet)
  vi.mocked(net.login).mockResolvedValue(rpc)
  return {ix,net,Duel,wallet,session,addr,bytes,clock,rpc,read}
}

test.each(networks)('%s refuses entries and swaps before I/O, signing or changing rooms',async network=>{
  const {ix,net,Duel,wallet,session,addr,rpc,read}=await fixture(network)
  const duel=new Duel(wallet,session,rpc,rpc)
  const [a,b]=ix.MINTS, owner=wallet.publicKey, key=session.publicKey
  const callback=vi.fn()
  await expect(duel.preview(a,1n)).rejects.toThrow(banner)
  await expect(duel.preview(b,2n,addr,a)).rejects.toThrow(banner)
  await expect(duel.withTicket({} as Ticket,callback)).rejects.toThrow(banner)
  await expect(duel.enter(a,1n)).rejects.toThrow(banner)
  await expect(duel.joinRival(addr,b,2n)).rejects.toThrow(banner)
  expect(duel.address).toBeUndefined()
  await expect(new Duel(wallet,session,rpc,rpc,addr).enter()).rejects.toThrow(banner)
  for(const stakes of [[1n,2n],[1n,2n,3n]]) expect(()=>ix.create(owner,key,stakes,1)).toThrow(banner)
  expect(()=>ix.join(owner,key,addr,1,b,a)).toThrow(banner)
  const {estimateEntry,checkEntry}=await import('./entry')
  for(const prepare of [estimateEntry,checkEntry]) await expect(prepare(rpc,owner,0,1n,1,[])).rejects.toThrow(banner)
  const {getSwap}=await import('./jupiter')
  const {packSwap,sendSwap}=await import('./swapBatch')
  await expect(getSwap(rpc,owner,a,1n)).rejects.toThrow(banner)
  const block={blockhash:addr.toBase58(),lastValidBlockHeight:1}
  expect(()=>packSwap(owner,block.blockhash,{items:[],tables:[],lamports:1,out:1n,created:0},[])).toThrow(banner)
  await expect(sendSwap(rpc,wallet,block,[],callback,callback)).rejects.toThrow(banner)
  for(const fn of [callback,net.quote,net.send,read,fetch,wallet.sign,wallet.signBatch]) expect(fn).not.toHaveBeenCalled()
})

test.each(networks.flatMap(network=>[false,true].map(invite=>({network,invite}))))(
  '$network shows the freeze and disables entry (invite $invite)',async({network,invite})=>{
    const {Duel,addr,wallet,net}=await fixture(network)
    if(invite){
      history.replaceState(null,'',location.search+'&room='+addr)
      vi.mocked(net.connectWallet).mockResolvedValue({...wallet,publicKey:Keypair.generate().publicKey})
    }
    const {default:Live}=await import('./Live')
    const openRooms=vi.spyOn(await import('./matchmaking'),'openRooms').mockResolvedValue([])
    const preview=vi.spyOn(Duel.prototype,'preview')
    const root=createRoot(document.body)
    try{
      await act(async()=>root.render(<Live/>))
      expect(document.body.textContent).toContain(banner)
      expect(document.querySelector('a[href="?net='+network+'"]')?.textContent).toBe('Free trial')
      await act(async()=>button('Connect Phantom')!.click())
      expect(net.connectWallet).toHaveBeenCalledOnce()
      expect(document.body.textContent).toContain(banner)
      expect(document.querySelector('.roster')).toBeNull()
      if(!invite) expect(net.quote).not.toHaveBeenCalled()
      const action=button(invite?'Join':'Quick match')!
      expect(action.disabled).toBe(true)
      await act(async()=>action.click())
      expect(document.querySelector('.entry-ticket')).toBeNull()
      expect(button('Cancel room')).toBeUndefined()
      for(const fn of [preview,openRooms,net.send,fetch]) expect(fn).not.toHaveBeenCalled()
    }finally{act(()=>root.unmount())}
  })

test.each(networks)('%s disables New duel after the room closes',async network=>{
  const {addr,bytes,net}=await fixture(network)
  bytes[257]=1
  history.replaceState(null,'',location.search+'&room='+addr)
  const {default:Live}=await import('./Live')
  const root=createRoot(document.body)
  try{
    await act(async()=>root.render(<Live/>))
    await act(async()=>button('Connect Phantom')!.click())
    expect(document.body.textContent).not.toContain('Retrying')
    expect(button('New duel')?.disabled).toBe(true)
    expect(net.quote).not.toHaveBeenCalled()
  }finally{act(()=>root.unmount())}
})

test.each(networks)('%s resumes a saved waiting host, allows cancel, settlement and sweep',async network=>{
  const {Duel,ix,wallet,session,addr,bytes,net,rpc}=await fixture(network)
  const {saveSession,loadSession}=await import('./session')
  saveSession(addr,wallet.publicKey,session,true)
  history.replaceState(null,'',location.search+'&room='+addr)
  const {default:Live}=await import('./Live')
  const root=createRoot(document.body)
  try{
    await act(async()=>root.render(<Live/>))
    await act(async()=>button('Connect Phantom')!.click())
    expect(net.login).toHaveBeenCalledWith(session)
    expect(document.body.textContent).not.toContain('Retrying')
    expect(document.querySelector('[role=alert]')?.textContent).toBe('A rival can still join this room during the pause. Cancel it now to get your stake back. If someone joins, press Ready within 2 minutes or you lose your stake.')
    expect(button('Copy invite')).toBeUndefined()
    expect(button('Cancel room')?.disabled).toBe(false)
    await act(async()=>button('Cancel room')!.click())
    expect(net.send).toHaveBeenCalledWith(rpc,wallet,ix.cancel(wallet.publicKey,addr),false,expect.any(Function))
  }finally{act(()=>root.unmount())}
  // A separate resumed snapshot where the rival joined and the match ended.
  const resumed=await Duel.open(wallet,rpc,addr)
  const rival=Keypair.generate().publicKey
  bytes.set(rival.toBytes(),40)
  bytes[224]=3
  bytes[260]=1
  await resumed.tick()
  expect(net.send).toHaveBeenLastCalledWith(rpc,session,expect.any(Array),false,expect.any(Function))
  expect(vi.mocked(net.send).mock.lastCall![2].at(-1)).toEqual(
    ix.settle(session.publicKey,addr,wallet.publicKey,rival,100,1,ix.MINTS[0],ix.MINTS[1]).at(-1))
  expect(net.sweep).not.toHaveBeenCalled()
  bytes[257]=1
  vi.mocked(net.sweep).mockResolvedValueOnce('returned')
  await resumed.tick()
  expect(net.sweep).toHaveBeenCalledWith(rpc,session,wallet.publicKey)
  expect(loadSession(addr,wallet.publicKey)).toBeUndefined()
  expect(resumed.links.at(-1)?.label).toBe('SOL returned')
  expect(resumed.complete).toBe(true)
})

test.each(networks)('%s keeps Ready, seeded start, crank-derived picks and permissions, finish and expiry',async network=>{
  const {ix,net,Duel,wallet,session,addr,bytes,clock,rpc}=await fixture(network)
  const base={getMultipleAccountsInfo:async()=>[{owner:ix.DELEGATION,data:bytes},{data:clock}]} as unknown as Connection
  const duel=new Duel(wallet,session,base,rpc,addr)
  const payer=session.publicKey
  bytes.set(Keypair.generate().publicKey.toBytes(),40)
  bytes[224]=12
  await duel.tick()
  await duel.ready()
  expect(net.send).toHaveBeenLastCalledWith(rpc,session,ix.getReady(payer,addr),true,expect.any(Function))
  bytes[ROOM_SIZE-1]=3
  await duel.tick()
  const start=vi.mocked(net.send).mock.lastCall![2].at(-1)!
  const seed=start.data.subarray(8)
  expect(seed).toHaveLength(32)
  expect(net.send).toHaveBeenLastCalledWith(rpc,session,ix.start(payer,addr,seed),true,expect.any(Function))
  const crank=start.keys[4].pubkey
  for(const seat of [0,1] as const){
    const choice=ix.choiceAddress(addr,crank,seat)
    const [permission]=PublicKey.findProgramAddressSync([Buffer.from('permission:'),choice.toBuffer()],start.keys[10].pubkey)
    expect(start.keys[2+seat].pubkey).toEqual(choice)
    expect(start.keys[8+seat].pubkey).toEqual(permission)
  }
  bytes.set(crank.toBytes(),225)
  bytes[224]=1
  bytes.writeBigInt64LE(101n,269)
  bytes.writeBigInt64LE(101n,285)
  await duel.tick()
  await duel.choose(1,0)
  const pick=ix.choose(payer,addr,crank,0,1)
  expect(pick[0].keys[2].pubkey).toEqual(ix.choiceAddress(addr,crank,0))
  expect(net.send).toHaveBeenLastCalledWith(rpc,session,pick,true,expect.any(Function))
  clock.writeBigInt64LE(221n,32)
  await duel.tick()
  expect(net.send).toHaveBeenLastCalledWith(rpc,session,ix.finish(payer,addr,crank),true,expect.any(Function))
  bytes[224]=11
  await new Duel(wallet,session,rpc,rpc,addr).tick()
  expect(net.send).toHaveBeenLastCalledWith(rpc,session,ix.expire(addr),false,expect.any(Function))
})
