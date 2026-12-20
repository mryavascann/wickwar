// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import {playerView} from './playerView'
import { suggested, start, type Match } from '../engine/match'
import { Chart } from './Chart'

function render(phase:Match['phase'],elapsed=0) {
  const bonk = Array(49).fill(1_000_000)
  const mew = bonk.slice()
  bonk[9]+=523
  bonk[10]-=286
  bonk[48]+=1046
  const game = start({bonk,mew,source:'test',start:0},1,'BONK','MEW')
  if(phase==='reveal') game.history.push({a:3,b:0,hitA:true,hitB:true,winner:1})
  document.body.innerHTML=renderToStaticMarkup(
    <Chart view={playerView('BONK','MEW')} game={{...game,phase,elapsed}} selected={null} onPick={()=>{}}/>)
}

test('the trial draws only the visible candle samples and keeps the final candle at reveal',()=>{
  render('pick')
  expect(document.querySelector('rect')).toBeNull()
  render('candle')
  expect(document.querySelector('rect')?.getAttribute('fill')).toBe('#c1fc63')
  render('candle',1000)
  const wick = document.querySelector('line')!
  const body = document.querySelector('rect')!
  expect(wick.getAttribute('stroke')).toBe('#ff9976')
  expect(Number(wick.getAttribute('y1'))).toBe(12)
  expect(Number(wick.getAttribute('y2'))).toBeCloseTo(50+76/3)
  expect(body.getAttribute('fill')).toBe('#ff9976')
  expect(Number(body.getAttribute('y'))).toBe(50)
  expect(Number(body.getAttribute('height'))).toBeCloseTo(76/3)
  render('reveal')
  expect(document.querySelector('rect')?.getAttribute('fill')).toBe('#c1fc63')
  expect(document.querySelector('rect')?.getAttribute('y')).toBe('2')
  expect(document.querySelector('rect')?.getAttribute('height')).toBe('48')
})

test('the trial mirrors the tape, auto pick and unavailable lines without changing the match',()=>{
  const bonk=Array(49).fill(1000000),popcat=bonk.slice()
  bonk[9]-=500
  const game=start({bonk,popcat,source:'test',start:0},1,'POPCAT','BONK')
  const view=playerView('POPCAT','BONK')
  game.excluded=0
  const auto=suggested(game)
  expect(auto).toBe(-1)
  document.body.innerHTML=renderToStaticMarkup(
    <Chart view={view} game={{...game,phase:'candle',elapsed:500}} selected={auto} onPick={()=>{}}/>)
  expect(document.querySelector('svg')?.getAttribute('aria-label')).toContain('POPCAT / BONK')
  expect(document.querySelector('rect')?.getAttribute('fill')).toBe('#c1fc63')
  expect(document.querySelector('.active b')?.textContent).toBe('+1')
  expect(document.querySelector('.spent b')?.textContent).toBe('0')
  expect(game.pair).toBe('BONK / POPCAT')
  expect(view.convert(1)).toBe(-1)
})
