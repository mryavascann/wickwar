import {useEffect,useState} from 'react'
import type {Connection} from '@solana/web3.js'
import {net,explorer} from './config'
import {verifiedRpc,connectWallet,send,type Wallet} from './network'
import {WalletButton} from './WalletButton'
import {claim,MINTS,PERIOD,PROGRAM} from './transactions'
import {readPool} from './poolData'
import {format} from './policy'

export function Pool(){
  const [rpc,setRpc]=useState<Connection>()
  const [wallet,setWallet]=useState<Wallet>()
  const [pool,setPool]=useState<Awaited<ReturnType<typeof readPool>>>()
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
        const data=await readPool(connection,wallet?.publicKey??PROGRAM)
        if(!stopped) setPool(data)
      }catch{
        if(!stopped) setPool(undefined)
      }
      if(!stopped) timer=window.setTimeout(poll,10000)
    }
    if(!busy) void poll()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[rpc,wallet,busy])

  async function run(week?:number,name='Phantom',silent=false){
    setError('')
    setBusy(true)
    try{
      if(week===undefined) setWallet(await connectWallet(name,undefined,silent))
      else if(rpc && wallet) setSignature(await send(rpc,wallet,claim(wallet.publicKey,week)))
      setPool(undefined)
    }catch{
      if(silent) return
      setError(week===undefined?'Check your '+name+' connection.':'Claim failed or unconfirmed. Check your wallet and '+net.name+' balance.')
    }finally{setBusy(false)}
  }

  return <>
    <header>{net.header}</header>
    <main className="duel">
      <nav><strong>WICK<em>WAR</em></strong>
        {address && <small>{address.slice(0,4)}…{address.slice(-4)}</small>}
        <a href={net.live}>Live duel</a>
      </nav>
      <section className="intro">
        <h1>{PERIOD.title}</h1>
        {pool?<><div className="eyebrow">Period #{pool.week}</div>
          <div className="stakes">{pool.ordered.map((mint,i)=>{
            const side=MINTS.findIndex(m=>m.equals(mint))
            return <div key={side}>
              <small>{side?'PENGU':'BONK'} · {String(pool.wins[i])} wins{wallet && ' · '+pool.mine[i]+' yours'}</small>
              <b>{format(pool.amounts[i],side)}</b>
            </div>
          })}</div>
        </>:<p role="status">Syncing with {net.name}…</p>}
        <p>Each duel adds 3% of the losing stake. Wins for the leading coin split both tokens. Both coins count in a tie. Only one win per wallet pair counts {net.mainnet?'each UTC day':'per 15-minute period'}.</p>
        {!wallet && net.mainnet && <p>Real tokens. About $1 per side.</p>}
        {!wallet?<WalletButton autoConnect disabled={busy || !rpc} onPick={(name,silent)=>run(undefined,name,silent)}/>:
          pool && <><h2>Last four periods</h2>
            <small>Claims open {PERIOD.delay} seconds after each period. Estimates lock on the first claim.</small>
            {pool.claims.length===0 && <p>No claims available.</p>}
            {pool.claims.map(({week,pay})=><div className="claim" key={week}>
              <span>#{week} · {pay.some(n=>n>0n)?pay.map((n,i)=>format(n,MINTS.findIndex(m=>m.equals(pool.ordered[i])))).join(' + '):'Rent only'}</span>
              <button className="primary" disabled={busy} onClick={()=>run(week)}>Claim</button>
            </div>)}
          </>}
        {busy && <p role="status">Waiting for {wallet?.name??'your wallet'} and {net.name}…</p>}
        {error && <p role="alert">{error}</p>}
        {signature && <a href={explorer('tx',signature)} target="_blank" rel="noreferrer">Claim confirmed ↗</a>}
      </section>
    </main>
  </>
}
