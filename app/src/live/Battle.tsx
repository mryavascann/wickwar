import { useCallback, useEffect, useRef, useState } from 'react'
import { Fighter } from '../components/Fighter'
import { battle } from '../components/battle'
import { RoundBanner } from '../components/RoundBanner'
import {playerView,type PlayerView} from '../components/playerView'
import { Direction, keys, label, PricePlot } from '../components/Chart'
import { levelY } from '../engine/scale'
import {coins,pairLines} from '../coins'
import type { Round } from '../engine/rules'
import { Scene } from '../scene/Scene'
import type { Room } from './room'
import { selectionSeconds, canSendPick } from './policy'
import { readyOutcome } from './readyOutcome'
import {Guide,dismiss,firstTime} from '../components/Guide'
import './battle.css'

type Props = {
  room: Room
  seat: 0 | 1
  hostCoin: number
  guestCoin: number
  privatePick?: number
  onChoose?: (line:number, round:number)=>Promise<void>
}
const sides=coins.map(c=>c.name)
type Market={view:PlayerView,thresholds:number[]}
const verdict = (point:number)=>point===0?'Draw':point===1?'You win':'Rival wins'
const describe = (line:number,hit:boolean)=>label(line)+(hit?' Hit':' Miss')

function historyFor({room:{game,phase},seat}:Props):Round[] {
  // DONE retains the final round index. A timeout never reveals the unfinished round.
  const count = game.round + Number(phase===3 && game.result>=1 && game.result<=3)
  const other = 1-seat
  return game.lines.slice(0,count).map((lines,i)=>({
    a: lines[seat], b: lines[other],
    hitA: game.hits[i][seat], hitB: game.hits[i][other],
    winner: game.winners[i]===0 ? 0 : game.winners[i]===seat+1 ? 1 : -1
  }))
}

function Candle({game,selected,view,thresholds}:Market & {game:Room['game'],selected:number|null}) {
  const r = game.round
  const path = [0,...game.samples[r].slice(0,game.count[r])].map(view.convert)
  return <div className="chart live-chart">
    <PricePlot path={path} thresholds={thresholds} title={'Live '+view.pair+' candle'}/>
    {keys.map(d=>{
      const value = d===0 ? 0 : Math.sign(d)*thresholds[Math.abs(d)-1]
      return <div key={d} className={'level '+(d===selected?'active':'')} style={{top:levelY(d)+'%'}}>
        <Direction view={view} line={d}/><b>{label(d)}</b><span/><small>{label(value)}</small>
      </div>
    })}
  </div>
}

function LiveRound({room:{phase,game},history,onChoose,privatePick,view,thresholds}:Market & Pick<Props,'room'|'onChoose'|'privatePick'> & {history:Round[]}) {
  const [confirmed,setSelected] = useState<number|null>(null)
  const selected=confirmed??(privatePick===undefined?null:view.convert(privatePick))
  const [pending,setPending] = useState(false)
  const [failed,setFailed] = useState(false)
  const sending = useRef(false)
  const spent = (line:number)=>history.some(r=>r.a===line)
  const seconds = phase===1 ? selectionSeconds(game) : 0
  const picking = phase===1 && canSendPick(game)
  const late = seconds>0 && !picking && !pending && !failed && selected===null
  const fallback = 'If no pick was accepted, the game picks an unused line.'
  async function choose(line:number) {
    if (!picking || !onChoose || sending.current || spent(line) || line===selected) return
    sending.current=true
    setPending(true)
    setFailed(false)
    try {
      await onChoose(view.convert(line),game.round)
      setSelected(line)
    } catch {
      setFailed(true)
    } finally {
      sending.current=false
      setPending(false)
    }
  }
  useEffect(()=>{
    function handle(e:KeyboardEvent) {
      if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-7]$/.test(e.key)
        && !(e.target instanceof HTMLInputElement)) void choose(keys[Number(e.key)-1])
    }
    if (!picking || !onChoose) return
    window.addEventListener('keydown',handle)
    return ()=>window.removeEventListener('keydown',handle)
  })
  const wait = game.startTime-game.lastTime
  if(phase===1 && wait>0) return <div className="status round-countdown" aria-live="polite">
    {game.round===0
      ? <strong className="round-opening">ROUND 1 · FIGHT <span>{wait}</span></strong>
      : <strong>ROUND {game.round+1} in {wait}s</strong>}
  </div>
  const count = game.count[game.round]
  const status = picking ? 'Pick a line · '+seconds+'s'
    : seconds>0 ? 'Picks closed'
    : phase===2 ? view.pair+' · '+Math.ceil((40-count)/2)+'s'
    : 'Waiting for prices'
  return <>
    <div className="status" aria-live="polite">
      {late ? <strong className="pick-note">Too late for this round. {fallback}</strong> : <>
      <b>{pending?'Sending…':failed?'?':selected===null?'Auto':label(selected)}</b>
      <strong>{status}</strong>
      <b>?</b>
      </>}
    </div>
    {seconds>0 && <div className="live-picks">
      {keys.map((d,i)=><button key={d} aria-pressed={selected===d} disabled={!picking || !onChoose || spent(d) || pending}
        className={spent(d)?'spent':''} onClick={()=>void choose(d)}>
        <kbd>{i+1}</kbd> {label(d)}<Direction view={view} line={d}/>
      </button>)}
    </div>}
    {failed && <div role="alert">We couldn’t confirm your last pick. {picking?'Try again.':selected===null?fallback:'The last accepted pick counts.'}</div>}
    {phase===2 && <Candle view={view} thresholds={thresholds} game={game} selected={selected}/>}
  </>
}

