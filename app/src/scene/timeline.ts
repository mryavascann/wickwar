import {playable,trial} from '../coins'
import depth from './depth.json'
import { noise } from './effects'

export type Point = [number, number]
export type Camera = { C: Point, Z: number, th: number, sh: Point }
export type Pose = { idx: number, pos: Point, ground: Point, height: number, p: number, lift: number }
type Fighter = string
export const elements: Record<Fighter, 'fire' | 'ice' | 'yarn' | 'pop' | 'gas' | 'claw'> = {
  bonk: 'fire', pengu: 'ice', wif: 'yarn', popcat: 'pop', fartcoin: 'gas', mew: 'claw',
}
type Shot = { start: number, end: number, from: Point, to: Point, z: Point, curve: (t: number) => number }
type PathKey = { pos: Point, height: number, p: number }
type Reaction = {
  origin: Point, thrown: Point, rest: Point, lift: number, launch: number, fall: number, recover: number,
  hit: number, flying: number, down: number, hurt: number, dodge: Point, sidestep: Point
}
export type Clip = {
  counter: boolean,
  move: string, line: number, attacker: Fighter, defender: Fighter, effect: typeof elements[Fighter],
  impact: number, close: number, world: number, end: number, dive: number, launch: number,
  focus: Point, land: Point, airborne: boolean, drawings: { idx: number, hold: number }[],
  path: { start: PathKey, control: Point, apex: PathKey, finish: PathKey },
  camera: Shot[], reaction: Reaction, events: { sign: number, glass: number, flicker: number, speed: number }
}
export type Sample = {
  cam: Camera, a: Pose, b: Pose, wf: number, broken: boolean,
  kind: 'world' | 'flash' | 'mono' | 'red' | 'close'
}

const clamp = (t: number) => Math.min(1, Math.max(0, t))
export const ease = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t))
export const easeOut = (t: number) => 1 - (1 - clamp(t)) ** 3
const easeIn = (t: number) => clamp(t) ** 3
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const lerp = (a: Point, b: Point, t: number): Point => [mix(a[0], b[0], t), mix(a[1], b[1], t)]
export const perspH = (feetY: number) => Math.max(feetY - 545, 60) * 1.56

// Match the texture sampler at texel centres, including the clamped plate borders.
export function depthAt([x, y]: Point) {
  const u = Math.min(181, Math.max(0, x * 182 / 1456 - .5))
  const v = Math.min(101, Math.max(0, y * 102 / 819 - .5))
  const row = (j: number) => mix(depth[j * 182 + Math.floor(u)], depth[j * 182 + Math.ceil(u)], u % 1)
  return .35 + .65 * mix(row(Math.floor(v)), row(Math.ceil(v)), v % 1) / 255
}

const zoom = (cam: Camera, p: number) => 1.2 * (cam.Z / 1.2) ** (.6 + .4 * p) * 1920 / 1456
export const scale = (cam: Camera, p: number, height: number, idleHeight: number) =>
  zoom(cam, p) * height / idleHeight

export function w2s(cam: Camera, p: number, [x, y]: Point): Point {
  const z = zoom(cam, p)
  const dx = (x - mix(700, cam.C[0], p)) * z
  const dy = (y - mix(470, cam.C[1], p)) * z
  const c = Math.cos(cam.th), s = Math.sin(cam.th)
  return [960 + cam.sh[0] + c * dx - s * dy, 540 + cam.sh[1] + s * dx + c * dy]
}

