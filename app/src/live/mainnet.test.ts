import {expect,test,vi,afterAll} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
import {Keypair,Transaction,type Connection} from '@solana/web3.js'
import {CLIENT_VERSION} from './clientVersion'

vi.stubGlobal('location',{search:'?live&net=mainnet',origin:'https://wickwar.xyz'})
afterAll(()=>vi.unstubAllGlobals())
const {net,selectNetwork,explorer}=await import('./config')
const {MINTS,create,join,setupMints,PERIOD,TOKEN}=await import('./transactions')
const {verifiedRpc,phantom,validateMints,reason}=await import('./network')
const {format}=await import('./policy')
const {checkEntry}=await import('./entry')
const wallet=Keypair.generate().publicKey, session=Keypair.generate().publicKey
const items=create(wallet,session,[500000000n,3000000n,3000000n,4000000000n],8000000)

const reload='WickWar was updated. Reload the page to keep playing.'
function stale(){
  return Response.json({jsonrpc:'2.0',id:null,error:{code:-32001,message:reload}},{status:409})
}
test.each([
  ['https://wickwar.xyz/api/rpc',CLIENT_VERSION],
  ['https://other.example/api/rpc',null],['https://wickwar.xyz/other',null],
  [selectNetwork('?net=devnet').rpc,null],[net.tee+'/?token=test',null],
] as const)('only versions proxy reads and sends: %s',async(url,version)=>{
  const original=net.rpc
  const request=vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    const {id,method}=JSON.parse(String(init?.body))
    return method==='getGenesisHash'?Response.json({jsonrpc:'2.0',id,result:net.genesis}):stale()
  })
  try{
    net.rpc=url
    const rpc=await verifiedRpc()
    const error=await rpc.sendRawTransaction(Uint8Array.of(1)).catch(reason)
    expect(request).toHaveBeenCalledTimes(2)
    for(const [target,init] of request.mock.calls){
      expect(target).toBe(url)
      expect(new Headers(init?.headers).get('x-wickwar-client')).toBe(version)
      expect(init?.redirect).toBe('error')
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    }
    if(version) expect(error).toBe(reload)
    else expect(error).toContain('409')
  }finally{net.rpc=original;request.mockRestore()}
})

test('v1 simulations carry the proxy version and surface the reload message',async()=>{
  const {prepareV1}=await import('./v1')
  const request=vi.spyOn(globalThis,'fetch').mockResolvedValue(stale())
  try{
    const rpc={rpcEndpoint:'https://wickwar.xyz/api/rpc'} as Connection
    await expect(prepareV1(rpc,wallet,items,{blockhash:String(session),lastValidBlockHeight:100})).rejects.toThrow(reload)
    expect(new Headers(request.mock.calls[0][1]?.headers).get('x-wickwar-client')).toBe(CLIENT_VERSION)
  }finally{request.mockRestore()}
})

test('loads the mainnet override from Vite and supports tests without location',async()=>{
  vi.resetModules()
  vi.stubEnv('VITE_MAINNET_RPC','https://rpc.example')
  try{
    const config=await import('./config')
    expect(config.net.rpc).toBe('https://rpc.example')
    vi.stubGlobal('location',undefined)
    expect(config.selectNetwork('?net=mainnet').rpc).toBe('http://localhost/api/rpc')
  }finally{
    vi.unstubAllEnvs()
    vi.stubGlobal('location',{search:'?live&net=mainnet',origin:'https://wickwar.xyz'})
    vi.resetModules()
  }
})

