// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {Select} from './Select'

let root:Root
let host:HTMLDivElement

beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  host=document.createElement('div')
  document.body.append(host)
  root=createRoot(host)
})

afterEach(()=>{
  act(()=>root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function render(side:'BONK'|'PENGU'|null='BONK',onPick=vi.fn()){
  act(()=>root.render(<Select side={side} otherSide={side==='BONK'?'PENGU':'BONK'} rival="found" onPick={onPick} cards={{disabled:false}}/>))
  return onPick
}

function load(container:Element){
  const image=container.querySelector<HTMLImageElement>('img')!
  Object.defineProperties(image,{naturalWidth:{value:1400},naturalHeight:{value:900}})
  act(()=>image.dispatchEvent(new Event('load')))
  return image
}

function control(){
  return host.querySelector<HTMLElement>('[aria-label="Turn BONK"]')!
}

function angle(element=control()){
  return Number(element.getAttribute('aria-valuenow'))
}

function pointer(element:HTMLElement,type:string,x:number,y=0){
  const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0})
  Object.defineProperty(event,'pointerId',{value:7})
  act(()=>element.dispatchEvent(event))
}

test('both fighters start facing forward, and each cell uses the loaded atlas dimensions',()=>{
  render()
  const slot=host.querySelectorAll('.slot')[0]
  expect(slot.querySelector('.pose.BONK')).toBeTruthy()
  load(slot)
  load(host.querySelectorAll('.slot')[1])
  expect(slot.querySelector('.pose')).toBeNull()
  expect(angle()).toBe(0)
  expect(angle(host.querySelector<HTMLElement>('[aria-label="Turn PENGU"]')!)).toBe(0)
  expect(slot.querySelector<HTMLElement>('.turntable-frame')?.style.getPropertyValue('--turn-ratio')).toBe(String(350/450))
})

test('dragging captures the pointer, turns both ways and hides the hint only after a drag',()=>{
  render()
  load(host.querySelector('.slot')!)
  const bonk=control()
  bonk.setPointerCapture=vi.fn()
  expect(host.textContent).toContain('Drag to turn')
  pointer(bonk,'pointerdown',100)
  pointer(bonk,'pointermove',100,80)
  pointer(bonk,'pointerup',100,80)
  expect(host.textContent).toContain('Drag to turn')
  pointer(bonk,'pointerdown',100)
  expect(bonk.setPointerCapture).toHaveBeenCalledWith(7)
  pointer(bonk,'pointermove',140)
  expect(angle()).toBe(45)
  expect(host.textContent).not.toContain('Drag to turn')
  pointer(bonk,'pointermove',60)
  expect(angle()).toBe(315)
  pointer(bonk,'pointermove',420)
  expect(angle()).toBe(0)
  pointer(bonk,'pointerup',420)
  pointer(bonk,'pointermove',460)
  expect(angle()).toBe(0)
})

test('arrow keys turn a slot and the roster stays on the front frame while it handles clicks',()=>{
  const onPick=render()
  load(host.querySelector('.slot')!)
  const bonk=control()
  act(()=>bonk.focus())
  act(()=>bonk.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true})))
  expect(angle()).toBe(315)
  act(()=>bonk.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})))
  expect(angle()).toBe(0)
  const card=host.querySelector<HTMLButtonElement>('.roster button')!
  const image=load(card)
  expect(image.style.left).toBe('0%')
  expect(image.style.top).toBe('0%')
  expect(card.querySelector('[tabindex], [role="slider"]')).toBeNull()
  act(()=>card.click())
  expect(onPick).toHaveBeenCalledWith('BONK')
})

test('a failed atlas shows the existing pose',()=>{
  render()
  const slot=host.querySelector('.slot')!
  const image=load(slot)
  act(()=>image.dispatchEvent(new Event('error')))
  expect(slot.querySelector('.pose.BONK image')?.getAttribute('href')).toContain('moon-bonk.webp')
  expect(control()).toBeNull()
})

test.each([false,true])('picking P1 ends facing forward with reduced motion set to %s',reduced=>{
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:reduced})))
  render('BONK')
  load(host.querySelector('.slot')!)
  act(()=>host.querySelector<HTMLButtonElement>('.roster button')!.click())
  act(()=>vi.advanceTimersByTime(75))
  expect(angle()).toBe(reduced?0:45)
  act(()=>vi.advanceTimersByTime(525))
  expect(angle()).toBe(0)
})

function withMouse(fine=true){
  vi.stubGlobal('matchMedia',(query:string)=>({matches:fine && query.includes('hover'),media:query,
    addEventListener(){},removeEventListener(){}}))
  vi.stubGlobal('innerWidth',1000)
}
function centerAt(element:HTMLElement,x:number){
  element.getBoundingClientRect=()=>({left:x-50,right:x+50,top:0,bottom:100,width:100,height:100,x:x-50,y:0,toJSON(){}}) as DOMRect
}
function look(x:number){
  const event=new MouseEvent('pointermove',{clientX:x,clientY:300})
  Object.defineProperty(event,'pointerType',{value:'mouse'})
  act(()=>window.dispatchEvent(event))
}

test('the fighter looks toward the mouse and faces you when it is near',()=>{
  withMouse()
  render()
  load(host.querySelectorAll('.slot')[0])
  centerAt(control(),500)
  look(500); expect(angle()).toBe(0)
  look(400); expect(angle()).toBe(45)
  look(40); expect(angle()).toBe(90)
  look(600); expect(angle()).toBe(315)
  look(990); expect(angle()).toBe(270)
})

test('a drag wins over the mouse for a moment, then the fighter follows again',()=>{
  vi.useFakeTimers()
  withMouse()
  render()
  load(host.querySelectorAll('.slot')[0])
  const element=control()
  centerAt(element,500)
  pointer(element,'pointerdown',500)
  pointer(element,'pointermove',660)
  pointer(element,'pointerup',660)
  const dragged=angle()
  expect(dragged).toBe(180)
  look(990); expect(angle()).toBe(dragged)
  act(()=>vi.advanceTimersByTime(3000))
  look(990); expect(angle()).toBe(270)
})

test('touch screens keep drag only',()=>{
  withMouse(false)
  render()
  load(host.querySelectorAll('.slot')[0])
  centerAt(control(),500)
  look(40)
  expect(angle()).toBe(0)
})
