import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent,type PointerEvent,type ReactNode} from 'react'
import type {Side} from './Fighter'
import './Turntable.css'

const columns=4
const rows=2
const frames=columns*rows
const step=40
const pause=2500
const wrap=(frame:number)=>(frame%frames+frames)%frames

type Props={
  side:Side
  fallback:ReactNode
  interactive?:boolean
  spin?:number
  onDrag?:()=>void
}

export function Turntable({side,fallback,interactive=false,spin,onDrag}:Props){
  const [ratio,setRatio]=useState(0)
  const [failed,setFailed]=useState(false)
  const [frame,setFrame]=useState(0)
  const drag=useRef<{id:number,x:number}|null>(null)
  const timer=useRef<number|undefined>(undefined)
  const slot=useRef<HTMLDivElement>(null)
  const held=useRef(false)
  const release=useRef<number|undefined>(undefined)
  const available=ratio>0 && !failed
  const active=interactive && available

  function stopSpin(){
    window.clearInterval(timer.current)
    timer.current=undefined
  }

  // After a drag or a key press the fighter keeps the chosen angle for a moment.
  function hold(){
    held.current=true
    window.clearTimeout(release.current)
    release.current=window.setTimeout(()=>{held.current=false},pause)
  }
  useEffect(()=>()=>window.clearTimeout(release.current),[])

  // With a mouse, the fighter turns its face toward the cursor: front when the
  // cursor is over it, a three-quarter view nearby and its side further away.
  useEffect(()=>{
    if(!active || !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return
    function follow(event:globalThis.PointerEvent){
      if(event.pointerType!=='mouse' || drag.current || held.current || timer.current!==undefined) return
      const box=slot.current?.getBoundingClientRect()
      if(!box?.width) return
      const offset=event.clientX-(box.left+box.width/2)
      const distance=Math.abs(offset)
      const near=distance<box.width*2.5
      setFrame(distance<box.width/2?0:offset<0?(near?1:2):(near?7:6))
    }
    window.addEventListener('pointermove',follow)
    return ()=>window.removeEventListener('pointermove',follow)
  },[active])

  useEffect(()=>{
    if(!active || !spin) return
    setFrame(0)
    if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let index=0
    timer.current=window.setInterval(()=>{
      index++
      setFrame(wrap(index))
      if(index===frames) stopSpin()
    },75)
    return stopSpin
  },[active,spin])

  function startDrag(event:PointerEvent<HTMLDivElement>){
    if(event.button!==0 || drag.current) return
    stopSpin()
    hold()
    drag.current={id:event.pointerId,x:event.clientX}
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function moveDrag(event:PointerEvent<HTMLDivElement>){
    const current=drag.current
    if(!current || current.id!==event.pointerId) return
    const turns=Math.trunc((event.clientX-current.x)/step)
    if(!turns) return
    current.x+=turns*step
    setFrame(previous=>wrap(previous+turns))
    onDrag?.()
  }

  function endDrag(event:PointerEvent<HTMLDivElement>){
    if(drag.current?.id!==event.pointerId) return
    drag.current=null
    hold()
  }

  function turnWithKey(event:KeyboardEvent<HTMLDivElement>){
    if(event.key!=='ArrowLeft' && event.key!=='ArrowRight') return
    event.preventDefault()
    stopSpin()
    hold()
    const direction=event.key==='ArrowRight'?1:-1
    setFrame(previous=>wrap(previous+direction))
  }

  return <>
    {!available && fallback}
    {!failed && <div ref={slot} className={interactive?'turntable-slot':'turntable-card'} hidden={!available}
      {...(active && {
        role:'slider',tabIndex:0,'aria-label':`Turn ${side}`,
        'aria-valuemin':0,'aria-valuemax':315,'aria-valuenow':frame*45,'aria-valuetext':`${frame*45} degrees`,
        onPointerDown:startDrag,onPointerMove:moveDrag,onPointerUp:endDrag,
        onPointerCancel:endDrag,onLostPointerCapture:endDrag,onKeyDown:turnWithKey
      })}>
      <div className="turntable-frame" style={{'--turn-ratio':ratio} as CSSProperties}>
        <img src={`${import.meta.env.BASE_URL}art/${side.toLowerCase()}/turn.webp`} alt="" draggable={false}
          style={{left:`${-(frame%columns)*100}%`,top:`${-Math.floor(frame/columns)*100}%`}}
          onLoad={({currentTarget:{naturalWidth,naturalHeight}})=>{
            if(naturalWidth && naturalHeight) setRatio((naturalWidth/columns)/(naturalHeight/rows))
            else setFailed(true)
          }} onError={()=>setFailed(true)}/>
      </div>
    </div>}
  </>
}
