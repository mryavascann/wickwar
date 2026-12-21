import './buffer'
import {coins as catalog,playable,byName} from '../coins'
import {useEffect,useReducer,useState,type CSSProperties} from 'react'
import {preload} from 'react-dom'
import {portraitUrl} from '../components/Fighter'
import {PublicKey} from '@solana/web3.js'
import {Battle} from './Battle'
import {Duel,sessionReserve} from './duel'
import {Pool} from './Pool'
import {net,explorer,devnetPaused} from './config'
import {isUpdateError} from './clientVersion'
import {ENTRY_FREEZE,assertEntriesOpen} from './entryFreeze'
import {EntryError,formatSol,purchaseLines,readWalletCoins,receiptLines} from './entry'
import {verifiedRpc,validateMints,connectWallet,quote,reason} from './network'
import {WalletButton} from './WalletButton'
import {openRooms,MAX_AGE_SECONDS,type Rival,type OpenRoom} from './matchmaking'
import {MINTS,coinIndex} from './transactions'
import {acceptable,scaleStakes,format,winnings,READY_SECONDS,type Tier} from './policy'
import {readyOutcome} from './readyOutcome'
import {Select} from '../components/Select'
import {Music} from '../components/Music'
import './live.css'
import './ticket.css'

const params=new URLSearchParams(location.search)
const lobby=net.live+(params.has('mute')?'&mute='+encodeURIComponent(params.get('mute')!):'')
const setup=!net.mainnet && params.has('setup')

const stages:Record<number,string>={10:'Waiting for a rival',11:'Waiting for delegation'}
const minutes=(seconds:number)=>Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')

export default function Live(){
  return params.has('pool')?<Pool/>:<Match/>
}

const fighters=catalog.map(c=>c.name)
const short=(key:PublicKey)=>key.toBase58().slice(0,4)+'…'+key.toBase58().slice(-4)

function WaitingRoom({createdAt}:{createdAt:number}){
  const elapsed=()=>Math.max(0,Math.floor(Date.now()/1000)-createdAt)
  const [seconds,setSeconds]=useState(elapsed)
  useEffect(()=>{
    const timer=window.setInterval(()=>setSeconds(elapsed()),1000)
    return ()=>clearInterval(timer)
  },[createdAt])
  return <>
    <h2>{stages[10]} <span>{minutes(seconds)}</span></h2>
    {ENTRY_FREEZE ? <p role="alert">A rival can still join this room during the pause. Cancel it now to get your stake back. If someone joins, press Ready within 2 minutes or you lose your stake.</p> : seconds>MAX_AGE_SECONDS
      ? <p role="alert">Your room is no longer listed. Cancel to get your stake back, then open a new one.</p>
      : <p>Your room is listed for {MAX_AGE_SECONDS/60} minutes.</p>}
  </>
}

function ReadyRoom({duel,busy,onReady}:{duel:Duel,busy:boolean,onReady:()=>void}){
  const [,refresh]=useReducer(x=>x+1,0)
  useEffect(()=>{
    const timer=window.setInterval(refresh,1000)
    return ()=>clearInterval(timer)
  },[])
  const room=duel.room!
  const left=Math.min(READY_SECONDS,room.createdAt+READY_SECONDS-duel.now)
  if(left<=0) return <h2>{readyOutcome(room.ready,duel.seat!)}</h2>
  return <>
    {duel.isReady ? <h2>You are ready</h2>
      : <button className="primary ready" disabled={busy} onClick={onReady}>READY</button>}
    <p role="status">{room.ready & (1<<(1-duel.seat!))?'Rival is ready':'Waiting for your rival…'} · <strong>{minutes(left)}</strong></p>
    <small>Both players have 2 minutes to press READY. If only one player is ready when time runs out, they win. If neither is ready, both stakes return.</small>
  </>
}

const waiting=(count:number)=>count+(count===1?' rival':' rivals')+' waiting'

function matchesTier(room:OpenRoom,expected:readonly bigint[]){
  const host=coinIndex(room.rivalMint), guest=coinIndex(room.guestMint)
  const offer:bigint[]=[]
  offer[host]=room.stake
  offer[guest]=room.guestStake
  return acceptable(offer,expected,[host,guest])
}

