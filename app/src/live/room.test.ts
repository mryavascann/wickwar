import { expect, test } from 'vitest'
import { decodeRoom } from './room'

test('reads the Anchor room at a non-zero offset with exact stakes and signed samples', () => {
  const bytes = new Uint8Array(1145).subarray(11)
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  bytes.set([156,199,67,27,222,23,185,94])
  bytes[8] = 12
  bytes[104] = 54
  bytes[168] = 61
  view.setBigUint64(200, 2n**63n + 7n, true)
  view.setBigUint64(208, 31n, true)
  view.setBigInt64(216, 1234n, true)
  bytes[224] = 2
  bytes[225] = 32
  bytes.set([2,1,0], 258)
  view.setBigUint64(261, 1122n, true)
  view.setBigInt64(285, 1532n, true)
  bytes.set([1,0], 293)
  view.setBigInt64(313, 2n**55n + 1n, true)
  bytes.set([40,2], 393)
  bytes[398] = 1
  view.setInt32(561, -353, true)
  view.setInt32(565, 453, true)
  bytes.set([255,3,9,9,9,9,9,9], 1041)
  bytes[1049] = 1
  bytes[1057] = 1
  view.setUint16(1062, 61, true)
  bytes[1108] = 22
  view.setBigInt64(1109, 1520n, true)
  view.setBigInt64(1117, 1529n, true)
  view.setBigInt64(1125, 1530n, true)
  bytes[1133] = 3
  const room = decodeRoom(bytes)
  expect(room.game.lockTime).toBe(1520)
  expect(room.game.lastPublished).toEqual([1529,1530])
  expect(room.ready).toBe(3)
  expect([room.a,room.sessionB,room.mintB,room.crank].map(k=>k.toBytes()[0])).toEqual([12,54,61,32])
  expect(room).toMatchObject({stake:[2n**63n + 7n,31n], createdAt:1234, phase:2, settled:false})
  expect(room.game).toMatchObject({
    phase:2, round:1, startSlot:1122, lastTime:1532, score:[1,0], count:[40,2,0,0],
    stale:[0,1,0,0], winners:[1,0,0,0], tickCount:61, invalidReason:0
  })
  expect(room.game.open[1][0]).toBe(2n**55n+1n)
  expect(room.game.samples[1].slice(0,2)).toEqual([-353,453])
  expect(room.game.lines[0]).toEqual([-1,3])
  expect(room.game.hits[0]).toEqual([true,false])
  expect(room.game.freshBits.at(-1)).toBe(22)
})

test('refuses unrelated, truncated and out-of-range room accounts', () => {
  const bytes = new Uint8Array(1134)
  bytes[224] = 10
  expect(()=>decodeRoom(bytes)).toThrow()
  bytes.set([156,199,67,27,222,23,185,94])
  expect(()=>decodeRoom(bytes.slice(0,-1))).toThrow()
  expect(decodeRoom(bytes).phase).toBe(10)
  bytes[393] = 41
  expect(()=>decodeRoom(bytes)).toThrow()
})
