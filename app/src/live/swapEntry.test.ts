import bs58 from 'bs58'
import {PublicKey,TransactionInstruction,VersionedTransaction,type Connection} from '@solana/web3.js'
import {expect,test,vi,afterAll,beforeEach} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.stubGlobal('location',{search:'?live&net=mainnet'})
afterAll(()=>vi.unstubAllGlobals())
vi.mock('./network',()=>({quote:vi.fn(),send:vi.fn(),login:vi.fn(),wait:vi.fn(),sweep:vi.fn()}))
vi.mock('./jupiter',()=>({getSwap:vi.fn()}))
const {getSwap}=await import('./jupiter')
const {estimateEntry,receiptLines,formatSol}=await import('./entry')
const {create,TOKEN,MINTS}=await import('./transactions')
const wallet=new PublicKey(Buffer.alloc(32,1)),session=new PublicKey(Buffer.alloc(32,2))
const items=create(wallet,session,[100000n,3000000n],8000000)
const swap={units:212345,lamports:1234567,out:90000n,items:[],tables:[],created:Date.now()}
const data=Buffer.alloc(165)
MINTS[0].toBuffer().copy(data)
wallet.toBuffer().copy(data,32)
data[108]=1
const rpc={
  getMultipleAccountsInfo:async()=>[{data,owner:TOKEN}],
  getLatestBlockhash:async()=>({blockhash:String(session),lastValidBlockHeight:100}),
  getBalance:vi.fn(async()=>1e9),
  getFeeForMessage:async()=>({value:5000}),
  getMinimumBalanceForRentExemption:async()=>2000000,
} as unknown as Connection
const preview=(previous?:Awaited<ReturnType<typeof estimateEntry>>)=>estimateEntry(rpc,wallet,0,100000n,8000000,items,MINTS[0],previous)
beforeEach(()=>{
  data.writeBigUInt64LE(20000n,64)
  vi.mocked(getSwap).mockReset().mockResolvedValue({...swap,created:Date.now()})
})
test('ticket buys the shortfall, charges exact SOL and reuses a fresh quote',async()=>{
  const ticket=await preview()
  expect(getSwap).toHaveBeenCalledWith(rpc,wallet,MINTS[0],80000n,false)
  expect(receiptLines(ticket.receipt)).toContain('Buy ≈0.9 BONK with ≈0.001234567 SOL via Jupiter')
  expect(receiptLines(ticket.receipt)).toContain('Maximum swap spend: 0.001234567 SOL')
  await preview(ticket)
  expect(getSwap).toHaveBeenCalledTimes(1)
  data.writeBigUInt64LE(100000n,64)
  const covered=await preview()
  expect(covered.swap).toBeUndefined()
  expect(getSwap).toHaveBeenCalledTimes(1)
  expect(ticket.requiredLamports-covered.requiredLamports).toBe(swap.lamports+4247)
  expect(covered.receipt.networkFee).toBe(21000)
  expect(ticket.receipt.networkFee).toBe(25247)
  const budget=ticket.transactions![0].message.compiledInstructions
  expect(Buffer.from(budget[0].data).readUInt32LE(1)).toBe(1012345)
  expect(Buffer.from(budget[1].data).readBigUInt64LE(1)).toBe(20000n)
})
test('caps combined compute and charges priority once on top of the base fee',async()=>{
  vi.mocked(getSwap).mockResolvedValueOnce({...swap,units:700000})
  const ticket=await preview()
  const budget=ticket.transactions![0].message.compiledInstructions
  expect(Buffer.from(budget[0].data).readUInt32LE(1)).toBe(1400000)
  expect(ticket.receipt.networkFee).toBe(33000)
})
test('refreshes expired quotes and blocks insufficient SOL',async()=>{
  vi.mocked(getSwap).mockResolvedValueOnce({...swap,created:Date.now()-31000})
  const old=await preview()
  vi.mocked(rpc.getBalance).mockResolvedValueOnce(old.requiredLamports-1)
  const ticket=await preview(old)
  expect(getSwap).toHaveBeenCalledTimes(2)
  expect(ticket.warning).toBe('Not enough SOL: need ≈'+formatSol(ticket.requiredLamports)+' SOL')
})
test('does not ask the wallet to approve a higher price after expiration',async()=>{
  const {Duel}=await import('./duel')
  const {quote}=await import('./network')
  const stakes=[1000000000n,200000000n,3000000n,400000000n,500000n,5000000n]
  vi.mocked(quote).mockResolvedValue(stakes)
  const signBatch=vi.fn()
  const duel=new Duel({name:'Test',publicKey:wallet,sign:vi.fn(),signBatch},{publicKey:session} as never,rpc,rpc)
  duel.stakes=stakes
  vi.mocked(getSwap).mockResolvedValueOnce({...swap,created:Date.now()-31000})
    .mockResolvedValueOnce({...swap,lamports:swap.lamports+1,created:Date.now()})
  const ticket=await duel.preview(MINTS[0],stakes[0])
  await expect(duel.withTicket(ticket,()=>duel.enter(MINTS[0],stakes[0]))).rejects.toThrow('Review the new swap price')
  expect(signBatch).not.toHaveBeenCalled()
  expect(duel.playing).toBe(false)
})

