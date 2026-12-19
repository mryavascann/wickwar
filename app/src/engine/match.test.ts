import { expect, test } from 'vitest'
import { start, advance, choose, remaining, pathFor, retry } from './match'
import { outcome, score } from './rules'
import { pick, seeded } from './bots'
import recordings from '../data/replays.json'

test('selection locks, candle reveals, used lines stay spent, retry keeps the path', () => {
  let game = choose(start(recordings[0], 42), 3)
  expect(advance(game, 3999).phase).toBe('pick')
  game = advance(game, 4000)
  expect(game.phase).toBe('candle')
  expect(choose(game, 1)).toBe(game)
  expect(pathFor(game)[0]).toBe(0)
  expect(pathFor(game)).toHaveLength(41)
  game = advance(game, 20000)
  expect(game.phase).toBe('reveal')
  expect(game.history[0].a).toBe(3)
  game = advance(game, 2000)
  expect(choose(game, 3)).toBe(game)
  game = advance(game, 78000)
  expect(game.phase).toBe('done')
  expect(game.history.length).toBe(score(game.history.slice(0,3))[0] === score(game.history.slice(0,3))[1] ? 4 : 3)
  const redo = retry(game)
  expect(pathFor(redo)).toEqual(pathFor(game))
  expect(choose(redo, game.line!)).toBe(redo)
  const next = advance(redo, 26000)
  expect(next.phase).toBe('done')
  expect(next.line).not.toBe(game.line)
  expect(next.bot).toBe(game.bot)
  expect(next.history.slice(0,-1)).toEqual(game.history.slice(0,-1))
})

test('10,000 seeded bot matches', () => {
  const rng = seeded(20261219)
  const totals = { overtime:0, draws:0, a:0, b:0 }
  for (let i=0;i<10000;i++) {
    let g = start(recordings[Math.floor(rng()*recordings.length)],i+1)
    for(let n=0;n<4 && g.phase!=='done';n++){
      const [a,b] = score(g.history)
      g = advance(choose(g,pick(remaining(g),a-b,rng)),26000)
    }
    const result = outcome(g.history)
    const [a,b] = score(g.history.slice(0,3))
    if(g.phase!=='done' || result===null || ![-1,0,1].includes(result)
       || g.history.length!==(a===b?4:3)
       || g.history.some(r=>![r.a,r.b].every(v=>Number.isInteger(v)&&Math.abs(v)<=3))
       || new Set(g.history.map(r=>r.a)).size!==g.history.length
       || new Set(g.history.map(r=>r.b)).size!==g.history.length)
      throw Error('Invalid match '+i)
    if(g.history.length===4) totals.overtime++
    totals[result===0?'draws':result===1?'a':'b']++
  }
  console.log(totals)
  expect(totals).toEqual({overtime:2602, draws:877, a:4520, b:4603})
  expect(totals.a+totals.b+totals.draws).toBe(10000)
},20000)
