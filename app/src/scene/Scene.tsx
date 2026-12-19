import {useEffect,useRef,useState} from 'react'
import {clips} from './timeline'
import {frameAt} from './effects'
import type {Stage} from './stage'

type Props={move:string,miss:boolean,idle:boolean,loop?:boolean,debug?:boolean,onReady?:()=>void,
  preload?:boolean,onEnd?:()=>void}

export function Scene({move,miss,idle,loop,debug,onReady,preload,onEnd}:Props){
  const host=useRef<HTMLDivElement>(null)
  const fps=useRef<HTMLElement>(null)
  const engine=useRef<Promise<Stage>|null>(null)
  const warmed=useRef(false)
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    const container=host.current!
    const task=import('./stage').then(({createStage})=>createStage(container))
    engine.current=task
    return ()=>{ void task.then(s=>s.destroy(),()=>{}) }
  },[])
  useEffect(()=>{
    let stopped=false,id=0
    const clip=clips[move]
    function fail(error:unknown){
      if(stopped) return
      console.error(error)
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
            setFailed(false)
            onReady?.()
            if(preload && !warmed.current){
              warmed.current=true
              void stage.preload()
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
    return ()=>{stopped=true;cancelAnimationFrame(id)}
  },[move,miss,idle,loop,onReady,onEnd,preload])
  return <div className="scene"><div ref={host} style={{width:'100%',height:'100%'}}/>
    {debug && <small ref={fps} style={{position:'absolute',right:6,bottom:6,background:'#000c',color:'white',padding:4}}>FPS</small>}
    {failed && <span style={{position:'absolute',left:8,bottom:8}}>Scene unavailable</span>}
  </div>
}
