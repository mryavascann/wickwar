import {fileURLToPath} from 'node:url'
import sharp from 'sharp'
import {cropCell} from './art.mjs'

// Head center along the figure's width, square size relative to its height.
const boxes = {
  bonk: [.50, .34],
  pengu: [.46, .48],
  wif: [.51, .35],
  popcat: [.51, .46],
  fartcoin: [.60, .51],
  mew: [.62, .48],
}

for (const [name, [center, size]] of Object.entries(boxes)) {
  const dir = fileURLToPath(new URL(`../public/art/${name}/`, import.meta.url))
  const {data, info: {width, height}} = await sharp(dir + 'turn.webp').ensureAlpha().raw()
    .toBuffer({resolveWithObject: true})
  const {pixels, w, h} = cropCell(data, width, 0, 0, Math.floor(width / 4), Math.floor(height / 2))
  const side = Math.round(size * h)
  const top = Math.round(side * .045)
  await sharp(pixels, {raw: {width: w, height: h, channels: 4}})
    .extract({left: Math.round(center * w - side / 2), top: 0, width: side, height: side - top})
    .resize(320, 320, {fit: 'contain', position: 'bottom', background: '#0000'})
    .webp({quality: 94}).toFile(dir + 'face.webp')
}
