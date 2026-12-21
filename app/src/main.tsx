import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {coins} from './coins'
import { Fighter, type Side } from './components/Fighter'
import {playerView} from './components/playerView'
import { Chart, keys, label } from './components/Chart'
import { battle } from './components/battle'
import { RoundBanner } from './components/RoundBanner'
import { Scene } from './scene/Scene'
import { clips } from './scene/timeline'
import { advance, choose, duration, remaining, retry, roundIndex, opponentFor, recordingFor, start, suggested, type Match } from './engine/match'
import { score, outcome } from './engine/rules'
import '@fontsource/bangers/latin-400.css'
import '@fontsource/reggae-one/latin-400.css'
import './style.css'

import {Select} from './components/Select'
import {Guide,firstTime,dismiss} from './components/Guide'
import {Music} from './components/Music'
const verdict = (n:number) => n===1?'You win':n===-1?'Bot wins':'Draw'
const hit = (ok:boolean) => ok?'Hit':'Miss'
const params = new URLSearchParams(location.search)
const preview = params.get('scene')
// ?scene=<move>&defender=<character> previews any matchup, e.g. a WIF counter on POPCAT.
const previewDefender = coins.find(c => c.playable && c.character === params.get('defender'))?.character
const debug = params.get('debug')==='1'
const Live=lazy(()=>import('./live/Live'))
// The recorded prices are large: keep them out of the main bundle and fetch
// them as soon as the free trial page opens, while the player picks a fighter.
type Tape = Parameters<typeof recordingFor>[0][number]
let tapes: Tape[] | null = null
let pending: Promise<Tape[]> | null = null
const loadTapes = () => pending ??= import('./data/replays.json').then(m => (tapes = m.default as Tape[]))
if(!params.has('live') && !preview) void loadTapes()

