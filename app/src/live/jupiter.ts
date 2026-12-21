import {Buffer} from 'buffer'
import {ComputeBudgetProgram,PublicKey,SystemProgram,TransactionInstruction,
  type AddressLookupTableAccount,type Connection} from '@solana/web3.js'
import {ata,TOKEN} from './transactions'
import {assertEntriesOpen} from './entryFreeze'

const SLIPPAGE_BPS=200
const API='https://lite-api.jup.ag/swap/v1/'
const SOL=new PublicKey('So11111111111111111111111111111111111111112')
const JUP=new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const ATA=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const SYSTEM=SystemProgram.programId,BUDGET=ComputeBudgetProgram.programId
const TOKEN_2022='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const programs=new Set([JUP,ATA,SYSTEM,BUDGET,TOKEN,TOKEN_2022].map(String))

export type Swap={
  units?:number,lamports:number,out:bigint,created:number,items:TransactionInstruction[],tables:AddressLookupTableAccount[]
}
type Quote={
  inputMint:string,outputMint:string,inAmount:string,outAmount:string,otherAmountThreshold:string,
  swapMode:string,slippageBps:number,priceImpactPct:string,routePlan:unknown[]
}
type Instruction={
  programId:string,data:string,accounts:{pubkey:string,isSigner:boolean,isWritable:boolean}[]
}
type Instructions={
  computeUnitLimit?:number,setupInstructions:Instruction[],computeBudgetInstructions:Instruction[],otherInstructions:Instruction[],
  swapInstruction:Instruction,cleanupInstruction:Instruction,tokenLedgerInstruction?:Instruction,
  addressLookupTableAddresses:string[]
}

async function request<T>(path:string,body?:object):Promise<T|null>{
  try {
    const result=await fetch(API+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(9000),
      ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})})
    return result.ok?await result.json():null
  } catch { return null }
}

function unpack(response:Instructions,wallet:PublicKey,mint:PublicKey,amount:bigint,out:bigint){
  const {setupInstructions,swapInstruction,cleanupInstruction,tokenLedgerInstruction}=response
  const budget=response.computeBudgetInstructions??[],extra=response.otherInstructions??[]
  for(const ix of [...budget,...setupInstructions,swapInstruction,cleanupInstruction,...extra,tokenLedgerInstruction]){
    if(ix && !programs.has(ix.programId)) throw Error('Untrusted Jupiter program')
  }
  if(extra.length || tokenLedgerInstruction || budget.some(ix=>ix.programId!==String(BUDGET)))
    throw Error('Unexpected Jupiter instructions')
  function decode(ix:Instruction){
    const keys=ix.accounts.map(a=>({...a,pubkey:new PublicKey(a.pubkey)}))
    if(keys.some(k=>k.isSigner && !k.pubkey.equals(wallet))) throw Error('Unexpected Jupiter signer')
    return new TransactionInstruction({programId:new PublicKey(ix.programId),keys,data:Buffer.from(ix.data,'base64')})
  }
  const source=ata(wallet,SOL),dest=ata(wallet,mint)
  const matches=(ix:TransactionInstruction,...keys:PublicKey[])=>keys.every((k,i)=>ix.keys[i]?.pubkey.equals(k))
  const setup=setupInstructions.map(decode)
  let funded=false
  for(const ix of setup){
    const {programId,data}=ix
    if(programId.equals(ATA) && data.length===1 && data[0]===1 &&
      (matches(ix,wallet,source,wallet,SOL,SYSTEM,TOKEN) || matches(ix,wallet,dest,wallet,mint,SYSTEM,TOKEN))) continue
    if(programId.equals(SYSTEM) && !funded && matches(ix,wallet,source) &&
      data.equals(SystemProgram.transfer({fromPubkey:wallet,toPubkey:source,lamports:amount}).data)){
      funded=true
      continue
    }
    if(programId.equals(TOKEN) && matches(ix,source) && data.equals(Buffer.from([17]))) continue // SyncNative
    throw Error('Unsafe Jupiter setup')
  }
  const close=decode(cleanupInstruction)
  if(!funded || !close.programId.equals(TOKEN) || !matches(close,source,wallet,wallet) ||
    !close.data.equals(Buffer.from([9]))) throw Error('Unsafe Jupiter SOL wrapping')

  // V1 route, without shared accounts. Verify the fixed fields after the variable route plan.
  const swap=decode(swapInstruction),data=swap.data
  const view=new DataView(data.buffer,data.byteOffset,data.length)
  if(!swap.programId.equals(JUP) || !matches(swap,TOKEN,wallet,source,dest,JUP,mint,JUP) ||
    !swap.keys[1].isSigner || data.length<35 || data.subarray(0,8).toString('hex')!=='e517cb977ae3ad2a' ||
    view.getBigUint64(data.length-19,true)!==amount || view.getBigUint64(data.length-11,true)!==out ||
    view.getUint16(data.length-3,true)!==SLIPPAGE_BPS || data.at(-1)!==0) throw Error('Unexpected Jupiter route or mint')
  return [...setup,swap,close]
}

