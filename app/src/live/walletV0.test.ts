import {afterEach,expect,test,vi} from 'vitest'
import {AddressLookupTableAccount,ComputeBudgetProgram,PublicKey,SystemProgram,
  TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js'
import nacl from 'tweetnacl'
import {phantom} from './network'

const payerKey=new PublicKey(1),recipient=new PublicKey(2)
const recentBlockhash=String(new PublicKey(3))
const table=new AddressLookupTableAccount({key:new PublicKey(4),state:{
  addresses:[recipient],deactivationSlot:0xffffffffffffffffn,lastExtendedSlot:0,lastExtendedSlotStartIndex:0
}})
const transfer=(lamports:number)=>SystemProgram.transfer({fromPubkey:payerKey,toPubkey:recipient,lamports})
const guard=new TransactionInstruction({
  programId:new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'),keys:[]
})
const message=()=>new TransactionMessage({payerKey,recentBlockhash,instructions:[transfer(1),transfer(2)]})

afterEach(()=>vi.restoreAllMocks())
async function check(change:(msg:TransactionMessage)=>void,lookup=table){
  const modified=message()
  change(modified)
  const result=new VersionedTransaction(modified.compileToV0Message([lookup]))
  const verify=vi.spyOn(nacl.sign.detached,'verify').mockReturnValue(true)
  const wallet=await phantom([{name:'Phantom',features:{
    'standard:connect':{connect:async()=>({accounts:[{publicKey:payerKey.toBytes()}]})},
    'solana:signTransaction':{signTransaction:async()=>[{signedTransaction:result.serialize()}]}
  }}])
  await wallet.signBatch([new VersionedTransaction(message().compileToV0Message([table]))],[table])
  expect(verify).toHaveBeenCalledWith(result.message.serialize(),result.signatures[0],payerKey.toBytes())
}
test('v0 accepts a priority fee and interleaved Lighthouse check with a lookup table',async()=>{
  await check(msg=>{
    msg.instructions.splice(1,0,guard)
    msg.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({microLamports:5000}))
  })
})
test('v0 accepts a Lighthouse check that reads the fee payer',async()=>{
  await check(msg=>msg.instructions.push(new TransactionInstruction({
    programId:guard.programId,keys:[{pubkey:payerKey,isSigner:false,isWritable:false}]
  })))
})
test('v0 allows the payer to open only their own token account',async()=>{
  const associated=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
  const add=(owner:PublicKey)=>(msg:TransactionMessage)=>msg.instructions.unshift(new TransactionInstruction({
    programId:associated,data:Buffer.from([1]),
    keys:[payerKey,recipient,owner,new PublicKey(8),SystemProgram.programId,new PublicKey(9)]
      .map(pubkey=>({pubkey,isSigner:pubkey.equals(payerKey),isWritable:pubkey.equals(recipient)}))
  }))
  await check(add(payerKey))
  await expect(check(add(new PublicKey(10)))).rejects.toThrow('Transaction changed')
})
test.each(['data','order','removed','program','payer','blockhash'])('v0 rejects changed %s',async mode=>{
  await expect(check(msg=>{
    if(mode==='data') msg.instructions[0]=transfer(3)
    if(mode==='order') msg.instructions.reverse()
    if(mode==='removed') msg.instructions.pop()
    if(mode==='program') msg.instructions.push(new TransactionInstruction({programId:new PublicKey(6),keys:[]}))
    if(mode==='payer') msg.payerKey=new PublicKey(7)
    if(mode==='blockhash') msg.recentBlockhash=String(new PublicKey(8))
  })).rejects.toThrow('Transaction changed')
})
test('v0 rejects an unknown lookup table even for the same addresses',async()=>{
  await expect(check(()=>{},new AddressLookupTableAccount({key:new PublicKey(9),state:table.state})))
    .rejects.toThrow('Transaction changed')
})
