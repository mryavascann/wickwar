import { useEffect, useRef, useState } from 'react'
import { Start } from './Start'
import { muteEffects, unlockEffects } from './sfx'

type Track = 'menu' | 'battle' | 'win' | 'lose'
const preference = 'wickwar.music'
const startedKey = 'wickwar.started'
const volume = 0.35
const fadeMs = 600

function createPlayer() {
  const playing = new Set<HTMLAudioElement>()
  let timer: number | undefined
  let current: Track | undefined

  function stop() {
    window.clearInterval(timer)
    for (const audio of playing) audio.pause()
    playing.clear()
    current = undefined
  }

  function start(track: Track) {
    if (track === current) return
    const next = new Audio('/audio/' + track + '.mp3')
    if (!next.canPlayType('audio/mpeg')) return
    current = track
    window.clearInterval(timer)
    // A second transition can begin before the first one has finished.
    const outgoing = Array.from(playing, audio => ({ audio, from: audio.volume }))
    next.loop = track === 'menu' || track === 'battle'
    next.volume = outgoing.length ? 0 : volume
    playing.add(next)
    next.onended = () => playing.delete(next)
    void next.play().catch(() => {
      if (playing.delete(next) && current === track) current = undefined
    })
    if (!outgoing.length) return

    const started = performance.now()
    timer = window.setInterval(() => {
      const progress = Math.min(1, (performance.now() - started) / fadeMs)
      next.volume = volume * progress
      for (const { audio, from } of outgoing) {
        audio.volume = from * (1 - progress)
        if (progress === 1) {
          audio.pause()
          playing.delete(audio)
        }
      }
      if (progress === 1) window.clearInterval(timer)
    }, 20)
  }
  return { start, stop }
}

export function Music({ track, skipStart=false }: { track: Track, skipStart?:boolean }) {
  const [player] = useState(createPlayer)
  const [muted] = useState(() => new URLSearchParams(location.search).has('mute'))
  const [enabled, setEnabled] = useState(() => {
    if (muted) return false
    try { return localStorage.getItem(preference) !== 'off' }
    catch { return true }
  })
  const unlocked = useRef(false)
  const [opening, setOpening] = useState(() => {
    try { return enabled && !sessionStorage.getItem(startedKey) }
    catch { return enabled }
  })
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => () => {
    player.stop()
    muteEffects()
  }, [player])
  useEffect(() => {
    if (!enabled) return
    if (unlocked.current) return player.start(track)
    function unlock(event: Event) {
      if (event.target instanceof Node && button.current?.contains(event.target)) return
      unlocked.current = true
      unlockEffects()
      player.start(track)
      try { sessionStorage.setItem(startedKey, '1') } catch { /* Storage may be blocked. */ }
      setOpening(false)
    }
    // Touch browsers may only grant playback on pointerup or click.
    const gestures = ['pointerdown', 'pointerup', 'click', 'keydown']
    for (const name of gestures) window.addEventListener(name, unlock, { once: true, capture: true })
    return () => {
      for (const name of gestures) window.removeEventListener(name, unlock, true)
    }
  }, [enabled, player, track])

  function toggle() {
    unlocked.current = true
    if (enabled) {
      muteEffects()
      player.stop()
    } else {
      unlockEffects()
      player.start(track)
    }
    setEnabled(!enabled)
    try { localStorage.setItem(preference, enabled ? 'off' : 'on') }
    catch { /* Keep the in-memory setting when storage is unavailable. */ }
  }

  return <>
    {enabled && !skipStart && <Start opening={opening}/>}
    <button ref={button} type="button" className="music" disabled={muted} onClick={toggle}
      aria-label="Music" aria-pressed={enabled}>{enabled ? '♫ On' : '♫ Off'}</button>
  </>
}
