// Run node scripts/replays.mjs from app/ after calibrate.mjs or on the checked-in
// replays.json. Keep the original two-coin recordings and replace the TEE windows.
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const characters = ['bonk', 'pengu', 'wif', 'popcat', 'fartcoin', 'mew']
const samples = 200
const stepMs = 500
const maxAgeMs = 2000 // Includes whole-second rounding of feed publication times.

function extract(source) {
  const file = new URL(`../../spec/prices/${source}.jsonl.gz`, import.meta.url)
  const [header, ...rows] = gunzipSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse)
  const columns = characters.map(name => header.names.indexOf(name.toUpperCase()) + 1)
  if (columns.includes(0)) throw Error(`Missing coin in ${source}`)

  const first = Math.ceil(rows[0][0] / stepMs) * stepMs
  const last = rows.at(-1)[0]
  const active = []
  let row = 0
  windows: for (let start = first; start + (samples - 1) * stepMs <= last; start += samples * stepMs) {
    const prices = Object.fromEntries(characters.map(name => [name, []]))
    for (let i = 0; i < samples; i++) {
      const time = start + i * stepMs
      while (rows[row + 1]?.[0] <= time) row++
      const observation = rows[row]
      if (time - observation[0] > maxAgeMs) continue windows
      for (const [index, name] of characters.entries()) {
        const [price, published] = observation[columns[index]] ?? []
        if (!Number.isSafeInteger(price) || price <= 0 || !Number.isFinite(published)
          || time - published * 1000 > maxAgeMs) continue windows
        prices[name].push(price)
      }
    }
    if (Object.values(prices).every(series => series.some(p => p !== series[0]))) {
      active.push({ source, start: start / 1000, ...prices })
    }
  }
  return active
}

const output = new URL('../src/data/replays.json', import.meta.url)
const legacy = JSON.parse(readFileSync(output, 'utf8')).filter(r => !('wif' in r))
const windows = ['tee-1220-1437', 'tee-1220-1634'].map(extract)
// Keep equal numbers from each session, evenly spaced from first to last.
let count = Math.min(...windows.map(w => w.length))
for (; count >= 2; count--) {
  const selected = windows.flatMap(w =>
    Array.from({ length: count }, (_, i) => w[Math.round(i * (w.length - 1) / (count - 1))]))
  const json = JSON.stringify([...legacy, ...selected]) + '\n'
  if (Buffer.byteLength(json) >= 600000) continue
  writeFileSync(output, json)
  console.log(`${legacy.length} original, ${count} per TEE window, ${Buffer.byteLength(json)} bytes`)
  break
}
if (count < 2) throw Error('Not enough active TEE recordings within the size limit')
