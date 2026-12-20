import {describe,expect,it,test,vi} from 'vitest'
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type Connection} from '@solana/web3.js'
import nacl from 'tweetnacl'
import bs58 from 'bs58'
import {verifiedRpc, login, send, sweep, phantom, reason} from './network'

test('checks both networks and signs the challenge only with the session',async()=>{
  await expect(verifiedRpc({getGenesisHash:async()=> 'wrong'} as Connection)).rejects.toThrow()
  const session=Keypair.generate()
  const request=vi.fn().mockResolvedValueOnce(Response.json({challenge:'test'}))
    .mockResolvedValueOnce(Response.json({token:'secret'}))
    .mockResolvedValueOnce(Response.json({result:{identity:'wrong'}}))
  await expect(login(session,request)).rejects.toThrow()
  const body=JSON.parse(request.mock.calls[1][1].body)
  expect(nacl.sign.detached.verify(Buffer.from('test'),bs58.decode(body.signature),session.publicKey.toBytes())).toBe(true)
})
test('wallet standard sends only a checked devnet transaction, rejects modified instructions', async()=>{
  const owner=Keypair.generate(), account={publicKey:owner.publicKey.toBytes()}
  const signTransaction=vi.fn(async({transaction})=>{
    const tx=Transaction.from(transaction)
    tx.instructions[0].data[4]++
    tx.sign(owner)
    return [{signedTransaction:tx.serialize()}]
  })
  const wallet=await phantom([{name:'Phantom',features:{
    'standard:connect':{connect:async()=>({accounts:[account]})},
    'solana:signTransaction':{signTransaction}
  }}] as never)
  const rpc=mockRpc()
  await expect(send(rpc,wallet,[transfer(owner,2000)])).rejects.toThrow()
  expect(signTransaction).toHaveBeenCalledWith(expect.objectContaining({chain:'solana:devnet'}))
  expect(rpc.sendRawTransaction).not.toHaveBeenCalled()
})
function transfer(from:Keypair,lamports:number){
  return SystemProgram.transfer({fromPubkey:from.publicKey,toPubkey:SystemProgram.programId,lamports})
}
function mockRpc(){
  return {
    getBalance:async()=>1000000,
    getFeeForMessage:async()=>({value:5000}),
    getLatestBlockhash:async()=>({blockhash:String(SystemProgram.programId),lastValidBlockHeight:100}),
    sendRawTransaction:vi.fn(async(raw:Buffer)=>bs58.encode(Transaction.from(raw).signature!)),
    getSignatureStatuses:async()=>({value:[{confirmationStatus:'confirmed'}]})
  } as unknown as Connection
}
test('sweep pays the current fee and returns the rest to the original wallet',async()=>{
  const rpc=mockRpc(), session=Keypair.generate(), owner=Keypair.generate().publicKey
  await sweep(rpc,session,owner)
  const raw=vi.mocked(rpc.sendRawTransaction).mock.calls[0][0]
  const tx=Transaction.from(raw)
  expect(tx.verifySignatures()).toBe(true)
  expect(tx.instructions[0]).toEqual(SystemProgram.transfer({fromPubkey:session.publicKey,toPubkey:owner,lamports:995000}))
})

describe('failure reason', () => {
  it('prefers the program error line from simulation logs', () => {
    const e = Object.assign(Error('Simulation failed. Message: Transaction simulation failed: Error processing Instruction 2'), {
      logs: ['Program log: Instruction: CreateRoom', 'Program log: AnchorError occurred. Error Code: BadStake. Error Number: 6001. Error Message: Stake outside the quote band.', 'Program X failed'],
    })
    expect(reason(e)).toBe('BadStake: Stake outside the quote band.')
  })
  it('falls back to a short message', () => {
    expect(reason(Error('Blockhash not found'))).toBe('Blockhash not found')
    expect(reason('x'.repeat(400)).length).toBeLessThanOrEqual(160)
    expect(reason(undefined)).toBe('unknown error')
  })
})

