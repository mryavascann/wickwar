import {useRef,useState,type ReactNode} from 'react'
import './Select.css'
import type {Side} from './Fighter'
import {Turntable} from './Turntable'
import {devnetPaused} from '../live/config'

import {byName,playable} from '../coins'

// Clip a single idle pose or front view from its sheet.
export function Pose({side}:{side:Side}){
  const {character,pose,poseSheet}=byName(side)
  if(!pose || !poseSheet) return <svg className="pose" viewBox="0 0 8 9" aria-hidden="true">
    <image href={import.meta.env.BASE_URL+'art/'+character+'/turn.webp'} width="32" height="18" preserveAspectRatio="none"/>
  </svg>
  const sheet=character+'/'+poseSheet
  const [box,width,height]=pose
  const [,,w,h]=box.split(' ')
  return <svg className={'pose '+side} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
    <svg width={w} height={h} viewBox={box} overflow="hidden">
      <image href={import.meta.env.BASE_URL+'art/'+sheet+'.webp'} width={width} height={height}/>
    </svg>
  </svg>
}

type Props={
  side:Side|null
  otherSide?:Side
  rival:'waiting'|'searching'|'found'
  onPick?:(side:Side)=>void
  cards?:{labels?:readonly string[],disabled:boolean}
  help?:boolean
  children?:ReactNode
}
export function Select({side,otherSide,rival,onPick,children,help,cards}:Props){
  const other=otherSide && (children || cards || rival==='found') ? otherSide : null
  const pair=side && other?[byName(side),byName(other)].sort((a,b)=>a.index-b.index):null
  const [pick,setPick]=useState<{side:Side,count:number}>()
  const [showHint,setShowHint]=useState(true)
  const firstFighter=useRef<HTMLButtonElement>(null)
  const roster=<div className={'roster'+(playable.length>2?' expanded':'')}>
    <h2>{help?'Pick your guide':'Choose your fighter'}</h2>
    {playable.map(({name:s,index:i,color})=><button key={s} ref={i===0?firstFighter:undefined}
      style={i<2?undefined:{background:'linear-gradient(120deg,#222941,'+color+')',borderColor:side===s?undefined:color}} disabled={cards?.disabled}
      aria-pressed={cards?side===s:undefined} onClick={()=>{
        setPick(previous=>({side:s,count:(previous?.count??0)+1}))
        onPick?.(s)
      }}>
      <Turntable side={s} fallback={<Pose side={s}/>}/><b>{s}{cards?.labels && <small>{cards.labels[i]}</small>}</b>
    </button>)}
    <div className="locked-fighter">
      <span aria-hidden="true">?</span><b>Season 2 fighter · community vote</b>
    </div>
    {!cards && <p>Free trial · Hit the farthest line in 20 seconds.</p>}
  </div>
  return <section className="select">
    <div className="city"/>
    <div className="logo">
      <h1>WICK<em>WAR</em></h1>
      {!side && !children && !cards ? <>
        <div className="play-modes">
          <a href="?live&net=mainnet">Live duel<small>Mainnet · Real tokens · $1 or $5</small></a>
          <button onClick={()=>firstFighter.current?.focus()}>Free trial<small>Bot · Recorded prices</small></button>
        </div>
        {devnetPaused()?<span className="live-link">Devnet duel · Under maintenance</span>
          :<a className="live-link" href="?live&net=devnet">Devnet duel · Test tokens only</a>}
      </> : <div className="eyebrow">{pair?pair.map(c=>c.name).join(' / '):children || cards?'QUICK MATCH':'FREE TRIAL'} · BEST OF THREE</div>}
    </div>
    <div className="slots" aria-live="polite">
      {[side,rival==='found'?other:null].map((fighter,i)=>
        <div key={i} className="slot">
          {fighter?<Turntable key={fighter} side={fighter} fallback={<Pose side={fighter}/>} interactive
            spin={i===0 && pick?.side===fighter?pick.count:undefined} onDrag={()=>setShowHint(false)}/>:<i>?</i>}
          <strong><em>P{i+1}</em> {fighter || (!i?'Select':rival==='searching'?'Searching…':'Waiting')}</strong>
          {i===0 && fighter && showHint && <small className="turntable-hint">Drag to turn</small>}
        </div>)}
    </div>
    {cards && roster}
    {children || (!cards && (side ? <strong className="fight">{rival==='found'?'FIGHT':'VS'}</strong> : roster))}
  </section>
}
