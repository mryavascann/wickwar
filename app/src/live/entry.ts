import {Transaction,type Connection,type PublicKey,type TransactionInstruction} from '@solana/web3.js'
import {MINTS,TOKEN,ata,emptyPda} from './transactions'
import {format} from './policy'

export class EntryError extends Error {}

// Match funds.rs and per.rs. The SDK charges (bytes + 60) * 32 for ephemeral
// storage. L1 rent varies by cluster and is queried for each distinct size.
const ephemeralRent=(bytes:number)=>(bytes+60)*32
const DELEGATION_FEE=3*3_000_000
const HOST_SHARE=DELEGATION_FEE/2

export async function checkEntry(rpc:Connection,wallet:PublicKey,side:0|1,stake:bigint,
  reserve:number,items:TransactionInstruction[]){
  const accounts=await rpc.getMultipleAccountsInfo(MINTS.map(m=>ata(wallet,m)))
  const source=accounts[side]
  if(!source?.owner.equals(TOKEN) || source.data.length!==165 || source.data[108]!==1 ||
     !source.data.subarray(0,32).equals(MINTS[side].toBuffer()) ||
     !source.data.subarray(32,64).equals(wallet.toBuffer()) || source.data.readBigUInt64LE(64)<stake)
    throw new EntryError('You need '+format(stake,side)+' in your associated token account.')

  const block=await rpc.getLatestBlockhash()
  const message=new Transaction({feePayer:wallet,...block}).add(...items).compileMessage()
  // Vault, choice and any missing receiving ATA. Host creates the room and
  // funds the 12-account Hydra tick. Guest delegates three accounts and
  // funds two permissions. Delegation buffers close within this transaction.
  const sizes=[165,44,...accounts.filter(emptyPda).map(()=>165),
    ...(side===0?[1109]:[96,96,96,104,104,133])]
  const [balance,{value:fee},rents]=await Promise.all([
    rpc.getBalance(wallet),rpc.getFeeForMessage(message),
    Promise.all([...new Set(sizes)].map(async size=>{
      const rent=await rpc.getMinimumBalanceForRentExemption(size)
      if(!rent) throw Error('Rent unavailable')
      return rent*sizes.filter(n=>n===size).length
    }))
  ])
  if(fee===null) throw Error('Fee unavailable')
  // The room reimburses the guest before MagicBlock charges for all three accounts.
  const extra=side===0
    ? 1_000_000+ephemeralRent(560)+HOST_SHARE
    : DELEGATION_FEE-HOST_SHARE+2*ephemeralRent(134)
  const total=reserve+fee+extra+rents.reduce((a,b)=>a+b,0)
  if(balance<total) throw new EntryError('You need '+(total/1e9).toFixed(9)+' SOL for entry, rent and fees.')
  return block
}