function App(){
  const [fighters,setFighters] = useState<{side:Side,opponent:Side}|null>(null)
  const side=fighters?.side ?? null
  const opponent=fighters?.opponent
  const [game,setGame] = useState<Match|null>(null)
  const [auto,setAuto] = useState(false)
  const [speed,setSpeed] = useState(2)
  const [found,setFound]=useState(false)
  const [help,setHelp]=useState(false)
  const [step,setStep]=useState<number|null>(null)
  const teaching=step!==null
  function skip(){dismiss('trial');setStep(null)}
  useEffect(()=>{
    if(!side || !opponent || game) return
    let live=true
    const foundId=setTimeout(()=>setFound(true),1200)
    const fightId=setTimeout(()=>{
      if(tapes) begin(side,opponent,tapes)
      else void loadTapes().then(list=>{ if(live) begin(side,opponent,list) })
    },2100)
    return ()=>{live=false;clearTimeout(foundId);clearTimeout(fightId)}
  },[side,opponent,game,help])
  const [ready,setReady] = useState<string|null>(null)
  const phase = game?.phase
  const clockRate = phase==='candle' ? speed : 1
  const playing = !!game && phase!=='done'
  const view = side && opponent ? playerView(side,opponent) : null
  const rounds = game && view ? game.history.map(view.round) : []
  const last = rounds.at(-1)
  const clip = playing && side ? battle(side,phase==='reveal' ? last : undefined,opponent) : null
  const sceneId = clip ? rounds.length + (clip.idle ? '-idle' : '-reveal') : null
  const onReady = useCallback(()=>setReady(sceneId),[sceneId])
  const loaded = playing && !teaching && ready===sceneId
  function manual(d:number) {
    if(!teaching && game && phase==='pick' && remaining(game).includes(d)){
      setAuto(false)
      setGame(prev=>prev && choose(prev,d))
    }
  }
  useEffect(()=>{
    if(!loaded || phase!=='reveal' || !clip) return
    // The tape stays paused for the entire clip, even at 2x playback.
    const id = setTimeout(()=>setGame(prev=>prev && advance(prev,duration.reveal)),
      clips[clip.move].end * 1000 / 60)
    return ()=>clearTimeout(id)
  },[loaded,phase,clip?.move])
  useEffect(()=>{
    if(!loaded || phase==='reveal') return
    let last = performance.now()
    const id = setInterval(()=>{
      const now = performance.now()
      const delta = (now-last)*clockRate
      last = now
      // A throttled tab must not skip a reveal before its first frame.
      setGame(prev=>prev && prev.phase===phase
        ? advance(prev,Math.min(delta,duration[prev.phase]-prev.elapsed))
        : prev)
    },40)
    return ()=>clearInterval(id)
  },[loaded,phase,clockRate])
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(view && !e.repeat && !e.altKey && !e.metaKey && !e.ctrlKey && /^[1-7]$/.test(e.key)) manual(view.convert(keys[Number(e.key)-1]))
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  },[game,view,teaching])
  function begin(s:Side,rival:Side,list:Tape[]){
    setReady(null)
    if(firstTime('trial') || help) setStep(0)
    setHelp(false)
    setGame(start(recordingFor(list,s,rival),Math.floor(Math.random()*2**32),s,rival))
  }
  const [a,b] = score(game?.history ?? [])
  const shown = phase==='reveal'||phase==='done'
  const selected = game && phase==='pick' && auto ? suggested(game) : game?.line ?? null
  const result=game?.phase==='done'?outcome(game.history):null
  return <main className={'game '+(playing?'playing':!side?'lobby':'')} data-step={step??undefined}>
      <Music skipStart track={!game?'menu':playing?'battle':result===1?'win':result===-1?'lose':'menu'}/>
      <nav>
        {!game ? <button disabled={!!side} aria-pressed={help} onClick={()=>setHelp(!help)}>{help?'Guide on':'How to play'}</button> :
          <small>Free trial · Bot · Recorded prices</small>}
        <div className="speed">{[1,2].map(s=><button key={s} aria-pressed={speed===s} onClick={()=>setSpeed(s)}>{s}x</button>)}</div>
      </nav>
      {!game || !side || !opponent || !view ? <Select otherSide={opponent} side={side} rival={found?'found':side?'searching':'waiting'} onPick={side=>setFighters({side,opponent:opponentFor(side)})} help={help}/> : <>
        <div className="board">
          <div><Fighter side={side}/><b>You · {side}</b></div>
          <div><small>{phase==='done'?'FINAL':roundIndex(game)===3?'OVERTIME':'ROUND '+(roundIndex(game)+1)+' / 3'}</small>
            <strong>{a} – {b}</strong></div>
          <div><Fighter side={opponent}/><b>Bot · {opponent}</b></div>
        </div>
        {phase==='done' ? <section className="results">
          <h2>{verdict(result!)}</h2>
          {a===b && <p>{result===0?'Equal hit distance. A staked match would be refunded.':'Decided by total hit distance.'}</p>}
          <table><thead><tr><th>Round</th><th>You</th><th>Bot</th><th>Result</th></tr></thead>
            <tbody>{rounds.map((r,i)=><tr key={i}><td>{i===3?'OT':i+1}</td><td>{label(r.a)} · {hit(r.hitA)}</td><td>{label(r.b)} · {hit(r.hitB)}</td><td>{verdict(r.winner)}</td></tr>)}</tbody>
          </table>
          <button className="primary" onClick={()=>{setFound(false);setFighters(null);setGame(null);setAuto(false)}}>Play again</button>
          <button className="secondary" onClick={()=>{setAuto(false);setGame(retry(game))}}>Replay last round with a different line</button>
        </section> : <>
          <div className="status" aria-live="polite">
            <b className={shown && last?.hitA?'hit':''}>{selected===null?'—':label(view.convert(selected))} {shown && hit(last!.hitA)}</b>
            <strong>{shown?verdict(last!.winner):phase==='pick'?'Pick a line':view.pair} {!shown && Math.ceil((duration[game.phase]-game.elapsed)/1000)+'s'}</strong>
            <b className={shown && last?.hitB?'hit':''}>{shown?label(last!.b)+' '+hit(last!.hitB):'?'}</b>
          </div>
          <div className={shown?'arena reveal':'arena'}>
            {clip && <Scene {...clip} debug={debug} onReady={onReady}/>}
            {phase==='reveal' && loaded && last && <RoundBanner round={last} self={side} rival={opponent}/>}
            <Chart view={view} game={game} selected={selected} onPick={manual} paused={teaching}/>
          </div>
          <div className="controls"><label><input type="checkbox" role="switch" disabled={teaching} checked={auto} onChange={e=>{
            setAuto(e.target.checked)
            if(game.phase==='pick') setGame({...game,line:null})
          }}/> Pick for me</label><small>{window.matchMedia?.('(pointer: coarse)').matches?'Tap a line':'Click a line or press 1–7'}</small></div>
          {step!==null && <Guide pair={view.pair} side={side} step={step} skip={skip} next={()=>step===5?skip():setStep(step+1)}/>}
        </>}
      </>}
    </main>
}
createRoot(document.getElementById('root')!).render(
  preview && Object.hasOwn(clips,preview)
    ? <div className="preview"><Scene move={preview} defender={previewDefender} miss={params.get('miss')==='1'} idle={false} loop debug={debug}/></div>
    : params.has('live') || params.has('room')
      ? <Suspense fallback={<main>Loading live duel…</main>}><Live/></Suspense>
      : <App/>
)
