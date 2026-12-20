import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { playable } from '../src/coins'
import { anchor, buildArt, cellBounds, cropCell } from './art.mjs'

it.each([[1448, 1086], [1672, 941], [1673, 940], [2720, 1530]])('rounds both edges of each cell on a %ix%i sheet', (w, h) => {
  for (let i = 0; i < 12; i++) {
    const [x, y, width, height] = cellBounds(w, h, i)
    const col = i % 4, row = Math.floor(i / 4)
    expect([x - 6, y - 6, x + width + 6, y + height + 6]).toEqual([
      Math.round(col * w / 4), Math.round(row * h / 3),
      Math.round((col + 1) * w / 4), Math.round((row + 1) * h / 3),
    ])
  }
})

const index = JSON.parse(readFileSync('public/art/index.json', 'utf8'))

it('builds only selected groups and keys without arena assets or other sources', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'wickwar-art-'))
  const root = join(cwd, 'public/art')
  try {
    for (const dir of ['src/mew', 'src/vfx', 'mew']) mkdirSync(join(root, dir), { recursive: true })
    const png = await sharp({ create: { width: 160, height: 120, channels: 4, background: 'red' } }).png().toBuffer()
    for (const key of ['mew/test', 'mew/turn', 'mew/test-alt', 'vfx/gas', 'vfx/pop'])
      writeFileSync(join(root, 'src', key + '.png'), png)
    writeFileSync(join(root, 'mew/turn.webp'), 'original')
    writeFileSync(join(root, 'index.json'), JSON.stringify({ 'vfx/pop': { idleHeight: 42 } }, null, 2))
    await buildArt(['mew', 'vfx/gas'], root)
    const merged = JSON.parse(readFileSync(join(root, 'index.json'), 'utf8'))
    expect(Object.keys(merged)).toEqual(['vfx/pop', 'mew/test', 'vfx/gas'])
    expect(merged['vfx/pop']).toEqual({ idleHeight: 42 })
    expect(merged['mew/test'].frames).toHaveLength(12)
    expect(merged['vfx/gas'].sourceWidth).toBe(160)
    expect(readFileSync(join(root, 'mew/turn.webp'), 'utf8')).toBe('original')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it.each(playable)('ships complete atlases and a separate turntable for $name', async ({ character, moves, pose, poseSheet }) => {
  expect(moves).toHaveLength(7)
  for (const move of [...moves, 'react-front', 'react-back', 'strike-front', 'cutin-hit']) {
    const key = character + '/' + move
    const sheet = index[key]
    expect(sheet.frames).toHaveLength(move === 'cutin-hit' ? 1 : 12)
    const { width, height } = await sharp('public/art/' + key + '.webp').metadata()
    const { x, y, w, h } = sheet.frames[0]
    expect(sheet.idleHeight).toBe(h)
    if (move === moves[0] && poseSheet !== 'turn') expect(pose).toEqual([[x, y, w, h].join(' '), width, height])
  }
  expect(index[character + '/turn']).toBeUndefined()
  const turn = await sharp('public/art/' + character + '/turn.webp').metadata()
  expect(turn.format).toBe('webp')
  if (poseSheet === 'turn') {
    const [x, y, w, h] = pose[0].split(' ').map(Number)
    expect(pose.slice(1)).toEqual([turn.width, turn.height])
    expect(x + w).toBeLessThanOrEqual(turn.width / 4)
    expect(y + h).toBeLessThanOrEqual(turn.height / 2)
  }
})

it('includes the new effects and skips alternate drawings', () => {
  for (const fx of ['yarn', 'pop', 'claw', 'gas']) {
    const sheet = index['vfx/' + fx]
    expect(sheet.frames).toHaveLength(12)
    expect(sheet.sourceWidth).toBe(fx === 'yarn' ? 1673 : 1672)
  }
  expect(Object.keys(index).some(key => key.endsWith('-alt'))).toBe(false)
})

it('weights dark pixels by opacity and squared inverse premultiplied brightness', () => {
  const pixels = Buffer.from([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 128])
  const weight = 128 / 255 * (1 - 128 / 255) ** 2
  expect(anchor(pixels, 3, 1).ax).toBeCloseTo(2 * weight / (1 + weight), 8)
})

it('ignores isolated glints below the feet and falls back to the bottom for thin effects', () => {
  const pixels = Buffer.alloc(4 * 3 * 4, 255)
  pixels[47] = 127
  expect(anchor(pixels, 4, 3).ay).toBe(1)
  expect(anchor(pixels, 3, 4).ay).toBe(3)
})

it('trims low alpha without losing the original effect centre or crossing cell boundaries', () => {
  const sheet = Buffer.alloc(12 * 6 * 4)
  const setAlpha = (x, y, a) => { sheet[(y * 12 + x) * 4 + 3] = a }
  setAlpha(5, 5, 255)
  setAlpha(6, 5, 7)
  setAlpha(8, 1, 8)
  setAlpha(11, 3, 255)
  const cell = cropCell(sheet, 12, 6, 0, 6, 6)
  expect(cell).toMatchObject({ w: 4, h: 3, cx: 1, cy: 2 })
  expect(cell.pixels[3]).toBe(8)
  expect(cell.pixels.at(-1)).toBe(255)
})

it('fades only the pixels that run into the cell border', () => {
  const sheet = Buffer.alloc(20 * 20 * 4)
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) sheet[(y * 20 + x) * 4 + 3] = 255
  const cell = cropCell(sheet, 20, 0, 0, 20, 20, 4)
  const alpha = (x, y) => cell.pixels[(y * cell.w + x) * 4 + 3]
  expect(alpha(10, 10)).toBe(255)
  expect(alpha(4, 10)).toBe(255)
  expect(alpha(0, 10)).toBeLessThan(40)
  expect(alpha(10, 19)).toBeLessThan(40)
  expect(alpha(2, 10)).toBeGreaterThan(alpha(0, 10))
  expect(alpha(2, 10)).toBeLessThan(255)
})

it('fades cut-off side edges over the wide band, the top over twice that, and keeps the ground edge narrow', () => {
  const sheet = Buffer.alloc(40 * 40 * 4)
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) sheet[(y * 40 + x) * 4 + 3] = 255
  const cell = cropCell(sheet, 40, 0, 0, 40, 40, 4, 12)
  const alpha = (x, y) => cell.pixels[(y * cell.w + x) * 4 + 3]
  expect(alpha(20, 30)).toBe(255)
  expect(alpha(6, 30)).toBeLessThan(255)
  expect(alpha(12, 30)).toBe(255)
  expect(alpha(33, 30)).toBeLessThan(255)
  expect(alpha(20, 18)).toBeLessThan(255)
  expect(alpha(20, 33)).toBe(255)
  expect(alpha(20, 38)).toBeLessThan(255)
})

it('keeps the narrow band where only a few pixels touch an edge', () => {
  const sheet = Buffer.alloc(40 * 40 * 4)
  for (let y = 10; y < 30; y++) for (let x = 0; x < 30; x++) {
    if (x < 8 && (y < 18 || y > 19)) continue
    sheet[(y * 40 + x) * 4 + 3] = 255
  }
  const cell = cropCell(sheet, 40, 0, 0, 40, 40, 4, 12)
  const alpha = (x, y) => cell.pixels[(y * cell.w + x) * 4 + 3]
  expect(cell).toMatchObject({ cy: 10 })
  expect(alpha(6, 8)).toBe(255)
})
