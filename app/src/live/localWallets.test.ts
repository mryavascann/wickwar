import {afterEach,expect,test,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
import {Keypair,Transaction} from '@solana/web3.js'

async function network(dev:boolean,search:string){
  vi.resetModules()
  vi.stubEnv('DEV',dev)
  vi.stubGlobal('location',{search,origin:'http://localhost:5173'})
  return import('./network')
}

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetModules()})

test('local devnet provides two persistent wallet addresses and signs the entry faucet',async()=>{
  const values=new Map<string,string>()
  vi.stubGlobal('localStorage',{
    getItem:(key:string)=>values.get(key)??null,
    setItem:(key:string,value:string)=>values.set(key,value),
  })
  const api=await network(true,'?live&net=devnet')
  const {net}=await import('./config')
  expect(net.rpc).toBe('https://api.devnet.solana.com')
  expect(net.tee).toBe('https://devnet-tee.magicblock.app')
  const fetch=vi.fn(async(_url:string,init:RequestInit)=>{
    const request=JSON.parse(String(init.body))
    expect(request.method).toBe('getGenesisHash')
    return new Response(JSON.stringify({jsonrpc:'2.0',id:request.id,result:net.genesis}))
  })
  vi.stubGlobal('fetch',fetch)
  await api.verifiedRpc()
  expect(fetch).toHaveBeenCalledExactlyOnceWith('https://api.devnet.solana.com',expect.anything())
  const choices=await api.localWalletChoices()
  expect(choices.map(w=>w.name)).toEqual(['Test wallet A','Test wallet B'])
  expect(new Set(choices.map(w=>w.address)).size).toBe(2)
  const restarted=await network(true,'?live&net=devnet')
  expect(await restarted.localWalletChoices()).toEqual(choices)
  const {create,join,hasEntryFaucet,MINTS}=await import('./transactions')
  for(const [seat,choice] of choices.entries()){
    const wallet=await restarted.connectWallet(choice.name,[])
    expect(wallet.publicKey.toBase58()).toBe(choice.address)
    const session=Keypair.generate().publicKey
    const entry=seat===0?create(wallet.publicKey,session,[500000000n,3000000n,3000000n,4000000000n],8000000)
      :join(wallet.publicKey,session,Keypair.generate().publicKey,8000000,MINTS[1],MINTS[0])
    expect(hasEntryFaucet(entry,wallet.publicKey,MINTS[seat])).toBe(true)
    const signed=await wallet.sign(new Transaction({feePayer:wallet.publicKey,recentBlockhash:String(session)}).add(...entry))
    expect(signed.verifySignatures()).toBe(true)
    expect(hasEntryFaucet(signed.instructions,wallet.publicKey,MINTS[seat])).toBe(true)
  }
})

test.each([[false,'devnet'],[true,'mainnet']] as const)('local wallets are disabled with DEV=%s on %s',async(dev,net)=>{
  const api=await network(dev,'?live&net='+net)
  expect(await api.localWalletChoices()).toEqual([])
  await expect(api.connectWallet('Test wallet A',[])).rejects.toThrow('unavailable')
})
