import {coins,playable} from '../coins'
import type {Connection,PublicKey} from '@solana/web3.js'
import bs58 from 'bs58'
import {decodeRoom,discriminator,ROOM_SIZE} from './room'
import {MINTS,coinIndex,PROGRAM,roomAddress,validPair} from './transactions'

export type Rival = {
  address:PublicKey
  rival:PublicKey
  rivalMint:PublicKey
  stake:bigint
  guestStake:bigint
  createdAt:number
}

export type OpenRoom = Rival & {guestMint:PublicKey}
export function guestAmount(room:ReturnType<typeof decodeRoom>,mint:PublicKey){
  if(mint.equals(room.mintA)) return 0n
  if(mint.equals(room.mintB)) return room.stake[1]
  const index=coinIndex(mint)
  return BigInt.asUintN(64,room.game.open[Math.floor(index/2)][index%2])
}

const WAITING = 10
export const MAX_AGE_SECONDS = 15 * 60

export async function openRooms(l1:Pick<Connection,'getProgramAccounts'>,player:PublicKey,
  now?:number):Promise<OpenRoom[]>{
  const accounts=await l1.getProgramAccounts(PROGRAM,{filters:[
    {dataSize:ROOM_SIZE},
    {memcmp:{offset:0,bytes:bs58.encode(Uint8Array.from(discriminator))}},
    {memcmp:{offset:224,bytes:bs58.encode(Uint8Array.of(WAITING))}},
  ]}).catch(()=>{
    throw Error('Rival search is unavailable. You can still create a duel.')
  })
  const latest=now??Math.floor(Date.now()/1000)
  const earliest=latest-MAX_AGE_SECONDS
  const rivals:OpenRoom[]=[]
  for(const {account,pubkey} of accounts){
    if(!account.owner.equals(PROGRAM)) continue
    let room
    try {
      room=decodeRoom(account.data)
    } catch {
      continue
    }
    if(room.phase!==WAITING || room.createdAt<earliest || room.createdAt>latest
      || room.a.equals(player) || !validPair(room.mintA,room.mintB)
      || !roomAddress(room.a,room.sessionA).equals(pubkey)) continue
    if(!coins[coinIndex(room.mintA)].playable) continue
    for(const {index} of playable){
      const guestMint=MINTS[index],guestStake=guestAmount(room,guestMint)
      if(guestStake>0n) rivals.push({address:pubkey,rival:room.a,rivalMint:room.mintA,stake:room.stake[0],
        guestMint,guestStake,createdAt:room.createdAt})
    }
  }
  return rivals
}

export async function findRivals(l1:Pick<Connection,'getProgramAccounts'>,player:PublicKey,
  pickedMint:PublicKey,now?:number):Promise<Rival[]>{
  const rooms=await openRooms(l1,player,now)
  return rooms.filter(room=>room.guestMint.equals(pickedMint))
    .sort((a,b)=>a.createdAt-b.createdAt).slice(0,2)
    .map(({guestMint,...rival})=>rival)
}
