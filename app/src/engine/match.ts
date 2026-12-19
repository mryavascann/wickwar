import { lines, outcome, play, score, type Round } from './rules'
import { pick, seeded } from './bots'
import q from '../data/lines.json'

type Recording = {bonk:number[], pengu:number[], source:string, start:number}
export const duration = {pick:4000, candle:20000, reveal:2000, done:0}
export type Match = {
  recording: Recording
  seed: number
  history: Round[]
  phase: keyof typeof duration
  elapsed: number
  line: number | null
  bot: number | null
  excluded?: number
}

export function start(recording:Recording, seed:number):Match {
  return { recording, seed, history:[], phase:'pick', elapsed:0, line:null, bot:null }
}

export function roundIndex(g:Match) {
  return g.history.length - Number(g.phase==='done' || g.phase==='reveal')
}

export function pathFor(g:Match) {
  const {bonk,pengu} = g.recording
  // Four seconds for picks before each candle. Reveals pause the tape.
  const first = 48 * roundIndex(g) + 8
  const log = (i:number) => Math.log(bonk[i]/pengu[i])
  const open = log(first)
  return Array.from({length:41}, (_,i)=>log(first+i)-open)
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
      const round = play(history,g.line!,g.bot!,pathFor(g),q)
      return {...g, phase:'reveal', elapsed:0, history:[...history,round]}
    }
    case 'reveal':
      return outcome(history)===null
        ? {...start(g.recording,g.seed),history}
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
  return {...start(g.recording,g.seed),history:g.history.slice(0,-1),bot:g.bot,excluded:g.line!}
}
