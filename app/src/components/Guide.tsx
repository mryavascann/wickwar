import {useEffect,useState} from 'react'
import type {Side} from './Fighter'
import {Pose} from './Select'

const steps=(pair:string)=>[
  'Watch the '+pair+' chart. Up means your coin is ahead. Each 20-second candle uses recorded prices.',
  'Pick a line. The farther it is, the harder you hit and the harder it is to reach.',
  'Each line burns after one use. Save a strong move for the next round.',
  'If the price touches your line, you hit. Both hit? The farther line wins.',
  'Best of three. Win a live duel and you keep your stake plus 97% of your rival’s.',
  'Your pick stays secret until the candle closes. Fight!'
]
const tips=['Up means your coin is ahead.','Used lines burn. Choose a fresh one.','Both hit? The farther line wins.','Overtime! Check your remaining lines.']

export function firstTime(mode:'trial'|'live'){
  try{return !localStorage.getItem('wickwar.guide.'+mode)}catch{return true}
}
export function dismiss(mode:'trial'|'live'){
  try{localStorage.setItem('wickwar.guide.'+mode,'1')}catch{/* Storage may be blocked. */}
}

type Props={live:true,round:number}|{live?:false,pair:string,side:Side,step:number,next:()=>void,skip:()=>void}
export function Guide(props:Props){
  if(props.live) return <div className="live-tip">{tips[props.round]}</div>
  return <Dialogue {...props} key={props.step}/>
}

function Dialogue({pair,side,step,next,skip}:Extract<Props,{side:Side}>){
  const [fallback,setFallback]=useState(false)
  const lines=steps(pair)
  const line=lines[step]
  const [count,setCount]=useState(()=>window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?line.length:0)
  useEffect(()=>{
    if(count>=line.length) return
    const id=setInterval(()=>setCount(n=>n+1),23)
    return ()=>clearInterval(id)
  },[count>=line.length])
  return <section className="guide" role="dialog" aria-label="How to play">
    {fallback?<Pose side={side}/>:<img src={import.meta.env.BASE_URL+'art/portrait/'+side.toLowerCase()+'.webp'} onError={()=>setFallback(true)} alt=""/>}
    <strong>{side}　{step+1} / {lines.length}</strong>
    <button onClick={skip}>Skip</button>
    <p aria-label={line}>{line.slice(0,count)}</p>
    <button autoFocus aria-label="Next" onClick={next}>▶</button>
  </section>
}
