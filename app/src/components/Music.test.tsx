// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Music } from './Music'

const clips: Clip[] = []
class Clip {
  loop = false
  volume = 1
  play = vi.fn(async () => {})
  pause = vi.fn()
  canPlayType() { return 'probably' }
  constructor(public src: string) { clips.push(this) }
}

let root: Root
const show = (track: 'menu' | 'battle' | 'win' | 'lose') => act(() => {
  root.render(<Music track={track}/>)
})
const toggle = () => act(() => document.querySelector<HTMLButtonElement>('.music')!.click())
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Audio', Clip)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
  document.body.innerHTML = '<div></div>'
  root = createRoot(document.body.firstElementChild!)
})
afterEach(() => {
  act(() => root.unmount())
  localStorage.clear()
  clips.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('first click starts music, crossfade takes 600 ms, results play once', () => {
  show('menu')
  expect(clips).toHaveLength(0)
  document.body.click()
  expect(clips[0]).toMatchObject({ src: '/audio/menu.mp3', loop: true, volume: 0.35 })
  show('battle')
  vi.advanceTimersByTime(300)
  expect(clips[1]).toMatchObject({ src: '/audio/battle.mp3', loop: true })
  for (const clip of clips) expect(clip.volume).toBeCloseTo(0.175)
  vi.advanceTimersByTime(300)
  expect(clips[0].pause).toHaveBeenCalledOnce()
  expect(clips[1].volume).toBeCloseTo(0.35)
  for (const track of ['win', 'lose'] as const) {
    show(track)
    document.body.click()
    show(track)
    expect(clips.at(-1)).toMatchObject({ src: '/audio/' + track + '.mp3', loop: false })
    expect(clips.at(-1)!.play).toHaveBeenCalledOnce()
  }
  expect(clips).toHaveLength(4)
})

test('mute cancels overlapping fades and persists across remounts', () => {
  show('menu')
  document.body.click()
  show('battle')
  vi.advanceTimersByTime(100)
  toggle()
  expect(vi.getTimerCount()).toBe(0)
  for (const clip of clips) expect(clip.pause).toHaveBeenCalled()
  act(() => root.render(null))
  show('battle')
  document.body.click()
  expect(clips).toHaveLength(2)
  toggle()
  expect(clips[2].play).toHaveBeenCalledOnce()
})

test('missing music is skipped without blocking subsequent tracks', async () => {
  vi.stubGlobal('Audio', class extends Clip {
    constructor(src: string) {
      super(src)
      if (src.endsWith('menu.mp3')) this.play.mockRejectedValue(new Error('Missing'))
    }
  })
  show('menu')
  document.body.click()
  await Promise.resolve()
  show('battle')
  expect(clips[1].play).toHaveBeenCalledOnce()
})
