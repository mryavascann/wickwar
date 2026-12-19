import { expect, test } from 'vitest'
import { battle } from './battle'

test('each winner uses their own line, with the player dodged on a tie',()=>{
  const round = {a:-2,b:1,hitA:true,hitB:true,winner:1}
  expect(battle('BONK',round)).toMatchObject({move:'dig-strike',idle:false,miss:false})
  expect(battle('BONK',{...round,winner:-1,hitA:false})).toMatchObject({move:'icicle-hop',miss:false})
  expect(battle('PENGU',{...round,b:2,winner:0})).toMatchObject({move:'frost-spikes',miss:true})
  expect(battle('PENGU',{...round,winner:-1,hitA:false})).toMatchObject({move:'pup-leap',miss:false})
  expect(battle('BONK')).toMatchObject({move:'moon-bonk',idle:true,miss:false})
})
