// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Battle } from './Battle'
import { decodeRoom, ROOM_SIZE } from './room'

vi.mock('../scene/Scene',()=>({
  Scene:({move,idle}:{move:string,idle:boolean})=><div className="scene" data-move={move} data-idle={idle}/>
}))

let root: ReturnType<typeof createRoot>
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  localStorage.removeItem('wickwar.guide.live')
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
})
afterEach(()=>{
  act(()=>root.unmount())
  vi.unstubAllGlobals()
})

function fixture(){
  const data = new Uint8Array(ROOM_SIZE)
  data.set([156,199,67,27,222,23,185,94])
  data[224] = data[258] = 1
  data.fill(9,1041,1049)
  return decodeRoom(data)
}
const key = (key:string)=>window.dispatchEvent(new KeyboardEvent('keydown',{key}))
const buttons = ()=>[...document.querySelectorAll('button')]

test.each([
  [0,1,'Your rival did not press Ready · You win'],
  [0,2,'You did not press Ready · Your rival wins'],
  [1,2,'Your rival did not press Ready · You win'],
  [1,1,'You did not press Ready · Your rival wins'],
] as const)('seat %i sees a no-show result %i without a round reveal',(seat,result,message)=>{
  const room=fixture()
  room.phase=3
  room.game.result=result
  act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={seat}/>))
  expect(document.body.textContent).toContain(message)
  expect(document.body.textContent).not.toContain('Draw')
  expect(document.querySelector('table, .reveal')).toBeNull()
})

test('the opening counts down before the full eight-second selection and both clocks must expire',async()=>{
  const room = fixture()
  const game = room.game
  const onChoose = vi.fn(async()=>{})
  const update = (time:number,slot:number)=>{
    game.lastTime = time
    game.lastSlot = slot
    act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={0} onChoose={onChoose}/>))
    return document.querySelector('.status')?.textContent
  }
  game.startTime = 103
  game.startSlot = 1300
  for(const remaining of [3,2,1]){
    const status = update(103-remaining,1300-remaining*100)
    expect(status).toContain('ROUND 1 · FIGHT')
    expect(status).toMatch(new RegExp(remaining+'$'))
    expect(buttons()).toHaveLength(0)
    expect(document.querySelector('.live-tip')).toBeNull()
    await act(async()=>{key('1')})
  }
  expect(onChoose).not.toHaveBeenCalled()
  expect(update(103,1300)).toContain('Pick a line · 8s')
  expect(buttons()).toHaveLength(7)
  expect(update(107,1700)).toContain('Pick a line · 4s')
  expect(update(108,1800)).toContain('Pick a line · 3s')
  expect(buttons().every(b=>!b.disabled)).toBe(true)
  for(const [time,slot] of [[109,1900],[110,2100],[111,2099]]){
    expect(update(time,slot)).toContain('Too late for this round. If no pick was accepted, the game picks an unused line.')
    expect(buttons()).toHaveLength(7)
    expect(buttons().every(b=>b.disabled)).toBe(true)
    await act(async()=>{buttons()[1].click();key('3')})
  }
  expect(update(111,2100)).not.toContain('Pick a line')
  expect(buttons()).toHaveLength(0)
  await act(async()=>{key('1')})
  expect(onChoose).not.toHaveBeenCalled()
})

test('a pick sent at three seconds can confirm after the cutoff',async()=>{
  const room=fixture()
  let confirm!:()=>void
  const onChoose=vi.fn(()=>new Promise<void>(resolve=>{confirm=resolve}))
  const render=()=>act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={0} onChoose={onChoose}/>))
  Object.assign(room.game,{lastTime:5,lastSlot:500})
  render()
  act(()=>key('3'))
  Object.assign(room.game,{lastTime:6,lastSlot:600})
  render()
  expect(document.body.textContent).toContain('Sending…')
  expect(document.body.textContent).not.toContain('Too late')
  await act(async()=>confirm())
  expect(buttons()[2].getAttribute('aria-pressed')).toBe('true')
  expect(document.body.textContent).not.toContain('Too late')
  act(()=>key('1'))
  expect(onChoose).toHaveBeenCalledOnce()
})

