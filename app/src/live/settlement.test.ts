import {expect,test,vi} from 'vitest'
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {Keypair,SystemInstruction,Transaction,type Connection} from '@solana/web3.js'
import bs58 from 'bs58'
import {ata,MINTS,prepareSettlement,PROGRAM,TOKEN} from './transactions'
import {send} from './network'

const payer=Keypair.generate()
const [a,b,room]=Array.from({length:3},()=>Keypair.generate().publicKey)
const mints=MINTS.slice(0,2)
const targets=[a,b].flatMap(owner=>mints.map(mint=>({owner,mint})))
const atas=targets.map(({owner,mint})=>ata(owner,mint))
function setup(bad:number[],missing:number[],offset=32){
  const accounts=targets.map(({owner,mint},i)=>{
    if(missing.includes(i)) return null
    const data=Buffer.alloc(165)
    data.set(mint.toBytes())
    data.set(owner.toBytes(),32)
    data[108]=1
    if(bad.includes(i)) data[offset]^=1
    return {data,owner:TOKEN}
  })
  const rpc={
    getMultipleAccountsInfo:vi.fn(async()=>accounts),
    getMinimumBalanceForRentExemption:vi.fn(async()=>2039280),
    getLatestBlockhash:async()=>({blockhash:String(PROGRAM),lastValidBlockHeight:1}),
    sendRawTransaction:vi.fn(async(raw:Buffer)=>{
      expect(raw.length).toBeLessThanOrEqual(1232)
      const tx=Transaction.from(raw)
      expect(tx.verifySignatures()).toBe(true)
      return bs58.encode(tx.signature!)
    }),
    getSignatureStatuses:async()=>({value:[{confirmationStatus:'confirmed'}]}),
  } as unknown as Connection
  return {rpc,build:(result=1)=>prepareSettlement(rpc,payer.publicKey,room,a,b,100,result,mints[0],mints[1])}
}

test.each([
  {result:3,bad:[0,1,2],missing:[],prepared:[0]},
  {result:4,bad:[0,1,2,3],missing:[],prepared:[0,1]},
  {result:2,bad:[0,1],missing:[],prepared:[]},
  {result:2,bad:[0,1,2],missing:[],prepared:[2]},
  {result:1,bad:[0,2,3],missing:[],prepared:[0]},
  {result:2,bad:[0,1,2,3],missing:[],prepared:[2,3]},
  {result:1,bad:[0,1,2,3],missing:[],prepared:[0,1]},
  {result:1,bad:[0,1],missing:[2,3],prepared:[0]},
])('settles result $result with bad $bad and missing $missing',async({result,bad,missing,prepared})=>{
  const batches=await setup(bad,missing).build(result)
  const last=batches.at(-1)!
  const addresses=last.items.at(-1)!.keys.slice(6,10).map(k=>k.pubkey)
  const prior=batches.slice(0,-1)
  expect(prior.flatMap(batch=>batch.signers.map(s=>s.publicKey))).toEqual(prepared.map(i=>addresses[i]))
  expect(last.signers.map(s=>s.publicKey)).toEqual(bad.filter(i=>!prepared.includes(i)).map(i=>addresses[i]))
  for(const i of missing) expect(last.items.some(ix=>ix.data.equals(Buffer.of(1)) && ix.keys[1].pubkey.equals(atas[i]))).toBe(true)
  for(const {items} of batches) new Transaction({feePayer:payer.publicKey,recentBlockhash:String(PROGRAM)})
    .add(...items).serialize({requireAllSignatures:false,verifySignatures:false})
})

test.each([[],[0,1,2,3]].map(missing=>({missing})))('opens only missing payout ATAs ($missing)',async({missing})=>{
  const {rpc,build}=setup([],missing)
  const [{items,signers}]=await build()
  expect(rpc.getMultipleAccountsInfo).toHaveBeenCalledWith(atas)
  expect(rpc.getMinimumBalanceForRentExemption).not.toHaveBeenCalled()
  expect(signers).toHaveLength(0)
  expect(items.slice(1,-1).map(ix=>ix.data)).toEqual(missing.map(()=>Buffer.of(1)))
  expect(items.at(-1)!.keys.slice(6,10).map(k=>k.pubkey)).toEqual(atas)
})

test.each([0,32,72,108,129])('a bad SPL account at offset %i gets a signed replacement',async offset=>{
  const {rpc,build}=setup([2],[],offset)
  const [{items,signers}]=await build()
  expect(signers).toHaveLength(1)
  const address=signers[0].publicKey
  expect(SystemInstruction.decodeCreateAccount(items[1])).toMatchObject({
    newAccountPubkey:address,space:165,lamports:2039280,programId:TOKEN,
  })
  expect(items[2].data).toEqual(Buffer.concat([Buffer.of(18),b.toBuffer()]))
  expect(items[2].keys.map(k=>k.pubkey)).toEqual([address,mints[0]])
  expect(items[3].keys[8].pubkey).toEqual(address)
  await send(rpc,payer,items,false,undefined,undefined,signers)
})

test.each([[2,0],[2,1],[2,2],[3,0],[3,1],[4,0]])('%i replacements and %i missing recipients fit signed Solana packets',async(count,missing)=>{
  const {rpc,build}=setup([0,1,2,3].slice(0,count),[0,1,2,3].slice(count,count+missing))
  const batches=await build()
  expect(batches).toHaveLength(count>2 || missing?2:1)
  for(const {items,signers} of batches) await send(rpc,payer,items,false,undefined,undefined,signers)
})
