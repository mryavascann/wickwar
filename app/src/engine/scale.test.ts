import { expect, test } from 'vitest'
import { pairLines } from '../coins'
import { priceY } from './scale'

test.each([[0,5],[1,4],[2,3]])('pair %i-%i maps prices linearly between equally spaced levels',(a,b)=>{
  const q = pairLines(a,b)
  const peak = q[2]+200
  const y = (ppm:number)=>priceY(ppm,q,peak)
  const levels = [-q[2],-q[1],-q[0],0,...q]
  levels.forEach((ppm,i)=>{
    expect(y(ppm)).toBeCloseTo(88-i*38/3)
    if(i) expect(y((levels[i-1]+ppm)/2)).toBeCloseTo(88-(i-.5)*38/3)
  })
  expect(y(peak-100)).toBe(7)
  expect(y(peak)).toBe(2)
  expect(y(-peak)).toBe(98)
  // A higher price must always move up on the inverted SVG axis.
  for(let ppm=-peak;ppm<peak;ppm++) expect(y(ppm+1)).toBeLessThan(y(ppm))
})
