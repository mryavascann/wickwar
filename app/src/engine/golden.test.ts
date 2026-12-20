import { expect, test } from 'vitest'
import matches from '../../../spec/golden-matches.json'
import table from '../../../spec/lines.json'
import shipped from '../data/lines.json'
import { advance, duration, choose, pathFor, start } from './match'
import { outcome, play, score, type Round } from './rules'

const thresholds=table['0-1']
test('ships the shared ppm thresholds and all reference matches', () => {
  expect(shipped).toEqual(table)
  expect(Object.keys(table)).toHaveLength(15)
  expect(matches).toHaveLength(28)
})

test.each(matches)('$name agrees with Rust after every candle', ({ up, down, candles, expected }) => {
  expect(up).toEqual(thresholds)
  expect(down).toEqual(thresholds)
  const history: Round[] = []
  const sums = [0, 0]
  for (const candle of candles) {
    const { U, D, lines: [a, b] } = candle
    const round = play(history, a, b, [U, -D], thresholds)
    history.push(round)
    expect([round.hitA, round.hitB]).toEqual(candle.hits)
    expect(['B', null, 'A'][round.winner + 1]).toBe(candle.winner)
    expect(score(history)).toEqual(candle.score)
    if (round.hitA) sums[0] += Math.abs(a)
    if (round.hitB) sums[1] += Math.abs(b)
  }
  const result = outcome(history)
  expect({
    score: score(history), sums, overtime: history.length === 4,
    winner: result === null ? null : ['B', 'draw', 'A'][result + 1],
  }).toEqual(expected)
})

test.each(thresholds)('replay truncates both signs toward zero at %i ppm', (limit) => {
  const line = thresholds.indexOf(limit) + 1
  for (const offset of [-1, 0, 1]) {
    const bonk = Array<number>(49).fill(20_000_000)
    const pengu = Array<number>(49).fill(10_000_000)
    for (const i of [9, 48]) {
      pengu[i] /= 2
      bonk[i] = 10_000_000 + (i === 9 ? 1 : -1) * (limit * 10 + offset)
    }
    const game = choose(start({ bonk, pengu, source: 'boundary', start: 0 }, 1, 'BONK', 'PENGU'), line)
    const path = pathFor(game)
    const magnitude = offset < 0 ? limit - 1 : limit
    expect([path[1], path[40]]).toEqual([magnitude, -magnitude])
    const round = advance({ ...game, bot: -line }, duration.pick + duration.candle).history[0]
    expect([round.hitA, round.hitB]).toEqual([offset >= 0, offset >= 0])
  }
})
