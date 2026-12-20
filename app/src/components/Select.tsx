import type {ReactNode} from 'react'
import type {Side} from './Fighter'

const frames = {
  BONK: ['bonk/moon-bonk', '497 504 278 451',1909,1375],
  PENGU: ['pengu/iceberg-drop','2 972 307 329',2169,1303]
} as const

// First idle poses from public/art/index.json. Clip the surrounding atlas cells.
export function Pose({side}:{side:Side}){
  const [sheet,box,width,height]=frames[side]
  const [,,w,h]=box.split(' ')
  return <svg className={'pose '+side} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
    <svg width={w} height={h} viewBox={box} overflow="hidden">
      <image href={import.meta.env.BASE_URL+'art/'+sheet+'.webp'} width={width} height={height}/>
    </svg>
  </svg>
}

type Props={
  side:Side|null
  rival:'waiting'|'searching'|'found'
  onPick?:(side:Side)=>void
  help?:boolean
  children?:ReactNode
}
export function Select({side,rival,onPick,children,help}:Props){
  const other:Side=side==='BONK'?'PENGU':'BONK'
  return <section className="select">
    <div className="city"/>
    <div className="logo">
      <h1>WICK<em>WAR</em></h1>
      <div className="eyebrow">BONK / PENGU · BEST OF THREE</div>
    </div>
    <div className="slots" aria-live="polite">
      {[side,rival==='found'?other:null].map((fighter,i)=>
        <div key={i} className="slot">
          {fighter?<Pose side={fighter}/>:<i>?</i>}
          <strong><em>P{i+1}</em> {fighter || (!i?'Select':rival==='searching'?'Searching…':'Waiting')}</strong>
        </div>)}
    </div>
    {children || (side ? <strong className="fight">{rival==='found'?'FIGHT':'VS'}</strong> :
      <div className="roster">
        <h2>{help?'Pick your guide':'Choose your fighter'}</h2>
        {(['BONK','PENGU'] as const).map(s=><button key={s} onClick={()=>onPick?.(s)}>
          <Pose side={s}/><b>{s}</b>
        </button>)}
        <p>Free trial · Hit the farthest line in 20 seconds.</p>
      </div>)}
  </section>
}
