import type { Round } from '../engine/rules'
import { clips } from '../scene/timeline'
import {byName,playable,type Side} from '../coins'

export function battle(side:Side, round?:Round, rival:Side=playable.find(c=>c.name!==side)!.name) {
  const rivalWins = round?.winner === -1
  const attacker = rivalWins ? rival : side
  const line = round ? (rivalWins ? round.b : round.a) : 3
  const [move,clip] = Object.entries(clips).find(([,c]) =>
    c.attacker === byName(attacker).character && c.line === line && c.counter === rivalWins)!
  const defender=byName(rivalWins?side:rival).character
  return {...(defender===clip.defender?{}:{defender}),move, miss:round?.winner === 0, idle:!round}
}
