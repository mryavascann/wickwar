// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'

const scene = vi.hoisted(()=>({ready:undefined as undefined | (()=>void)}))
vi.mock('./scene/Scene',()=>({
  Scene:({move,defender,miss,idle,loop,debug,onReady}:{
    move:string,defender?:string,miss:boolean,idle:boolean,loop?:boolean,debug?:boolean,onReady?:()=>void
  })=>{
    scene.ready = onReady
    return <div className="scene" data-move={move} data-defender={defender} data-idle={idle} data-debug={debug} data-miss={miss} data-loop={loop}/>
  }
}))

test.each([
  ['belly-slide',''],
  ['tail-sweep',''],
  ['mew/tail-sweep','fartcoin'],
  ...['moon-claw','rising-scratch','scarf-flip','mew-tap','shadow-step','nine-lives']
    .map(move=>[move,'fartcoin']),
  ...['nitro-blast','jet-uppercut','boost-hop','toot-tap','skid-sweep','gas-leak','big-stink']
    .map(move=>[move,'mew']),
])('the clip browser loops %s against %s with optional dodge and frame counter', async(move,defender)=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  document.body.innerHTML = '<div id="root"></div>'
  history.replaceState(null,'','?scene='+move+'&defender='+defender+'&miss=1&debug=1')
  try {
    await act(async()=>{await import('./main')})
    expect(document.querySelector<HTMLElement>('.scene')?.dataset).toMatchObject({
      move,idle:'false',loop:'true',debug:'true',miss:'true'
    })
    expect(document.querySelector<HTMLElement>('.scene')?.dataset.defender).toBe(defender || undefined)
    expect(document.querySelector('header')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    history.replaceState(null,'','/')
    vi.resetModules()
    vi.unstubAllGlobals()
  }
})

test('free match, hidden pick, keyboard, speed change, replay and restart', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.spyOn(Math,'random').mockReturnValue(0.25)
  vi.useFakeTimers({toFake:['setInterval','clearInterval','setTimeout','clearTimeout','performance']})
  document.body.innerHTML = '<div id="root"></div>'
  const read = (selector:string) => document.querySelector(selector)?.textContent
  function click(text:string) {
    const button = [...document.querySelectorAll('button')].find(b=>b.textContent===text)
    expect(button).toBeDefined()
    act(()=>button!.click())
  }
  const wait = (ms:number) => act(()=>{vi.advanceTimersByTime(ms)})
  const ready = () => act(()=>{scene.ready!()})
  const finishRound = () => {
    ready()
    wait(10000)
    wait(10000)
    expect(document.querySelector<HTMLElement>('.scene')?.dataset.idle).toBe('false')
    ready()
    wait(4200)
  }
  try {
    await act(async()=>{await import('./main')})
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('.play-modes a')?.getAttribute('href')).toBe('?live&net=mainnet')
    expect(read('.play-modes a')).toBe('Live duelMainnet · Real tokens · $1 or $5')
    expect(document.querySelector('.live-link')?.getAttribute('href')).toBe('?live&net=devnet')
    expect(read('.live-link')).toBe('Devnet duel · Test tokens only')
    const trial=document.querySelector<HTMLButtonElement>('.play-modes button')!
    expect(trial.textContent).toBe('Free trialBot · Recorded prices')
    act(()=>trial.click())
    expect(document.activeElement).toBe(document.querySelector('.roster button'))
    expect(read('.slots')).toContain('P1')
    click('How to play')
    expect(read('.roster')).toContain('Pick your guide')
    click('Guide on')
    click('PENGU')
    expect(read('.slots')).toContain('Searching')
    wait(1400)
    expect(read('.slots')).toContain('WIF')
    expect(read('.fight')).toContain('FIGHT')
    wait(900)
    wait(3000)
    expect(read('.status')).toContain('Pick a line')
    ready()
    wait(6000)
    expect(read('.guide')).toContain('20-second')
    expect(read('.guide')).toContain('PENGU / WIF')
    expect(read('.board')).toContain('Bot · WIF')
    expect(document.querySelector('.chart svg')?.getAttribute('aria-label')).toBe('PENGU / WIF relative price path')
    act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'1'}))})
    expect(document.querySelector('input')?.checked).toBe(false)
    click('\u25b6')
    expect(document.querySelector('[data-step="1"]')).toBeTruthy()
    click('Skip')
    expect(document.querySelector('.guide')).toBeNull()
    expect(document.querySelector<HTMLElement>('.arena .scene')?.dataset).toMatchObject({move:'iceberg-drop',defender:'wif',idle:'true'})
    expect(document.querySelector('.arena .chart')).toBeTruthy()
    expect(read('.status')).toContain('Pick a line 10s')
    wait(4000)
    click('1x')
    wait(4000)
    click('2x')
    wait(1999)
    expect(read('.status')).toContain('Pick a line 1s')
    expect(document.querySelector('input')?.checked).toBe(false)
    expect(document.querySelectorAll('.level')).toHaveLength(7)
    act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'1'}))})
    expect(document.querySelector('input')?.checked).toBe(false)
    expect(read('.status b')).toBe('+3 ')
    wait(1)
    expect(read('.status')).toContain('20s')
    expect(read('.status b:last-child')).toBe('?')
    click('1x')
    wait(10000)
    expect(read('.status')).toContain('10s')
    click('2x')
    wait(5000)
    expect(read('.status b:last-child')).toMatch(/Hit|Miss/)
    expect(document.querySelector<HTMLElement>('.scene')?.dataset.idle).toBe('false')
    wait(8000)
    expect(read('.status b:last-child')).toMatch(/Hit|Miss/)
    ready()
    wait(2000)
    const result = '[role="status"][aria-label="Round result"]'
    expect(read(result)).toMatch(/DRAW|(?:PENGU|WIF) TAKES THE ROUND/)
    click('1x')
    wait(2199)
    expect(read('.status b:last-child')).toMatch(/Hit|Miss/)
    wait(1)
    expect(read('.status')).toContain('Pick a line')
    expect(document.querySelector(result)).toBeNull()
    click('2x')
    expect(document.querySelector('.level.spent')).toBeTruthy()
    finishRound()
    finishRound()
    if (!document.querySelector('tbody')) finishRound()
    expect(document.querySelectorAll('tbody tr').length).toBeGreaterThanOrEqual(3)
    const replayed = 'tbody tr:nth-child('+document.querySelectorAll('tbody tr').length+') td:nth-child(2)'
    const before = read(replayed)
    click('Replay last round with a different line')
    act(()=>document.querySelector('input')!.click())
    expect(document.querySelector('input')?.checked).toBe(true)
    finishRound()
    // Changing round three can send the match into overtime.
    if (!document.querySelector('tbody')) finishRound()
    expect(read(replayed)).toBeTruthy()
    expect(read(replayed)).not.toBe(before)
    click('Play again')
    expect(read('h1')).toContain('WICKWAR')
    click('MEW')
    wait(2400)
    expect(document.querySelector('input')?.checked).toBe(false)
    expect(read('.board')).toContain('Bot · PENGU')
    expect(document.querySelector('.guide')).toBeNull()
    expect(read('.chart')).toContain('\u25b2 MEW ahead')
    expect(read('.chart')).toContain('\u25bc PENGU ahead')
    ready()
    act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'1'}))})
    expect(read('.status b')).toBe('+3 ')
    act(()=>document.querySelectorAll<HTMLButtonElement>('.level')[2].click())
    expect(read('.status b')).toBe('+1 ')
    wait(10000)
    expect(read('.status')).toContain('MEW / PENGU')
    expect(read('.active b')).toBe('+1')
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