describe('wallet additions', () => {
  const LIGHTHOUSE = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95')
  async function walletThat(change:(tx:Transaction)=>Transaction){
    const owner=Keypair.generate(), account={publicKey:owner.publicKey.toBytes()}
    const signTransaction=vi.fn(async({transaction})=>{
      const original=Transaction.from(transaction)
      const tx=change(original)
      tx.feePayer=original.feePayer
      tx.recentBlockhash=original.recentBlockhash
      tx.sign(owner)
      return [{signedTransaction:tx.serialize()}]
    })
    const wallet=await phantom([{name:'Phantom',features:{
      'standard:connect':{connect:async()=>({accounts:[account]})},
      'solana:signTransaction':{signTransaction}
    }}] as never)
    return {owner,wallet}
  }
  it('accepts priority fees and guard checks that Phantom adds around our instructions', async () => {
    const {owner,wallet}=await walletThat(tx=>new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({units:300000}),
      ComputeBudgetProgram.setComputeUnitPrice({microLamports:1000}),
      ...tx.instructions,
      new TransactionInstruction({programId:LIGHTHOUSE,keys:[],data:Buffer.from([1,2,3])})))
    const rpc=mockRpc()
    await send(rpc,wallet,[transfer(owner,2000)])
    expect(rpc.sendRawTransaction).toHaveBeenCalledOnce()
  })
  const ASSOCIATED = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
  const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
  const openAccount=(payer:PublicKey,owner:PublicKey)=>new TransactionInstruction({programId:ASSOCIATED,data:Buffer.from([1]),keys:[
    {pubkey:payer,isSigner:true,isWritable:true},{pubkey:Keypair.generate().publicKey,isSigner:false,isWritable:true},
    {pubkey:owner,isSigner:false,isWritable:false},{pubkey:Keypair.generate().publicKey,isSigner:false,isWritable:false},
    {pubkey:SystemProgram.programId,isSigner:false,isWritable:false},{pubkey:TOKEN,isSigner:false,isWritable:false}]})
  it('accepts Phantom replacing our compute budget with its own limit and priority fee', async () => {
    const {owner,wallet}=await walletThat(tx=>new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({units:212345}),
      ComputeBudgetProgram.setComputeUnitPrice({microLamports:5000}),
      ...tx.instructions.filter(ix=>!ix.programId.equals(ComputeBudgetProgram.programId)),
      new TransactionInstruction({programId:LIGHTHOUSE,keys:[],data:Buffer.from([1])})))
    const rpc=mockRpc()
    await send(rpc,wallet,[ComputeBudgetProgram.setComputeUnitLimit({units:800000}),
      openAccount(owner.publicKey,owner.publicKey),transfer(owner,2000)])
    expect(rpc.sendRawTransaction).toHaveBeenCalledOnce()
  })
  it('accepts a token account the wallet opens and pays for itself', async () => {
    const {owner,wallet}=await walletThat(tx=>new Transaction().add(
      openAccount(owner.publicKey,owner.publicKey),...tx.instructions))
    const rpc=mockRpc()
    await send(rpc,wallet,[transfer(owner,2000)])
    expect(rpc.sendRawTransaction).toHaveBeenCalledOnce()
  })
  it('rejects a token account opened for someone else', async () => {
    const {owner,wallet}=await walletThat(tx=>new Transaction().add(
      openAccount(owner.publicKey,Keypair.generate().publicKey),...tx.instructions))
    const rpc=mockRpc()
    await expect(send(rpc,wallet,[transfer(owner,2000)])).rejects.toThrow(/Transaction changed: added ATokenG/)
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('rejects a wallet that drops one of our instructions', async () => {
    const {owner,wallet}=await walletThat(tx=>new Transaction().add(tx.instructions[1]))
    const rpc=mockRpc()
    await expect(send(rpc,wallet,[openAccount(owner.publicKey,owner.publicKey),transfer(owner,2000)]))
      .rejects.toThrow(/Transaction changed: /)
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('rejects any other added instruction and names its program', async () => {
    const {owner,wallet}=await walletThat(tx=>new Transaction().add(...tx.instructions,
      new TransactionInstruction({programId:SystemProgram.programId,keys:[],data:Buffer.from([9])})))
    const rpc=mockRpc()
    await expect(send(rpc,wallet,[transfer(owner,2000)])).rejects.toThrow(/Transaction changed: .*11111111111111111111111111111111/)
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled()
  })
})

test('quotes enabled feeds at permanent indices, including a gap and nine decimals',async()=>{
  const {playable,coins}=await import('../coins')
  const {FEEDS}=await import('./transactions')
  const {quote}=await import('./network')
  const owner=new PublicKey('PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd')
  const clock=Buffer.alloc(40)
  clock.writeBigInt64LE(42n,32)
  const getMultipleAccountsInfo=vi.fn(async(keys:PublicKey[])=>[
    ...keys.slice(0,-1).map(key=>{
      const data=Buffer.alloc(133)
      data.set([234,161,14,36,172,239,15,232])
      data[40]=1
      data.set(key.toBytes(),41)
      data.writeBigInt64LE(50_000_000n,73)
      data.writeInt32LE(8,89)
      data.writeBigInt64LE(42n,93)
      data.writeBigUInt64LE(1n,125)
      return {owner,data}
    }),{data:clock}])
  playable.splice(2,1)
  try{
    const amounts=await quote({getMultipleAccountsInfo} as unknown as Connection)
    expect(amounts.slice(0,2)).toEqual([500_000_000n,3_000_000n])
    expect(amounts[3]).toBe(2_000_000_000n)
    expect(amounts[2]).toBeUndefined()
    expect(getMultipleAccountsInfo.mock.calls[0][0].slice(0,-1)).toEqual([FEEDS[0],FEEDS[1],FEEDS[3],FEEDS[4],FEEDS[5]])
  }finally{playable.splice(2,0,coins[2])}
})
