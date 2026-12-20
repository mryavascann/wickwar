import type { Round } from '../engine/rules'
import type { Side } from './Fighter'

const line = (n:number) => n < 0 ? '−'+Math.abs(n) : n > 0 ? '+'+n : '0'

export function roundCall({a,b,hitA,hitB,winner}:Round, self:Side, rival:Side) {
  if (winner === 0) {
    const detail = !hitA && !hitB ? 'Both missed'
      : a === b ? `Both hit ${line(a)}`
      : `${line(a)} and ${line(b)} · same distance`
    return {coin:null, title:'DRAW', detail}
  }
  const [coin, other, best, lost] = winner === 1
    ? [self, rival, a, b] as const
    : [rival, self, b, a] as const
  const detail = hitA && hitB
    ? `${line(best)} beats ${line(lost)} · farther from the open`
    : `${line(best)} hit · ${other} missed`
  return {coin, title:`${coin} TAKES THE ROUND`, detail}
}
