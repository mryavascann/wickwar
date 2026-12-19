import { describe, expect, it } from 'vitest'
import { pick, rate, seeded } from './bots'
import { lines } from './rules'

describe('line policy', () => {
  it('uses the same touch rates for both signs', () => {
    expect(lines.map(rate)).toEqual([0.2, 0.4, 0.6, 1, 0.6, 0.4, 0.2])
  })

  it('adjusts risk for the score difference using available lines', () => {
    expect(pick([0, 1, 2, 3], 1)).toBe(0)
    expect(pick([1, 2, 3], 0)).toBe(1)
    expect(pick([2, 3], -1)).toBe(2)
    expect(pick([0, 1, 2, 3], -1)).toBe(1)
  })

  it('uses softmax weights to draw from the remaining lines', () => {
    expect(pick([1, 3], 0, () => 0.97)).toBe(1)
    expect(pick([1, 3], 0, () => 0.99)).toBe(3)
    expect(pick([-2], 0, () => 0)).toBe(-2)
  })

  it('rejects an empty set of remaining lines', () => {
    expect(() => pick([], 0)).toThrow()
  })
})

describe('seeded random generator', () => {
  it('repeats a sequence for the same seed and samples in [0, 1)', () => {
    const samples = (seed: number) => Array.from({ length: 20 }, seeded(seed))
    const sequence = samples(0)
    expect(sequence).toEqual(samples(0))
    expect(sequence).not.toEqual(samples(1))
    expect(sequence.every((value) => value >= 0 && value < 1)).toBe(true)
  })
})
