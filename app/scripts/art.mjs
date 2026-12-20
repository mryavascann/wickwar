import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const quality = { quality: 90, alphaQuality: 100 }

export function anchor(pixels, w, h) {
  let mass = 0, moment = 0, ay = h - 1
  for (let y = 0; y < h; y++) {
    let solid = 0
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x)
      const alpha = pixels[i + 3] / 255
      const lum = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) * alpha / 255
      const weight = alpha * (1 - lum) ** 2
      mass += weight
      moment += x * weight
      if (alpha > .5) solid++
    }
    if (solid > 3) ay = y
  }
  return { ax: moment / Math.max(mass, 1e-6), ay }
}

// Drawings sometimes run past their grid cell on the sheet; feather fades the
// last pixels before the cell border so a cut-off spray never shows a hard edge.
// A top or side edge that the drawing really runs into fades over the wider
// band and the top over twice that, since falling ice is cut there. The bottom
// edge is the ground line, where feet stand, so it stays narrow.
const CUT = 24

export function cropCell(sheet, stride, left, top, width, height, feather = 0, wide = feather) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (sheet[4 * ((top + y) * stride + left + x) + 3] < 8) continue
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
  }
  if (x1 < 0) throw new Error(`Empty cell at ${left},${top}`)
  const w = x1 - x0 + 1, h = y1 - y0 + 1
  const pixels = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    const offset = 4 * ((top + y0 + y) * stride + left + x0)
    sheet.copy(pixels, 4 * w * y, offset, offset + 4 * w)
  }
  if (feather > 0) {
    const solid = (x, y) => sheet[4 * ((top + y) * stride + left + x) + 3] > 128
    let l = 0, r = 0, t = 0
    for (let y = 0; y < height; y++) { l += solid(0, y); r += solid(width - 1, y) }
    for (let x = 0; x < width; x++) t += solid(x, 0)
    const band = n => n >= CUT ? Math.max(feather, wide) : feather
    const edges = [[band(l), x => x0 + x, () => 0], [band(r), x => width - 1 - x0 - x, () => 0],
      [t >= CUT ? 2 * Math.max(feather, wide) : feather, () => 0, y => y0 + y], [feather, () => 0, y => height - 1 - y0 - y]]
    const fade = (d, f) => {
      if (d >= f) return 1
      const s = (d + .5) / f
      return s * s * (3 - 2 * s)
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let k = 1
        for (const [f, dx, dy] of edges) k = Math.min(k, fade(dx(x) + dy(y), f))
        if (k === 1) continue
        const i = 4 * (y * w + x) + 3
        pixels[i] = Math.round(pixels[i] * k)
      }
    }
  }
  return { pixels, w, h, cx: width / 2 - x0, cy: height / 2 - y0 }
}

// Bake light into straight RGBA. The compositor premultiplies it at upload.
function light({ pixels, w, h }) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x)
      const shade = y >= 7 && x + 7 < w ? pixels[i + 4 * (7 - 7 * w) + 3] : 0
      const rim = Math.max(0, pixels[i + 3] - shade) * .45
      pixels[i] = Math.min(255, Math.round(pixels[i] * .86 + rim * .6))
      pixels[i + 1] = Math.min(255, Math.round(pixels[i + 1] * .92 + rim * .78))
      pixels[i + 2] = Math.min(255, Math.round(pixels[i + 2] + rim))
    }
  }
}

export function cellBounds(width, height, i) {
  const col = i % 4, row = Math.floor(i / 4)
  const left = Math.round(col * width / 4), top = Math.round(row * height / 3)
  const right = Math.round((col + 1) * width / 4), bottom = Math.round((row + 1) * height / 3)
  return [left + 6, top + 6, right - left - 12, bottom - top - 12]
}

