import {ComputeBudgetProgram,PACKET_DATA_SIZE,TransactionMessage,VersionedTransaction,
  type AddressLookupTableAccount,type BlockhashWithExpiryBlockHeight,type Connection,type PublicKey,type TransactionInstruction} from '@solana/web3.js'
import bs58 from 'bs58'
import type {Swap} from './jupiter'
import {wait,type Wallet} from './network'
import {budget,ENTRY_UNITS,withPriority} from './transactions'
import {assertEntriesOpen} from './entryFreeze'

export function swapUnits(swap:Swap,combined:boolean){
  return Math.min(1_400_000,(swap.units??1_400_000)+(combined?ENTRY_UNITS:0))
}

export function packSwap(wallet:PublicKey,blockhash:string,swap:Swap,items:TransactionInstruction[]){
  assertEntriesOpen()
  function packet(instructions:TransactionInstruction[]){
    const message=new TransactionMessage({payerKey:wallet,recentBlockhash:blockhash,instructions})
      .compileToV0Message(swap.tables)
    if(message.header.numRequiredSignatures!==1) throw Error('Unexpected swap signer')
    if(message.staticAccountKeys.length+message.numAccountKeysFromLookups>64) return
    const tx=new VersionedTransaction(message)
    try {
      if(tx.serialize().length<=PACKET_DATA_SIZE) return tx
    } catch(error){
      // web3.js may overflow its message buffer before we can inspect the length.
      if(!(error instanceof RangeError)) throw error
    }
  }
  const noBudget=(ix:TransactionInstruction)=>!ix.programId.equals(ComputeBudgetProgram.programId)
  const buy=swap.items.filter(noBudget)
  const combined=packet([...budget(swapUnits(swap,true)),...buy,...items.filter(noBudget)])
  if(combined) return [combined]
  const first=packet([...budget(swapUnits(swap,false)),...buy]),second=packet(withPriority(items))
  if(!first || !second) throw Error('Swap or entry too large')
  return [first,second]
}

export async function sendSwap(rpc:Connection,wallet:Wallet,block:BlockhashWithExpiryBlockHeight,
  txs:VersionedTransaction[],onSwap:(sig:string)=>void,onEntry:(sig:string)=>void,tables:AddressLookupTableAccount[]=[]){
  assertEntriesOpen()
  if(!wallet.signBatch) throw Error('Wallet cannot sign swap transactions')
  const signed=await wallet.signBatch(txs,tables)
  for(const [i,tx] of signed.entries()){
    const signature=bs58.encode(tx.signatures[0])
    if(await rpc.sendRawTransaction(tx.serialize(),{preflightCommitment:'confirmed'})!==signature)
      throw Error('Signature mismatch')
    for(;;){
      const {value:[status]}=await rpc.getSignatureStatuses([signature])
      if(status?.err) throw Error('Transaction failed: '+JSON.stringify(status.err))
      if(status?.confirmationStatus==='confirmed'||status?.confirmationStatus==='finalized') break
      if(await rpc.getBlockHeight('confirmed')>block.lastValidBlockHeight) throw Error('Confirmation timeout')
      await wait(1000)
    }
    if(i===signed.length-1) onEntry(signature)
    else onSwap(signature)
  }
}
