import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Fighter, type Side } from './components/Fighter'
import { Chart, keys, label } from './components/Chart'
import { battle } from './components/battle'
import { Scene } from './scene/Scene'
import { clips } from './scene/timeline'
import { advance, choose, duration, remaining, retry, roundIndex, start, suggested, type Match } from './engine/match'
import { score, outcome } from './engine/rules'
import recordings from './data/replays.json'
import './style.css'

const sides:Side[] = ['BONK','PENGU']
const verdict = (n:number) => n===1?'You win':n===-1?'Bot wins':'Draw'
const hit = (ok:boolean) => ok?'Hit':'Miss'
const params = new URLSearchParams(location.search)
const preview = params.get('scene')
const debug = params.get('debug')==='1'
const Live=lazy(()=>import('./live/Live'))

function App(){
  const [side,setSide] = useState<Side|null>(null)
  const [game,setGame] = useState<Match|null>(null)
  const [auto,setAuto] = useState(true)
  const [speed,setSpeed] = useState(2)
  const [selecting,setSelecting] = useState(false)
  const [ready,setReady] = useState<string|null>(null)
  const phase = game?.phase
  const playing = !!game && phase!=='done'
  const rounds = game?.history ?? []
  const last = rounds.at(-1)
  const clip = playing && side ? battle(side,phase==='reveal' ? last : undefined) : null
  const sceneId = clip ? rounds.length + (clip.idle ? '-idle' : '-reveal') : null
  const onReady = useCallback(()=>setReady(sceneId),[sceneId])
  const loaded = playing && ready===sceneId
  function manual(d:number) {
    if(game && phase==='pick' && remaining(game).includes(d)){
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
      const delta = (now-last)*speed
      last = now
      // A throttled tab must not skip a reveal before its first frame.
      setGame(prev=>prev && prev.phase===phase
        ? advance(prev,Math.min(delta,duration[prev.phase]-prev.elapsed))
        : prev)
    },40)
    return ()=>clearInterval(id)
  },[loaded,phase,speed])
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(!e.repeat && !e.altKey && !e.metaKey && !e.ctrlKey && /^[1-7]$/.test(e.key)) manual(keys[Number(e.key)-1])
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  },[game,auto])
  function begin(s:Side){
    setReady(null)
    setSide(s)
    setGame(start(recordings[Math.floor(Math.random()*recordings.length)],Math.floor(Math.random()*2**32)))
  }
  const opponent = side==='BONK'?'PENGU':'BONK'
  const [a,b] = score(rounds)
  const shown = phase==='reveal'||phase==='done'
  const selected = game && phase==='pick' && auto ? suggested(game) : game?.line ?? null
  return <>
    <header>Free trial · Bot opponent · Recorded price movement · No real coins</header>
    <main className={playing?'playing':undefined}>
      <nav><strong>WICK<em>WAR</em></strong>
        {!game && <a className="live-link" href="?live">Live duel</a>}
        <div className="speed">{[1,2].map(s=><button key={s} aria-pressed={speed===s} onClick={()=>setSpeed(s)}>{s}x</button>)}</div>
      </nav>
      {!game || !side ? <section className="intro">
        <div className="eyebrow">BONK / PENGU &nbsp; • &nbsp; 3 ROUNDS</div>
        <h1>{selecting?'Choose your side':'WICK'}{!selecting && <em>WAR</em>}</h1>
        <div className="versus">{sides.map(s=><button key={s} className={s} disabled={!selecting} onClick={()=>begin(s)}>
          <Fighter side={s}/>{s}</button>)}</div>
        <p>{selecting?'Both sides play the same seven lines. Positive lines follow BONK gains relative to PENGU.':'Pick a line the price will touch in 20 seconds. The farther hit wins. Each line burns after one use.'}</p>
        {!selecting && <button className="primary" onClick={()=>setSelecting(true)}>Play free</button>}
      </section> : <>
        <div className="board">
          <div><Fighter side={side}/><b>You · {side}</b></div>
          <div><small>{phase==='done'?'FINAL':roundIndex(game)===3?'OVERTIME':'ROUND '+(roundIndex(game)+1)+' / 3'}</small>
            <strong>{a} – {b}</strong></div>
          <div><Fighter side={opponent}/><b>Bot · {opponent}</b></div>
        </div>
        {phase==='done' ? <section className="results">
          <h2>{verdict(outcome(rounds)!)}</h2>
          {a===b && <p>{outcome(rounds)===0?'Equal hit distance. A staked match would be refunded.':'Decided by total hit distance.'}</p>}
          <table><thead><tr><th>Round</th><th>You</th><th>Bot</th><th>Result</th></tr></thead>
            <tbody>{rounds.map((r,i)=><tr key={i}><td>{i===3?'OT':i+1}</td><td>{label(r.a)} · {hit(r.hitA)}</td><td>{label(r.b)} · {hit(r.hitB)}</td><td>{verdict(r.winner)}</td></tr>)}</tbody>
          </table>
          <button className="primary" onClick={()=>{setSide(null);setGame(null);setAuto(true)}}>Play again</button>
          <button className="secondary" onClick={()=>{setAuto(false);setGame(retry(game))}}>Replay last round with a different line</button>
        </section> : <>
          <div className="status" aria-live="polite">
            <b className={shown && last?.hitA?'hit':''}>{selected===null?'—':label(selected)} {shown && hit(last!.hitA)}</b>
            <strong>{shown?verdict(last!.winner):phase==='pick'?'Pick a line':'BONK / PENGU'} {!shown && Math.ceil((duration[game.phase]-game.elapsed)/1000)+'s'}</strong>
            <b className={shown && last?.hitB?'hit':''}>{shown?label(game.bot!)+' '+hit(last!.hitB):'?'}</b>
          </div>
          <div className={shown?'arena reveal':'arena'}>
            {clip && <Scene {...clip} debug={debug} onReady={onReady}/>}
            <Chart game={game} selected={selected} onPick={manual}/>
          </div>
          <div className="controls"><label><input type="checkbox" role="switch" checked={auto} onChange={e=>{
            setAuto(e.target.checked)
            if(game.phase==='pick') setGame({...game,line:null})
          }}/> Pick for me</label><small>Click a line or press 1–7</small></div>
          <p className="hint">Each line works once. If time runs out, we pick for you.</p>
        </>}
      </>}
      <footer>In a staked match<br/>Winner takes their own stake + 97% of the opponent's; 3% goes to the weekly league's community pot.</footer>
    </main>
  </>
}
createRoot(document.getElementById('root')!).render(
  preview && Object.hasOwn(clips,preview)
    ? <div className="preview"><Scene move={preview} miss={params.get('miss')==='1'} idle={false} loop debug={debug}/></div>
    : params.has('live') || params.has('room')
      ? <Suspense fallback={<main>Loading live duel…</main>}><Live/></Suspense>
      : <App/>
)
