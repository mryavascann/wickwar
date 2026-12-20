import type {Connection,PublicKey} from '@solana/web3.js'
import bs58 from 'bs58'
import {decodeRoom,discriminator} from './room'
import {PROGRAM,roomAddress,validPair} from './transactions'

export type Rival = {
  address:PublicKey
  rival:PublicKey
  rivalMint:PublicKey
  stake:bigint
  guestStake:bigint
  createdAt:number
}

const WAITING = 10
const MAX_AGE_SECONDS = 15 * 60

export async function findRivals(l1:Pick<Connection,'getProgramAccounts'>,player:PublicKey,
  pickedMint:PublicKey,now?:number):Promise<Rival[]>{
  const accounts=await l1.getProgramAccounts(PROGRAM,{filters:[
    {dataSize:1109},
    {memcmp:{offset:0,bytes:bs58.encode(Uint8Array.from(discriminator))}},
    {memcmp:{offset:224,bytes:bs58.encode(Uint8Array.of(WAITING))}},
  ]}).catch(()=>{
    throw Error('Rival search is unavailable. You can still create a duel.')
  })
  const latest=now??Math.floor(Date.now()/1000)
  const earliest=latest-MAX_AGE_SECONDS
  const rivals:Rival[]=[]
  for(const {account,pubkey} of accounts){
    if(!account.owner.equals(PROGRAM)) continue
    let room
    try {
      room=decodeRoom(account.data)
    } catch {
      continue
    }
    if(room.phase!==WAITING || room.createdAt<earliest || room.createdAt>latest
      || room.a.equals(player) || !room.mintB.equals(pickedMint) || !validPair(room.mintA,room.mintB)
      || !roomAddress(room.a,room.sessionA).equals(pubkey)) continue
    rivals.push({address:pubkey,rival:room.a,rivalMint:room.mintA,stake:room.stake[0],
      guestStake:room.stake[1],createdAt:room.createdAt})
  }
  return rivals.sort((a,b)=>b.createdAt-a.createdAt).slice(0,2)
}
