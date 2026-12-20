// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,test,vi} from 'vitest'
import {Battle} from './Battle'
import {decodeRoom,ROOM_SIZE} from './room'

const stage=vi.hoisted(()=>({load:vi.fn(),draw:vi.fn(),preload:vi.fn(),destroy:vi.fn()}))
vi.mock('../scene/stage',()=>({createStage:async()=>stage}))

test.each([
  [0,'pengu-counter--1','−1 hit · BONK missed'],
  [1,'aurora-spin','+2 beats −1 · farther from the open']
] as const)('seat %i keeps a delayed reveal through polling until the last frame',async(seat,move,detail)=>{
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  let frame:FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frame=cb;return 1})
  vi.stubGlobal('cancelAnimationFrame',vi.fn())
  const bytes=new Uint8Array(ROOM_SIZE)
  bytes.set([156,199,67,27,222,23,185,94])
  bytes[224]=1
  const room=decodeRoom(bytes)
  const root=createRoot(document.body)
  const render=async()=>act(async()=>{root.render(<Battle hostCoin={0} guestCoin={1} room={room} seat={seat}/>)})
  const tick=async(ms:number)=>act(async()=>{frame(ms)})
  try{
    await render()
    await vi.waitFor(()=>expect(stage.load).toHaveBeenCalled())
    await tick(0)
    expect(stage.draw).toHaveBeenLastCalledWith(expect.anything(),0,false,true)
    let ready!:()=>void
    stage.load.mockReturnValueOnce(new Promise<void>(resolve=>{ready=resolve}))
    room.game.round=1
    room.game.lines[0]=seat===0?[2,-1]:[1,-2]
    room.game.hits[0]=[seat===1,true]
    room.game.winners[0]=2
    await render()
    const result=()=>document.querySelector('[role="status"][aria-label="Round result"]')
    expect(result()).toBeNull()
    expect(document.querySelectorAll('button')).toHaveLength(7)
    await act(async()=>{ready()})
    await tick(900)
    room.phase=2
    await render()
    await tick(4000)
    expect(result()?.textContent).toContain('PENGU TAKES THE ROUND')
    expect(result()?.textContent).toContain(detail)
    expect(stage.draw).toHaveBeenLastCalledWith(expect.objectContaining({move}),186,false,false)
    expect(document.querySelector('.reveal .live-chart')).toBeTruthy()
    await render()
    await tick(5100)
    expect(result()).toBeNull()
    expect(stage.draw).toHaveBeenLastCalledWith(expect.objectContaining({move}),251,false,false)
    await tick(5200)
    expect(stage.draw).toHaveBeenLastCalledWith(expect.anything(),0,false,true)
    expect(stage.preload).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.reveal')).toBeNull()
    await render()
    expect(stage.load).toHaveBeenCalledTimes(3)
  }finally{
    act(()=>root.unmount())
    vi.unstubAllGlobals()
  }
})
