import type {PlayerView} from './playerView'
import './Chart.css'
import { lines } from '../engine/rules'
import { pathFor, remaining, type Match } from '../engine/match'
import { rate } from '../engine/bots'
import { levelY, priceY } from '../engine/scale'

export const label = (line:number) => line>0 ? '+'+line : String(line)
export const keys = [...lines].reverse()

export function Direction({view,line}:{view:PlayerView,line:number}) {
  if(Math.abs(line)!==3) return null
  return <em className="direction">{line>0?'▲ '+view.self:'▼ '+view.rival} ahead</em>
}

type PlotProps = {path:number[], thresholds:number[], title:string, showCandle?:boolean}

export function PricePlot({path,thresholds,title,showCandle=true}:PlotProps) {
  const high = Math.max(...path)
  const low = Math.min(...path)
  const peak = Math.max(high,-low)
  const y = (ppm:number)=>priceY(ppm,thresholds,peak)
  const end = path.at(-1)!
  const color = end>=0?'#c1fc63':'#ff9976'
  // Forty intervals use 92% of the plot, leaving the right edge for the candle.
  const step = 92/40
  return <div className="plot">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label={title}>
      <polyline points={path.map((v,i)=>[i*step,y(v)].join(',')).join(' ')}
        fill="none" stroke="white" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
      {showCandle && <>
        <line x1="97" x2="97" y1={y(high)} y2={y(low)}
          stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke"/>
        <rect x="95" width="4" y={Math.min(y(end),50)} height={Math.max(.35,Math.abs(y(end)-50))} fill={color}/>
      </>}
    </svg>
    <i style={{left:(path.length-1)*step+'%',top:y(end)+'%'}}/>
  </div>
}

export function Chart({game,view,selected,onPick,paused}:{view:PlayerView,game:Match,paused?:boolean,selected:number|null,onPick:(d:number)=>void}) {
  const count = game.phase==='pick'?1:game.phase==='candle'?1+Math.floor(game.elapsed/500):41
  const path = pathFor(game).slice(0,count).map(view.convert)
  const available = remaining(game)
  return <div className="chart">
    <PricePlot path={path} thresholds={game.thresholds} showCandle={game.phase!=='pick'}
      title={view.pair+' relative price path'}/>
    {keys.map((d,i)=>{
      const canonical = view.convert(d)
      const active = selected===canonical
      const burnt = !available.includes(canonical) && !active
      return <button key={d} style={{top:levelY(d)+'%'}} className={'level '+(active?'active':burnt?'spent':'')}
        disabled={paused||game.phase!=='pick'||burnt} aria-pressed={active} onClick={()=>onPick(canonical)}>
        <Direction view={view} line={d}/>
        <kbd>{i+1}</kbd><b>{label(d)}</b><span/><small>{d===0?'always':rate(d)*100+'%'}</small>
      </button>
    })}
  </div>
}
