import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { clips, depthAt, perspH, sample, scale, sheetsFor, w2s, type Camera } from './timeline'

const moon = clips['moon-bonk']
const frame = (n: number) => sample(moon, n, false, false)

it('holds all twelve drawings for the reference intervals at 60 fps', () => {
  const starts = [0, 24, 48, 54, 62, 70, 78, 84, 96, 130, 146, 178]
  starts.forEach((start, i) => {
    expect(frame(start).a.idx).toBe(i)
    expect(frame((starts[i + 1] ?? 252) - 1).a.idx).toBe(i)
  })
  expect(moon.end).toBe(252)
})

it('samples the reference camera, Bezier leap and cubic dive', () => {
  expect(frame(0).a.pos).toEqual([470, 935])
  expect(frame(24).cam.C).toEqual([709, 484])
  expect(frame(66).cam.C).toEqual([731.5, 464])
  expect(frame(66).cam.Z).toBeCloseTo(1.29)
  expect(frame(66).a.pos).toEqual([552.5, 531.25])
  expect(frame(66).a.p).toBeCloseTo(1.055)
  expect(frame(84).a.pos).toEqual([700, 470])
  expect(frame(90).a.pos).toEqual([697.5, 508.125])
  expect(frame(96).a.pos).toEqual([680, 775])
  expect(frame(218).cam.Z).toBeCloseTo(1.45)
})

it('freezes the impact plate and resumes the world after the cut-in', () => {
  expect([95, 96, 97, 98, 99, 100, 117, 118].map(f => frame(f).kind))
    .toEqual(['world', 'flash', 'mono', 'mono', 'red', 'close', 'close', 'world'])
  expect(frame(99).cam).toEqual(frame(96).cam)
  expect(frame(96).broken).toBe(true)
  expect(frame(118).wf).toBe(0)
  expect(frame(123).b.idx).toBe(3)
  expect(frame(124).b.idx).toBe(6)
  expect(frame(136).b.lift).toBeCloseTo(110)
  expect(frame(136).b.ground).toEqual([950.125, 672.625])
  expect(frame(136).b.pos).toEqual([950.125, 562.625])
  expect(frame(136).b.height).toBeCloseTo(perspH(672.625))
  expect(frame(148).b.idx).toBe(7)
  expect(frame(210).b.idx).toBe(5)
})

it('uses the layer transform and clamps perspective at the horizon', () => {
  const cam: Camera = { C: [740, 490], Z: 1.2, th: Math.PI / 2, sh: [5, -3] }
  expect(w2s(cam, 0.5, [720, 480])).toEqual([965, 537])
  expect(w2s(cam, 1, [740, 500])[0]).toBeCloseTo(965 - 12 * 1920 / 1456)
  expect(perspH(200)).toBeCloseTo(93.6)
  expect(perspH(705)).toBeCloseTo(249.6)
  expect(depthAt([728, 300])).toBeCloseTo(.35, 1)
  expect(depthAt([728, 818])).toBeGreaterThan(.9)
})

it('keeps different drawing heights grounded at the same projected feet', () => {
  const { cam, b } = frame(0)
  const feet = w2s(cam, b.p, b.ground)
  for (const idleHeight of [215, 410]) {
    const k = scale(cam, b.p, b.height, idleHeight)
    const top = w2s(cam, b.p, [b.pos[0], b.pos[1] - b.height])
    expect(top[1] + idleHeight * k).toBeCloseTo(feet[1])
  }
})

it('covers all attack and reaction sheets and plays each attack in atlas order', () => {
  const atlas = JSON.parse(readFileSync('public/art/index.json', 'utf8'))
  const moves = Object.keys(atlas).filter(key =>
    Object.hasOwn(elements,key.split('/')[0]) && !key.endsWith('/cutin-hit'))
  const pairs = Object.values(clips).flatMap(c => Object.keys(elements)
    .filter(defender => defender !== c.attacker).map(defender => ({...c, defender})))
  expect(new Set(pairs.flatMap(sheetsFor))).toEqual(new Set(moves))
  for (const c of pairs) {
    const [attack, reaction] = sheetsFor(c)
    expect(attack).toBe(c.attacker + '/' + (c.counter ? 'strike-front' : c.move))
    expect(reaction).toBe(c.defender + (c.counter ? '/react-back' : '/react-front'))
    const sheet = atlas[attack]
    expect(atlas[reaction].frames).toHaveLength(12)
    expect(sheet.frames).toHaveLength(12)
    expect(c.drawings.map(d => d.idx)).toEqual(Object.keys(sheet.frames).map(Number))
    expect(c.drawings.reduce((total, d) => total + d.hold, 0)).toBe(c.end)
  }
})

