import {useEffect,useRef,useState} from 'react'
import {coins} from '../coins'
import {clips} from './timeline'
import {frameAt} from './effects'
import type {Stage} from './stage'
import {Pose} from '../components/Select'
import {playHit} from '../components/sfx'

// A lost graphics context or a failed load rebuilds the stage this many times
// before the arena falls back to still fighters.
const RETRIES=2
const RETRY_MS=800

type Props={defender?:string,move:string,miss:boolean,idle:boolean,loop?:boolean,debug?:boolean,onReady?:()=>void,
  preload?:boolean,onEnd?:()=>void}

export function Scene({move,defender,miss,idle,loop,debug,onReady,preload,onEnd}:Props){
  const host=useRef<HTMLDivElement>(null)
  const fps=useRef<HTMLElement>(null)
  const engine=useRef<Promise<Stage>|null>(null)
  const warmed=useRef('')
  const [failed,setFailed]=useState(false)
  const [build,setBuild]=useState(0)
  const tries=useRef(0)
  const retry=useRef<number|undefined>(undefined)
  const recover=useRef<(error:unknown)=>boolean>(()=>false)
  // Schedules a fresh stage. False once the retries are spent.
  recover.current=error=>{
    console.error(error)
    if(retry.current!==undefined) return true
    if(tries.current>=RETRIES) return false
    tries.current++
    retry.current=window.setTimeout(()=>{retry.current=undefined;setBuild(n=>n+1)},RETRY_MS)
    return true
  }
  useEffect(()=>()=>window.clearTimeout(retry.current),[])
  useEffect(()=>{tries.current=0},[move])
  useEffect(()=>{
    const container=host.current!
    warmed.current=''
    const task=import('./stage').then(({createStage})=>createStage(container))
    engine.current=task
    function lost(event:Event){
      event.preventDefault()
      recover.current(Error('WebGL context lost'))
    }
    container.addEventListener('webglcontextlost',lost,true)
    return ()=>{
      container.removeEventListener('webglcontextlost',lost,true)
      void task.then(s=>s.destroy(),()=>{})
    }
  },[build])
  useEffect(()=>{
    let stopped=false,id=0
    let cancelHit:(()=>void)|undefined
    const clip=defender?{...clips[move],defender}:clips[move]
    const pair=[clip.attacker,clip.defender].sort().join('/')
    function fail(error:unknown){
      if(stopped) return
      if(recover.current(error)) return
      setFailed(true)
      onReady?.()
      onEnd?.()
    }
    engine.current!.then(async stage=>{
      if(stopped) return
      await stage.load(clip)
      if(stopped) return
      let start=-1, mark=0, count=0, prev=-1
      function tick(now:number){
        if(stopped) return
        if(start<0) start=mark=now
        const f=frameAt(now-start,idle?240:clip.end,!!loop||idle)
        if(f!==prev){
          try {stage.draw(clip,f,miss,idle)} catch(error){fail(error);return}
          if(prev<0){
            if(!idle && !miss && !loop) cancelHit=playHit(clip.impact/60)
            tries.current=0
            setFailed(false)
            onReady?.()
            if(preload && warmed.current!==pair){
              warmed.current=pair
              void stage.preload(clip)
            }
          }
          prev=f
          count++
        }
        if(!idle && !loop && now-start>=clip.end*1000/60 && onEnd){
          onEnd()
          return
        }
        if(now-mark>=1000){
          if(fps.current) fps.current.textContent=Math.round(count*1000/(now-mark))+' FPS'
          mark=now
          count=0
        }
        id=requestAnimationFrame(tick)
      }
      id=requestAnimationFrame(tick)
    }).catch(fail)
    return ()=>{stopped=true;cancelAnimationFrame(id);cancelHit?.()}
  },[move,defender,miss,idle,loop,onReady,onEnd,preload,build])
  const fighters=[clips[move].attacker,defender??clips[move].defender].map(f=>coins.find(c=>c.character===f)!.name)
  return <div className="scene"><div ref={host} style={{width:'100%',height:'100%'}}/>
    {debug && <small ref={fps} style={{position:'absolute',right:6,bottom:6,background:'#000c',color:'white',padding:4}}>FPS</small>}
    {failed && <div className="scene-fallback" role="img" aria-label={fighters.join(' versus ')}>
      {fighters.map((side,i)=><Pose key={i} side={side}/>)}
    </div>}
  </div>
}
