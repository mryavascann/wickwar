import {useEffect,useMemo,useState} from 'react'
import type {Connection} from '@solana/web3.js'
import {net,explorer} from './config'
import {isUpdateError} from './clientVersion'
import {verifiedRpc,connectWallet,send,type Wallet} from './network'
import {WalletButton} from './WalletButton'
import {claim,coinIndex,PERIOD,PROGRAM} from './transactions'
import {coins} from '../coins'
import {duration,formatPoolAmount,readPoolPrices,readPools,summarizePools} from './poolData'
import type {Stakes} from './policy'

type Pools=Awaited<ReturnType<typeof readPools>>
type Row=Pools[number]
const day=(seconds:number)=>new Date(seconds*1000).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'})
const weekRange=(week:number)=>day(week*PERIOD.seconds)+' – '+day((week+1)*PERIOD.seconds)+' · UTC'
const label=(pool:Row)=>pool.pair.map(m=>coins[coinIndex(m)].name).join(' vs ')
const amounts=(pool:Row,values:Stakes)=>values.flatMap((n,i)=>
  n?[formatPoolAmount(n,coinIndex(pool.ordered[i]))]:[]).join(' + ') || 'Empty'
const scorePeriod=()=>net.mainnet?'UTC day':'15-minute period'
const dollars=(usd:number)=>usd>0 && usd<.01?'< $0.01':'≈ $'+usd.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})

function Matchup({pool,usd}:{pool:Row,usd?:number}){
  const [a,b]=pool.pair.map(mint=>{
    const i=pool.ordered.findIndex(m=>m.equals(mint))
    return {...coins[coinIndex(mint)],wins:pool.wins[i]}
  })
  const total=a.wins+b.wins
  const leader=a.wins>b.wins?a:b
  return <article className="pool-card">
    <div className="pool-line">
      <h3><span style={{color:a.color}}>{a.name}</span> vs <span style={{color:b.color}}>{b.name}</span></h3>
      {usd!==undefined && <strong>{dollars(usd)}</strong>}
    </div>
    <div className="pool-line pool-score">
      <b style={{color:a.color}} aria-label={a.name+': '+a.wins+' counted wins'}>{String(a.wins)}</b>
      <small>Counted wins</small>
      <b style={{color:b.color}} aria-label={b.name+': '+b.wins+' counted wins'}>{String(b.wins)}</b>
    </div>
    <div className="pool-bar" aria-hidden="true" style={{background:total?b.color:undefined}}>
      {total>0n && <div style={{background:a.color,width:100*Number(a.wins)/Number(total)+'%'}}/>}
    </div>
    <div className="pool-pot"><small>Pot</small> {amounts(pool,pool.amounts)}</div>
    <p>{!total?'Duels played, no counted wins yet. Two wallets score once per '+scorePeriod()+'.':
      a.wins===b.wins?'Tied: both sides share':
      leader.name+' leads: '+leader.name+' winners split this pot'}</p>
  </article>
}

function Estimate({pool}:{pool:Row}){
  return <div className="pool-estimate">
    <b>{label(pool)}</b>
    <span>{pool.mine.map((n,i)=>n+' '+coins[coinIndex(pool.ordered[i])].name+' win'+(n===1n?'':'s')).join(' · ')}</span>
    <strong>Estimated payout · {pool.pay && amounts(pool,pool.pay)}</strong>
  </div>
}

function LockedClaim({seconds}:{seconds:number}){
  return <button className="secondary" disabled>{seconds>0?'Claim opens in '+duration(seconds):'Checking claim…'}</button>
}