function useRivalHosts(duel?:Duel){
  const [hosts,setHosts]=useState<string[][]>()
  const stakes=duel?.stakes
  useEffect(()=>{
    setHosts(undefined)
    if(!duel || !stakes) return
    let stopped=false, pending=false
    async function scan(d:Duel){
      if(pending || d.address || d.playing) return
      pending=true
      try{
        const rooms=(await openRooms(d.l1,d.wallet.publicKey)).filter(r=>!net.mainnet || matchesTier(r,stakes!))
        if(!stopped) setHosts(MINTS.map(mint=>rooms.filter(r=>r.guestMint.equals(mint))
          .map(r=>fighters[coinIndex(r.rivalMint)])))
      }catch{
        if(!stopped) setHosts(undefined)
      }finally{pending=false}
    }
    void scan(duel)
    const timer=window.setInterval(()=>void scan(duel),10000)
    return ()=>{stopped=true;clearInterval(timer)}
  },[duel,stakes])
  return duel?hosts:undefined
}

function Entry({duel,coin,stake,target,host,busy,onConfirm}:{
  duel:Duel,coin:number,host?:PublicKey,stake:bigint,target?:PublicKey,busy:boolean,onConfirm:()=>Promise<void>
}){
  const [ticket,setTicket]=useState<Awaited<ReturnType<Duel['preview']>>|null>()
  const [retry,refresh]=useReducer(x=>x+1,0)
  useEffect(()=>{
    let stopped=false
    duel.preview(MINTS[coin],stake,target,host).then(preview=>{
      if(!stopped) setTicket(preview)
    },()=>{if(!stopped) setTicket(null)})
    return ()=>{stopped=true}
  },[duel,coin,stake,target,host,retry])
  return <>
    {ticket ? <section className="entry-ticket" data-coin={fighters[ticket.receipt.coin]}
      style={{'--ticket-accent':catalog[ticket.receipt.coin].color} as CSSProperties}>
      <h2>ENTRY TICKET</h2>
      <dl>
        <div>
          <dt>Your stake</dt>
          <dd><strong>{format(ticket.receipt.stake,ticket.receipt.coin)}</strong> <small>≈ ${ticket.receipt.tier??1}</small></dd>
        </div>
        <div>
          <dt>Win</dt>
          <dd>Your stake back + <strong>97%</strong> of your rival's</dd>
        </div>
        {purchaseLines(ticket.receipt).map((line,i)=><div key={line}>
          <dt>{i?'Limit':'Swap'}</dt><dd>{line}</dd>
        </div>)}
        <div>
          <dt>SOL needed</dt>
          <dd><strong className="entry-ticket-total">{formatSol(ticket.requiredLamports)} SOL</strong>
            <small className="entry-ticket-return">
              Up to {formatSol(ticket.receipt.matchLock+ticket.receipt.delegationRent)} SOL back after the fight
            </small>
          </dd>
        </div>
      </dl>
      <p>Press Ready within 2 minutes after your rival joins. A player who never presses Ready loses their stake.</p>
      {!net.mainnet && ticket.receipt.testTokens>0n && <small className="entry-ticket-test">
        +{format(ticket.receipt.testTokens,ticket.receipt.coin).replace(' ',' free test ')}
      </small>}
      {ticket.transactions?.length===2 && <p>One request signs two transactions. If entry fails, you keep the coins.</p>}
      {ticket.warning && <p role="alert">{ticket.warning}</p>}
      {ticket.external && <a href={'https://jup.ag/swap/SOL-'+MINTS[coin]} target="_blank" rel="noreferrer">Get {fighters[coin]} on Jupiter ↗</a>}
      {(ticket.external || ticket.warning) && <button className="secondary" disabled={busy} onClick={()=>{setTicket(undefined);refresh()}}>Refresh ticket</button>}
      <details>
        <summary>Details</summary>
        <ul>{receiptLines(ticket.receipt).map(line=><li key={line}>{line}</li>)}</ul>
      </details>
    </section> : ticket===null ? <button className="secondary" onClick={()=>{setTicket(undefined);refresh()}}>Ticket unavailable · Retry</button>
      : <p role="status">Printing your ticket…</p>}
    <div className="entry-actions">
      <button className="primary" disabled={busy || !ticket || !!ticket.warning} onClick={async()=>{
        if(!ticket) return
        if(!ticket.swap) return onConfirm()
        await duel.withTicket(ticket,onConfirm)
        if(!duel.playing){setTicket(undefined);refresh()}
      }}>{target?'Join':'Quick match'}</button>
    </div>
    {!target && <small>Joins a waiting rival, or opens your room so the next player finds you.</small>}
  </>
}

