import nacl from 'tweetnacl'
import bs58 from 'bs58'
import {test,expect,vi,afterEach} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
import {PublicKey,SystemProgram,TransactionInstruction,type Connection} from '@solana/web3.js'
import {getTransactionDecoder,getCompiledTransactionMessageDecoder} from '@solana/kit'
vi.stubGlobal('location',{search:'?live&net=mainnet'})
const {net}=await import('./config')
const {connectWallet,send}=await import('./network')
const {create,join,ASSOCIATED,MINTS,budget,prepareSettlement,TOKEN}=await import('./transactions')
const {packV1,prepareV1,inspectV1}=await import('./v1')
const key=(n:number)=>new PublicKey(Buffer.alloc(32,n))
const payer=key(1),block={blockhash:String(key(2)),lastValidBlockHeight:500}
const transfer=(lamports=1)=>SystemProgram.transfer({fromPubkey:payer,toPubkey:key(3),lamports})
const signTransaction=vi.fn()
function connect(versions:number[],features=['solana:signTransaction']){
  return connectWallet('Test',[{name:'Test',features:{
    'standard:connect':{connect:async()=>({accounts:[{publicKey:payer.toBytes(),features}]})},
    'solana:signTransaction':{signTransaction,supportedTransactionVersions:versions}
  }}])
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();signTransaction.mockReset()})
test('only mainnet accounts advertising signing and version one opt in',async()=>{
  expect((await connect([0,1])).signV1).toBeTypeOf('function')
  expect((await connect([0])).signV1).toBeUndefined()
  expect((await connect([1],[])).signV1).toBeUndefined()
  const original=net.mainnet
  try{Object.assign(net,{mainnet:false});expect((await connect([1])).signV1).toBeUndefined()}
  finally{Object.assign(net,{mainnet:original})}
})
const entry=create(payer,key(4),MINTS.map(()=>1n),1)
test('quick match prepares only the staking ATA',()=>{
  expect(entry.filter(i=>i.programId.equals(ASSOCIATED)).map(i=>i.keys[3].pubkey)).toEqual([MINTS[0]])
})
const extra=(size:number)=>new TransactionInstruction({programId:key(6),keys:[],data:Buffer.alloc(size)})
test('one static packet includes swap and entry without budgets, or fails explicitly',()=>{
  const bytes=packV1(payer,block,[extra(1300),...entry])
  const msg=getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(bytes).messageBytes)
  expect(msg.version).toBe(1)
  expect(msg.staticAccounts).not.toContain(String(budget()[0].programId))
  expect(inspectV1(bytes).instructions[0].data.length).toBe(1300)
  expect(inspectV1(bytes).instructions.at(-1)?.data).toEqual(entry.at(-1)?.data)
  expect(()=>packV1(payer,block,[extra(4096)])).toThrow(/4096/)
  expect(()=>packV1(payer,block,Array.from({length:64},(_,i)=>new TransactionInstruction({programId:key(i+5),keys:[]})))).toThrow(/64/)
})
const rpc={rpcEndpoint:'https://rpc.example',getLatestBlockhash:async()=>block} as Connection
const response=(err:unknown=null)=>Response.json({result:{value:{err,unitsConsumed:300000,loadedAccountsDataSize:2000000}}})
test('measures, adds headroom and simulates the final message',async()=>{
  const request=vi.fn(async(_url:string,_init:RequestInit)=>response())
  vi.stubGlobal('fetch',request)
  const {bytes,limits}=await prepareV1(rpc,payer,[transfer()],block)
  expect(limits).toEqual({computeUnitLimit:360000,loadedAccountsDataSizeLimit:2400000,priorityFeeLamports:7200n})
  expect(request).toHaveBeenCalledTimes(2)
  for(const [,init] of request.mock.calls) expect(new Headers(init.headers).has('x-wickwar-client')).toBe(false)
  expect(JSON.parse(String(request.mock.calls[1][1].body)).params).toEqual([Buffer.from(bytes).toString('base64'),
    expect.objectContaining({sigVerify:false,replaceRecentBlockhash:false,encoding:'base64'})])
})
test.each([1,2])('simulation failure at pass %i prevents signing',async pass=>{
  let n=0
  vi.stubGlobal('fetch',async()=>response(++n===pass?'InsufficientFunds':null))
  await expect(send(rpc,await connect([1]),[transfer()])).rejects.toThrow(/InsufficientFunds/)
  expect(signTransaction).not.toHaveBeenCalled()
})
const guard=new TransactionInstruction({programId:new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'),keys:[]})
test('v1 reaches signature verification when Lighthouse reads the fee payer',async()=>{
  const wallet=await connect([1])
  const check=new TransactionInstruction({programId:guard.programId,keys:[{pubkey:payer,isSigner:false,isWritable:false}]})
  signTransaction.mockResolvedValueOnce([{signedTransaction:packV1(payer,block,[transfer(),check])}])
  await expect(wallet.signV1!(packV1(payer,block,[transfer()]))).rejects.toThrow('Invalid wallet signature')
})
test('permits guard and refreshed blockhash but rejects edits and unsigned bytes',async()=>{
  const wallet=await connect([1])
  const bytes=packV1(payer,block,[transfer()])
  for(const [ix,error] of [[[transfer(),guard],/Invalid wallet signature/],[[transfer(2)],/changed/],[[transfer(),extra(0)],/changed/]] as const){
    signTransaction.mockResolvedValueOnce([{signedTransaction:packV1(payer,{...block,blockhash:String(key(5))},[...ix])}])
    await expect(wallet.signV1!(bytes)).rejects.toThrow(error)
  }
})
test('wallet recovery replaces unusable recipients atomically without extra signers',async()=>{
  const bad={owner:TOKEN,data:Buffer.alloc(165,2)}
  const mock={getMultipleAccountsInfo:async()=>Array(4).fill(bad),getMinimumBalanceForRentExemption:async()=>100} as unknown as Connection
  const batches=await prepareSettlement(mock,payer,key(5),payer,key(4),100,1,MINTS[0],MINTS[1],true)
  expect(batches).toHaveLength(1)
  expect(batches[0].signers).toHaveLength(0)
  expect(packV1(payer,block,batches[0].items).length).toBeLessThan(4096)
})

test('combines a large swap, join and delegation under one payer',()=>{
  const items=join(payer,key(4),key(5),8000000,MINTS[1],MINTS[0])
  const {instructions}=inspectV1(packV1(payer,block,[extra(1300),...items]))
  expect(instructions.map(ix=>ix.data)).toEqual([extra(1300).data,...items.slice(2).map(ix=>ix.data)])
  expect(instructions.filter(ix=>ix.programId.equals(ASSOCIATED))).toHaveLength(1)
})
test('checks a refreshed blockhash and sends the exact wallet bytes with preflight',async()=>{
  const wallet=await connect([0,1])
  const hash=String(key(7))
  const raw=packV1(payer,{...block,blockhash:hash},[transfer(),entry.find(i=>i.programId.equals(ASSOCIATED))!],
    {computeUnitLimit:410000,loadedAccountsDataSizeLimit:3000000,priorityFeeLamports:8000n})
  // Dummy bytes with a mocked verifier and RPC. No transaction is signed.
  raw.fill(42,-64)
  const verify=vi.spyOn(nacl.sign.detached,'verify').mockReturnValue(true)
  signTransaction.mockResolvedValueOnce([{signedTransaction:raw}])
  vi.stubGlobal('fetch',async()=>response())
  const sendRawTransaction=vi.fn(async()=>bs58.encode(raw.slice(-64)))
  const isBlockhashValid=vi.fn(async()=>({value:false}))
  const client={...rpc,sendRawTransaction,isBlockhashValid,getSignatureStatuses:async()=>({value:[null]})} as unknown as Connection
  await expect(send(client,wallet,[transfer()])).rejects.toThrow('Confirmation timeout')
  expect(verify).toHaveBeenCalledWith(inspectV1(raw).message,raw.slice(-64),payer.toBytes())
  expect(sendRawTransaction).toHaveBeenCalledWith(raw,{skipPreflight:false,preflightCommitment:'confirmed'})
  expect(isBlockhashValid).toHaveBeenCalledWith(hash,{commitment:'confirmed'})
  expect(signTransaction).toHaveBeenCalledTimes(1)
})
test('rejects a nonzero invalid signature, extra signers and changed writable access',async()=>{
  const wallet=await connect([1])
  const raw=packV1(payer,block,[transfer()])
  raw.fill(99,-64)
  signTransaction.mockResolvedValueOnce([{signedTransaction:raw}])
  await expect(wallet.signV1!(raw)).rejects.toThrow('Invalid wallet signature')
  const edited=transfer()
  edited.keys[1].isWritable=false
  signTransaction.mockResolvedValueOnce([{signedTransaction:packV1(payer,block,[edited])}])
  await expect(wallet.signV1!(raw)).rejects.toThrow('Transaction changed')
  edited.keys[1].isSigner=true
  expect(()=>packV1(payer,block,[edited])).toThrow('signer')
})

test('rejects an added ATA instruction with the wrong recipient address',async()=>{
  const wallet=await connect([1])
  const ata=entry.find(i=>i.programId.equals(ASSOCIATED))!
  const forged=new TransactionInstruction({...ata,keys:ata.keys.map((k,i)=>i===1?{...k,pubkey:key(8)}:k)})
  signTransaction.mockResolvedValueOnce([{signedTransaction:packV1(payer,block,[transfer(),forged])}])
  await expect(wallet.signV1!(packV1(payer,block,[transfer()]))).rejects.toThrow('Transaction changed')
})