export function Pool(){
  const [rpc,setRpc]=useState<Connection>()
  const [wallet,setWallet]=useState<Wallet>()
  const [rows,setPool]=useState<Pools>()
  const [prices,setPrices]=useState<number[]>()
  const [elapsed,setElapsed]=useState(0)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [signature,setSignature]=useState('')
  const address=wallet?.publicKey.toBase58()

  useEffect(()=>{
    document.title='WickWar · Pool'
    let stopped=false,timer:number
    async function poll(){
      try{
        const connection=rpc??await verifiedRpc()
        if(stopped) return
        if(!rpc){setRpc(connection);return}
        const data=await readPools(connection,wallet?.publicKey??PROGRAM)
        if(!stopped){
          setElapsed(0)
          setPool(data)
        }
      }catch{
        if(!stopped) setPool(undefined)
      }
      if(!stopped) timer=window.setTimeout(poll,10000)
    }
    if(!busy) void poll()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[rpc,wallet,busy])

  useEffect(()=>{
    if(!rows) return
    const start=performance.now()
    const timer=window.setInterval(()=>setElapsed(Math.floor((performance.now()-start)/1000)),1000)
    return ()=>clearInterval(timer)
  },[rows])

  useEffect(()=>{
    if(!net.mainnet || !rows?.some(p=>p.amounts.some(Boolean))){
      setPrices(undefined)
      return
    }
    const controller=new AbortController()
    const timer=window.setTimeout(()=>{
      controller.abort()
      setPrices(undefined)
    },5000)
    void readPoolPrices(controller.signal).catch(()=>undefined).then(value=>{
      clearTimeout(timer)
      if(!controller.signal.aborted) setPrices(value)
    })
    return ()=>{clearTimeout(timer);controller.abort()}
  },[rows])

  const {totals,usd,matchups,empty,settledEmpty}=useMemo(()=>summarizePools(rows??[],prices),[rows,prices])
  const mine=matchups.filter(({pool})=>pool.mine.some(Boolean))
  const period=net.mainnet?'week':'period'
  const current=rows?.at(-1)
  const left=current?(current.week+1)*PERIOD.seconds-current.time-elapsed:0

  async function run(week?:number,name='Phantom',pair?:Parameters<typeof claim>[2],silent=false){
    setError('')
    setBusy(true)
    try{
      if(week===undefined) setWallet(await connectWallet(name,undefined,silent))
      else if(rpc && wallet) setSignature(await send(rpc,wallet,claim(wallet.publicKey,week,pair)))
      setPool(undefined)
    }catch(e){
      if(silent) return
      if(isUpdateError(e)) return setError(e.message)
      setError(week===undefined?'Check your '+name+' connection.':'Claim failed or unconfirmed. Check your wallet and '+net.name+' balance.')
    }finally{setBusy(false)}
  }

  return <>
    <header>{net.header}</header>
    <main className="duel pool-page">
      <div className="pool-background" aria-hidden="true"/>
      <nav><strong>WICK<em>WAR</em></strong>
        {address && <small>{address.slice(0,4)}…{address.slice(-4)}</small>}
        <a href={net.live}>Live duel</a>
      </nav>
      <div className="pool-screen">
        <section className="pool-hero">
          {current && <div className="pool-line">
            <span className="eyebrow">{net.mainnet?weekRange(current.week):'Period #'+current.week}</span>
            <b>{left>0?'Ends in '+duration(left):'Updating period…'}</b>
          </div>}
          <h1>{net.mainnet?"This week's pool":PERIOD.title}</h1>
          {current?<>
            {usd!==undefined && <div className="pool-usd">{dollars(usd)}</div>}
            <div className="pool-totals">
              {totals.some(Boolean)?totals.map((n,i)=>n>0n && <b key={i}>
                <i style={{background:coins[i].color}}/>{formatPoolAmount(n,i)}
              </b>):<strong>No tokens yet</strong>}
            </div>
          </>:<p role="status">Syncing with {net.name}…</p>}
          <p>Claims open {duration(PERIOD.delay,true)} after the {period} ends</p>
        </section>

        <section className="pool-share">
          <h2>Your share</h2>
          {!wallet?<>
            {net.mainnet && <p className="pool-warning">Real tokens. $1 or $5 per side.</p>}
            <WalletButton autoConnect disabled={busy || !rpc} onPick={(name,silent)=>run(undefined,name,undefined,silent)}/>
            <button className="secondary" disabled>Connect a wallet to see your share</button>
          </>:rows?<>
            {mine.length?mine.map(({pool})=><Estimate key={label(pool)} pool={pool}/>):
              <p>No share yet. Win a duel to earn one. <a href={net.live}>Live duel</a></p>}
            <LockedClaim seconds={left+PERIOD.delay}/>
            {rows.some(pool=>pool.pending || pool.claims.length>0) && <>
              <h3>Last four periods</h3>
              <small>Each pot and score lock on the first claim.</small>
              {rows.map(pool=>pool.pending && <div className="claim" key={label(pool)}>
                <span>{label(pool)} · #{pool.pending.week} · {pool.pending.pay.some(Boolean)?amounts(pool,pool.pending.pay):'Rent only'}</span>
                <LockedClaim seconds={left-PERIOD.seconds+PERIOD.delay}/>
              </div>)}
              {rows.flatMap(pool=>pool.claims.map(({week,pay})=><div className="claim" key={label(pool)+week}>
                <span>{label(pool)} · #{week} · {pay.some(Boolean)?amounts(pool,pay):'Rent only'}</span>
                <button className="primary" disabled={busy} onClick={()=>run(week,undefined,pool.pair)}>Claim</button>
              </div>))}
            </>}
          </>:<button className="secondary" disabled>Checking your share…</button>}
          {busy && <p role="status">Waiting for {wallet?.name??'your wallet'} and {net.name}…</p>}
          {error && <p role="alert">{error}</p>}
          {signature && <a href={explorer('tx',signature)} target="_blank" rel="noreferrer">Claim confirmed ↗</a>}
        </section>

        {rows && <section>
          <h2>Matchups</h2>
          <div className="pool-grid">
            {matchups.map(({pool,usd})=><Matchup key={label(pool)} pool={pool} usd={usd}/>)}
          </div>
          {empty>0 && <p>{empty}{matchups.length?' other':''} matchup{empty===1?'':'s'}: {settledEmpty?'no counted wins or tokens':'no duels yet'} this {period}.</p>}
        </section>}

        <section className="pool-rules">
          <h2>How it works</h2>
          <ol>
            <li>3% of every losing stake goes to the matchup pot.</li>
            <li>The coin with more counted wins this {period} takes the pot. In a tie, both sides share.</li>
            <li>Winners split both tokens by counted wins. Each wallet pair can score once per {scorePeriod()} across all matchups. Claim after the {period} ends.</li>
          </ol>
        </section>
      </div>
    </main>
  </>
}