test.each([false,true])('an unconfirmed pick after the cutoff, previous confirmation: %s',async previous=>{
  const room=fixture()
  const onChoose=vi.fn(async()=>{}).mockRejectedValue(Error())
  if(previous) onChoose.mockResolvedValueOnce(undefined)
  const render=()=>act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={0} onChoose={onChoose}/>))
  render()
  if(previous) await act(async()=>key('1'))
  await act(async()=>key('2'))
  expect(document.body.textContent).toContain('Try again')
  Object.assign(room.game,{lastTime:6,lastSlot:600})
  for(const phase of [1,4,2]){
    room.phase=phase
    render()
    expect(document.querySelector('[role=alert]')?.textContent).toBe('We couldn’t confirm your last pick. '+
      (previous?'The last accepted pick counts.':'If no pick was accepted, the game picks an unused line.'))
    expect(document.body.textContent).not.toContain('Try again')
  }
})

test('the second player sees confirmed choices, live samples and a reveal during intermission',async()=>{
  const room = fixture()
  const game = room.game
  const onChoose = vi.fn(async()=>{})
  const update = ()=>act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={1} onChoose={onChoose}/>))
  update()
  expect(buttons()).toHaveLength(7)
  expect(document.querySelector('.live-tip')).toBeTruthy()
  expect(document.querySelector('.status')?.textContent).toContain('8s')
  await act(async()=>{key('1')})
  expect(onChoose).toHaveBeenCalledWith(-3,0)
  expect(buttons()[0].getAttribute('aria-pressed')).toBe('true')
  room.phase = 4
  update()
  act(()=>{key('7')})
  expect(onChoose).toHaveBeenCalledTimes(1)
  room.phase = 2
  game.count[0] = 2
  game.samples[0] = [0,443,-5000]
  update()
  expect(document.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(3)
  expect(document.querySelector('.status')?.textContent).toContain('19s')
  expect(document.querySelector('.status')?.textContent).toContain('?')
  expect(document.querySelector('table')).toBeNull()
  game.count[0] = 3
  update()
  const positions = [...document.querySelectorAll<HTMLElement>('.live-chart .level')].map(el=>parseFloat(el.style.top))
  expect(positions).toHaveLength(7)
  expect(positions[6]-positions[0]).toBeGreaterThanOrEqual(70)
  game.lines[0] = [1,-3]
  game.hits[0] = [false,true]
  game.winners[0] = 2
  game.score = [0,1]
  game.round = 1
  game.startTime = 6
  game.startSlot = 600
  room.phase = 1
  update()
  expect(document.querySelector<HTMLElement>('.scene')?.dataset).toMatchObject({move:'iceberg-drop',idle:'false'})
  expect(document.querySelector('.status')?.textContent).toContain('ROUND 2 in 6s')
  expect(buttons()).toHaveLength(0)
  await act(async()=>{key('5')})
  expect(onChoose).toHaveBeenCalledTimes(1)
  game.lastTime = 2
  game.lastSlot = 200
  update()
  expect(document.querySelector('.status')?.textContent).toContain('ROUND 2 in 4s')
  game.lastTime = 6
  game.lastSlot = 600
  update()
  expect(document.querySelector('.status')?.textContent).toContain('Pick a line · 8s')
  expect(document.querySelector('table')).toBeNull()
  expect(buttons()[0].disabled).toBe(true)
  await act(async()=>{key('1');key('5')})
  expect(onChoose).toHaveBeenCalledTimes(2)
  expect(onChoose).toHaveBeenLastCalledWith(1,1)
  room.phase = 3
  game.result = 4
  update()
  expect(document.querySelector('tbody')?.textContent).toContain('+3 Hit')
  expect(document.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(buttons().every(b=>b.disabled)).toBe(true)
})

