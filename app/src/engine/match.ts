import { lines, outcome, play, score, type Round } from './rules'
import { pick, seeded } from './bots'
import {byName, pairLines, playable, type Side} from '../coins'

type Character = Lowercase<Side>
export type Recording = Partial<Record<Character,number[]>> & {source:string, start:number}

export function opponentFor(side:Side, random=Math.random):Side {
  const others=playable.filter(c=>c.name!==side)
  return others[Math.floor(random()*others.length)].name
}

export function recordingFor(tapes:Recording[], side:Side, rival:Side, random=Math.random) {
  const a=byName(side).character, b=byName(rival).character
  const eligible=tapes.filter(t=>t[a] && t[b])
  if(!eligible.length) throw Error('No recording for this pair')
  return eligible[Math.floor(random()*eligible.length)]
}

export const duration = {pick:10000, candle:20000, reveal:2000, done:0}
export type Match = {
  prices: [number[],number[]]
  pair: string
  thresholds: number[]
  seed: number
  history: Round[]
  phase: keyof typeof duration
  elapsed: number
  line: number | null
  bot: number | null
  excluded?: number
}

export function start(recording:Recording, seed:number, side:Side, rival:Side):Match {
  const [a,b]=[byName(side),byName(rival)].sort((x,y)=>x.index-y.index)
  const first=recording[a.character], second=recording[b.character]
  if(!first || !second) throw Error('Missing pair prices')
  return {prices:[first,second], pair:a.name+' / '+b.name, thresholds:pairLines(a.index,b.index),
    seed, history:[], phase:'pick', elapsed:0, line:null, bot:null}
}

function nextPick(g:Match, history:Round[]):Match {
  return {...g,history,phase:'pick',elapsed:0,line:null,bot:null,excluded:undefined}
}

export function roundIndex(g:Match) {
  return g.history.length - Number(g.phase==='done' || g.phase==='reveal')
}

export function pathFor(g:Match) {
  const [a,b] = g.prices
  // Each recorded round starts with eight half-second samples, independent of the UI clock.
  const first = 48 * roundIndex(g) + 8
  // Match Rust's signed integer division, including exact threshold touches.
  const a0 = BigInt(a[first])
  const b0 = BigInt(b[first])
  return Array.from({length:41}, (_,i)=>{
    const current = BigInt(a[first+i]) * b0
    const base = a0 * BigInt(b[first+i])
    return Number((current - base) * 1_000_000n / base)
  })
}

export function remaining(g:Match) {
  return lines.filter(d=>d!==g.excluded && !g.history.some(r=>r.a===d))
}

export function choose(g:Match, line:number):Match {
  return g.phase==='pick' && remaining(g).includes(line) ? {...g,line} : g
}

export function suggested(g:Match) {
  const [a,b] = score(g.history)
  return pick(remaining(g),a-b)
}

function transition(g:Match):Match {
  const history = g.history
  switch(g.phase) {
    case 'pick': {
      const [a,b] = score(history)
      const available = lines.filter(d=>!history.some(r=>r.b===d))
      const bot = g.bot ?? pick(available,b-a,seeded(g.seed+history.length))
      return {...g, phase:'candle', elapsed:0, line:g.line ?? suggested(g), bot}
    }
    case 'candle': {
      const round = play(history,g.line!,g.bot!,pathFor(g),g.thresholds)
      return {...g, phase:'reveal', elapsed:0, history:[...history,round]}
    }
    case 'reveal':
      return outcome(history)===null
        ? nextPick(g,history)
        : {...g, phase:'done', elapsed:0}
    case 'done': return g
  }
}

export function advance(game:Match, ms:number):Match {
  let g = game
  while (g.phase!=='done' && ms>0) {
    const left = duration[g.phase]-g.elapsed
    if (ms<left) return {...g,elapsed:g.elapsed+ms}
    ms -= left
    g = transition(g)
  }
  return g
}

export function retry(g:Match):Match {
  if (g.phase!=='done') return g
  return {...nextPick(g,g.history.slice(0,-1)),bot:g.bot,excluded:g.line!}
}
