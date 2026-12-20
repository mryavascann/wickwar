import { expect, test } from 'vitest'
import { lines } from '../engine/rules'
import { clips, sample } from '../scene/timeline'
import { battle } from './battle'

test('each winner uses their own line, with the player dodged on a tie',()=>{
  const round = {a:-2,b:1,hitA:true,hitB:true,winner:1}
  expect(battle('BONK',round)).toMatchObject({move:'dig-strike',idle:false,miss:false})
  expect(battle('BONK',{...round,winner:-1,hitA:false})).toMatchObject({move:'pengu-counter-1',miss:false})
  expect(battle('PENGU',{...round,b:2,winner:0})).toMatchObject({move:'frost-spikes',miss:true})
  expect(battle('PENGU',{...round,winner:-1,hitA:false})).toMatchObject({move:'bonk-counter-1',miss:false})
  expect(battle('BONK')).toMatchObject({move:'moon-bonk',idle:true,miss:false})
})

for (const side of ['BONK', 'PENGU'] as const) {
  const player = side.toLowerCase()
  const rival = side === 'BONK' ? 'pengu' : 'bonk'
  test.each(lines)(side + ' stays in the foreground on line %i', line => {
    const other = line === 0 ? 1 : 0
    const round = { a: line, b: other, hitA: true, hitB: line !== 0, winner: 1 }
    const win = battle(side, round)
    expect(clips[win.move]).toMatchObject({ attacker: player, line, counter: false })
    expect(battle(side, { ...round, b: -line, hitB: true, winner: 0 }))
      .toEqual({ move: win.move, miss: true, idle: false })

    const loss = battle(side, { a: other, b: line, hitA: line !== 0, hitB: true, winner: -1 })
    expect(loss).toMatchObject({ miss: false, idle: false })
    const clip = clips[loss.move]
    expect(clip).toMatchObject({ attacker: rival, defender: player, line, counter: true })
    const { a, b } = sample(clip, 0)
    expect(b.ground[1]).toBeGreaterThan(a.ground[1])
    expect(b.height).toBeGreaterThan(a.height)
  })
}
