import {net} from './config'
import {assertEntriesOpen} from './entryFreeze'
import {getSwap,type Swap} from './jupiter'
import {packSwap,swapUnits} from './swapBatch'
import {playable} from '../coins'
import {Transaction,type AccountInfo,type Connection,type PublicKey,type TransactionInstruction} from '@solana/web3.js'
import {ASSOCIATED,ENTRY_UNITS,priorityFee,isPrice,MINTS,TOKEN,ata,coinIndex,emptyPda,hasEntryFaucet} from './transactions'
import {FAUCET,format,type Tier} from './policy'
import {ROOM_SIZE} from './room'

export class EntryError extends Error {}

// Match funds.rs and per.rs. The SDK charges (bytes + 60) * 32 for ephemeral
// storage. L1 rent varies by cluster and is queried for each distinct size.
const ephemeralRent=(bytes:number)=>(bytes+60)*32
const DELEGATION_FEE=3_000_000
const HOST_SHARE=DELEGATION_FEE/2
// Rent returned to the delegation payer on undelegation, measured on devnet.
const DELEGATION_RENT=375_600
const CRANK_BUDGET=1_000_000+ephemeralRent(659)
const PRIVATE_RENT=2*(ephemeralRent(44)+ephemeralRent(134))

type TokenAccount=AccountInfo<Buffer>|null

function tokenBalance(account:TokenAccount,wallet:PublicKey,mint:PublicKey){
  if(!account?.owner.equals(TOKEN) || account.data.length!==165 || account.data[108]!==1 ||
     !account.data.subarray(0,32).equals(mint.toBuffer()) ||
     !account.data.subarray(32,64).equals(wallet.toBuffer())) return undefined
  return account.data.readBigUInt64LE(64)
}

export async function readWalletCoins(rpc:Connection,wallet:PublicKey){
  const accounts=await rpc.getMultipleAccountsInfo(playable.map(c=>ata(wallet,MINTS[c.index])))
  const balances:bigint[]=[]
  playable.forEach(({index},i)=>{balances[index]=tokenBalance(accounts[i],wallet,MINTS[index])??0n})
  return balances
}

// Only the ATAs prepared by this transaction count towards wallet rent.
async function entryAccounts(rpc:Connection,wallet:PublicKey,items:TransactionInstruction[]){
  const keys=items.filter(ix=>ix.programId.equals(ASSOCIATED)).map(item=>item.keys[1].pubkey)
  return {keys,accounts:await rpc.getMultipleAccountsInfo(keys)}
}

export type EntryReceipt = {
  tier?:Tier
  coin:number
  stake:bigint
  testTokens:bigint
  matchLock:number
  delegationRent:number
  walletRent:number
  magicBlockFee:number
  networkFee:number
  purchase?:Pick<Swap,'out'|'lamports'>
}

export const formatSol=(lamports:number)=>(lamports/1e9).toFixed(9).replace(/\.?0+$/,'')

export function purchaseLines({purchase,coin}:EntryReceipt){
  if(!purchase) return []
  const sol=formatSol(purchase.lamports)
  return ['Buy ≈'+format(purchase.out,coin)+' with ≈'+sol+' SOL via Jupiter','Maximum swap spend: '+sol+' SOL']
}

export function receiptLines(receipt:EntryReceipt){
  const {coin,stake,testTokens,matchLock,delegationRent,walletRent,magicBlockFee,networkFee}=receipt
  const delta=testTokens>stake?' Your wallet may show +'+format(testTokens-stake,coin)+' as unknown.':''
  return [
    'Stake '+format(stake,coin)+' (about $'+(receipt.tier??1)+')',
    ...purchaseLines(receipt),
    ...(testTokens ? ['Receive '+format(testTokens,coin)+' in test tokens.'+delta] : []),
    'Lock '+formatSol(matchLock)+' SOL for session funds and rent. Unused SOL returns after settlement.',
    ...(delegationRent ? ['Lock about '+formatSol(delegationRent)+' SOL in delegation rent until the room returns.'] : []),
    ...(walletRent ? ['Lock '+formatSol(walletRent)+' SOL in your wallet token accounts'] : []),
    'Spend '+formatSol(magicBlockFee)+' SOL on MagicBlock + about '+formatSol(networkFee)+' SOL in network fees',
  ]
}