export function Battle(props:Props) {
  const {room,seat,onChoose} = props
  const {game,phase} = room
  const [tips]=useState(()=>firstTime('live'))
  const showTips = tips && phase===1 && canSendPick(game)
  useEffect(()=>{if(showTips) dismiss('live')},[showTips])
  const done = phase===3
  const noShow = done && (game.result===1 || game.result===2) && game.round===0 &&
    game.count[0]===0 && game.winners[0]===0
  const [coin,rival]=seat===0?[props.hostCoin,props.guestCoin]:[props.guestCoin,props.hostCoin]
  const view=playerView(sides[coin],sides[rival])
  const history = noShow ? [] : historyFor(props).map(view.round)
  // On reconnect skip old rounds. Once mounted, consume results in order,
  // independently of the next pick window and candle.
  const [played,setPlayed] = useState(()=>Math.max(0,history.length-Number(phase!==2)))
  const reveal = history[played]
  const clip=battle(sides[coin],reveal,sides[rival])
  const [readyRound,setReadyRound] = useState<number|null>(null)
  const startReveal = useCallback(()=>setReadyRound(played),[played])
  const finish = useCallback(()=>setPlayed(n=>n+1),[])
  return <section className="live-battle">
    <div className="board">
      <div><Fighter side={sides[coin]}/><b>You · {sides[coin]}</b></div>
      <div><small>{done?'FINAL':game.round===3?'OVERTIME':'ROUND '+(game.round+1)+' / 3'}</small>
        {!noShow && <strong>{game.score[seat]} – {game.score[1-seat]}</strong>}</div>
      <div><Fighter side={sides[rival]}/><b>Rival · {sides[rival]}</b></div>
    </div>
    <div className={reveal?'live-stage reveal':'live-stage'}>
      <div className="arena">
        <Scene {...clip} preload={!done} onReady={reveal?startReveal:undefined} onEnd={reveal?finish:undefined}/>
        {reveal && readyRound===played && <RoundBanner round={reveal} self={sides[coin]} rival={sides[rival]}/>}
      </div>
      {noShow && <div className="status round-countdown"><strong>{readyOutcome(game.result,seat)}</strong></div>}
      {!done && <LiveRound privatePick={props.privatePick} view={view} thresholds={pairLines(coin,rival)} key={game.round} room={room} history={history} onChoose={onChoose}/>}
    </div>
    {showTips && <Guide live round={game.round}/>}
    {phase===2 && <p className="hint">Change in ppm · {game.count[game.round]} / 40 samples · {game.stale[game.round]} stale</p>}
    {done && history.length>0 && <table>
      <thead><tr><th>Round</th><th>You</th><th>Rival</th><th>Result</th></tr></thead>
      <tbody>{history.map((r,i)=><tr key={i}>
        <td>{i===3?'OT':i+1}</td><td>{describe(r.a,r.hitA)}</td><td>{describe(r.b,r.hitB)}</td><td>{verdict(r.winner)}</td>
      </tr>)}</tbody>
    </table>}
  </section>
}