async function atlas(key, root) {
  const { data, info: { width, height } } = await sharp(`${root}/src/${key}.png`)
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const single = key.endsWith('/cutin-hit') || key === 'vfx/speed-lines'
  const cells = single
    ? [{ pixels: data, w: width, h: height, cx: width / 2, cy: height / 2 }]
    : Array.from({ length: 12 }, (_, i) => cropCell(data, width, ...cellBounds(width, height, i), 16, 48))

  // Group similar heights, keeping the frame array in playback order.
  let packedWidth = 0, packedHeight = 0
  const pad = single ? 0 : 2
  const sorted = [...cells].sort((a, b) => b.h - a.h)
  for (let i = 0; i < sorted.length; i += 4) {
    let x = 0
    for (const cell of sorted.slice(i, i + 4)) {
      cell.x = x + pad
      cell.y = packedHeight + pad
      x += cell.w + 2 * pad
    }
    packedWidth = Math.max(packedWidth, x)
    packedHeight += sorted[i].h + 2 * pad
  }
  const buffer = Buffer.alloc(packedWidth * packedHeight * 4)
  const frames = cells.map(cell => {
    const { pixels, ...frame } = cell
    const { x, y, w, h } = frame
    const { ax, ay } = anchor(pixels, w, h)
    if (!single && !key.startsWith('vfx/')) light(cell)
    for (let j = 0; j < h; j++) {
      pixels.copy(buffer, 4 * ((y + j) * packedWidth + x), 4 * w * j, 4 * w * (j + 1))
    }
    return { ...frame, ax: +ax.toFixed(5), ay }
  })
  const raw = { width: packedWidth, height: packedHeight, channels: 4 }
  await sharp(buffer, { raw }).webp(quality).toFile(`${root}/${key}.webp`)
  const sourceWidth = !single && key.startsWith('vfx/') && width !== 2720 ? width : undefined
  return { idleHeight: frames[0].h, sourceWidth, frames }
}

async function arena(root) {
  const src = `${root}/src/arena`, dest = `${root}/arena`
  await mkdir(dest, { recursive: true })
  for (const name of ['street', 'street-broken']) {
    await sharp(`${src}/${name}.jpg`).webp(quality).toFile(`${dest}/${name}.webp`)
  }
  const width = 1456, height = 819
  const rgb = await sharp(`${src}/street.jpg`).resize(width, height, { fit: 'fill' }).raw().toBuffer()
  const neon = Buffer.alloc(width * height)
  const depth = Buffer.alloc(width * height)
  for (let i = 0; i < neon.length; i++) {
    const r = rgb[3 * i], g = rgb[3 * i + 1], b = rgb[3 * i + 2]
    const v = Math.max(r, g, b)
    if (v > .55 * 255 && Math.min(r, g, b) < .55 * v) neon[i] = 255
    // The reference uses synthetic parallax even when a painted map is available.
    const ground = (Math.floor(i / width) - 545) / (height - 545)
    const side = Math.max(0, (Math.abs(i % width - 728) - 60) / 668) ** .8
    depth[i] = Math.round(255 * Math.max(ground, side * .9))
  }
  const raw = { width, height, channels: 1 }
  const save = (image, name) => image.resize(728, 410, { fit: 'fill' }).greyscale()
    .webp({ lossless: true }).toFile(`${dest}/${name}.webp`)
  await save(sharp(`${src}/depth.jpg`), 'depth')
  // Blur before resizing to keep the radii in world pixels.
  const softened = async (mask, sigma) => sharp(await sharp(mask, { raw })
    .greyscale().blur(sigma).raw().toBuffer(), { raw })
  await save(await softened(neon, 2), 'neon')
  await save(await softened(depth, 25), 'synthetic')
  const samples = await sharp(`${dest}/synthetic.webp`).resize(182, 102, { fit: 'fill' })
    .greyscale().raw().toBuffer()
  await mkdir('src/scene', { recursive: true })
  await writeFile('src/scene/depth.json', JSON.stringify([...samples]) + '\n')
}

export async function buildArt(keys, root = 'public/art') {
  const path = `${root}/index.json`
  const previous = keys.length ? await readFile(path, 'utf8') : ''
  const index = previous ? JSON.parse(previous) : {}
  if (!keys.length) await arena(root)
  for (const group of ['bonk', 'pengu', 'wif', 'popcat', 'mew', 'fartcoin', 'vfx']) {
    if (keys.length && !keys.some(key => key === group || key.startsWith(group + '/'))) continue
    await mkdir(`${root}/${group}`, { recursive: true })
    for (const file of (await readdir(`${root}/src/${group}`)).sort()) {
      if (!file.endsWith('.png') || file.endsWith('-alt.png')) continue
      const key = group + '/' + file.slice(0, -4)
      if (keys.length && !keys.includes(group) && !keys.includes(key)) continue
      if (file === 'turn.png') {
        // Re-encoding an existing turnaround only grows it, so keep the shipped file.
        if (!existsSync(`${root}/${key}.webp`)) await sharp(`${root}/src/${key}.png`).webp(quality).toFile(`${root}/${key}.webp`)
        continue
      }
      index[key] = await atlas(key, root)
      console.log(key, index[key].frames.length)
    }
  }
  const eol = previous.includes('\r\n') ? '\r\n' : '\n'
  await writeFile(path, JSON.stringify(index, null, 2).replaceAll('\n', eol) + eol)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildArt(process.argv.slice(2))
