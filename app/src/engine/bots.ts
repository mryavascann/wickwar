const touchPercent = [100, 60, 40, 20]
const temperature = 0.1

export function rate(line: number): number {
  return touchPercent[Math.abs(line)] / 100
}

export function pick(available: number[], diff: number, random?: () => number): number {
  if (available.length === 0) throw new RangeError('No available line')

  // Keep values in whole units so mathematically equal scores stay tied.
  const riskTenths = diff > 0 ? 2 : diff < 0 ? 10 : 5
  const values = available.map((line) => {
    const distance = Math.abs(line)
    return touchPercent[distance] * (10 + riskTenths * distance)
  })
  const best = Math.max(...values)
  if (!random) return available[values.indexOf(best)]

  const weights = values.map((value) => Math.exp((value - best) / (1000 * temperature)))
  let target = random() * weights.reduce((total, weight) => total + weight, 0)
  for (const [index, weight] of weights.entries()) {
    target -= weight
    if (target < 0) return available[index]
  }
  return available[available.length - 1]
}

export function seeded(seed: number): () => number {
  // Mulberry32
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}
