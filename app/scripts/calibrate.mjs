import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import {
  candleExtrema, extractReplays, fitThresholds, gridOracle, gridTicks, TOUCH_TARGETS,
} from '../src/engine/calibrate.ts'

const paths = process.argv.slice(2)
if (paths.length !== 3) {
  console.error('Usage: node scripts/calibrate.mjs <oracle-40m.json> <oracle-10m.json> <half-second-ticks.json>')
  process.exit(1)
}

const [longOracle, shortOracle, tickLog] = await Promise.all(
  paths.map(async (path) => JSON.parse(await readFile(path, 'utf8'))),
)
const oracleGrids = [gridOracle(longOracle), gridOracle(shortOracle)]
const extrema = candleExtrema(oracleGrids)
const thresholds = fitThresholds(extrema)
const rates = thresholds.map((threshold) => extrema.filter((value) => value >= threshold).length / extrema.length)
if (rates.some((rate, index) => Math.abs(rate - TOUCH_TARGETS[index]) > 0.01)) {
  throw new Error('Measured touch rates exceed the allowed one percentage point deviation')
}

const grids = [...oracleGrids, gridTicks(tickLog.ticks)]
const replays = grids.flatMap((grid, index) => extractReplays({
  ...grid,
  source: basename(paths[index], extname(paths[index])),
}))
const replayJson = JSON.stringify(replays) + '\n'
if (replays.length < 30 || Buffer.byteLength(replayJson) > 600000) {
  throw new Error('Expected at least 30 active replays under 600 KB')
}

const data = new URL('../src/data/', import.meta.url)
await mkdir(data, { recursive: true })
const ppm = thresholds.map(value => Math.round(Math.expm1(value) * 1_000_000))
const shared = await readFile(new URL('../../spec/lines.json', import.meta.url), 'utf8')
if (JSON.stringify(ppm) !== JSON.stringify(JSON.parse(shared)['0-1'])) {
  throw new Error(`Calibration produced [${ppm}] ppm. Review spec/lines.json before updating replays.`)
}
await writeFile(new URL('lines.json', data), shared)
await writeFile(new URL('replays.json', data), replayJson)

const previousPercent = [0.013, 0.0255, 0.0439]
console.table(thresholds.map((threshold, index) => {
  const percent = 100 * Math.expm1(threshold)
  return {
    line: index + 1,
    threshold,
    touchPercent: +(100 * rates[index]).toFixed(4),
    pricePercent: +percent.toFixed(6),
    differencePercentagePoints: +(percent - previousPercent[index]).toFixed(6),
  }
}))
console.log(`${extrema.length / 2} candles, ${replays.length} replays, ${Buffer.byteLength(replayJson)} bytes`)
