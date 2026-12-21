import {ROOM_SIZE} from './room'
import {PublicKey,SystemInstruction,type AccountInfo,type Connection} from '@solana/web3.js'
import {expect,test,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {checkEntry,estimateEntry,readWalletCoins,receiptLines} from './entry'
import {MINTS,PROGRAM,TOKEN,ata,create,join,roomAddress} from './transactions'

const wallet=new PublicKey(Buffer.alloc(32,1))
const session=new PublicKey(Buffer.alloc(32,2))
const [bonk,pengu]=MINTS
const block={blockhash:PROGRAM.toBase58(),lastValidBlockHeight:100}
const reserve=8_000_000
const stakes=[500_000_000n,500_000_000_000n] as const

function token(mint:PublicKey,amount:bigint):AccountInfo<Buffer>{
  const data=Buffer.alloc(165)
  mint.toBuffer().copy(data)
  wallet.toBuffer().copy(data,32)
  data.writeBigUInt64LE(amount,64)
  data[108]=1
  return {data,owner:TOKEN,executable:false,lamports:16500}
}

function mockRpc(accounts:(AccountInfo<Buffer>|null)[],balance=1e9){
  const mocks={
    getMultipleAccountsInfo:vi.fn(async()=>accounts),
    getLatestBlockhash:vi.fn(async()=>block),
    getBalance:vi.fn(async()=>balance),
    getFeeForMessage:vi.fn(async()=>({value:5000})),
    getMinimumBalanceForRentExemption:vi.fn(async(size:number)=>size*100),
  }
  return {rpc:mocks as unknown as Connection,mocks}
}

test('reads the six wallet ATAs in coin order and ignores an account with the wrong mint',async()=>{
  const {rpc,mocks}=mockRpc([token(pengu,900n),token(pengu,1200n),token(MINTS[2],300n),null,token(MINTS[4],400n),token(MINTS[5],500n)])
  await expect(readWalletCoins(rpc,wallet)).resolves.toEqual([0n,1200n,300n,0n,400n,500n])
  expect(mocks.getMultipleAccountsInfo).toHaveBeenCalledWith(MINTS.map(m=>ata(wallet,m)))
})

test('the PENGU host receipt uses the transaction stake, session transfer and actual faucet',async()=>{
  const items=create(wallet,session,[stakes[1],stakes[0]],reserve,pengu)
  const stake=items.at(-1)!.data.readBigUInt64LE(8)
  const transfer=SystemInstruction.decodeTransfer(items.at(-2)!)
  const {rpc,mocks}=mockRpc([null,null])
  const plan=await estimateEntry(rpc,wallet,0,stake,Number(transfer.lamports),items,pengu)
  expect(mocks.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(ROOM_SIZE)
  expect(mocks.getMinimumBalanceForRentExemption.mock.calls).toEqual([[165],[ROOM_SIZE]])
  expect(receiptLines(plan.receipt)).toEqual([
    'Stake 500 dPENGU (about $1)',
    'Receive 10000 dPENGU in test tokens. Your wallet may show +9500 dPENGU as unknown.',
    'Lock 0.00917198 SOL for session funds and rent. Unused SOL returns after settlement.',
    'Lock 0.000033 SOL in your wallet token accounts',
    'Spend 0.0015 SOL on MagicBlock + about 0.000005 SOL in network fees',
  ])
  expect(plan.requiredLamports).toBe(10_709_980)
  await expect(checkEntry(rpc,wallet,0,stake,reserve,items,pengu)).resolves.toEqual(block)
})

test('a BONK guest without a faucet must cover the stake from the BONK ATA',async()=>{
  const room=roomAddress(session,wallet)
  const items=join(wallet,session,room,reserve,bonk,pengu).filter((_,i)=>i!==3)
  const {rpc,mocks}=mockRpc([token(bonk,stakes[1]),null])
  const plan=await estimateEntry(rpc,wallet,1,stakes[1],reserve,items,bonk)
  expect(mocks.getMinimumBalanceForRentExemption.mock.calls).toEqual([[165]])
  expect(receiptLines(plan.receipt)).toEqual([
    'Stake 5000000 dBONK (about $1)',
    'Lock 0.0080165 SOL for session funds and rent. Unused SOL returns after settlement.',
    'Lock about 0.0003756 SOL in delegation rent until the room returns.',
    'Lock 0.0000165 SOL in your wallet token accounts',
    'Spend 0.0015 SOL on MagicBlock + about 0.000005 SOL in network fees',
  ])
  expect(plan.requiredLamports).toBe(9_913_600)
  await expect(checkEntry(rpc,wallet,1,stakes[1],reserve,items,bonk)).resolves.toEqual(block)
  const insufficient=mockRpc([token(bonk,stakes[1]-1n),token(pengu,stakes[1])])
  await expect(checkEntry(insufficient.rpc,wallet,1,stakes[1],reserve,items,bonk)).rejects.toThrow('You need 5000000 dBONK')
  const broke=mockRpc([token(bonk,stakes[1]),null],plan.requiredLamports-1)
  await expect(checkEntry(broke.rpc,wallet,1,stakes[1],reserve,items,bonk)).rejects.toThrow('SOL for entry')
})
