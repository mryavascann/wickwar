import {afterEach,expect,it,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
import {ComputeBudgetProgram,PublicKey,SystemProgram,type Connection} from '@solana/web3.js'
import {ata,TOKEN} from './transactions'
import {getSwap} from './jupiter'

const wallet=new PublicKey('5DdVrXUdJSkLe1jTKMVH8FVxtdxDYU7QS4TXVpRSWKQd')
const mint=new PublicKey('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')
const sol=new PublicKey('So11111111111111111111111111111111111111112')
const jup=new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const wsol=ata(wallet,sol),dest=ata(wallet,mint)
function ix(program:PublicKey,keys:PublicKey[],data:Buffer){
  return {programId:String(program),accounts:keys.map(k=>({pubkey:String(k),isSigner:k.equals(wallet),isWritable:true})),data:data.toString('base64')}
}
function fixture(routeBps=200){
  const table={key:sol}
  const lookup=vi.fn().mockResolvedValue({value:table})
  const rpc={getAddressLookupTable:lookup} as unknown as Connection
  const sent:number[]=[]
  const quote={inputMint:String(sol),outputMint:String(mint),swapMode:'ExactIn',slippageBps:200,priceImpactPct:'0.02',routePlan:[{}]}
  const data=Buffer.from('e517cb977ae3ad2a0100000000640001'+'00'.repeat(19),'hex')
  const transfer=SystemProgram.transfer({fromPubkey:wallet,toPubkey:wsol,lamports:0})
  const response={computeUnitLimit:212345,
    setupInstructions:[ix(SystemProgram.programId,[wallet,wsol],transfer.data),ix(TOKEN,[wsol],Buffer.from([17]))],
    computeBudgetInstructions:[ix(ComputeBudgetProgram.programId,[],Buffer.alloc(5))],
    swapInstruction:ix(jup,[TOKEN,wallet,wsol,dest,jup,mint,jup],data),
    cleanupInstruction:ix(TOKEN,[wsol,wallet,wallet],Buffer.from([9])),
    otherInstructions:[] as ReturnType<typeof ix>[],
    addressLookupTableAddresses:[String(sol)],
  }
  const fetch=vi.fn(async(url:string,init:RequestInit)=>{
    if(init.method==='POST'){
      const q=JSON.parse(String(init.body)).quoteResponse
      data.writeBigUInt64LE(BigInt(q.inAmount),16)
      data.writeBigUInt64LE(BigInt(q.outAmount),24)
      data.writeUInt16LE(routeBps,32)
      transfer.data.writeBigUInt64LE(BigInt(q.inAmount),4)
      response.swapInstruction.data=data.toString('base64')
      response.setupInstructions[0].data=transfer.data.toString('base64')
      return Response.json(response)
    }
    const params=new URL(url).searchParams
    const amount=Number(params.get('amount'))
    sent.push(amount)
    return Response.json({...quote,inAmount:String(amount),outAmount:String(amount),
      otherAmountThreshold:String(Math.floor(amount*0.98))})
  })
  vi.stubGlobal('fetch',fetch)
  return {fetch,quote,response,sent,lookup,table,run:(missing=12_000_001n,v1=false)=>getSwap(rpc,wallet,mint,missing,v1)}
}
afterEach(()=>vi.unstubAllGlobals())

it.each([12_000_001n,1_000_000n])('scales once for a shortfall of %s plus 2%, rounding up',async missing=>{
  const f=fixture(),swap=await f.run(missing)
  expect(f.sent).toHaveLength(2)
  expect(BigInt(f.sent[1])*98n).toBeGreaterThanOrEqual(missing*102n)
  expect(BigInt(f.sent[1])*98n).toBeLessThan(missing*103n)
  expect(new URL(f.fetch.mock.calls[0][0]).searchParams.get('slippageBps')).toBe('200')
  expect(JSON.parse(String(f.fetch.mock.calls.at(-1)![1].body)).dynamicComputeUnitLimit).toBe(true)
  expect(swap?.units).toBe(212345)
  expect(swap?.lamports).toBe(f.sent[1])
  expect(swap?.items.map(i=>i.programId)).toEqual([SystemProgram.programId,TOKEN,jup,TOKEN])
  expect(f.lookup).toHaveBeenCalledWith(sol)
  expect(swap?.tables).toEqual([f.table])
})
it('rejects a mismatched quote or route slippage',async()=>{
  const f=fixture()
  f.quote.slippageBps=100
  await expect(f.run()).rejects.toThrow(/quote/)
  await expect(fixture(100).run()).rejects.toThrow(/route/)
})
it('skips a funded wallet',async()=>{
  const f=fixture()
  expect(await f.run(0n)).toBeNull()
  expect(f.fetch).not.toHaveBeenCalled()
})
it('declines high price impact',async()=>{
  const f=fixture()
  f.quote.priceImpactPct='0.02001'
  expect(await f.run()).toBeNull()
})
it('falls back when Jupiter fails',async()=>{
  const f=fixture()
  f.fetch.mockRejectedValueOnce(Error('offline'))
  expect(await f.run()).toBeNull()
})
it('declines a second quote below the buffered target',async()=>{
  const f=fixture()
  const original=f.fetch.getMockImplementation()!
  f.fetch.mockImplementationOnce(original).mockImplementationOnce(async(url,init)=>{
    const quote=await (await original(url,init)).json()
    return Response.json({...quote,otherAmountThreshold:'12240000'})
  })
  expect(await f.run()).toBeNull()
  expect(f.fetch).toHaveBeenCalledTimes(2)
})
it('falls back when the RPC cannot resolve a lookup table',async()=>{
  const f=fixture()
  f.lookup.mockResolvedValueOnce({value:null})
  expect(await f.run()).toBeNull()
})
it('rejects a different output mint',async()=>{
  const f=fixture()
  f.quote.outputMint=String(sol)
  await expect(f.run()).rejects.toThrow(/mint/i)
})
it('rejects an untrusted program even in additional instructions',async()=>{
  const f=fixture()
  f.response.otherInstructions.push(ix(mint,[],Buffer.alloc(0)))
  await expect(f.run()).rejects.toThrow(/program/i)
})
it('rejects a redirected SOL transfer even from System',async()=>{
  const f=fixture()
  f.response.setupInstructions[0].accounts[1].pubkey=String(dest)
  await expect(f.run()).rejects.toThrow()
})
it('does not allow funding the same account twice',async()=>{
  const f=fixture()
  f.response.setupInstructions.push(f.response.setupInstructions[0])
  await expect(f.run()).rejects.toThrow(/setup/)
})
it('binds the route to the wallet token account',async()=>{
  const f=fixture()
  f.response.swapInstruction.accounts[3].pubkey=String(wsol)
  await expect(f.run()).rejects.toThrow()
})

it('uses Jupiter static account addresses without fetching tables for v1',async()=>{
  const f=fixture()
  const swap=await f.run(undefined,true)
  expect(swap?.tables).toEqual([])
  expect(f.lookup).not.toHaveBeenCalled()
})
