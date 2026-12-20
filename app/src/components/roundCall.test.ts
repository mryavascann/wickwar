import { expect, it } from 'vitest'
import { roundCall } from './roundCall'

it.each([
  [2, -3, true, false, 1, 'BONK', '+2 hit · PENGU missed'],
  [3, 1, true, true, 1, 'BONK', '+3 beats +1 · farther from the open'],
  [2, -1, false, true, -1, 'PENGU', '−1 hit · BONK missed'],
  [0, 2, true, true, -1, 'PENGU', '+2 beats 0 · farther from the open'],
  [3, -2, false, false, 0, null, 'Both missed'],
  [2, 2, true, true, 0, null, 'Both hit +2'],
  [2, -2, true, true, 0, null, '+2 and −2 · same distance'],
] as const)('calls %i vs %i', (a,b,hitA,hitB,winner,coin,detail) => {
  expect(roundCall({a,b,hitA,hitB,winner}, 'BONK', 'PENGU')).toEqual({
    coin, title: coin ? `${coin} TAKES THE ROUND` : 'DRAW', detail
  })
})
