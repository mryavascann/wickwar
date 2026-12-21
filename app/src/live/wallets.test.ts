import {describe,expect,it,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {ComputeBudgetProgram,Keypair,PublicKey,SystemProgram,Transaction,TransactionInstruction,type Connection} from '@solana/web3.js'
import bs58 from 'bs58'
import {connectWallet,walletChoices,send} from './network'
import * as ix from './transactions'

// Wallets change a transaction before they sign it. Phantom documents that it
// sets its own priority fee and may add Lighthouse guard checks; it can also
// open the signer's token accounts. Other wallets may only add a priority fee
// or sign as is. Security extensions such as Pocket Universe sit in front of
// the wallet and pass the transaction through.
const LIGHTHOUSE=new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95')
const ASSOCIATED=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const TOKEN=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const BUDGET=ComputeBudgetProgram.programId
type Change=(tx:Transaction,owner:PublicKey)=>TransactionInstruction[]
const withoutBudget=(tx:Transaction)=>tx.instructions.filter(i=>!i.programId.equals(BUDGET))
const ownAccount=(owner:PublicKey,mint:PublicKey)=>new TransactionInstruction({programId:ASSOCIATED,data:Buffer.from([1]),keys:[
  {pubkey:owner,isSigner:true,isWritable:true},{pubkey:ix.ata(owner,mint),isSigner:false,isWritable:true},
  {pubkey:owner,isSigner:false,isWritable:false},{pubkey:mint,isSigner:false,isWritable:false},
  {pubkey:SystemProgram.programId,isSigner:false,isWritable:false},{pubkey:TOKEN,isSigner:false,isWritable:false}]})
const guard=(keys:TransactionInstruction['keys']=[])=>new TransactionInstruction({programId:LIGHTHOUSE,keys,data:Buffer.from([4,1])})

const phantomLike:Change=(tx,owner)=>[
  ComputeBudgetProgram.setComputeUnitLimit({units:251234}),
  ComputeBudgetProgram.setComputeUnitPrice({microLamports:120000}),
  ownAccount(owner,ix.MINTS[0]),...withoutBudget(tx),guard()]
const honest:Record<string,Change>={
  Phantom:phantomLike,
  'Phantom checking the fee payer and token account':(tx,owner)=>[...tx.instructions,guard([
    {pubkey:owner,isSigner:false,isWritable:false},
    {pubkey:ix.ata(owner,ix.MINTS[1]),isSigner:false,isWritable:false}])],
  'Phantom behind Pocket Universe':phantomLike,
  Solflare:tx=>[ComputeBudgetProgram.setComputeUnitPrice({microLamports:50000}),...tx.instructions],
  Backpack:tx=>tx.instructions,
  'Fee at the end':tx=>[...tx.instructions,ComputeBudgetProgram.setComputeUnitPrice({microLamports:1})],
}
const attacker=Keypair.generate().publicKey
const hostile:Record<string,[Change,RegExp]>={
  'adds a SOL transfer':[(tx,owner)=>[...tx.instructions,SystemProgram.transfer({fromPubkey:owner,toPubkey:attacker,lamports:1e9})],/added 1111/],
  'opens a token account paid by someone else':[tx=>[...tx.instructions,ownAccount(attacker,ix.MINTS[0])],/added ATokenG/],
  'raises the stake':[tx=>tx.instructions.map(i=>i.programId.equals(ix.PROGRAM)?new TransactionInstruction({...i,data:Buffer.concat([i.data.subarray(0,-1),Buffer.from([255])])}):i),/Transaction changed/],
  'drops the session funding':[tx=>tx.instructions.filter(i=>!i.programId.equals(SystemProgram.programId)),/Transaction changed/],
  'signs a guard check with another key':[tx=>[...tx.instructions,new TransactionInstruction({programId:LIGHTHOUSE,data:Buffer.from([1]),
    keys:[{pubkey:attacker,isSigner:true,isWritable:false}]})],/Transaction changed/],
  'adds a guard with the fee payer and another signer':[(tx,owner)=>[...tx.instructions,guard([
    {pubkey:owner,isSigner:false,isWritable:false},
    {pubkey:attacker,isSigner:true,isWritable:false}])],/Transaction changed: added L2TExMFK/],
}

function standardWallet(name:string,change:Change,owner=Keypair.generate()){
  const account={address:owner.publicKey.toBase58(),publicKey:owner.publicKey.toBytes(),chains:['solana:devnet']}
  const signTransaction=vi.fn(async({transaction}:{transaction:Uint8Array})=>{
    const original=Transaction.from(transaction)
    const tx=new Transaction({feePayer:original.feePayer,blockhash:original.recentBlockhash!,lastValidBlockHeight:100})
      .add(...change(original,owner.publicKey))
    // Hostile changes can name a signer the wallet does not hold; sign what it can.
    tx.partialSign(owner)
    return [{signedTransaction:tx.serialize({requireAllSignatures:false,verifySignatures:false})}]
  })
  return {owner,wallet:{name,icon:'data:image/svg+xml,',chains:['solana:devnet'],accounts:[],features:{
    'standard:connect':{version:'1.0.0',connect:async()=>({accounts:[account]})},
    'solana:signTransaction':{version:'1.0.0',signTransaction},
  }}}
}
it.each(['Phantom','Solflare','Backpack'])('%s never falls back to interactive connect',async name=>{
  const {wallet}=standardWallet(name,honest[name])
  const popup=vi.fn()
  const connect=vi.fn(async(options?:{silent?:boolean})=>{
    if(!options?.silent) popup()
    throw Error('Silent connection unavailable')
  })
  wallet.features['standard:connect'].connect=connect
  await expect(connectWallet(name,[wallet],true)).rejects.toThrow()
  expect(connect).toHaveBeenCalledExactlyOnceWith({silent:true})
  const legacy={...wallet,features:{...wallet.features,'standard:connect':{connect:popup}}}
  await expect(connectWallet(name,[legacy],true)).rejects.toThrow()
  expect(popup).not.toHaveBeenCalled()
})

it('restores only a silently granted account',async()=>{
  const {wallet,owner}=standardWallet('Phantom',phantomLike)
  const connect=vi.spyOn(wallet.features['standard:connect'],'connect')
  expect((await connectWallet(wallet.name,[wallet],true)).publicKey).toEqual(owner.publicKey)
  expect(connect).toHaveBeenCalledWith({silent:true})
  connect.mockResolvedValueOnce({accounts:[]})
  await expect(connectWallet(wallet.name,[wallet],true)).rejects.toThrow()
})

function mockRpc(){
  return {
    getLatestBlockhash:async()=>({blockhash:String(SystemProgram.programId),lastValidBlockHeight:100}),
    sendRawTransaction:vi.fn(async(raw:Buffer)=>bs58.encode(Transaction.from(raw).signature!)),
    getSignatureStatuses:async()=>({value:[{confirmationStatus:'confirmed'}]}),
  } as unknown as Connection
}
// The real entry: open both token accounts, take test tokens, fund the session and create the room.
const entry=(owner:PublicKey,mint=ix.MINTS[1])=>
  ix.create(owner,Keypair.generate().publicKey,[1000n,2000n],13_000_000,mint)

describe('wallet simulation', () => {
  for(const [name,change] of Object.entries(honest)) it(name+' can create a duel', async () => {
    const {owner,wallet}=standardWallet(name,change)
    const connected=await connectWallet(name,[wallet] as never)
    expect(connected.name).toBe(name)
    expect(connected.publicKey.equals(owner.publicKey)).toBe(true)
    const rpc=mockRpc()
    await send(rpc,connected,entry(owner.publicKey))
    expect(rpc.sendRawTransaction).toHaveBeenCalledOnce()
  })
  for(const [name,[change,error]] of Object.entries(hostile)) it('refuses a wallet that '+name, async () => {
    const {owner,wallet}=standardWallet('Hostile',change)
    const rpc=mockRpc()
    await expect(send(rpc,await connectWallet('Hostile',[wallet] as never),entry(owner.publicKey))).rejects.toThrow(error)
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('lists every wallet that can sign, best known first and without duplicates', () => {
    const make=(name:string,features:Record<string,unknown>)=>({name,icon:'i',chains:['solana:devnet'],accounts:[],features})
    const full={'standard:connect':{},'solana:signTransaction':{}}
    const list=[make('Zeta',full),make('Backpack',full),make('Solflare',full),make('Phantom',full),make('Phantom',full),
      make('Ethereum only',{'standard:connect':{}}),make('Glow',full)]
    expect(walletChoices(list as never).map(w=>w.name)).toEqual(['Phantom','Solflare','Backpack','Glow','Zeta'])
  })
  it('names the wallet when it is missing or shares no account', async () => {
    await expect(connectWallet('Solflare',[] as never)).rejects.toThrow('Solflare unavailable')
    const {wallet}=standardWallet('Backpack',tx=>tx.instructions)
    wallet.features['standard:connect'].connect=async()=>({accounts:[]}) as never
    await expect(connectWallet('Backpack',[wallet] as never)).rejects.toThrow('Backpack shared no account')
  })
})
