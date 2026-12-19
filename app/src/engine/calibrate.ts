const SAMPLE_SECONDS = 0.5
const CANDLE_STEPS = 20 / SAMPLE_SECONDS
const REPLAY_SAMPLES = 100 / SAMPLE_SECONDS
export const TOUCH_TARGETS = [0.6, 0.4, 0.2] as const

type Observation = readonly [seconds: number, price: number]
type Oracle = { BONK: Observation[]; PENGU: Observation[] }

interface Tick {
  sequence: number
  unixTimestamp: number
  bonkPrice: number
  penguPrice: number
}

interface PriceGrid {
  start: number
  bonk: number[]
  pengu: number[]
}

interface Replay extends PriceGrid {
  source: string
}

export function gridOracle({ BONK, PENGU }: Oracle): PriceGrid {
  const bonk = [...BONK].sort(([left], [right]) => left - right)
  const pengu = [...PENGU].sort(([left], [right]) => left - right)
  const firstBonk = bonk[0]
  const firstPengu = pengu[0]
  const lastBonk = bonk.at(-1)
  const lastPengu = pengu.at(-1)
  if (!firstBonk || !firstPengu || !lastBonk || !lastPengu) {
    throw new Error('Oracle recording must contain both BONK and PENGU')
  }

  const start = Math.ceil(Math.max(firstBonk[0], firstPengu[0]) / SAMPLE_SECONDS) * SAMPLE_SECONDS
  const end = Math.min(lastBonk[0], lastPengu[0])
  const grid: PriceGrid = { start, bonk: [], pengu: [] }
  let bonkIndex = 0
  let penguIndex = 0
  for (let seconds = start; seconds <= end; seconds += SAMPLE_SECONDS) {
    while (bonk[bonkIndex + 1] && bonk[bonkIndex + 1]![0] <= seconds) bonkIndex++
    while (pengu[penguIndex + 1] && pengu[penguIndex + 1]![0] <= seconds) penguIndex++
    grid.bonk.push(bonk[bonkIndex]![1])
    grid.pengu.push(pengu[penguIndex]![1])
  }
  return grid
}

export function gridTicks(ticks: readonly Tick[]): PriceGrid {
  const ordered = [...ticks].sort((left, right) => left.sequence - right.sequence)
  const first = ordered[0]
  const last = ordered.at(-1)
  if (!first || !last) throw new Error('Tick recording must contain at least one tick')

  // unixTimestamp has second precision. The crank sequence preserves the half-second slots.
  const grid: PriceGrid = { start: first.unixTimestamp, bonk: [], pengu: [] }
  let current = first
  let nextIndex = 1
  for (let sequence = first.sequence; sequence <= last.sequence; sequence++) {
    while (ordered[nextIndex] && ordered[nextIndex]!.sequence <= sequence) {
      current = ordered[nextIndex++]!
    }
    grid.bonk.push(current.bonkPrice)
    grid.pengu.push(current.penguPrice)
  }
  return grid
}

export function candleExtrema(grids: readonly PriceGrid[]): number[] {
  const extrema: number[] = []
  for (const { bonk, pengu } of grids) {
    const logRatios = bonk.map((price, index) => Math.log(price / pengu[index]!))
    for (let start = 0; start + CANDLE_STEPS < logRatios.length; start++) {
      const candle = logRatios.slice(start, start + CANDLE_STEPS + 1)
      const open = candle[0]!
      extrema.push(Math.max(...candle) - open, open - Math.min(...candle))
    }
  }
  return extrema
}

export function fitThresholds(extrema: readonly number[]): number[] {
  if (extrema.length === 0) throw new Error('Calibration requires at least one complete candle')
  const sorted = [...extrema].sort((left, right) => left - right)
  return TOUCH_TARGETS.map((target) => {
    const position = (1 - target) * (sorted.length - 1)
    const lower = Math.floor(position)
    const fraction = position - lower
    const low = sorted[lower]!
    const high = sorted[Math.ceil(position)]!
    return low + (high - low) * fraction
  })
}

export function extractReplays({ source, start, bonk, pengu }: Replay): Replay[] {
  const replays: Replay[] = []
  for (let index = 0; index + REPLAY_SAMPLES <= bonk.length; index += REPLAY_SAMPLES) {
    const end = index + REPLAY_SAMPLES
    const bonkWindow = bonk.slice(index, end)
    const penguWindow = pengu.slice(index, end)
    const moved = bonkWindow.some((price) => price !== bonkWindow[0])
      || penguWindow.some((price) => price !== penguWindow[0])
    if (moved) {
      replays.push({ source, start: start + index * SAMPLE_SECONDS, bonk: bonkWindow, pengu: penguWindow })
    }
  }
  return replays
}