// Times and hold lengths are output frames at 60 Hz. All drawing indices are zero-based.
const drawings = (holds: number[]) => holds.map((hold, idx) => ({ idx, hold }))
const land: Point = [680, 775]
const moon: Clip = {
  counter: false,
  move: trial[0].moves[0], attacker: trial[0].character, defender: trial[1].character,
  effect: elements[trial[0].character], line: 3, airborne: true,
  launch: 48, dive: 84, impact: 96, close: 100, world: 118, end: 252, focus: [800, 640], land,
  drawings: drawings([24, 24, 6, 8, 8, 8, 6, 12, 34, 16, 32, 74]),
  path: {
    start: { pos: [470, 935], height: .85 * perspH(935), p: 1.25 },
    control: [520, 360], apex: { pos: [700, 470], height: 330, p: .86 },
    finish: { pos: land, height: perspH(land[1]), p: .88 },
  },
  camera: [
    { start: 0, end: 48, from: [700, 480], to: [718, 488], z: [1.3, 1.4], curve: ease },
    { start: 48, end: 84, from: [718, 488], to: [745, 440], z: [1.4, 1.18], curve: ease },
    { start: 84, end: 96, from: [745, 440], to: [795, 615], z: [1.18, 1.75], curve: easeIn },
    { start: 118, end: 218, from: [795, 612], to: [830, 590], z: [1.68, 1.45], curve: easeOut },
  ],
  reaction: {
    origin: [825, 705], thrown: [968, 668], rest: [975, 670], lift: 110, launch: 6, fall: 30, recover: 92,
    hit: 3, flying: 6, down: 7, hurt: 5, dodge: [8, 9], sidestep: [1040, 700],
  },
  events: { sign: 14, glass: 8, flicker: 80, speed: 66 },
}

// The remaining sheets share a first pass. Keep the camera lower for ground attacks.
function template(attacker: Fighter, move: string, line: number): Clip {
  const airborne = line > 0
  const apexY = airborne ? 655 - 60 * line : 803
  const cameraY = airborne ? 540 - 30 * line : 574
  const apex: PathKey = {
    pos: [646, apexY], height: airborne ? 350 : perspH(apexY), p: .94,
  }
  return {
    ...moon, move, line, attacker, airborne,
    // Trial and standalone preview default. Live duels supply the room opponent.
    defender: trial.find(c => c.character !== attacker)!.character, effect: elements[attacker],
    drawings: drawings([18, 18, 12, 9, 9, 9, 9, 12, 34, 16, 32, 74]),
    path: { ...moon.path, control: [550, airborne ? apexY - 70 : 870], apex },
    camera: [
      moon.camera[0],
      { ...moon.camera[1], to: [745, cameraY] },
      { ...moon.camera[2], from: [745, cameraY] },
      moon.camera[3],
    ],
  }
}

function counterClip(base: Clip): Clip {
  const power = Math.abs(base.line) / 3
  const leap = ['bonk', 'popcat', 'fartcoin'].includes(base.attacker)
  const land: Point = [748, 780]
  const rest: Point = [495 - 55 * power, 875 + 50 * power]
  const push = 1.48 + .24 * power
  const aim: Point = leap ? [710, 485] : [710, 545]
  return {
    ...base, counter: true, move: base.attacker + '-counter-' + base.line,
    airborne: leap, launch: leap ? 48 : 36, land, focus: [625, 690],
    drawings: leap ? moon.drawings : base.drawings,
    path: {
      start: { pos: [825, 705], height: perspH(705), p: depthAt([825, 705]) },
      control: leap ? [835, 380] : [810, 730],
      apex: { pos: leap ? [780, 525] : [770, 755], height: leap ? 305 : perspH(755), p: .92 },
      finish: { pos: land, height: perspH(780), p: .92 },
    },
    camera: [
      { start: 0, end: 48, from: [700, 480], to: [715, 515], z: [1.3, 1.38], curve: ease },
      { start: 48, end: 84, from: [715, 515], to: aim, z: [1.38, 1.2], curve: ease },
      { start: 84, end: 96, from: aim, to: [655, 635], z: [1.2, push], curve: easeIn },
      { start: 118, end: 136, from: [655, 535], to: [595, 505], z: [1.34, 1.18], curve: ease },
      { start: 136, end: 148, from: [595, 505], to: [580, 635], z: [1.18, 1.2], curve: easeIn },
      { start: 148, end: 218, from: [580, 635], to: [600, 615], z: [1.2, 1.23], curve: ease },
    ],
    reaction: { ...base.reaction, origin: [540, 830], thrown: rest, rest,
      lift: 75 + 55 * power, sidestep: [380, 830] },
  }
}

export function sheetsFor(c: Clip): [string, string] {
  return [c.attacker + '/' + (c.counter ? 'strike-front' : c.move),
    c.defender + (c.counter ? '/react-back' : '/react-front')]
}

export const clips: Record<string, Clip> = Object.fromEntries(
  playable.flatMap(({character:who,moves}) => moves.flatMap((move, i) => {
    const base = move === moon.move ? moon : template(who, move, 3 - i)
    const counter = counterClip(base)
    // Preserve BONK's existing preview URL for the shared move name.
    const key = who === 'mew' && move === 'tail-sweep' ? 'mew/tail-sweep' : move
    return [[key, base], [counter.move, counter]]
  })),
)

