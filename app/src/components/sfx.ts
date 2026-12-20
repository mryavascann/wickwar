let context: AudioContext | undefined
let enabled = false
let cancelHit: (() => void) | undefined

// Called only from Music's gesture handlers.
export function unlockEffects() {
  if (typeof AudioContext === 'undefined') return
  try {
    context ??= new AudioContext()
    enabled = true
    if (context.state !== 'running') void context.resume().catch(() => {})
  } catch {
    enabled = false
  }
}

export function muteEffects() {
  enabled = false
  cancelHit?.()
}

export function playHit(secondsToImpact: number) {
  const ctx = context
  if (!enabled || !ctx || ctx.state !== 'running') return
  cancelHit?.()
  const impact = ctx.currentTime + secondsToImpact
  // Build up from the first frame of the scene (at least 0.4 s) so the hit never starts silent.
  const charge = Math.min(ctx.currentTime, impact - .4)
  const compressor = ctx.createDynamicsCompressor()
  compressor.threshold.value = -6
  compressor.knee.value = 3
  compressor.ratio.value = 12
  compressor.attack.value = .002
  compressor.release.value = .12
  const output = ctx.createGain()
  output.gain.value = .72
  compressor.connect(output)
  output.connect(ctx.destination)

  const layer = (source: AudioScheduledSourceNode, start: number, peak: number,
                 level: number, end: number, filter?: BiquadFilterNode) => {
    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(0, start)
    envelope.gain.linearRampToValueAtTime(level, peak)
    envelope.gain.exponentialRampToValueAtTime(.0001, end)
    if (filter) {
      source.connect(filter)
      filter.connect(envelope)
    } else source.connect(envelope)
    envelope.connect(compressor)
    source.start(start)
    source.stop(end)
  }

  const noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * (impact - charge)), ctx.sampleRate)
  const samples = noise.getChannelData(0)
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1

  const rise = ctx.createOscillator()
  rise.type = 'triangle'
  rise.frequency.setValueAtTime(130, charge)
  rise.frequency.exponentialRampToValueAtTime(940, impact)
  layer(rise, charge, impact - .025, .22, impact)

  const rush = ctx.createBufferSource()
  rush.buffer = noise
  const sweep = ctx.createBiquadFilter()
  sweep.type = 'bandpass'
  sweep.frequency.setValueAtTime(450, charge)
  sweep.frequency.exponentialRampToValueAtTime(4200, impact)
  layer(rush, charge, impact - .025, .32, impact, sweep)

  const thump = ctx.createOscillator()
  thump.frequency.setValueAtTime(185, impact)
  thump.frequency.exponentialRampToValueAtTime(48, impact + .14)
  layer(thump, impact, impact + .005, .64, impact + .6)

  const crack = ctx.createBufferSource()
  crack.buffer = noise
  const bright = ctx.createBiquadFilter()
  bright.type = 'highpass'
  bright.frequency.value = 1800
  layer(crack, impact, impact + .002, .32, impact + .23, bright)

  function cancel() {
    if (cancelHit !== cancel) return
    cancelHit = undefined
    output.disconnect()
    for (const source of [rise, rush, thump, crack]) source.stop()
  }
  cancelHit = cancel
  thump.onended = cancel
  return cancel
}
