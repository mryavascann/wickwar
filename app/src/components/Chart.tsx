import { lines } from '../engine/rules'
import { pathFor, remaining, type Match } from '../engine/match'
import { rate } from '../engine/bots'
import {pairLines,trialPair} from '../coins'
const q=pairLines(0,1)

export const label = (line:number) => line>0 ? '+'+line : String(line)
export const keys = [...lines].reverse()

export function Chart({game,selected,onPick,paused}:{game:Match,paused?:boolean,selected:number|null,onPick:(d:number)=>void}) {
  const count = game.phase==='pick'?1:game.phase==='candle'?1+Math.floor(game.elapsed/500):41
  const path = pathFor(game).slice(0,count)
  const available = remaining(game)
  // Reserve a margin beyond the outer lines for unusually long wicks.
  const max = Math.max(...path.map(Math.abs),q[2])
  function y(v:number) {
    const dist = Math.abs(v)
    const height = dist<=q[2] ? 38*dist/q[2] : 38+10*(dist-q[2])/(max-q[2])
    return 50-Math.sign(v)*height
  }
  const points = path.map((v,i)=>[i*2.5,y(v)].join(',')).join(' ')
  return <div className="chart">
    <div className="plot">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label={trialPair+' relative price path'}>
        <polyline points={points} fill="none" stroke="#fff" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
      </svg>
      <i style={{left:(count-1)*2.5+'%',top:y(path[count-1])+'%'}}/>
    </div>
    {keys.map((d,i)=>{
      const active = selected===d
      const burnt = !available.includes(d) && !active
      const top = d===0?50:y(Math.sign(d)*q[Math.abs(d)-1])
      return <button key={d} style={{top:top+'%'}} className={'level '+(active?'active':burnt?'spent':'')}
        disabled={paused||game.phase!=='pick'||burnt} aria-pressed={active} onClick={()=>onPick(d)}>
        <kbd>{i+1}</kbd><b>{label(d)}</b><span/><small>{d===0?'always':rate(d)*100+'%'}</small>
      </button>
    })}
  </div>
}
