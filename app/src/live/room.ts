import { PublicKey } from '@solana/web3.js'

export const discriminator = [156,199,67,27,222,23,185,94]
export const ROOM_SIZE = 1134

// Fixed-size Borsh layout in onchain/programs/wickwar/src/state.rs.
export function decodeRoom(bytes: Uint8Array) {
  if (bytes.length !== ROOM_SIZE || discriminator.some((v,i)=>bytes[i]!==v)) {
    throw new Error('Unknown room account format.')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = discriminator.length
  function take(size:number) {
    const start = offset
    offset += size
    return start
  }
  function key() {
    const start = take(32)
    return new PublicKey(bytes.subarray(start, start+32))
  }
  const u8 = () => view.getUint8(take(1))
  const i8 = () => view.getInt8(take(1))
  const i32 = () => view.getInt32(take(4), true)
  const u64 = () => view.getBigUint64(take(8), true)
  const i64 = () => view.getBigInt64(take(8), true)
  const bool = () => u8() === 1
  const pair = <T>(read:()=>T):[T,T] => [read(), read()]
  const rounds = <T>(read:()=>T) => Array.from({length:4}, read)
  const room = {
    a:key(), b:key(), sessionA:key(), sessionB:key(), mintA:key(), mintB:key(),
    stake:pair(u64), createdAt:Number(i64()), phase:u8(), crank:key(), settled:bool(),
    game:{
      phase:u8(), round:u8(), result:u8(),
      startSlot:Number(u64()), startTime:Number(i64()), lastSlot:Number(u64()), lastTime:Number(i64()),
      score:pair(u8), sums:pair(u8), open:rounds(()=>pair(i64)), high:rounds(i32), low:rounds(i32),
      count:rounds(u8), stale:rounds(u8), samples:rounds(()=>Array.from({length:40},i32)),
      lines:rounds(()=>pair(i8)), hits:rounds(()=>pair(bool)), winners:rounds(u8),
      invalidReason:u8(), tickCount:view.getUint16(take(2),true), freshBits:Array.from({length:45},u8),
      lockTime:Number(i64()), lastPublished:pair(()=>Number(i64()))
    },
    ready:u8()
  }
  const {game} = room
  if (![1,2,3,4,10,11,12].includes(room.phase) || game.round > 3 || game.count.some(n=>n>40)
    || game.lines.flat().some(line=>line!==9 && Math.abs(line)>3)) {
    throw new Error('Invalid room data.')
  }
  return room
}

export type Room = ReturnType<typeof decodeRoom>
