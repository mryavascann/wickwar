import {ROOM_SIZE} from './room'
import {PublicKey} from '@solana/web3.js'
import bs58 from 'bs58'
import {expect,test,vi} from 'vitest'
import {findRivals,openRooms} from './matchmaking'
import {MINTS,PROGRAM,roomAddress} from './transactions'

const key=(value:number)=>new PublicKey(new Uint8Array(32).fill(value))
const player=key(1)
const now=1900000000
const discriminator=Uint8Array.of(156,199,67,27,222,23,185,94)

function waitingRoom(host:PublicKey,createdAt:number,mintA=MINTS[0],mintB=MINTS[1],phase=10){
  const session=key(2)
  const data=Buffer.alloc(ROOM_SIZE)
  data.set(discriminator)
  data.set(host.toBytes(),8)
  data.set(session.toBytes(),72)
  data.set(mintA.toBytes(),136)
  data.set(mintB.toBytes(),168)
  data.writeBigUInt64LE(12345n,200)
  data.writeBigUInt64LE(67890n,208)
  data.writeBigInt64LE(BigInt(createdAt),216)
  data[224]=phase
  return {pubkey:roomAddress(host,session),account:{owner:PROGRAM,data,executable:false,lamports:1}}
}

test('counts all eligible rooms by guest mint in a single request',async ()=>{
  const getProgramAccounts=vi.fn().mockResolvedValue([
    waitingRoom(key(3),now-1,MINTS[1],MINTS[0]),
    waitingRoom(key(4),now-2),waitingRoom(key(5),now-3),waitingRoom(key(6),now-4),
    waitingRoom(player,now),waitingRoom(key(7),now-901),
    waitingRoom(key(8),now,MINTS[0],MINTS[0]),
  ])
  const rooms=await openRooms({getProgramAccounts},player,now)
  expect(getProgramAccounts).toHaveBeenCalledTimes(1)
  expect(rooms).toHaveLength(4)
  expect(rooms.filter(room=>room.guestMint.equals(MINTS[0])).map(room=>room.rival)).toEqual([key(3)])
  expect(rooms.filter(room=>room.guestMint.equals(MINTS[1]))).toHaveLength(3)
})

test('requests waiting rooms and returns only the two oldest eligible rivals',async ()=>{
  const oldest=waitingRoom(key(9),now-900)
  const newest=waitingRoom(key(3),now-9)
  const next=waitingRoom(key(4),now-40)
  const wrongMint=waitingRoom(key(5),now-1,MINTS[1],MINTS[0])
  const own=waitingRoom(player,now-1)
  const badTag=waitingRoom(key(6),now-1)
  badTag.account.data[0]=0
  const getProgramAccounts=vi.fn().mockResolvedValue([
    next, wrongMint, own, badTag,
    waitingRoom(key(7),now-1,MINTS[0],MINTS[1],11),
    waitingRoom(key(8),now-901), oldest,
    waitingRoom(key(10),now+1), waitingRoom(key(11),now-1,key(12)), newest,
  ])
  await expect(findRivals({getProgramAccounts},player,MINTS[1],now)).resolves.toEqual([
    {address:oldest.pubkey,rival:key(9),rivalMint:MINTS[0],stake:12345n,guestStake:67890n,createdAt:now-900},
    {address:next.pubkey,rival:key(4),rivalMint:MINTS[0],stake:12345n,guestStake:67890n,createdAt:now-40},
  ])
  expect(getProgramAccounts).toHaveBeenCalledWith(PROGRAM,{filters:[
    {dataSize:ROOM_SIZE},
    {memcmp:{offset:0,bytes:bs58.encode(discriminator)}},
    {memcmp:{offset:224,bytes:bs58.encode(Uint8Array.of(10))}},
  ]})
})

test('includes a PENGU host at the 15-minute cutoff for a BONK player',async ()=>{
  const room=waitingRoom(key(3),now-900,MINTS[1],MINTS[0])
  const getProgramAccounts=vi.fn().mockResolvedValue([room,waitingRoom(key(4),now-901,MINTS[1],MINTS[0])])
  await expect(findRivals({getProgramAccounts},player,MINTS[0],now)).resolves.toEqual([
    {address:room.pubkey,rival:key(3),rivalMint:MINTS[1],stake:12345n,guestStake:67890n,createdAt:now-900},
  ])
})

test('reports RPC refusal with a short create option',async ()=>{
  const getProgramAccounts=vi.fn().mockRejectedValue(Error('Method disabled'))
  await expect(findRivals({getProgramAccounts},player,MINTS[1],now))
    .rejects.toThrow('Rival search is unavailable. You can still create a duel.')
})

test('quick rooms offer approved alternatives among all six coins and skip the host coin',async()=>{
  const room=waitingRoom(key(9),now-10)
  // The first three opening rows temporarily carry six little-endian offers.
  room.account.data.writeBigUInt64LE(99n,297+2*8)
  const rpc={getProgramAccounts:vi.fn().mockResolvedValue([room,waitingRoom(key(7),now-20,MINTS[4])])}
  room.account.data.writeBigUInt64LE(88n,297+3*8)
  room.account.data.writeBigUInt64LE(77n,297+4*8)
  room.account.data.writeBigUInt64LE(66n,297+5*8)
  expect(await openRooms(rpc,player,now)).toHaveLength(6)
  expect(await findRivals(rpc,player,MINTS[2],now)).toMatchObject([{guestStake:99n,rival:key(9),rivalMint:MINTS[0]}])
  expect(await findRivals(rpc,player,MINTS[3],now)).toMatchObject([{guestStake:88n,rival:key(9)}])
  expect(await findRivals(rpc,player,MINTS[4],now)).toMatchObject([{guestStake:77n,rival:key(9)}])
  expect(await findRivals(rpc,player,MINTS[5],now)).toMatchObject([{guestStake:66n,rival:key(9)}])
  expect(await findRivals(rpc,player,MINTS[0],now)).toEqual([])
})