test('live defaults to mainnet and always generates an explicit network',()=>{
  expect(selectNetwork('?live')).toMatchObject({chain:'solana:mainnet',live:'?live&net=mainnet'})
  expect(selectNetwork('?live&net=devnet')).toMatchObject({chain:'solana:devnet',live:'?live&net=devnet'})
  expect(selectNetwork('?live&net=other').mainnet).toBe(false)
  expect(selectNetwork('?live&pool&net=mainnet').mainnet).toBe(true)
  expect(selectNetwork('?live&net=mainnet','https://rpc.example').rpc).toBe('https://rpc.example')
  expect(selectNetwork('?live&net=mainnet','  ').rpc).toBe('https://wickwar.xyz/api/rpc')
  expect(net.tee).toBe('https://mainnet-tee.magicblock.app')
  expect(net.live).toBe('?live&net=mainnet')
  expect(explorer('tx','abc')).toBe('https://explorer.solana.com/tx/abc')
  expect(PERIOD).toMatchObject({seconds:604800,delay:3600,day:86400})
  expect(MINTS.slice(0,2).map(String)).toEqual(['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263','2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv'])
  expect(format(123456n,0)).toBe('1.23456 BONK')
  expect(format(123456n,1)).toBe('0.123456 PENGU')
})
test('mainnet rejects wrong genesis and unexpected SPL mint decimals',async()=>{
  const rpc=(hash:string)=>({getGenesisHash:async()=>hash}) as Connection
  await expect(verifiedRpc(rpc('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'))).rejects.toThrow()
  await expect(verifiedRpc(rpc('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'))).resolves.toBeDefined()
  const mints=[5,6,6,9,6,5].map(d=>{const data=Buffer.alloc(82);data[44]=d;data[45]=1;return {data,owner:TOKEN}})
  validateMints(mints)
  mints[1].data[44]=5
  expect(()=>validateMints(mints)).toThrow()
})
test('mainnet disables setup and faucet for both seats and requests the mainnet chain',async()=>{
  expect(()=>setupMints(wallet)).toThrow()
  for(const tx of [items,join(wallet,session,Keypair.generate().publicKey,8000000,MINTS[1],MINTS[0])])
    expect(tx.some(i=>i.data.subarray(0,8).equals(Buffer.from([0,98,59,30,144,142,113,12])))).toBe(false)
  const signTransaction=vi.fn().mockRejectedValue(Error('declined'))
  const owner=await phantom([{name:'Phantom',features:{
    'standard:connect':{connect:async()=>({accounts:[{publicKey:wallet.toBytes()}]})},
    'solana:signTransaction':{signTransaction}
  }}] as never)
  await expect(owner.sign(new Transaction({feePayer:wallet,recentBlockhash:String(session)}).add(...items))).rejects.toThrow('declined')
  expect(signTransaction).toHaveBeenCalledWith(expect.objectContaining({chain:'solana:mainnet'}))
})
test('entry checks the staking ATA and total SOL including rent and fee',async()=>{
  const data=Buffer.alloc(165)
  data.set(MINTS[0].toBytes());data.set(wallet.toBytes(),32);data[108]=1
  const rpc={
    getMultipleAccountsInfo:async()=>[{data,owner:TOKEN}],
    getBalance:vi.fn(async()=>8000000),
    getLatestBlockhash:async()=>({blockhash:String(session),lastValidBlockHeight:100}),
    getFeeForMessage:async()=>({value:5000}),
    getMinimumBalanceForRentExemption:async()=>2000000
  } as unknown as Connection
  const check=()=>checkEntry(rpc,wallet,0,100000n,8000000,items)
  await expect(check()).rejects.toThrow('1 BONK')
  await expect(checkEntry(rpc,wallet,1,2000000n,8000000,items)).rejects.toThrow('2 PENGU')
  data.writeBigUInt64LE(100000n,64)
  const hostTotal=8_000_000+2*2_000_000+2_542_080+21_000
  vi.mocked(rpc.getBalance).mockResolvedValue(hostTotal-1)
  await expect(check()).rejects.toThrow("need 0.014563080 SOL")
  vi.mocked(rpc.getBalance).mockResolvedValue(hostTotal)
  await expect(check()).resolves.toBeDefined()
  data.set(MINTS[1].toBytes())
  data.writeBigUInt64LE(2000000n,64)
  rpc.getMultipleAccountsInfo=vi.fn(async()=>[{data,owner:TOKEN}]) as unknown as Connection['getMultipleAccountsInfo']
  const guest=()=>checkEntry(rpc,wallet,1,2000000n,8000000,join(wallet,session,Keypair.generate().publicKey,8000000,MINTS[1],MINTS[0]))
  const guestTotal=8_000_000+2_000_000+3_375_600-1_500_000+21_000
  vi.mocked(rpc.getBalance).mockResolvedValue(guestTotal-1)
  await expect(guest()).rejects.toThrow('need 0.011896600 SOL')
  vi.mocked(rpc.getBalance).mockResolvedValue(guestTotal)
  await expect(guest()).resolves.toBeDefined()
})

test('an unfunded host stops before signing or sending',async()=>{
  const api=await import('./network')
  const {Duel}=await import('./duel')
  const stakes=[500000000n,3000000n,3000000n,4000000000n,500000n,5000000n]
  const quote=vi.spyOn(api,'quote').mockResolvedValue(stakes)
  const owner={name:'Phantom',publicKey:wallet,sign:vi.fn()}
  const rpc={getMultipleAccountsInfo:async()=>[null,null],sendRawTransaction:vi.fn()} as unknown as Connection
  try{
    const duel=new Duel(owner,Keypair.generate(),rpc,rpc)
    duel.stakes=stakes
    await expect(duel.enter()).rejects.toThrow('5000 BONK')
    expect(owner.sign).not.toHaveBeenCalled()
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled()
  }finally{quote.mockRestore()}
})
