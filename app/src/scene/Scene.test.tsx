// @vitest-environment jsdom
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {Scene} from './Scene'
import {Music} from '../components/Music'
import {clips} from './timeline'

const created=vi.hoisted(()=>[] as {load:ReturnType<typeof vi.fn>,draw:ReturnType<typeof vi.fn>,
  preload:ReturnType<typeof vi.fn>,destroy:ReturnType<typeof vi.fn>}[])
const plan=vi.hoisted(()=>({failures:0}))
vi.mock('./stage',()=>({createStage:async(host:HTMLDivElement)=>{
  const failing=created.length<plan.failures
  const canvas=document.createElement('canvas')
  host.appendChild(canvas)
  const stage={
    load:vi.fn(async()=>{if(failing) throw Error('context lost')}),
    draw:vi.fn(),preload:vi.fn(),destroy:vi.fn(()=>canvas.remove())
  }
  created.push(stage)
  return stage
}}))

let root:Root
let host:HTMLDivElement

beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.spyOn(console,'error').mockImplementation(()=>{})
  created.length=0
  host=document.createElement('div')
  document.body.append(host)
  root=createRoot(host)
})

afterEach(()=>{
  act(()=>root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function render(){
  await act(async()=>root.render(<Scene move="pengu-counter-2" miss={false} idle={false}/>))
}
async function settle(ms=0){
  await act(async()=>{await vi.advanceTimersByTimeAsync(ms)})
}

function mockSound(){
  vi.useFakeTimers()
  plan.failures=0
  vi.stubGlobal('Audio',class {
    canPlayType(){return 'probably'}
    play=async()=>{}
    pause=vi.fn()
  })
  const start=vi.fn(), stop=vi.fn(), disconnect=vi.fn(), opened=vi.fn()
  const param=()=>({value:0,setValueAtTime:vi.fn(),linearRampToValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()})
  const node=()=>({connect:vi.fn(),disconnect,start,stop,frequency:param(),gain:param(),Q:param()})
  vi.stubGlobal('AudioContext',class {
    constructor(){opened()}
    state='running'
    currentTime=7
    sampleRate=48000
    destination={}
    createGain=node
    createBufferSource=node
    createOscillator=node
    createBiquadFilter=node
    createBuffer=()=>({getChannelData:()=>new Float32Array(48000)})
    createDynamicsCompressor=()=>({...node(),threshold:param(),knee:param(),ratio:param(),attack:param(),release:param()})
  })
  async function show(move='moon-bonk',idle=false,miss=false){
    await act(async()=>root.render(<><Music track="battle" skipStart/>
      <Scene move={move} idle={idle} miss={miss}/></>))
  }
  const toggle=()=>act(()=>host.querySelector<HTMLButtonElement>('.music')!.click())
  return {start,stop,opened,disconnect,show,toggle}
}

afterEach(()=>{
  history.replaceState(null,'','/')
  localStorage.clear()
  sessionStorage.clear()
})

test.each(['?mute','saved','unsupported'])('hit still renders silently: %s',async mode=>{
  const {show,opened,start}=mockSound()
  if(mode==='saved') localStorage.setItem('wickwar.music','off')
  if(mode==='?mute') history.replaceState(null,'','?mute')
  if(mode==='unsupported') vi.stubGlobal('AudioContext',undefined)
  await show()
  act(()=>document.body.click())
  await settle(100)
  expect(created[0].draw).toHaveBeenCalled()
  expect(opened).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

test('first hit frame starts the charge with the scene, lands on contact once, Off cancels and On reuses audio',async()=>{
  const {show,opened,start,stop,disconnect,toggle}=mockSound()
  await show('moon-bonk',true)
  await settle(100)
  expect(opened).not.toHaveBeenCalled()
  act(()=>document.body.click())
  await settle(100)
  await show('moon-bonk',false,true)
  await settle(100)
  await show()
  expect(start).not.toHaveBeenCalled()
  await settle(250)
  const hit=7+clips['moon-bonk'].impact/60
  // The charge starts with the scene and builds up to the contact frame.
  expect(start.mock.calls.map(([t])=>t).sort((a,b)=>a-b)).toEqual([7,7,hit,hit])
  toggle()
  expect(disconnect).toHaveBeenCalled()
  await show('pengu-counter-2')
  await settle(100)
  expect(start).toHaveBeenCalledTimes(4)
  toggle()
  await show('dig-strike')
  await settle(100)
  expect(start).toHaveBeenCalledTimes(8)
  stop.mockClear()
  await show('dig-strike',true)
  expect(stop).toHaveBeenCalledTimes(4)
  expect(opened).toHaveBeenCalledOnce()
})

test('warms the actual pair once, then refreshes on a new opponent',async()=>{
  vi.useFakeTimers()
  plan.failures=0
  async function show(move:string,defender:string){
    await act(async()=>root.render(<Scene move={move} defender={defender} miss={false} idle preload/>))
    await settle(100)
  }
  await show('moon-claw','fartcoin')
  await show('fartcoin-counter-2','mew')
  await show('moon-claw','pengu')
  const preload=created[0].preload
  expect(preload).toHaveBeenCalledTimes(2)
  expect(preload).toHaveBeenNthCalledWith(1,expect.objectContaining({attacker:'mew',defender:'fartcoin'}))
  expect(preload).toHaveBeenNthCalledWith(2,expect.objectContaining({attacker:'mew',defender:'pengu'}))
})

test('a scene that fails once rebuilds its stage and plays',async()=>{
  vi.useFakeTimers()
  plan.failures=1
  await render()
  await settle(2000)
  expect(created).toHaveLength(2)
  expect(created[0].destroy).toHaveBeenCalled()
  await settle(100)
  expect(created[1].draw).toHaveBeenCalled()
  expect(host.textContent).not.toContain('Scene unavailable')
  expect(host.querySelector('.scene-fallback')).toBeNull()
})

test('a scene that keeps failing shows both fighters instead of an empty arena',async()=>{
  vi.useFakeTimers()
  plan.failures=10
  await render()
  // React renders each rebuild when an act scope ends.
  for(let i=0;i<6;i++) await settle(1000)
  expect(created.length).toBeLessThanOrEqual(3)
  const fallback=host.querySelector('.scene-fallback')
  expect(fallback).toBeTruthy()
  expect(fallback!.querySelectorAll('.pose')).toHaveLength(2)
  expect(fallback!.querySelector('.pose.PENGU')).toBeTruthy()
  expect(fallback!.querySelector('.pose.BONK')).toBeTruthy()
})

test('a lost graphics context rebuilds the stage',async()=>{
  vi.useFakeTimers()
  plan.failures=0
  await render()
  await settle(0)
  expect(created).toHaveLength(1)
  const lost=new Event('webglcontextlost',{cancelable:true})
  await act(async()=>{host.querySelector('canvas')!.dispatchEvent(lost)})
  expect(lost.defaultPrevented).toBe(true)
  await settle(2000)
  expect(created).toHaveLength(2)
  expect(created[0].destroy).toHaveBeenCalled()
})
