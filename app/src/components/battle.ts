import type { Round } from '../engine/rules'
import { clips } from '../scene/timeline'
import type { Side } from './Fighter'

export function battle(side:Side, round?:Round) {
  const rivalWins = round?.winner === -1
  const attacker = rivalWins ? (side === 'BONK' ? 'PENGU' : 'BONK') : side
  const line = round ? (rivalWins ? round.b : round.a) : 3
  const clip = Object.values(clips).find(c =>
    c.attacker === attacker.toLowerCase() && c.line === line && c.counter === rivalWins)!
  return {move:clip.move, miss:round?.winner === 0, idle:!round}
}