test.each([false,true])('after purchase, failed entry uses the new balance (stale: %s)',async stale=>{
  const reload='WickWar was updated. Reload the page to keep playing.'
  const {Duel}=await import('./duel')
  const {quote}=await import('./network')
  const stakes=[1000000000n,200000000n,3000000n,400000000n,500000n,5000000n]
  vi.mocked(quote).mockResolvedValue(stakes)
  const signBatch=vi.fn(async(txs:VersionedTransaction[])=>txs)
  const connection={
    ...rpc,
    sendRawTransaction:async()=>{
      if(stale && data.readBigUInt64LE(64)===stakes[0]) throw Error(reload)
      return bs58.encode(new Uint8Array(64))
    },
    getSignatureStatuses:vi.fn().mockImplementationOnce(async()=>{
      data.writeBigUInt64LE(stakes[0],64)
      return {value:[{confirmationStatus:'confirmed',err:null}]}
    }).mockResolvedValueOnce({value:[{confirmationStatus:'confirmed',err:'room closed'}]}),
  } as unknown as Connection
  const duel=new Duel({name:'Test',publicKey:wallet,sign:vi.fn(),signBatch},{publicKey:session} as never,connection,rpc)
  duel.stakes=stakes
  vi.mocked(getSwap).mockResolvedValueOnce({...swap,created:Date.now(),out:stakes[0],
    items:[new TransactionInstruction({programId:TOKEN,keys:[],data:Buffer.alloc(800)})]})
  const ticket=await duel.preview(MINTS[0],stakes[0])
  expect(ticket.transactions).toHaveLength(2)
  expect(ticket.receipt.networkFee).toBe(30247)
  for(const tx of ticket.transactions!) expect(Buffer.from(tx.message.compiledInstructions[1].data).readBigUInt64LE(1)).toBe(20000n)
  const entry=duel.withTicket(ticket,()=>duel.enter(MINTS[0],stakes[0]))
  await expect(entry).rejects.toThrow('Swap confirmed')
  if(stale) await expect(entry).rejects.toThrow(reload)
  expect(duel.playing).toBe(false)
  expect(signBatch).toHaveBeenCalledWith(expect.any(Array),swap.tables)
  expect((await duel.preview(MINTS[0],stakes[0])).swap).toBeUndefined()
  expect(getSwap).toHaveBeenCalledOnce()
})

test('no route and rejected instructions offer external purchase',async()=>{
  vi.mocked(getSwap).mockResolvedValueOnce(null).mockRejectedValueOnce(Error('Unsafe instruction'))
  expect((await preview()).external).toBe(true)
  expect(await preview()).toMatchObject({external:true,warning:'Unsafe instruction'})
})

test('mainnet tiers use integer scaling and inclusive ten percent bounds',async()=>{
  const {roomTier,scaleStakes}=await import('./policy')
  expect(scaleStakes([9007199254740993n,101n],5)).toEqual([45035996273704965n,505n])
  expect([89n,90n,110n,111n,449n,450n,550n,551n].map(x=>roomTier(x,100n)))
    .toEqual([undefined,1,1,undefined,undefined,5,5,undefined])
})

test.each([1,5] as const)('passes a large v1 swap and the whole $%i entry to send once',async tier=>{
  const {Duel}=await import('./duel')
  const {quote,send}=await import('./network')
  const base=[1000000000n,200000000n,3000000n,400000000n,500000n,5000000n]
  const stakes=base.map(x=>x*BigInt(tier))
  vi.mocked(quote).mockResolvedValue(base)
  vi.mocked(send).mockClear()
  const owner={name:'Test',publicKey:wallet,sign:vi.fn(),signBatch:vi.fn(),signV1:vi.fn()}
  const duel=new Duel(owner,{publicKey:session} as never,rpc,rpc)
  duel.tier=tier
  duel.stakes=stakes
  const buy=new TransactionInstruction({programId:TOKEN,keys:[],data:Buffer.alloc(1300)})
  const lamports=swap.lamports*tier
  vi.mocked(getSwap).mockResolvedValueOnce({...swap,lamports,out:stakes[0],created:Date.now(),items:[buy]})
  const ticket=await duel.preview(MINTS[0],stakes[0])
  expect(getSwap).toHaveBeenCalledWith(rpc,wallet,MINTS[0],stakes[0]-20000n,true)
  expect(ticket.warning).toBeUndefined()
  expect(receiptLines(ticket.receipt)[0]).toContain('(about $'+tier+')')
  const {matchLock,walletRent,magicBlockFee,networkFee}=ticket.receipt
  expect(ticket.requiredLamports).toBe(matchLock+walletRent+magicBlockFee+networkFee+lamports)
  expect(ticket.transactions).toBeUndefined()
  await duel.withTicket(ticket,()=>duel.enter(MINTS[0],stakes[0]))
  expect(send).toHaveBeenCalledOnce()
  expect(vi.mocked(send).mock.calls[0][2]).toEqual([buy,...create(wallet,session,stakes,duel.reserve)])
  expect(owner.signBatch).not.toHaveBeenCalled()
})

test('reports oversized v1 swaps in the ticket without a split or external fallback',async()=>{
  vi.mocked(getSwap).mockResolvedValueOnce({...swap,created:Date.now(),
    items:[new TransactionInstruction({programId:TOKEN,keys:[],data:Buffer.alloc(4096)})]})
  const ticket=await estimateEntry(rpc,wallet,0,100000n,8000000,items,MINTS[0],undefined,true)
  expect(ticket.warning).toMatch(/4096/)
  expect(ticket.transactions).toBeUndefined()
  expect(ticket.external).toBeUndefined()
})