function attack(c: Clip, f: number): Pose {
  let remaining = f, idx = 0
  for (const drawing of c.drawings) {
    idx = drawing.idx
    if (remaining < drawing.hold) break
    remaining -= drawing.hold
  }
  const { start, control, apex, finish } = c.path
  const diving = f >= c.dive
  const t = diving ? easeIn((f - c.dive) / (c.impact - c.dive)) : ease((f - c.launch) / (c.dive - c.launch))
  const pos = diving ? lerp(apex.pos, finish.pos, t)
    : lerp(lerp(start.pos, control, t), lerp(control, apex.pos, t), t)
  const height = diving ? mix(apex.height, finish.height, t) : mix(start.height, apex.height, t)
  const p = diving ? finish.p : mix(start.p, apex.p, t)
  const lift = c.airborne ? Math.max(0, finish.pos[1] - pos[1]) : 0
  return { idx, pos, height, p, ground: [pos[0], pos[1] + lift], lift }
}

function defend(c: Clip, f: number, miss: boolean): Pose {
  const r = c.reaction
  function pose(idx: number, ground: Point, lift = 0): Pose {
    return { idx, ground, pos: [ground[0], ground[1] - lift], lift,
      height: perspH(ground[1]), p: depthAt(idx === r.flying ? r.origin : ground) }
  }
  if (miss && f >= c.impact - 14) {
    const dt = f - c.impact
    const t = ease((dt + 14) / 14) - ease((dt - 28) / 24)
    return pose(dt < 0 ? r.dodge[0] : dt < 52 ? r.dodge[1] : 1, lerp(r.origin, r.sidestep, t))
  }
  if (f < c.impact) return pose(f >= 70 ? 1 : Math.floor(f / 10) % 2, r.origin)
  const wf = f - c.world
  if (wf < r.launch) return pose(r.hit, r.origin)
  if (wf < r.fall) {
    const t = (wf - r.launch) / (r.fall - r.launch)
    return pose(r.flying, lerp(r.origin, r.thrown, easeOut(t)), r.lift * Math.sin(Math.PI * t))
  }
  return pose(wf < r.recover ? r.down : r.hurt, r.rest)
}

function camera(c: Clip, f: number, miss: boolean): Camera {
  const last = c.camera[c.camera.length - 1]
  // Hold the counter's tight impact framing until the wider return from the cut-in.
  const shot = c.camera.find(s => f < s.end || (c.counter && s.end === c.impact && f < c.world)) ?? last
  const t = shot.curve((f - shot.start) / (shot.end - shot.start))
  const C = lerp(shot.from, shot.to, t), Z = mix(shot.z[0], shot.z[1], t)
  if (miss || f < c.impact) return { C, Z, th: 0, sh: [0, 0] }
  const wf = Math.max(0, f - c.world)
  const amp = 1.5 * (22 * Math.exp(-wf / 11) + (f < c.world ? 6 * Math.exp(-(f - c.impact) / 4) : 0))
  const th = 1.6 * Math.PI / 180 * Math.exp(-wf / 14) * Math.sin(wf * 1.9)
  return { C, Z, th, sh: [(2 * noise(f * 2) - 1) * amp, (2 * noise(f * 2 + 1) - 1) * amp] }
}

export function sample(c: Clip, f: number, miss = false, idle = false): Sample {
  if (idle) {
    const breath = Math.sin(f * Math.PI / 120)
    const cam: Camera = { C: [700, 480 + 3 * breath], Z: 1.3 + .012 * breath, sh: [0, 0], th: 0 }
    return { cam, a: attack(c, 0), b: defend(c, f % 20, false), kind: 'world', broken: false, wf: -1 }
  }
  const broken = !miss && f >= c.impact
  const kind = !broken || f >= c.world ? 'world' : f >= c.close ? 'close'
    : f < c.impact + 1 ? 'flash' : f < c.close - 1 ? 'mono' : 'red'
  const cam = camera(c, broken && f < c.world ? c.impact : f, miss)
  return { cam, a: attack(c, f), b: defend(c, f, miss), kind, broken, wf: miss ? -1 : f - c.world }
}
