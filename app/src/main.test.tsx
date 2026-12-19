// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'

test('free match, hidden pick, keyboard, speed change, replay and restart', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.spyOn(Math,'random').mockReturnValue(0.25)
  vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']})
  document.body.innerHTML = '<div id="root"></div>'
  const read = (selector:string) => document.querySelector(selector)?.textContent
  function click(text:string) {
    const button = [...document.querySelectorAll('button')].find(b=>b.textContent===text)
    expect(button).toBeDefined()
    act(()=>button!.click())
  }
  const wait = (ms:number) => act(()=>{vi.advanceTimersByTime(ms)})
  try {
    await act(async()=>{await import('./main')})
    click('Play free')
    click('PENGU')
    expect(document.querySelector('input')?.checked).toBe(true)
    expect(document.querySelectorAll('.level')).toHaveLength(7)
    act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'1'}))})
    expect(document.querySelector('input')?.checked).toBe(false)
    expect(read('.status b')).toBe('+3 ')
    wait(2000)
    expect(read('.status')).toContain('20s')
    expect(read('.status b:last-child')).toBe('?')
    click('1x')
    wait(10000)
    expect(read('.status')).toContain('10s')
    click('2x')
    wait(5000)
    expect(read('.status b:last-child')).toMatch(/Hit|Miss/)
    wait(1000)
    expect(document.querySelector('.level.spent')).toBeTruthy()
    wait(39000)
    expect(document.querySelectorAll('tbody tr').length).toBeGreaterThanOrEqual(3)
    const before = read('tbody tr:last-child td:nth-child(2)')
    click('Replay last round with a different line')
    wait(13000)
    expect(read('tbody tr:last-child td:nth-child(2)')).not.toBe(before)
    click('Play again')
    expect(read('h1')).toContain('Choose your side')
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
