export const lines = [-3, -2, -1, 0, 1, 2, 3]

export type Round = {
  a: number
  b: number
  hitA: boolean
  hitB: boolean
  winner: number
}

function hits(line: number, up: number, down: number, q: number[]): boolean {
  if (line === 0) return true
  const travel = line > 0 ? up : down
  return travel >= q[Math.abs(line) - 1]
}

export function play(history: Round[], a: number, b: number, path: number[], q: number[]): Round {
  if (!lines.includes(a) || !lines.includes(b)) throw new RangeError('Invalid line')
  if (history.some((round) => round.a === a || round.b === b)) {
    throw new RangeError('Line already used')
  }
  if (outcome(history) !== null) throw new RangeError('Match already finished')

  const up = Math.trunc(Math.max(0, ...path))
  const down = Math.trunc(-Math.min(0, ...path))
  const hitA = hits(a, up, down, q)
  const hitB = hits(b, up, down, q)
  const winner = hitA && hitB
    ? Math.sign(Math.abs(a) - Math.abs(b))
    : Number(hitA) - Number(hitB)

  return { a, b, hitA, hitB, winner }
}

export function score(history: Round[]): [number, number] {
  let pointsA = 0
  let pointsB = 0
  for (const round of history) {
    if (round.winner === 1) pointsA++
    if (round.winner === -1) pointsB++
  }
  return [pointsA, pointsB]
}

export function outcome(history: Round[]): number | null {
  if (history.length < 3) return null
  const [pointsA, pointsB] = score(history)
  if (pointsA !== pointsB) return Math.sign(pointsA - pointsB)
  if (history.length === 3) return null

  // The reference counts regular rounds for this tiebreaker. A tied extra
  // round contributes equal distances anyway.
  let distanceDifference = 0
  for (const { a, b, hitA, hitB } of history.slice(0, 3)) {
    if (hitA) distanceDifference += Math.abs(a)
    if (hitB) distanceDifference -= Math.abs(b)
  }
  return Math.sign(distanceDifference)
}
