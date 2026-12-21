import {Buffer} from 'buffer'
import {AccountRole,address,appendTransactionMessageInstructions,blockhash,compileTransaction,createTransactionMessage,
  getCompiledTransactionMessageDecoder,getTransactionDecoder,getTransactionEncoder,pipe,
  setTransactionMessageConfig,setTransactionMessageFeePayer,setTransactionMessageLifetimeUsingBlockhash} from '@solana/kit'
import {ComputeBudgetProgram,PublicKey,TransactionInstruction,type BlockhashWithExpiryBlockHeight as Block,type Connection} from '@solana/web3.js'
import {priorityFee} from './transactions'
import {request} from './rpcRequest'

const maxUnits=1_400_000,maxData=64*1024*1024
function config(computeUnitLimit:number,loadedAccountsDataSizeLimit:number){
  return {computeUnitLimit,loadedAccountsDataSizeLimit,priorityFeeLamports:BigInt(priorityFee(computeUnitLimit))}
}

// Jupiter returns full instruction addresses. No lookup table references go on the wire.
export function packV1(payer:PublicKey,block:Block,items:TransactionInstruction[],limits=config(maxUnits,maxData)){
  const instructions=items.filter(i=>!i.programId.equals(ComputeBudgetProgram.programId)).map(i=>({
    programAddress:address(String(i.programId)),data:Uint8Array.from(i.data),
    accounts:i.keys.map(k=>{
      if(k.isSigner && !payer.equals(k.pubkey)) throw Error('Unexpected v1 signer')
      const role=k.isSigner
        ? (k.isWritable?AccountRole.WRITABLE_SIGNER:AccountRole.READONLY_SIGNER)
        : (k.isWritable?AccountRole.WRITABLE:AccountRole.READONLY)
      return {address:address(String(k.pubkey)),role}
    })
  }))
  const message=pipe(createTransactionMessage({version:1}),
    m=>setTransactionMessageFeePayer(address(String(payer)),m),
    m=>setTransactionMessageLifetimeUsingBlockhash({blockhash:blockhash(block.blockhash),lastValidBlockHeight:BigInt(block.lastValidBlockHeight)},m),
    m=>setTransactionMessageConfig(limits,m),
    m=>appendTransactionMessageInstructions(instructions,m))
  const tx=compileTransaction(message)
  const compiled=getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  if(compiled.staticAccounts.length>64) throw Error('Transaction exceeds 64 accounts. Try a different route.')
  const bytes=Uint8Array.from(getTransactionEncoder().encode(tx))
  if(bytes.length>4096) throw Error('Transaction exceeds 4096 bytes. Try a different route.')
  return bytes
}

export function inspectV1(bytes:Uint8Array){
  if(bytes.length>4096) throw Error('Transaction exceeds 4096 bytes')
  const tx=getTransactionDecoder().decode(bytes)
  const m=getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  if(m.version!==1 || m.header.numSignerAccounts!==1 || m.header.numReadonlySignerAccounts ||
    m.staticAccounts.length>64 || new Set(m.staticAccounts).size!==m.staticAccounts.length ||
    !Buffer.from(getTransactionEncoder().encode(tx)).equals(Buffer.from(bytes))) throw Error('Transaction changed: invalid v1 message')
  const keys=m.staticAccounts.map(a=>new PublicKey(a))
  const writable=keys.length-m.header.numReadonlyNonSignerAccounts
  const used=new Set([0])
  const instructions=m.instructionPayloads.map(({instructionAccountIndices,instructionData},i)=>{
    const program=m.instructionHeaders[i].programAccountIndex
    used.add(program)
    if(!keys[program] || program<writable) throw Error('Transaction changed: invalid program')
    return new TransactionInstruction({programId:keys[program],data:Buffer.from(instructionData),
      keys:instructionAccountIndices.map(index=>{
        if(!keys[index]) throw Error('Transaction changed: invalid account')
        used.add(index)
        return {pubkey:keys[index],isSigner:index===0,isWritable:index<writable}
      })})
  })
  if(used.size!==keys.length) throw Error('Transaction changed: unused account')
  return {payerKey:keys[0],recentBlockhash:String(m.lifetimeToken),instructions,
    signature:tx.signatures[m.staticAccounts[0]],message:Uint8Array.from(tx.messageBytes)}
}

async function simulate(rpc:Connection,bytes:Uint8Array){
  const res=await request(rpc.rpcEndpoint,{method:'POST',signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'simulateTransaction',
      params:[Buffer.from(bytes).toString('base64'),{encoding:'base64',commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:false}]})})
  if(!res.ok) throw Error('Simulation unavailable (HTTP '+res.status+'). Try again.')
  const {result,error}=await res.json()
  const value=result?.value
  if(error || !value || value.err!==null){
    const detail=value?.logs?.find((line:string)=>line.includes('Error Message:') || /insufficient/i.test(line))
    throw Error('Simulation failed: '+(detail??error?.message??JSON.stringify(value?.err)??'missing result'))
  }
  return value
}
function margin(value:number,min:number,max:number){
  if(!Number.isSafeInteger(value) || value<=0 || value>max) throw Error('Simulation returned invalid resource usage')
  return Math.min(max,Math.max(min,Math.ceil(value*1.2)))
}
export async function prepareV1(rpc:Connection,payer:PublicKey,items:TransactionInstruction[],block:Block){
  const first=await simulate(rpc,packV1(payer,block,items))
  const limits=config(margin(first.unitsConsumed,100_000,maxUnits),margin(first.loadedAccountsDataSize,1024*1024,maxData))
  const bytes=packV1(payer,block,items,limits)
  await simulate(rpc,bytes)
  return {bytes,limits}
}
