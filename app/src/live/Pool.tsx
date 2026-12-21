import {useEffect,useState} from 'react'
import type {Connection} from '@solana/web3.js'
import {net,explorer} from './config'
import {isUpdateError} from './clientVersion'
import {verifiedRpc,connectWallet,send,type Wallet} from './network'
import {WalletButton} from './WalletButton'
import {claim,MINTS,PERIOD,PROGRAM} from './transactions'
import {coins} from '../coins'
import {readPools} from './poolData'
import {format} from './policy'

export function Pool(){
  const [rpc,setRpc]=useState<Connection>()
  const [wallet,setWallet]=useState<Wallet>()
  const [rows,setPool]=useState<Awaited<ReturnType<typeof readPools>>>()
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
        if(!stopped) setPool(data)
      }catch{
        if(!stopped) setPool(undefined)
      }
      if(!stopped) timer=window.setTimeout(poll,10000)
    }
    if(!busy) void poll()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[rpc,wallet,busy])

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
    <main className="duel">
      <nav><strong>WICK<em>WAR</em></strong>
        {address && <small>{address.slice(0,4)}…{address.slice(-4)}</small>}
        <a href={net.live}>Live duel</a>
      </nav>
      <section className="intro">
        <h1>{PERIOD.title}</h1>
        {rows?<><div className="eyebrow">Period #{rows[0].week}</div>
          {rows.map((pool,index)=><div key={index}>
          <div className="stakes">{pool.ordered.map((mint,i)=>{
            const side=MINTS.findIndex(m=>m.equals(mint))
            return <div key={side}>
              <small>{coins[side].name} · {String(pool.wins[i])} wins{wallet && ' · '+pool.mine[i]+' yours'}</small>
              <b>{format(pool.amounts[i],side)}</b>
            </div>
          })}</div></div>)}
        </>:<p role="status">Syncing with {net.name}…</p>}
        <p>Each duel adds 3% of the losing stake. Wins for the leading coin split both tokens. Both coins count in a tie. Only one win per wallet pair counts {net.mainnet?'each UTC day':'per 15-minute period'}.</p>
        {!wallet && net.mainnet && <p>Real tokens. $1 or $5 per side.</p>}
        {!wallet?<WalletButton autoConnect disabled={busy || !rpc} onPick={(name,silent)=>run(undefined,name,undefined,silent)}/>:
          rows && <><h2>Last four periods</h2>
            <small>Claims open {PERIOD.delay} seconds after each period. Estimates lock on the first claim.</small>
            {rows.every(pool=>!pool.claims.length) && <p>No claims available.</p>}
            {rows.flatMap((pool,index)=>pool.claims.map(({week,pay})=><div className="claim" key={index+'-'+week}>
              <span>{pool.pair.map(m=>coins[MINTS.findIndex(n=>n.equals(m))].name).join(' / ')} · #{week} · {pay.some(n=>n>0n)?pay.map((n,i)=>format(n,MINTS.findIndex(m=>m.equals(pool.ordered[i])))).join(' + '):'Rent only'}</span>
              <button className="primary" disabled={busy} onClick={()=>run(week,undefined,pool.pair)}>Claim</button>
            </div>))}
          </>}
        {busy && <p role="status">Waiting for {wallet?.name??'your wallet'} and {net.name}…</p>}
        {error && <p role="alert">{error}</p>}
        {signature && <a href={explorer('tx',signature)} target="_blank" rel="noreferrer">Claim confirmed ↗</a>}
      </section>
    </main>
  </>
}
