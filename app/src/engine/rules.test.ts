import { describe, expect, it } from 'vitest'
import { lines, outcome, play, score } from './rules'

const q = [1, 2, 3]

describe('round rules', () => {
  it('has seven lines from -3 to +3', () => {
    expect(lines).toEqual([-3, -2, -1, 0, 1, 2, 3])
  })

  it.each([
    [0, 3, [0], true, false, 1],
    [0, 0, [0], true, true, 0],
    [0, 1, [0, 1], true, true, -1],
    [0, -1, [0, -1], true, true, -1],
    [1, 3, [0, 1], true, false, 1],
    [1, -3, [0, -3], false, true, -1],
    [3, -3, [0, 2, -2], false, false, 0],
    [1, -1, [0, 1, -1, 0], true, true, 0],
    [2, -1, [0, 2, -1], true, true, 1],
    [1, -2, [0, 1, -2], true, true, -1],
    [2, -2, [0, 1.99, -1.99], false, false, 0],
    [-3, 3, [0, 3, -3, 0], true, true, 0],
  ] as const)('resolves A %i and B %i on %j', (a, b, path, hitA, hitB, winner) => {
    expect(play([], a, b, [...path], q)).toEqual({ a, b, hitA, hitB, winner })
  })

  it('burns a missed line for its owner only', () => {
    const history = [play([], 3, -3, [0], q)]
    expect(() => play(history, 3, 0, [0], q)).toThrow()
    expect(() => play(history, 0, -3, [0], q)).toThrow()
    expect(play(history, -3, 3, [0], q).winner).toBe(0)
  })

  it('burns zero after one use', () => {
    const history = [play([], 0, 0, [0], q)]
    expect(() => play(history, 0, 1, [0], q)).toThrow()
    expect(() => play(history, 1, 0, [0], q)).toThrow()
  })

  it.each([4, -4, 1.5, NaN])('rejects invalid line %s', (line) => {
    expect(() => play([], line, 0, [0], q)).toThrow()
    expect(() => play([], 0, line, [0], q)).toThrow()
  })
})

describe('match rules', () => {
  const first = play([], 2, 1, [0, 2], q)
  const second = play([first], -1, -1, [0], q)
  const third = play([first, second], 3, -2, [0, -2], q)
  const tied = [first, second, third]

  it('plays all three regular rounds', () => {
    expect(outcome([])).toBeNull()
    expect(outcome([first, second])).toBeNull()
    const final = [first, second, play([first, second], 3, -2, [0], q)]
    expect(score(final)).toEqual([1, 0])
    expect(outcome(final)).toBe(1)
  })

  it('plays one extra round when regular scores tie', () => {
    expect(score(tied)).toEqual([1, 1])
    expect(outcome(tied)).toBeNull()
    const final = [...tied, play(tied, 1, 0, [0], q)]
    expect(score(final)).toEqual([1, 2])
    expect(outcome(final)).toBe(-1)
  })

  it('counts the distance of every regular-round hit when extra time ties', () => {
    const final = [...tied, play(tied, 0, 0, [0], q)]
    expect(score(final)).toEqual([1, 1])
    expect(outcome(final)).toBe(-1)
  })

  it('returns a draw when points and hit distances tie', () => {
    const opening = play([], 2, 3, [0, 2], q)
    const drawn = [opening, second, play([opening, second], 3, -2, [0, -2], q)]
    expect(outcome([...drawn, play(drawn, 0, 0, [0], q)])).toBe(0)
  })
})