const elements: Record<string, string> = {
  bonk:'fire', pengu:'ice', wif:'yarn', popcat:'pop', fartcoin:'gas', mew:'claw',
}

it('keeps both tail sweeps under distinct clip keys and uses their own sheets', () => {
  expect(sheetsFor(clips['tail-sweep'])[0]).toBe('bonk/tail-sweep')
  expect(sheetsFor(clips['mew/tail-sweep'])[0]).toBe('mew/tail-sweep')
})

it('covers six sets of seven lines and every drawing in hit and miss clips', () => {
  const all = Object.values(clips)
  for (const counter of [false, true]) for (const attacker of Object.keys(elements)) {
    expect(all.filter(c => c.attacker === attacker && c.counter === counter).map(c => c.line).sort((a,b) => a-b))
      .toEqual([-3, -2, -1, 0, 1, 2, 3])
  }
  for (const clip of all) {
    expect(clip.attacker).not.toBe(clip.defender)
    expect(clip.effect).toBe(elements[clip.attacker])
    if (clip.counter) expect(clip.airborne).toBe(['bonk','popcat','fartcoin'].includes(clip.attacker))
    if (!clip.counter) expect(sample(clip, 84).a.pos[1] < 700).toBe(clip.line > 0)
    const run = (miss: boolean) => Array.from({ length: clip.end }, (_, f) => sample(clip, f, miss, false))
    const hits = run(false), misses = run(true)
    expect([...hits, ...misses].every(s => Number.isInteger(s.b.idx) && s.b.idx >= 0 && s.b.idx < 12)).toBe(true)
    expect(new Set(hits.map(s => s.a.idx))).toEqual(new Set(Array.from({ length: 12 }, (_, i) => i)))
    expect(misses.map(s => s.a)).toEqual(hits.map(s => s.a))
    expect(misses.every(s => !s.broken && s.kind === 'world' && s.wf < 0)).toBe(true)
    expect(misses.map(s => s.b.idx)).toEqual(expect.arrayContaining([8, 9]))
  }
})

it('keeps the player in front through the counter, throw and recovery', () => {
  const counters = Object.values(clips).filter(c => c.counter)
  expect(counters).toHaveLength(42)
  for (const c of counters) {
    expect(sheetsFor(c)).toEqual([c.attacker + '/strike-front', c.defender + '/react-back'])
    const start = sample(c, 0), hit = sample(c, 96), flight = sample(c, 136)
    expect(start.b.height).toBeGreaterThan(start.a.height)
    expect(hit.a.height).toBeGreaterThan(start.a.height)
    expect(hit.a.pos[1]).toBeGreaterThan(start.a.pos[1])
    expect(hit.cam.Z).toBeGreaterThan(start.cam.Z)
    expect([96,97,99,100,118].map(f => sample(c,f).kind)).toEqual(['flash','mono','red','close','world'])
    expect([123,124,148,210].map(f => sample(c,f).b.idx)).toEqual([3,6,7,5])
    expect(flight.b.lift).toBeGreaterThan(0)
    expect(flight.b.height).toBeGreaterThan(hit.b.height)
    expect(sample(c,148).b.ground[1]).toBeGreaterThan(hit.b.ground[1])
    expect(c.end).toBe(252)
    if (c.line) {
      const weaker = counters.find(w => w.attacker === c.attacker && w.line === c.line - Math.sign(c.line))!
      expect(hit.cam.Z).toBeGreaterThan(sample(weaker,96).cam.Z)
      expect(c.reaction.thrown[1]).toBeGreaterThan(weaker.reaction.thrown[1])
    }
  }
})

it('breathes without triggering attacks while waiting', () => {
  const idle = sample(moon, 100, false, true)
  expect(idle.kind).toBe('world')
  expect(idle.wf).toBeLessThan(0)
  expect(idle.a.idx).toBe(0)
  expect(idle.cam.Z).not.toEqual(sample(moon, 0, false, true).cam.Z)
})
