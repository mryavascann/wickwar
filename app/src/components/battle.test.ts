import { expect, test } from 'vitest'
import { lines } from '../engine/rules'
import { playable } from '../coins'
import { clips, sample, sheetsFor } from '../scene/timeline'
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

test('every live pair uses the room opponent on all seven attacks and counters',()=>{
  for(const player of playable) for(const rival of playable){
    if(player===rival) continue
    for(const line of lines) for(const counter of [false,true]){
      const other=line===0?1:0
      const round={a:counter?other:line,b:counter?line:other,hitA:!counter,hitB:counter,winner:counter?-1:1}
      const shot=battle(player.name,round,rival.name)
      const attacker=counter?rival:player
      expect({...clips[shot.move],defender:shot.defender??clips[shot.move].defender}).toMatchObject({
        attacker:attacker.character,defender:(counter?player:rival).character,line,counter,
        move:counter?attacker.character+'-counter-'+line:attacker.moves[3-line]
      })
    }
  }
})

test('POPCAT fights WIF with the selected move and reacts to WIF counters',()=>{
  const round={a:-2,b:2,hitA:true,hitB:false,winner:1}
  const win=battle('POPCAT',round,'WIF')
  expect(win).toMatchObject({move:'echo-quake',defender:'wif'})
  expect(sheetsFor({...clips[win.move],...win})).toEqual(['popcat/echo-quake','wif/react-front'])
  const loss=battle('POPCAT',{...round,hitA:false,hitB:true,winner:-1},'WIF')
  expect(loss).toMatchObject({move:'wif-counter-2',defender:'popcat'})
  expect(sheetsFor({...clips[loss.move],...loss})).toEqual(['wif/strike-front','popcat/react-back'])
  expect(battle('WIF',undefined,'POPCAT')).toMatchObject({move:'hat-drop',defender:'popcat'})
})

test('MEW and BONK use distinct selection keys for their tail sweeps',()=>{
  const round={a:-1,b:1,hitA:true,hitB:false,winner:1}
  const mew=battle('MEW',round,'FARTCOIN')
  expect(mew.move).toBe('mew/tail-sweep')
  expect(sheetsFor({...clips[mew.move],defender:mew.defender??clips[mew.move].defender})).toEqual(['mew/tail-sweep','fartcoin/react-front'])
  expect(battle('BONK',round,'MEW').move).toBe('tail-sweep')
})
