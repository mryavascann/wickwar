import { expect, test } from 'vitest'
import { playable, pairLines } from "../coins"
import { opponentFor, recordingFor, start, advance, choose, remaining, pathFor, retry, suggested, duration } from './match'
import { outcome, score } from './rules'
import { pick, seeded } from './bots'
import recordings from '../data/replays.json'

const roundMs = duration.pick + duration.candle + duration.reveal

test('no manual pick locks the suggestion after ten seconds',()=>{
  const game=start(recordings[0],42,'BONK','PENGU')
  expect(advance(game,9999)).toMatchObject({phase:'pick',line:null})
  expect(advance(game,10000)).toMatchObject({phase:'candle',line:suggested(game)})
})

test('selection locks, candle reveals, used lines stay spent, retry keeps the path', () => {
  let game = choose(start(recordings[0], 42,"BONK","PENGU"), 3)
  expect(advance(game, 9999).phase).toBe('pick')
  game = advance(game, 10000)
  expect(game.phase).toBe('candle')
  expect(choose(game, 1)).toBe(game)
  expect(pathFor(game)[0]).toBe(0)
  expect(pathFor(game)).toHaveLength(41)
  game = advance(game, 20000)
  expect(game.phase).toBe('reveal')
  expect(game.history[0].a).toBe(3)
  game = advance(game, 2000)
  expect(choose(game, 3)).toBe(game)
  game = advance(game, 3*roundMs)
  expect(game.phase).toBe('done')
  expect(game.history.length).toBe(score(game.history.slice(0,3))[0] === score(game.history.slice(0,3))[1] ? 4 : 3)
  const redo = retry(game)
  expect(pathFor(redo)).toEqual(pathFor(game))
  expect(choose(redo, game.line!)).toBe(redo)
  const next = advance(redo, roundMs)
  expect(next.phase).toBe('done')
  expect(next.line).not.toBe(game.line)
  expect(next.bot).toBe(game.bot)
  expect(next.history.slice(0,-1)).toEqual(game.history.slice(0,-1))
})

test('10,000 seeded bot matches', () => {
  const original = recordings.filter(r=>!("wif" in r))
  const rng = seeded(20261219)
  const totals = { overtime:0, draws:0, a:0, b:0 }
  for (let i=0;i<10000;i++) {
    let g = start(original[Math.floor(rng()*original.length)],i+1,"BONK","PENGU")
    for(let n=0;n<4 && g.phase!=='done';n++){
      const [a,b] = score(g.history)
      g = advance(choose(g,pick(remaining(g),a-b,rng)),roundMs)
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

test('each fighter can face exactly the five others',()=>{
  for(const {name} of playable){
    const opponents=Array.from({length:5},(_,i)=>opponentFor(name,()=>i/5))
    expect(opponents).toEqual(playable.map(c=>c.name).filter(s=>s!==name))
  }
})

const pairs=playable.flatMap(a=>playable.slice(a.index+1).map(b=>[a,b] as const))
test.each(pairs)('plays $0.name against $1.name through retry',(a,b)=>{
  const tape=recordingFor(recordings,b.name,a.name,()=>0)
  const game=start(tape,42,b.name,a.name)
  expect(game.pair).toBe(a.name+' / '+b.name)
  expect(game.thresholds).toEqual(pairLines(a.index,b.index))
  expect(pathFor(game)).toHaveLength(41)
  const done=advance(game,4*roundMs)
  expect(done.phase).toBe('done')
  expect(pathFor(retry(done))).toEqual(pathFor(done))
})

test('WIF / POPCAT rises by 100 ppm even when the player is POPCAT',()=>{
  const wif=Array(200).fill(10000),popcat=Array(200).fill(300)
  wif[9]=10001
  const game=start({wif,popcat,source:'fixture',start:0},1,'POPCAT','WIF')
  expect(pathFor(game)[1]).toBe(100)
  expect(advance(choose(game,1),duration.pick+duration.candle).history[0].hitA).toBe(true)
  expect(()=>start(recordings[0],1,'BONK','WIF')).toThrow()
})
