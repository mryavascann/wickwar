import { expect, it } from 'vitest'
import { anchor, cropCell } from './art.mjs'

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
