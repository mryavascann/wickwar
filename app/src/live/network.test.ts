import {describe,expect,it,test,vi} from 'vitest'
import {Keypair, SystemProgram, Transaction, type Connection} from '@solana/web3.js'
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