test('a refused choice allows retry and the final clip uses the winner even for the losing player',async()=>{
  const room = fixture()
  const onChoose = vi.fn(async()=>{}).mockRejectedValueOnce(new Error('unavailable'))
  const update = ()=>act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={1} onChoose={onChoose}/>))
  update()
  await act(async()=>buttons()[3].click())
  expect(document.querySelector('[role=alert]')).toBeTruthy()
  await act(async()=>buttons()[4].click())
  expect(document.querySelector('[role=alert]')).toBeNull()
  room.phase = 3
  room.game.result = 1
  room.game.lines[0] = [-3,1]
  room.game.hits[0] = [true,false]
  room.game.winners[0] = 1
  update()
  expect(document.querySelector<HTMLElement>('.scene')?.dataset.move).toBe('bonk-counter-3')
  expect(document.querySelector('tbody')?.textContent).toContain('-1 Miss')
})

test('later live duels keep the pick window interactive without tips',()=>{
  localStorage.setItem('wickwar.guide.live','1')
  act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={fixture()} seat={0} onChoose={async()=>{}}/>))
  expect(document.querySelector('.live-tip')).toBeNull()
  expect(buttons().filter(button=>!button.disabled)).toHaveLength(7)
})

test('a PENGU host is the local fighter with the same idle view as a PENGU guest',async()=>{
  const room=fixture()
  act(()=>root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={1}/>))
  const move=document.querySelector('.scene')!.getAttribute('data-move')
  act(()=>root.render(<Battle hostCoin={1} guestCoin={0} room={room} seat={0}/>))
  expect(document.querySelector('.board')!.textContent).toContain('You · PENGU')
  expect(document.querySelector('.scene')!.getAttribute('data-move')).toBe(move)
})

test.each([
  [0,3,0,1], [0,3,1,-1], [3,0,0,-1]
] as const)('local lines for host %i guest %i seat %i',async(host,guest,seat,sign)=>{
  const room=fixture()
  const onChoose=vi.fn(async()=>{})
  const render=()=>act(()=>root.render(<Battle hostCoin={host} guestCoin={guest} room={room} seat={seat} onChoose={onChoose}/>))
  render()
  const pair=sign===1?'BONK / POPCAT':'POPCAT / BONK'
  const [self,rival]=pair.split(' / ')
  expect(document.body.textContent).toContain('▲ '+self+' ahead')
  expect(document.body.textContent).toContain('▼ '+rival+' ahead')
  await act(async()=>{key('1')})
  expect(onChoose).toHaveBeenCalledWith(3*sign,0)
  expect(buttons()[0].getAttribute('aria-pressed')).toBe('true')
  await act(async()=>buttons()[2].click())
  expect(onChoose).toHaveBeenLastCalledWith(sign,0)
  expect(document.querySelector('.status b')?.textContent).toBe('+1')
  room.phase=2
  room.game.count[0]=1
  room.game.samples[0]=[-250]
  render()
  expect(document.querySelector('.plot svg')?.getAttribute('aria-label')).toContain(pair)
  expect(document.querySelector('.level.active b')?.textContent).toBe('+1')
  expect(document.querySelector('rect')?.getAttribute('fill')).toBe(sign===1?'#ff9976':'#c1fc63')
  expect(room.game.samples[0][0]).toBe(-250)
})

test('POPCAT sees both final lines from its own side',()=>{
  const room=fixture()
  room.phase=3
  room.game.result=2
  room.game.lines[0]=[1,-2]
  room.game.hits[0]=[true,true]
  room.game.winners[0]=2
  act(()=>root.render(<Battle hostCoin={0} guestCoin={3} room={room} seat={1}/>))
  expect([...document.querySelectorAll('td')].map(el=>el.textContent)).toEqual(['1','+2 Hit','-1 Hit','You win'])
})

test('an authenticated pick restores the selection without sending a move',()=>{
  const room=fixture()
  const onChoose=vi.fn()
  const render=(privatePick?:number)=>act(()=>root.render(
    <Battle hostCoin={0} guestCoin={1} room={room} seat={0} privatePick={privatePick} onChoose={onChoose}/>))
  render()
  render(0)
  expect(buttons()[3].getAttribute('aria-pressed')).toBe('true')
  expect(onChoose).not.toHaveBeenCalled()
})