function Match(){
  const [invite,setInvite]=useState(()=>new URLSearchParams(location.search).get('room'))
  const [duel,setDuel]=useState<Duel>()
  const [picked,pick]=useState(0)
  const [coins,setCoins]=useState<readonly bigint[]>()
  const [rival,setRival]=useState<Rival>()
  const [notice,setNotice]=useState('')
  const [missing,setMissing]=useState(false)
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  const [sync,setSync]=useState('')
  const [copied,setCopied]=useState(false)
  const [,refresh]=useReducer(x=>x+1,0)
  const room=duel?.room
  const playing=duel?.playing && !duel.complete
  const looking=room?.phase===10 && duel?.seat===0 && room.b.equals(PublicKey.default)
  const address=duel?.address?.toBase58()
  const link=location.origin+location.pathname+lobby+'&room='+address
  const wallet=duel?.wallet.publicKey.toBase58()
  const battle=room && room.phase<10 && (!room.settled || room.phase===3) && duel.seat!==undefined && !room.b.equals(PublicKey.default)

  useEffect(()=>{
    document.title='WickWar · Live duel'
    if(playing && address) history.replaceState(null,'',link)
    function warn(e:BeforeUnloadEvent){e.preventDefault();e.returnValue=true}
    if(playing) window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[playing,address,link])

  useEffect(()=>{
    if(!duel || !address || busy || duel.complete) return
    let stopped=false, timer:number
    async function poll(d:Duel){
      let delay=400
      try {
        await d.tick()
        if(d.room?.phase===10 || d.room?.phase===3) delay=1300
        setSync('')
      }catch(e){
        delay=1500
        if(isUpdateError(e)){setSync(e.message);return}
        setSync(e instanceof Error && e.message==='Invalid invitation'?e.message:'Waiting for '+net.name+' or the private room. Retrying…')
      }
      if(stopped) return
      refresh()
      if(!d.complete) timer=window.setTimeout(()=>poll(d),delay)
    }
    void poll(duel)
    return ()=>{stopped=true;clearTimeout(timer)}
  },[duel,address,busy])

  async function run(label:string,fn:()=>Promise<void>,failure:string,silent=false){
    setBusy(label)
    setError('')
    try{await fn()}catch(e){
      if(silent) return
      console.error(label,e)
      setError(e instanceof EntryError?e.message:failure+' Reason: '+reason(e))
    }
    finally{setBusy('');refresh()}
  }

  async function connect(name:string,silent=false){
    const l1=await verifiedRpc()
    const mints=await l1.getMultipleAccountsInfo(setup?MINTS:playable.map(c=>MINTS[c.index]))
    if(net.mainnet) validateMints(mints)
    const owner=await connectWallet(name,undefined,silent)
    const rent=await l1.getMinimumBalanceForRentExemption(165)
    if(net.mainnet && !rent) throw Error('Rent unavailable')
    const d=await startSession(owner,l1,sessionReserve(rent),invite)
    setMissing(mints.some(m=>!m))
    await openDuel(d)
  }

  async function startSession(owner:Duel['wallet'],l1:Duel['l1'],reserve:number,roomId:string|null){
    const d=await Duel.open(owner,l1,roomId===null?undefined:new PublicKey(roomId),reserve)
    if(!ENTRY_FREEZE && !d.address && !setup) d.stakes=await quote(d.tee)
    return d
  }

  async function openDuel(d:Duel){
    resetSearch()
    setSync('')
    setCopied(false)
    setDuel(d)
    setCoins(undefined)
    try{setCoins(await readWalletCoins(d.l1,d.wallet.publicKey))}
    catch{setNotice('Wallet balances unavailable.')}
  }

  async function changeTier(d:Duel,tier:Tier){
    if(d.tier===tier) return
    const stakes=scaleStakes(await quote(d.tee),tier)
    resetSearch()
    d.tier=tier
    d.stakes=stakes
  }

  async function quickMatch(d:Duel,stake:bigint){
    assertEntriesOpen()
    setNotice('')
    try{
      const rooms=await openRooms(d.l1,d.wallet.publicKey)
      const expected=net.mainnet?scaleStakes(await quote(d.tee),d.tier):undefined
      const [best]=rooms.filter(r=>r.guestMint.equals(MINTS[picked]) && (!expected || matchesTier(r,expected)))
        .sort((a,b)=>a.createdAt-b.createdAt)
      if(best){
        setRival(best)
        return
      }
    }catch{setNotice('Search unavailable. Opening your room so rivals can find you.')}
    setBusy('Confirm in '+d.wallet.name+'…')
    await d.enter(MINTS[picked],stake)
  }

  function resetSearch(){
    setRival(undefined)
    setNotice('')
    setError('')
  }
  const canEnter=duel && (!room || [room.mintA,room.mintB].every(m=>catalog[coinIndex(m)].playable)) && !missing && !setup && !duel.playing && (!address || room?.phase===10)
  const hostCoin=room?coinIndex(room.mintA):picked
  const guestCoin=room?coinIndex(room.mintB):undefined
  const opponent=looking?undefined:rival?coinIndex(rival.rivalMint):room?(duel.seat===0?guestCoin:hostCoin):undefined
  const coin=room?coinIndex(duel.seat===0?room.mintA:room.mintB):picked
  const pair=guestCoin!==undefined?[hostCoin,guestCoin]:opponent!==undefined?[coin,opponent]:[]
  for(const index of pair) preload(portraitUrl(fighters[index]),{as:'image',fetchPriority:'high'})
  const newDuel=duel?.complete && <button className="primary" disabled={!!ENTRY_FREEZE || !!busy} onClick={()=>run('Opening lobby…',async()=>{
    const next=await startSession(duel.wallet,duel.l1,duel.reserve,null)
    history.replaceState(null,'',lobby)
    setInvite(null)
    pick(coin)
    await openDuel(next)
  },'Could not open the lobby. Try again.')}>New duel</button>
  const target=duel?.address??rival?.address
  const stake=rival?.guestStake??duel?.stakes?.[coin]
  const hosts=useRivalHosts(!ENTRY_FREEZE && canEnter && !address?duel:undefined)
  const summary=hosts?.map((names,i)=>names.length
    ? waiting(names.length)+' for '+fighters[i]+' (host: '+[...new Set(names)].join(', ')+')':'').filter(Boolean).join(' · ')
  const labels=coins || hosts?fighters.map((fighter,i)=>{
    const balance=coins?(coins[i]?'You hold '+format(coins[i],i):'No '+(net.mainnet?'':'d')+fighter+' yet'):''
    return [balance,hosts?.[i]?.length?waiting(hosts[i].length):''].filter(Boolean).join(' · ')
  }):undefined
  return <>
    <header className="network">{net.header}</header>
    <main className={battle?'duel game playing':'duel game lobby'}>
      <nav><strong>WICK<em>WAR</em></strong>
        {wallet && <small>{wallet.slice(0,4)}…{wallet.slice(-4)}</small>}
        {!playing && <a href={net.live+'&pool'}>Pool</a>}
        <a href={'?net='+net.name}>Free trial</a>
      </nav>
      {!battle && <Select otherSide={opponent===undefined?undefined:fighters[opponent]} side={invite!==null && !room?null:fighters[coin]}
        cards={!ENTRY_FREEZE && (invite===null || !!room) && !playing && !setup && !missing && (!address || canEnter)?{labels,disabled:!!busy || !!address}:undefined}
        onPick={side=>{pick(byName(side).index);resetSearch()}}
        rival={room && !looking || rival?'found':playing?'searching':'waiting'}>
        <section className="intro">
        {ENTRY_FREEZE && (!playing || looking) && <p role="status">{ENTRY_FREEZE}</p>}
        {!duel && <>
          {!ENTRY_FREEZE && <p>{invite!==null?'Connect to see your invited side.':'Choose a fighter, then use Quick match.'} Pick a line the live price will touch in 20 seconds. Each line burns after one use.</p>}
          {net.mainnet && <p>Real tokens. $1 or $5 per side.</p>}
          {!net.mainnet && devnetPaused()
            ? <p className="maintenance">The devnet test duel is under maintenance. Play the <a href="?live&net=mainnet">live duel on mainnet</a> or the <a href="/">free trial</a>.</p>
            : <WalletButton autoConnect disabled={!!busy} onPick={(name,silent)=>run('Connecting…',()=>connect(name,silent),'Check '+name+', the invitation and your '+net.name+' connection. Try again.',silent)}/>}
        </>}
        {duel?.stakes && (!rival || playing) && <div className="stakes">{duel.stakes.map((n,i)=>!catalog[i].playable?null:
          <div key={i}><small>{fighters[i]} · {i===hostCoin?'Host':looking || !room?'Guest offer':'Guest'}</small><b>{format(n,i)}</b></div>)}</div>}
        {duel && missing && (setup?
          <button className="primary" disabled={!!busy} onClick={()=>run('Initializing…',async()=>{await duel.setup();setMissing(false)},'Mint setup failed. Check the deployed program.')}>Initialize test mints</button>
          :<p>Test mints are not initialized yet.</p>)}
        {duel && !missing && setup && <a href={net.live}>Mints ready · Open lobby</a>}
        {notice && (canEnter || (playing && (!room || room.phase===10) && !room?.settled)) && <p role="status">{notice}</p>}
        {ENTRY_FREEZE && canEnter && <button className="primary" disabled>{target?'Join':'Quick match'}</button>}
        {!ENTRY_FREEZE && canEnter && stake!==undefined && <>
          {net.mainnet && !target && <div className="stake-choice" role="group" aria-label="Stake per side">
            {([1,5] as const).map(tier=><button key={tier} type="button" aria-pressed={duel.tier===tier}
              disabled={!!busy} onClick={()=>run('Updating stake…',()=>changeTier(duel,tier),'Could not update stake.')}>
              ${tier}</button>)}
          </div>}
          {!target && hosts && <p>{summary || 'No one is waiting. Quick match opens your room.'}</p>}
          {target && <p>Rival {short(rival?.rival??room!.a)} · {format(rival?.stake??room!.stake[0],opponent!)}</p>}
          <Entry key={[coin,duel.tier,stake,target].join('-')} duel={duel} coin={coin} stake={stake} target={target} host={rival?.rivalMint} busy={!!busy}
            onConfirm={()=>!target
              ? run('Looking for a rival…',()=>quickMatch(duel,stake),'Entry failed.')
              : run('Confirm in '+duel.wallet.name+'…',()=>rival
              ? duel.joinRival(rival.address,MINTS[coin],stake)
              : duel.enter(MINTS[coin],stake),'Entry failed.')}/>
          {rival && <button className="secondary" disabled={!!busy} onClick={resetSearch}>Back to lobby</button>}
        </>}
        {room && !canEnter && !room.settled && room.phase===10 && (looking
          ? <WaitingRoom createdAt={room.createdAt}/> : <h2>Rival found · opening the private room</h2>)}
        {room?.phase===11 && !room.settled && <h2>{stages[11]}</h2>}
        {room?.phase===12 && !room.settled && duel?.seat!==undefined &&
          <ReadyRoom duel={duel} busy={!!busy} onReady={()=>run('Confirming readiness…',()=>duel.ready(),'Could not confirm readiness.')}/>}
        {room?.settled && room.phase!==3 && <><h2>Room closed</h2>{newDuel}</>}
        {looking && !room.settled && <>
          {!ENTRY_FREEZE && <>
            <label>Invite your rival<input readOnly value={link} onFocus={e=>e.target.select()}/></label>
            <button className="primary" onClick={()=>navigator.clipboard.writeText(link).then(()=>setCopied(true),()=>setError('Select and copy the link above.'))}>{copied?'Copied':'Copy invite'}</button>
          </>}
          <button className="secondary" disabled={!!busy} onClick={()=>run('Canceling…',()=>duel.cancel(),'Cancellation failed. Check the room status.')}>Cancel room</button>
        </>}
        {room && room.phase!==10 && duel.seat===undefined && <p>This room is closed to new players.</p>}
        </section>
      </Select>}
      <Music track={!battle?'menu':room.phase!==3?'battle':room.game.result===duel.seat!+1?'win':
        room.game.result===1 || room.game.result===2?'lose':'menu'}/>
      {battle && <Battle privatePick={duel.privatePick} guestCoin={guestCoin!} hostCoin={hostCoin} room={room} seat={duel.seat!} onChoose={duel.active?(line,round)=>duel.choose(line,round):undefined}/>}
      {room?.phase===3 && <section className="results"><h2>{winnings(room.stake,room.game.result,hostCoin,guestCoin!)}</h2>
        <p>{room.settled?'Settled on '+net.name:'Waiting for settlement…'}</p>
        {newDuel}</section>}
      {playing && <p className="hint">{duel.active || !room?'Keep this tab open until the session SOL returns.':'Original session unavailable. Return to the original tab to play.'}</p>}
      {duel?.recovery && !duel.complete && <button disabled={!!busy} onClick={()=>run('Recovering…',()=>duel.recover(),'Recovery failed. Check room status.')}>Recover with {duel.wallet.name} · {duel.recovery}</button>}
      <div role="status">{busy || sync}</div>
      {error && <p role="alert">{error}</p>}
      <div className="receipts">
        {address && <a href={explorer('address',address)} target="_blank" rel="noreferrer">Room ↗</a>}
        {duel?.links.map(({label,url})=><a key={url} href={url} target="_blank" rel="noreferrer">{label} ↗</a>)}
      </div>
      <footer>Winner keeps their stake and receives 97% of the rival’s stake. The {net.mainnet?'weekly':'15-minute'} pool gets 3%.
        {!net.mainnet && <p><a href="https://faucet.solana.com" target="_blank" rel="noreferrer">Get devnet SOL ↗</a></p>}
      </footer>
    </main>
  </>
}
