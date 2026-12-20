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
  if (location.search) history.replaceState(null, '', '/')
  act(() => root.unmount())
  localStorage.clear()
  sessionStorage.clear()
  clips.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test.each(['click', 'pointerdown', 'Enter', 'Escape', 'k'])('live start screen unlocks on %s', input => {
  vi.useFakeTimers()
  history.replaceState(null, '', '?live')
  show('menu')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).toBe(document.activeElement)
  expect(dialog.textContent).toContain('Click, tap or press any key')
  expect(dialog.getAttribute('aria-label')).toBeTruthy()
  act(() => {
    if (input === 'click') dialog.click()
    else if (input === 'pointerdown') dialog.dispatchEvent(new PointerEvent(input, { bubbles: true, pointerType: 'touch' }))
    else dialog.dispatchEvent(new KeyboardEvent('keydown', { key: input, bubbles: true }))
  })
  expect(clips[0].src).toBe('/audio/menu.mp3')
  expect(clips[0].play).toHaveBeenCalledOnce()
  expect(dialog.isConnected).toBe(true)
  act(() => vi.advanceTimersByTime(300))
  expect(dialog.isConnected).toBe(false)
  expect(clips).toHaveLength(1)
})

test('start is dismissed for this tab across remounts', () => {
  show('menu')
  act(() => document.querySelector('dialog')!.click())
  act(() => root.render(null))
  show('menu')
  expect(document.querySelector('dialog')).toBeNull()
  act(() => document.body.click())
  expect(clips).toHaveLength(2)
  act(() => root.render(null))
  sessionStorage.clear()
  show('menu')
  expect(document.querySelector('dialog')).toBeTruthy()
})

test.each(['?mute', '?live&mute=1', 'saved'])('mute prevents all playback: %s', mode => {
  if (mode === 'saved') localStorage.setItem('wickwar.music', 'off')
  else history.replaceState(null, '', mode)
  for (const track of ['menu', 'battle', 'win', 'lose'] as const) {
    show(track)
    act(() => document.body.click())
    if (mode !== 'saved') toggle()
    expect(document.querySelector('.music')?.textContent).toContain('Off')
  }
  expect(clips).toHaveLength(0)
  if (mode !== 'saved') expect(localStorage.getItem('wickwar.music')).toBeNull()
})

test('a saved mute skips the start screen even after re-enabling music', () => {
  localStorage.setItem('wickwar.music', 'off')
  show('menu')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  toggle()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(clips[0].play).toHaveBeenCalledOnce()
})

test('touch release retries playback if the browser blocked pointerdown', async () => {
  vi.stubGlobal('Audio', class extends Clip {
    constructor(src: string) {
      super(src)
      if (clips.length === 1) this.play.mockRejectedValue(new DOMException('Blocked', 'NotAllowedError'))
    }
  })
  show('menu')
  const dialog = document.querySelector('dialog')!
  await act(async () => {
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
  })
  act(() => {
    dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
    dialog.click()
  })
  expect(clips).toHaveLength(2)
  expect(clips[1].play).toHaveBeenCalledOnce()
})

test('first click starts music, crossfade takes 600 ms, results play once', () => {
  show('menu')
  expect(clips).toHaveLength(0)
  act(() => document.body.click())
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
    act(() => document.body.click())
    show(track)
    expect(clips.at(-1)).toMatchObject({ src: '/audio/' + track + '.mp3', loop: false })
    expect(clips.at(-1)!.play).toHaveBeenCalledOnce()
  }
  expect(clips).toHaveLength(4)
})

test('mute cancels overlapping fades and persists across remounts', () => {
  show('menu')
  act(() => document.body.click())
  show('battle')
  vi.advanceTimersByTime(100)
  toggle()
  expect(vi.getTimerCount()).toBe(0)
  for (const clip of clips) expect(clip.pause).toHaveBeenCalled()
  act(() => root.render(null))
  show('battle')
  act(() => document.body.click())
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
  act(() => document.body.click())
  await Promise.resolve()
  show('battle')
  expect(clips[1].play).toHaveBeenCalledOnce()
})
