import { describe, expect, it } from 'vitest'
import { statSync } from 'node:fs'
import table from '../data/lines.json'
const lines=table['0-1']
import replays from '../data/replays.json'
import { candleExtrema, extractReplays, fitThresholds, gridOracle, gridTicks } from './calibrate'

describe('calibration', () => {
  it('samples the common half-second grid using the latest observation at or before each point', () => {
    expect(gridOracle({
      BONK: [[0, 20], [0.5, 22], [1.4, 28], [2, 30]],
      PENGU: [[0.2, 10], [0.9, 11], [2, 12]],
    })).toEqual({ start: 0.5, bonk: [22, 22, 28, 30], pengu: [10, 11, 11, 12] })
  })

  it('uses both half-second samples in each second and fills a missing sequence number', () => {
    expect(gridTicks([
      { sequence: 10, unixTimestamp: 100, bonkPrice: 20, penguPrice: 10 },
      { sequence: 11, unixTimestamp: 100, bonkPrice: 21, penguPrice: 10 },
      { sequence: 13, unixTimestamp: 101, bonkPrice: 23, penguPrice: 12 },
    ])).toEqual({ start: 100, bonk: [20, 21, 21, 23], pengu: [10, 10, 10, 12] })
  })

  it('includes the closing sample and pools both directions for every possible candle start', () => {
    const bonk = [100, ...Array<number>(39).fill(100), 200, 50]
    const pengu = Array<number>(42).fill(100)
    const values = candleExtrema([{ start: 0, bonk, pengu }])
    expect(values).toHaveLength(4)
    for (const [index, expected] of [Math.LN2, 0, Math.LN2, Math.LN2].entries()) {
      expect(values[index]).toBeCloseTo(expected)
    }
    expect(candleExtrema([
      { start: 0, bonk: bonk.slice(0, 21), pengu: pengu.slice(0, 21) },
      { start: 30, bonk: bonk.slice(21), pengu: pengu.slice(21) },
    ])).toEqual([])
  })

  it('matches the requested touch rates within one percentage point', () => {
    const extrema = Array.from({ length: 1000 }, (_, index) => index / 100000)
    const result = fitThresholds(extrema)
    for (const [index, target] of [0.6, 0.4, 0.2].entries()) {
      const touches = extrema.filter((value) => value >= result[index]!).length
      expect(Math.abs(touches / extrema.length - target)).toBeLessThanOrEqual(0.01)
    }
    const interpolated = fitThresholds([0, 10, 20, 30])
    for (const [index, expected] of [12, 18, 24].entries()) {
      expect(interpolated[index]).toBeCloseTo(expected)
    }
  })

  it('discards still recordings and preserves fixed, nonoverlapping windows', () => {
    const bonk = [...Array<number>(200).fill(20), ...Array.from({ length: 401 }, (_, n) => 20 + n)]
    const pengu = Array<number>(601).fill(10)
    const result = extractReplays({ source: 'example', start: 1, bonk, pengu })
    expect(result.map((replay) => [replay.start, replay.bonk.length, replay.pengu.length]))
      .toEqual([[101, 200, 200], [201, 200, 200]])
    expect(result[0]?.bonk.at(-1)).toBe(219)
    expect(result[1]?.bonk[0]).toBe(220)
  })

  it('ships ascending positive thresholds and at least 30 active replays under 600 KB', () => {
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBeGreaterThan(0)
    expect(lines[1]).toBeGreaterThan(lines[0]!)
    expect(lines[2]).toBeGreaterThan(lines[1]!)
    expect(replays.length).toBeGreaterThanOrEqual(30)
    expect(statSync(new URL('../data/replays.json', import.meta.url)).size).toBeLessThan(600000)
    const lastStart = new Map<string, number>()
    for (const { source, start, bonk, pengu } of replays) {
      expect(start - (lastStart.get(source) ?? -Infinity)).toBeGreaterThanOrEqual(100)
      lastStart.set(source, start)
      expect(bonk).toHaveLength(200)
      expect(pengu).toHaveLength(200)
      expect([...bonk, ...pengu].every((price) => Number.isSafeInteger(price) && price > 0)).toBe(true)
      expect(bonk.some((price) => price !== bonk[0]) || pengu.some((price) => price !== pengu[0])).toBe(true)
    }
  })

  it('keeps the original pair and ships active six-coin recordings from both TEE windows', () => {
    const characters = ['bonk', 'pengu', 'wif', 'popcat', 'fartcoin', 'mew']
    expect(replays.filter(r => !('wif' in r))).toHaveLength(33)
    for (const source of ['tee-1220-1437', 'tee-1220-1634']) {
      const window = replays.filter(r => r.source === source)
      expect(window.length).toBeGreaterThan(0)
      for (const { start, source: _, ...prices } of window) {
        expect(Number.isInteger(start * 2)).toBe(true)
        expect(Object.keys(prices).sort()).toEqual([...characters].sort())
        for (const series of Object.values(prices)) {
          expect(series).toHaveLength(200)
          expect(series.every((p: number) => Number.isSafeInteger(p) && p > 0)).toBe(true)
          expect(new Set(series).size).toBeGreaterThan(1)
        }
      }
    }
  })
})
