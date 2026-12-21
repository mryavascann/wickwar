import {afterEach,expect,test,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {AddressLookupTableAccount,ComputeBudgetProgram,PublicKey,TransactionInstruction,VersionedTransaction,type Connection} from '@solana/web3.js'
import bs58 from 'bs58'
import nacl from 'tweetnacl'
import {connectWallet} from './network'
import {packSwap,sendSwap} from './swapBatch'

const payer=new PublicKey(1)
const block={blockhash:String(new PublicKey(2)),lastValidBlockHeight:20}
const instruction=(id:number,size:number,addresses:PublicKey[]=[])=>new TransactionInstruction({
  programId:new PublicKey(id),data:Buffer.alloc(size,id),
  keys:addresses.map(pubkey=>({pubkey,isSigner:false,isWritable:true}))
})
const entry=[ComputeBudgetProgram.setComputeUnitLimit({units:800000}),instruction(3,400)]
function pack(size:number,count=0){
  const addresses=Array.from({length:count},(_,i)=>new PublicKey(100+i))
  const table=new AddressLookupTableAccount({key:new PublicKey(5),state:{
    addresses,deactivationSlot:BigInt('0xffffffffffffffff'),lastExtendedSlot:0,lastExtendedSlotStartIndex:0
  }})
  return packSwap(payer,block.blockhash,{lamports:10,out:5n,created:0,items:[instruction(4,size,addresses)],tables:[table]},entry)
}

test('one v0 packet uses the route table and one budget, with the swap before entry',()=>{
  const txs=pack(30,18)
  expect(txs).toHaveLength(1)
  const {message}=txs[0]
  expect(message.version).toBe(0)
  expect(message.addressTableLookups).toHaveLength(1)
  expect(message.compiledInstructions.map(i=>String(message.staticAccountKeys[i.programIdIndex])))
    .toEqual([ComputeBudgetProgram.programId,new PublicKey(4),new PublicKey(3)].map(String))
})
test('splits by bytes or loaded account count and rejects oversized routes',()=>{
  expect(pack(30,60)).toHaveLength(1)
  for(const txs of [pack(750),pack(30,61)]){
    expect(txs).toHaveLength(2)
    for(const tx of txs) expect(tx.serialize().length).toBeLessThanOrEqual(1232)
  }
  expect(()=>pack(1400)).toThrow()
  expect(()=>pack(30,62)).toThrow()
})

afterEach(()=>{
  vi.useRealTimers()
  vi.restoreAllMocks()
})
async function fixture(mode='ok'){
  // Synthetic signatures only. No private keys or network.
  const verify=vi.spyOn(nacl.sign.detached,'verify').mockReturnValue(true)
  if(mode==='invalid') verify.mockReturnValueOnce(true).mockReturnValueOnce(false)
  const request=vi.fn(async(...inputs:{transaction:Uint8Array}[])=>inputs.map(({transaction},i)=>{
    const tx=VersionedTransaction.deserialize(transaction)
    tx.signatures[0].fill(i+1)
    if(mode==='changed' && i===1) tx.message.recentBlockhash=String(payer)
    return {signedTransaction:tx.serialize()}
  }).slice(0,mode==='partial'?1:inputs.length))
  const wallet=await connectWallet('Test',[{name:'Test',features:{
    'standard:connect':{connect:async()=>({accounts:[{publicKey:payer.toBytes()}]})},
    'solana:signTransaction':{signTransaction:request}
  }}])
  const log:string[]=[]
  const rpc={
    async sendRawTransaction(raw:Uint8Array){
      const sig=VersionedTransaction.deserialize(raw).signatures[0]
      log.push('send '+sig[0])
      return bs58.encode(sig)
    },
    async getBlockHeight(){
      log.push('height')
      return block.lastValidBlockHeight+(mode==='expired'?1:0)
    },
    async getSignatureStatuses([signature]:string[]){
      const i=bs58.decode(signature)[0]
      log.push('confirm '+i)
      if(mode==='expired') return {value:[null]}
      if(mode==='pending') return {value:[{confirmationStatus:log.includes('height')?'finalized':'processed',err:null}]}
      return {value:[{confirmationStatus:'confirmed',err:mode==='fail '+i?'failed':null}]}
    }
  } as unknown as Connection
  return {log,request,submit:(size=750)=>sendSwap(rpc,wallet,block,pack(size),()=>log.push('swap'),()=>log.push('entry'))}
}
test('one wallet request for both packets, entry sent after swap confirmation',async()=>{
  const {submit,log,request}=await fixture()
  await submit()
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]).toHaveLength(2)
  expect(log).toEqual(['send 1','confirm 1','swap','send 2','confirm 2','entry'])
})
test('atomic path records only the entry',async()=>{
  const {submit,log,request}=await fixture()
  await submit(10)
  expect(request).toHaveBeenCalledOnce()
  expect(log).toEqual(['send 1','confirm 1','entry'])
})
test('polls past processed at the last valid height until finalized',async()=>{
  vi.useFakeTimers()
  const {submit,log}=await fixture('pending')
  const done=submit(10)
  await vi.advanceTimersByTimeAsync(0)
  expect(log).toEqual(['send 1','confirm 1','height'])
  await vi.runAllTimersAsync()
  await done
  expect(log).toEqual(['send 1','confirm 1','height','confirm 1','entry'])
})
test('stops before entry when the swap blockhash expires',async()=>{
  const {submit,log}=await fixture('expired')
  await expect(submit()).rejects.toThrow('Confirmation timeout')
  expect(log).toEqual(['send 1','confirm 1','height'])
})
test.each(['changed','partial','invalid'])('no sends for %s wallet results',async mode=>{
  const {submit,log}=await fixture(mode)
  await expect(submit()).rejects.toThrow()
  expect(log).toEqual([])
})
test.each([1,2])('stops on failed packet %i',async i=>{
  const {submit,log}=await fixture('fail '+i)
  await expect(submit()).rejects.toThrow('Transaction failed')
  expect(log).toEqual(i===1?['send 1','confirm 1']:['send 1','confirm 1','swap','send 2','confirm 2'])
})
