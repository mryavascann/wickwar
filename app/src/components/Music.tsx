import { useEffect, useRef, useState } from 'react'

type Track = 'menu' | 'battle' | 'win' | 'lose'
const preference = 'wickwar.music'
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
    void next.play().catch(() => playing.delete(next))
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

export function Music({ track }: { track: Track }) {
  const [player] = useState(createPlayer)
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(preference) !== 'off' }
    catch { return true }
  })
  const unlocked = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => player.stop, [player])
  useEffect(() => {
    if (!enabled) return
    if (unlocked.current) return player.start(track)
    function unlock(event: MouseEvent) {
      if (button.current?.contains(event.target as Node)) return
      unlocked.current = true
      player.start(track)
    }
    window.addEventListener('click', unlock, { once: true, capture: true })
    return () => window.removeEventListener('click', unlock, true)
  }, [enabled, player, track])

  function toggle() {
    unlocked.current = true
    if (enabled) player.stop()
    else player.start(track)
    setEnabled(!enabled)
    try { localStorage.setItem(preference, enabled ? 'off' : 'on') }
    catch { /* Keep the in-memory setting when storage is unavailable. */ }
  }

  return <button ref={button} type="button" className="music" onClick={toggle}
    aria-label="Music" aria-pressed={enabled}>{enabled ? '♫ On' : '♫ Off'}</button>
}
