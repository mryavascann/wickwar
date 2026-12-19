import {expect,it} from 'vitest'
import {motion, frameAt, noise, effects} from './effects'

it('uses the 60 Hz clock across dropped frames and loops',()=>{
  expect(frameAt(1600,252,false)).toBe(96)
  expect(frameAt(4200,252,true)).toBe(0)
  expect(frameAt(4700,252,false)).toBe(251)
})
it('matches semi-implicit particle steps, including drag',()=>{
  let v=40, x=0
  for(let i=0;i<32;i++){
    expect(motion(i,40,380,1.6)).toBeCloseTo(x,6)
    v=(v+380/60)*(1-1.6/60)
    x+=v/60
  }
  expect(motion(2,0,2400)).toBeCloseTo(2)
  expect(noise(11)).toEqual(noise(11))
})
it('keeps the street intact on a miss and limits blur to the dive',()=>{
  const events={sign:14,glass:8,flicker:80,speed:66}
  expect(effects(132,-1,84,96,events,true).sign).toBe(0)
  expect(effects(132,14,84,96,events,true).sign).toBe(.55)
  expect(effects(95,-1,84,96,events,true).zoom).toBeGreaterThan(0)
  expect(effects(95,-1,84,96,events,false).zoom).toBe(0)
  expect(effects(96,-1,84,96,events,true).zoom).toBe(0)
})