async function entryPlan(rpc:Connection,wallet:PublicKey,seat:0|1,stake:bigint,
  reserve:number,items:TransactionInstruction[],accounts:TokenAccount[],coin:number,testTokens:bigint){

  const block=await rpc.getLatestBlockhash()
  // Price each packet separately below. Request only the signature fee here.
  const message=new Transaction({feePayer:wallet,...block}).add(...items.filter(ix=>!isPrice(ix))).compileMessage()
  // Both players open a token vault. The host funds the room and its
  // ephemeral accounts. The SDK creates its delegation buffer with zero lamports.
  const [{value:baseFee},tokenRent,roomRent]=await Promise.all([
    rpc.getFeeForMessage(message),
    rpc.getMinimumBalanceForRentExemption(165),
    seat===0?rpc.getMinimumBalanceForRentExemption(ROOM_SIZE):0,
  ])
  if(baseFee===null) throw Error('Fee unavailable')
  if(!tokenRent || (seat===0 && !roomRent)) throw Error('Rent unavailable')
  const networkFee=baseFee+priorityFee(ENTRY_UNITS)
  const walletRent=accounts.filter(emptyPda).length*tokenRent
  // The host's share moves from the room to the guest before the SDK charges.
  const magicBlockFee=seat===0?HOST_SHARE:DELEGATION_FEE-HOST_SHARE
  const matchLock=reserve+tokenRent+(seat===0?roomRent+CRANK_BUDGET+PRIVATE_RENT:0)
  const delegationRent=seat===1?DELEGATION_RENT:0
  const receipt:EntryReceipt={coin,stake,testTokens,matchLock,delegationRent,walletRent,magicBlockFee,networkFee}
  return {block,receipt,requiredLamports:matchLock+delegationRent+walletRent+magicBlockFee+networkFee}
}

export type Ticket=Awaited<ReturnType<typeof entryPlan>> & {
  swap?:Swap
  missing?:bigint
  transactions?:ReturnType<typeof packSwap>
  external?:boolean
  warning?:string
}

export async function estimateEntry(rpc:Connection,wallet:PublicKey,seat:0|1,stake:bigint,
  reserve:number,items:TransactionInstruction[],mint=MINTS[seat],previous?:Ticket,v1=false):Promise<Ticket>{
  assertEntriesOpen()
  const coin=coinIndex(mint)
  const testTokens=hasEntryFaucet(items,wallet,mint)?FAUCET[coin]:0n
  const {keys,accounts}=await entryAccounts(rpc,wallet,items)
  const plan=()=>entryPlan(rpc,wallet,seat,stake,reserve,items,accounts,coin,testTokens)
  if(!net.mainnet) return plan()
  const source=accounts[keys.findIndex(key=>key.equals(ata(wallet,mint)))]
  const held=tokenBalance(source,wallet,mint)
  if(held===undefined && !emptyPda(source)) throw new EntryError('Invalid wallet token account.')
  const missing=stake-(held??0n)
  let swap:Swap|undefined
  let warning:string|undefined
  if(missing>0n){
    const cached=previous?.receipt.coin===coin && previous.missing===missing ? previous.swap:undefined
    try{
      swap=cached && Date.now()-cached.created<=30000 ? cached :
        await getSwap(rpc,wallet,mint,missing,v1)??undefined
    }catch(e){warning=e instanceof Error?e.message:'Swap rejected.'}
  }
  const [ticket,balance]=await Promise.all([plan(),rpc.getBalance(wallet)])
  const insufficient=()=>'Not enough SOL: need ≈'+formatSol(ticket.requiredLamports)+' SOL'
  if(missing>0n && !swap) return {...ticket,external:true,warning:warning??(balance<ticket.requiredLamports?insufficient():undefined)}
  let transactions:Ticket['transactions']
  if(swap){
    if(v1){
      const {packV1}=await import('./v1')
      try{packV1(wallet,ticket.block,[...swap.items,...items])}
      catch(error){return {...ticket,warning:error instanceof Error?error.message:'Cannot prepare v1 transaction.'}}
    }else{
      try{transactions=packSwap(wallet,ticket.block.blockhash,swap,items)}
      catch{return {...ticket,external:true,warning:'Swap exceeds transaction limits.'}}
    }
    const combined=v1 || transactions?.length===1
    const entryPriority=priorityFee(ENTRY_UNITS)
    const baseFee=ticket.receipt.networkFee-entryPriority
    const swapPriority=priorityFee(swapUnits(swap,combined))
    const extra=combined?swapPriority-entryPriority:baseFee+swapPriority
    ticket.receipt.networkFee+=extra
    ticket.receipt.purchase={out:swap.out,lamports:swap.lamports}
    ticket.requiredLamports+=extra+swap.lamports
  }
  if(balance<ticket.requiredLamports) warning=insufficient()
  return {...ticket,missing,swap,transactions,warning}
}

export async function checkEntry(rpc:Connection,wallet:PublicKey,seat:0|1,stake:bigint,
  reserve:number,items:TransactionInstruction[],mint=MINTS[seat]){
  assertEntriesOpen()
  const coin=coinIndex(mint)
  const testTokens=hasEntryFaucet(items,wallet,mint)?FAUCET[coin]:0n
  const {keys,accounts}=await entryAccounts(rpc,wallet,items)
  const source=accounts[keys.findIndex(key=>key.equals(ata(wallet,mint)))]
  const held=tokenBalance(source,wallet,mint)
  if((held===undefined && (!testTokens || !emptyPda(source))) || (held??0n)+testTokens<stake)
    throw new EntryError('You need '+format(stake,coin)+' in your associated token account.')

  const [balance,{block,requiredLamports}]=await Promise.all([
    rpc.getBalance(wallet),
    entryPlan(rpc,wallet,seat,stake,reserve,items,accounts,coin,testTokens),
  ])
  if(balance<requiredLamports) throw new EntryError('You need '+(requiredLamports/1e9).toFixed(9)+' SOL for entry, rent and fees.')
  return block
}