const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d
export async function getSwap(rpc:Connection,wallet:PublicKey,mint:PublicKey,missing:bigint,v1=false):Promise<Swap|null>{
  assertEntriesOpen()
  if(missing<=0n) return null
  const target=ceil(missing*102n,100n)
  let amount=10_000_000n
  for(let attempt=0;attempt<2;attempt++){
    const params=new URLSearchParams({inputMint:String(SOL),outputMint:String(mint),amount:String(amount),
      slippageBps:String(SLIPPAGE_BPS),maxAccounts:'24',swapMode:'ExactIn',onlyDirectRoutes:'true',instructionVersion:'V1'})
    const created=Date.now()
    const q=await request<Quote>('quote?'+params)
    if(!q?.routePlan?.length) return null
    if(q.inputMint!==String(SOL) || q.outputMint!==String(mint)) throw Error('Unexpected Jupiter mint')
    if(q.inAmount!==String(amount) || q.swapMode!=='ExactIn' || q.slippageBps!==SLIPPAGE_BPS) throw Error('Unexpected Jupiter quote')
    const impact=Number(q.priceImpactPct)
    if(q.priceImpactPct==null || q.priceImpactPct==='' || !Number.isFinite(impact) || Math.abs(impact)>0.02) return null
    const threshold=BigInt(q.otherAmountThreshold),out=BigInt(q.outAmount)
    if(threshold<=0n || threshold>ceil(out*BigInt(10000-SLIPPAGE_BPS),10000n)) return null
    // Scale both ways, including partial balances. Allow 0.3% movement between quotes.
    if(!attempt && (threshold<target || threshold*1000n>target*1003n)){
      amount=ceil(amount*target*1003n,threshold*1000n)
      if(amount>Number.MAX_SAFE_INTEGER) return null
      continue
    }
    if(threshold<target) return null
    const response=await request<Instructions>('swap-instructions',{quoteResponse:q,userPublicKey:String(wallet),
      useSharedAccounts:false,wrapAndUnwrapSol:true,dynamicComputeUnitLimit:true,computeUnitPriceMicroLamports:0})
    if(!response?.swapInstruction) return null
    const items=unpack(response,wallet,mint,amount,out)
    const tables=v1?[]:await Promise.all(response.addressLookupTableAddresses.map(async address=>{
      const {value}=await rpc.getAddressLookupTable(new PublicKey(address))
      if(!value) throw Error('Missing Jupiter lookup table')
      return value
    })).catch(()=>null)
    const units=response.computeUnitLimit
    if(units!==undefined && (!Number.isSafeInteger(units) || units<=0 || units>1_400_000)) return null
    return tables?{units,lamports:Number(amount),out,created,items,tables}:null
  }
  return null
}
