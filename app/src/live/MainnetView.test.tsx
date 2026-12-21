// @vitest-environment jsdom
import {PublicKey} from '@solana/web3.js'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach,expect,test,vi} from 'vitest'
// Keep the pre-freeze entry protocol under test. freeze.test.tsx exercises the shipped gate.
vi.mock('./entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
import type {Duel as Match} from './duel'
import {ROOM_SIZE,type Room} from './room'

vi.mock('./swapBatch',async importOriginal=>({...await importOriginal<typeof import('./swapBatch')>(),packSwap:()=>[{}]}))
vi.mock('./jupiter',()=>({getSwap:vi.fn(async()=>null)}))
vi.mock('./network',()=>({
  verifiedRpc:vi.fn(async()=>{throw Error('Unexpected network')}),
  connectWallet:vi.fn(async()=>({name:'Phantom',publicKey:PublicKey.default})),
  localWalletChoices:async()=>[],walletChoices:()=>[{name:'Phantom',icon:''}],watchWallets:()=>()=>{},
  validateMints:vi.fn(),login:vi.fn(),quote:vi.fn(async()=>[100000n,2000000n,3000000n,4000000000n]),reason:(e:unknown)=>String(e)
}))
vi.mock('./matchmaking',()=>({openRooms:vi.fn(async()=>[]),MAX_AGE_SECONDS:900}))
vi.mock('./Battle',()=>({Battle:()=>null}))
vi.mock('./transactions',async importOriginal=>{
  const {net}=await import('./config')
  const MINTS=net.mints?.map(m=>new PublicKey(m))??[PublicKey.default,new PublicKey('So11111111111111111111111111111111111111112')]
  return {...await importOriginal<typeof import('./transactions')>(),MINTS,PERIOD:net.period,ata:(_:PublicKey,mint:PublicKey)=>mint,emptyPda:(a:unknown)=>!a,
    coinIndex:(mint:PublicKey)=>MINTS.indexOf(mint),hasEntryFaucet:vi.fn(()=>false),
    join:()=>[{keys:[],programId:MINTS[1],data:Buffer.alloc(0)}],
    create:()=>[{keys:[],programId:MINTS[0],data:Buffer.alloc(0)}]}
})
const buttonNamed=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===name)!
function expectPortraits(...fighters:string[]){
  expect(document.querySelector('.playing')).toBeNull()
  for(const fighter of fighters)
    expect(document.head.querySelector(`link[rel="preload"][as="image"][href="/art/${fighter}/face.webp"]`)).toBeTruthy()
}
afterEach(()=>localStorage.clear())

test.each(['&mute=1',''])('three duels return to the same connected lobby from an invitation %s',async mute=>{
  vi.resetModules()
  const lobby='?live&net=mainnet'+mute
  history.replaceState(null,'',lobby+'&room='+PublicKey.default)
  const played:string[]=[]
  vi.stubGlobal('Audio',class {
    constructor(public src:string){}
    canPlayType(){return 'probably'}
    async play(){played.push(this.src)}
    pause(){}
  })
  localStorage.setItem('wickwar-wallet','Phantom')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.useFakeTimers()
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc,connectWallet,login}=await import('./network')
    const {Duel}=await import('./duel')
    const {MINTS}=await import('./transactions')
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),
      getMinimumBalanceForRentExemption:async()=>700000,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getBalance:async()=>1e9,
      getFeeForMessage: async()=>({value:5000})
    } as never)
    let phase=10
    vi.spyOn(Duel.prototype,'tick').mockImplementation(async function(this:Match){
      const host=this.seat===0
      this.stakes=[100000n,2000000n]
      this.room={a:MINTS[1],b:MINTS[1],mintA:MINTS[host?1:0],mintB:MINTS[host?0:1],
        phase,stake:host?[2000000n,100000n]:this.stakes,game:{result:1},settled:phase===3 || phase===12} as Room
      this.complete=this.room.settled
    })
    vi.spyOn(Duel.prototype,'enter').mockImplementation(async function(this:Match){
      this.seat=this.address?1:0
      this.address??=MINTS[1]
      phase=1
    })
    await act(async()=>root.render(<Live/>))
    if(!mute) await act(async()=>document.querySelector('dialog')!.click())
    expectPortraits('bonk','pengu')
    for(let i=0;i<3;i++){
      await act(async()=>buttonNamed(i?'Quick match':'Join').click())
      expect(location.search).toContain(lobby+'&room=')
      expect(document.querySelector('.playing')).toBeTruthy()
      phase=i===1?12:3
      await act(async()=>vi.advanceTimersByTimeAsync(500))
      await act(async()=>buttonNamed('New duel').click())
      expect(location.search).toBe(lobby)
      if(mute) expect(played).toHaveLength(0)
      else expect(played.filter(src=>src==='/audio/menu.mp3')).toHaveLength(i+2)
      expect(document.querySelector('.roster button')).toBeTruthy()
      expect(document.querySelector('.slot')?.textContent).toContain('P1 PENGU')
      expect(buttonNamed('Quick match').disabled).toBe(false)
      expect(document.querySelector('dialog,.results,.receipts a')).toBeNull()
      expect(connectWallet).toHaveBeenCalledTimes(1)
    }
    expect(new Set(vi.mocked(login).mock.calls.map(([key])=>key.publicKey.toBase58())).size).toBe(4)
  }finally{
    act(()=>root.unmount())
    sessionStorage.clear()
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

test('swap ticket displays maximum and blocks entry until SOL is available',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet&mute')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc}=await import('./network')
    const {getSwap}=await import('./jupiter')
    const balance=vi.fn().mockResolvedValueOnce(0).mockResolvedValue(1e9)
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),
      getMinimumBalanceForRentExemption:async()=>700000,
      getBalance:balance,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getFeeForMessage:async()=>({value:5000})
    } as never)
    vi.mocked(getSwap).mockResolvedValue({lamports:10000000,out:104000n,items:[],tables:[],created:Date.now()})
    await act(async()=>root.render(<Live/>))
    await act(async()=>buttonNamed('Connect Phantom').click())
    const ticket=document.querySelector('.entry-ticket')!
    expect(ticket.querySelector('dl')?.textContent).toContain('Buy ≈1.04 BONK with ≈0.01 SOL via Jupiter')
    expect(ticket.querySelector('dl')?.textContent).toContain('Maximum swap spend: 0.01 SOL')
    expect(ticket.querySelector('[role="alert"]')?.textContent).toBe('Not enough SOL: need ≈'+ticket.querySelector('.entry-ticket-total')?.textContent)
    expect(buttonNamed('Quick match').disabled).toBe(true)
    await act(async()=>buttonNamed('Refresh ticket').click())
    expect(buttonNamed('Quick match').disabled).toBe(false)
    expect(document.querySelector('.entry-ticket a')).toBeNull()
  }finally{
    act(()=>root.unmount())
    vi.resetAllMocks()
    vi.unstubAllGlobals()
  }
})

test('silent rejection leaves the connect button available without an alert',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet')
  localStorage.setItem('wickwar-wallet','Phantom')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc,connectWallet}=await import('./network')
    vi.mocked(verifiedRpc).mockResolvedValueOnce({getMultipleAccountsInfo:async()=>[{},{}]} as never)
    vi.mocked(connectWallet).mockRejectedValueOnce(Error('Permission expired'))
    await act(async()=>root.render(<Live/>))
    expect(connectWallet).toHaveBeenCalledExactlyOnceWith('Phantom',undefined,true)
    expect(buttonNamed('Connect Phantom').disabled).toBe(false)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  }finally{
    act(()=>root.unmount())
    vi.resetAllMocks()
    vi.unstubAllGlobals()
  }
})

test.each([false,true])('room polling and listing lifetime (invited: %s)',async invited=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet'+(invited?'&room='+PublicKey.default:''))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.useFakeTimers()
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc}=await import('./network')
    const {Duel}=await import('./duel')
    const {MINTS}=await import('./transactions')
    const {openRooms}=await import('./matchmaking')
    const room={a:MINTS[1],b:PublicKey.default,sessionA:MINTS[1],mintA:MINTS[0],mintB:MINTS[1],
      phase:10,stake:invited?[5000000000n,50000000n]:[1000000000n,10000000n],createdAt:Math.floor(Date.now()/1000)} as Room
    vi.spyOn(Duel.prototype,'tick').mockImplementation(async function(this:Match){
      this.room=room
      this.tier=invited?5:1
      this.stakes=room.stake
    })
    vi.spyOn(Duel.prototype,'enter').mockImplementation(async function(this:Match){
      this.address=MINTS[1]
      this.seat=invited?1:0
      room.createdAt=Math.floor(Date.now()/1000)
    })
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),
      getMinimumBalanceForRentExemption:async()=>700000,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getBalance:async()=>1e9,
      getFeeForMessage: async()=>({value:5000})
    } as never)
    const {quote}=await import('./network')
    vi.mocked(quote).mockResolvedValue([1000000000n,10000000n])
    vi.mocked(openRooms).mockResolvedValueOnce([{guestMint:MINTS[1],address:MINTS[0],rival:MINTS[1],
      rivalMint:MINTS[0],stake:1000000000n,guestStake:10000000n,createdAt:room.createdAt}])
    await act(async()=>root.render(<Live/>))
    await act(async()=>buttonNamed('Connect Phantom').click())
    const advance=(ms:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms)})
    expect(document.querySelector('.entry-ticket')?.textContent).toContain(
      'Press Ready within 2 minutes after your rival joins. A player who never presses Ready loses their stake.')
    if(invited){
      expect(buttonNamed('$1')).toBeUndefined()
      expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('50 PENGU ≈ $5')
      expect(document.querySelector('.entry-ticket details')?.textContent).toContain('Stake 50 PENGU (about $5)')
      expect(buttonNamed('Join').disabled).toBe(false)
      expect(buttonNamed('Quick match')).toBeUndefined()
      expect(openRooms).not.toHaveBeenCalled()
      await act(async()=>buttonNamed('Join').click())
      expect(document.body.textContent).toContain('Rival found · opening the private room')
      expect(document.body.textContent).not.toMatch(/Waiting for a rival|listed for/)
      room.b=MINTS[0]
      room.phase=12
      room.ready=0
      await advance(2000)
      expect(document.querySelector('.slot')?.textContent).toContain('P1 PENGU')
      expect(document.querySelector('.slot + .slot')?.textContent).toContain('P2 BONK')
      expect(document.body.textContent).toContain('Waiting for your rival…')
      expect(document.body.textContent).toContain('1:58')
      expect(document.body.textContent).toContain('Both players have 2 minutes to press READY. If only one player is ready when time runs out, they win. If neither is ready, both stakes return.')
      room.ready=1
      await advance(1000)
      expect(document.body.textContent).toContain('Rival is ready')
      const ready=vi.spyOn(Duel.prototype,'ready').mockResolvedValue(undefined)
      await act(async()=>buttonNamed('READY').click())
      expect(ready).toHaveBeenCalledOnce()
      room.ready=2
      await advance(1000)
      expect(document.body.textContent).toContain('You are ready')
      expect(buttonNamed('READY')).toBeUndefined()
      await advance(116000)
      expect(document.body.textContent).toContain('Your rival did not press Ready · You win')
      return
    }
    expect(document.querySelector('.roster button + button small')?.textContent).toContain('No PENGU yet · 1 rival waiting')
    expect(document.body.textContent).toContain('1 rival waiting for PENGU (host: BONK)')
    await advance(10000)
    expect(openRooms).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('No one is waiting. Quick match opens your room.')
    await act(async()=>buttonNamed('Quick match').click())
    await advance(42000)
    expect(document.body.textContent).toContain('Waiting for a rival 0:42')
    expect(buttonNamed('Copy invite')).toBeDefined()
    expect(buttonNamed('Cancel room')).toBeDefined()
    await advance(858000)
    expect(document.body.textContent).toContain('Your room is listed for 15 minutes.')
    await advance(1000)
    expect(document.body.textContent).toContain('Your room is no longer listed. Cancel to get your stake back, then open a new one.')
    room.b=MINTS[1]
    await advance(1500)
    expect(document.body.textContent).toContain('Rival found · opening the private room')
    expect(document.body.textContent).not.toMatch(/Waiting for a rival|no longer listed/)
    room.phase=12
    room.createdAt=Math.floor(Date.now()/1000)-117
    room.ready=2
    await advance(1500)
    expect(buttonNamed('READY')).toBeDefined()
    expect(document.body.textContent).toContain('Rival is ready')
    await advance(2000)
    expect(buttonNamed('READY')).toBeUndefined()
    expect(document.body.textContent).toContain('You did not press Ready · Your rival wins')
    for(const ready of [0,3]){
      room.ready=ready
      await advance(1000)
      expect(document.body.textContent).toContain('Time is up · Stakes return')
    }
    room.phase=1
    await advance(20000)
    expect(document.querySelector('.playing')).toBeTruthy()
    expect(openRooms).toHaveBeenCalledTimes(3)
    const reload='WickWar was updated. Reload the page to keep playing.'
    vi.mocked(Duel.prototype.tick).mockRejectedValueOnce(Error(reload))
    await advance(500)
    expect(document.body.textContent).toContain(reload)
  }finally{
    act(()=>root.unmount())
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

test('entry distinguishes session funds from the non-refundable MagicBlock fee',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc}=await import('./network')
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),
      getMinimumBalanceForRentExemption:async(size:number)=>size===ROOM_SIZE?700001:700000,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getBalance:async()=>1e9,
      getFeeForMessage: async()=>({value:5000})
    } as never)
    await act(async()=>root.render(<Live/>))
    await act(async()=>buttonNamed('Connect Phantom').click())
    const ticket=document.querySelector('.entry-ticket')!
    expect(ticket.querySelector('h2')?.textContent).toBe('ENTRY TICKET')
    expect([...ticket.querySelectorAll('dt')].map(label=>label.textContent)).toEqual(['Your stake','Win','SOL needed'])
    expect(ticket.querySelector('dl')?.textContent).toContain('1 BONK ≈ $1')
    expect(ticket.querySelector('dl')?.textContent).toContain("Your stake back + 97% of your rival's")
    expect(ticket.querySelector('dl')?.textContent).toContain('Up to 0.010442081 SOL back after the fight')
    expect(ticket.textContent).not.toContain('free test')
    const details=ticket.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('Details')
    await act(async()=>details.querySelector('summary')!.click())
    expect(details.open).toBe(true)
    const lines=[...details.querySelectorAll('li')].map(item=>item.textContent)
    expect(lines).toEqual([
      'Stake 1 BONK (about $1)',
      'Lock 0.010442081 SOL for session funds and rent. Unused SOL returns after settlement.',
      'Lock 0.0014 SOL in your wallet token accounts',
      'Spend 0.0015 SOL on MagicBlock + about 0.000021 SOL in network fees',
    ])
    const lamports=(sol:string)=>Math.round(Number(sol)*1e9)
    const detailsTotal=[...lines.join(' ').matchAll(/([\d.]+) SOL/g)].reduce((sum,[,sol])=>sum+lamports(sol),0)
    const total=ticket.querySelector('.entry-ticket-total')!.textContent!
    expect(total).toBe('0.013363081 SOL')
    expect(lamports(total.split(' ')[0])).toBe(detailsTotal)
    expect(document.body.textContent).toContain('No PENGU yet')
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('.roster button')[1].click())
    expect(document.querySelector('.slot')?.textContent).toContain('P1 PENGU')
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('2 PENGU ≈ $1')
    expect(document.querySelector('.intro a')?.getAttribute('href')).toBe('https://jup.ag/swap/SOL-2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv')
    expect(document.querySelector('.intro a')?.getAttribute('target')).toBe('_blank')
    const {openRooms}=await import('./matchmaking')
    const {MINTS}=await import('./transactions')
    const {Duel}=await import('./duel')
    const join=vi.spyOn(Duel.prototype,'joinRival').mockResolvedValue(undefined)
    const enter=vi.spyOn(Duel.prototype,'enter').mockResolvedValue(undefined)
    const {quote}=await import('./network')
    vi.mocked(quote).mockResolvedValue([1000000000n,10000000n,3000000n,4000000000n])
    expect(document.body.textContent).toContain('Joins a waiting rival, or opens your room so the next player finds you.')
    let finishSearch!:()=>void, finishEntry!:()=>void
    vi.mocked(openRooms).mockReturnValueOnce(new Promise(resolve=>{finishSearch=()=>resolve([])}))
      .mockRejectedValueOnce(Error('RPC unavailable'))
      .mockResolvedValueOnce([{guestMint:MINTS[1],address:MINTS[0],rival:MINTS[1],rivalMint:MINTS[0],stake:1020000000n,guestStake:10500000n,createdAt:1}])
    enter.mockReturnValueOnce(new Promise(resolve=>{finishEntry=resolve}))
    await act(async()=>buttonNamed('Quick match').click())
    expect(document.body.textContent).toContain('Looking for a rival…')
    expect(buttonNamed('Quick match').disabled).toBe(true)
    expect(enter).not.toHaveBeenCalled()
    await act(async()=>finishSearch())
    expect(document.body.textContent).toContain('Confirm in Phantom…')
    expect(enter).toHaveBeenCalledWith(MINTS[1],2000000n)
    await act(async()=>finishEntry())
    await act(async()=>buttonNamed('Quick match').click())
    expect(enter).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('Search unavailable. Opening your room so rivals can find you.')
    await act(async()=>buttonNamed('Quick match').click())
    expect(enter).toHaveBeenCalledTimes(2)
    expect(buttonNamed('Back to lobby').disabled).toBe(false)
    expect(document.querySelector('.slot + .slot')?.textContent).toContain('P2 BONK')
    expect(document.body.textContent).toContain('10200 BONK')
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('10.5 PENGU ≈ $1')
    expect(join).not.toHaveBeenCalled()
    await act(async()=>buttonNamed('Join').click())
    expect(join).toHaveBeenCalledWith(MINTS[0],MINTS[1],10500000n)
    await act(async()=>buttonNamed('Back to lobby').click())
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('.roster button')[2].click())
    vi.mocked(openRooms).mockResolvedValueOnce([{guestMint:MINTS[2],address:MINTS[1],rival:MINTS[0],rivalMint:MINTS[3],stake:4000000000n,guestStake:3010000n,createdAt:2}])
    await act(async()=>buttonNamed('Quick match').click())
    expect(document.querySelector('.slot')?.textContent).toContain('P1 WIF')
    expect(document.querySelector('.slot + .slot')?.textContent).toContain('P2 POPCAT')
    expectPortraits('wif','popcat')
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('3.01 WIF')
    await act(async()=>buttonNamed('Join').click())
    expect(join).toHaveBeenLastCalledWith(MINTS[1],MINTS[2],3010000n)
    await act(async()=>buttonNamed('Back to lobby').click())
    join.mockRestore()
    enter.mockRestore()
  }finally{
    act(()=>root.unmount())
    vi.resetAllMocks()
    vi.unstubAllGlobals()
  }
})

test('mainnet tier changes the ticket, filters both sides before choosing a rival and creates at the chosen amount',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc,quote}=await import('./network')
    vi.mocked(quote).mockResolvedValue([1000000000n,10000000n,3000000n,4000000000n])
    const {openRooms}=await import('./matchmaking')
    const {MINTS}=await import('./transactions')
    const {Duel}=await import('./duel')
    const join=vi.spyOn(Duel.prototype,'joinRival').mockResolvedValue(undefined)
    const enter=vi.spyOn(Duel.prototype,'enter').mockResolvedValue(undefined)
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),
      getMinimumBalanceForRentExemption:async(size:number)=>size===ROOM_SIZE?700001:700000,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getBalance:async()=>1e9,
      getFeeForMessage: async()=>({value:5000})
    } as never)
    await act(async()=>root.render(<Live/>))
    await act(async()=>buttonNamed('Connect Phantom').click())
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('.roster button')[2].click())
    expect(buttonNamed('$1').getAttribute('aria-pressed')).toBe('true')
    await act(async()=>buttonNamed('$5').click())
    expect(buttonNamed('$5').getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('15 WIF ≈ $5')
    expect(document.querySelector('.entry-ticket details')?.textContent).toContain('Stake 15 WIF (about $5)')
    const offer={guestMint:MINTS[2],address:MINTS[1],rival:MINTS[0],rivalMint:MINTS[3],
      stake:4000000000n,guestStake:3000000n,createdAt:1}
    vi.mocked(openRooms).mockResolvedValueOnce([offer,{...offer,stake:20000000000n,createdAt:2},
      {...offer,stake:20000000000n,guestStake:15100000n,createdAt:3}])
    await act(async()=>buttonNamed('Quick match').click())
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('15.1 WIF ≈ $5')
    expect(buttonNamed('$1')).toBeUndefined()
    await act(async()=>buttonNamed('Join').click())
    expect(join).toHaveBeenLastCalledWith(MINTS[1],MINTS[2],15100000n)
    await act(async()=>buttonNamed('Back to lobby').click())
    vi.mocked(openRooms).mockResolvedValueOnce([offer])
    await act(async()=>buttonNamed('Quick match').click())
    expect(enter).toHaveBeenLastCalledWith(MINTS[2],15000000n)
    await act(async()=>buttonNamed('$1').click())
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('3 WIF ≈ $1')
  }finally{
    act(()=>root.unmount())
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.unstubAllGlobals()
  }
})

test('devnet prints a test token ticket after a fee preview retry',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=devnet')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc}=await import('./network')
    const {hasEntryFaucet}=await import('./transactions')
    vi.mocked(hasEntryFaucet).mockReturnValue(true)
    let rejectFee!: (error:Error)=>void
    const getFeeForMessage=vi.fn()
      .mockReturnValueOnce(new Promise((_,reject)=>{rejectFee=reject}))
      .mockResolvedValue({value:5000})
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),
      getMinimumBalanceForRentExemption:async()=>700000,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getFeeForMessage,
    } as never)
    await act(async()=>root.render(<Live/>))
    await act(async()=>buttonNamed('Connect Phantom').click())
    expect(document.querySelector('nav a')?.getAttribute('href')).toBe('?live&net=devnet&pool')
    expect(document.querySelector('a[href="?net=devnet"]')?.textContent).toBe('Free trial')
    expect(buttonNamed('$5')).toBeUndefined()
    expect(buttonNamed('$1')).toBeUndefined()
    expect(document.body.textContent).toContain('Printing your ticket…')
    expect(buttonNamed('Quick match').disabled).toBe(true)
    await act(async()=>rejectFee(Error('Fee unavailable')))
    expect(buttonNamed('Quick match').disabled).toBe(true)
    await act(async()=>buttonNamed('Ticket unavailable · Retry').click())
    expect(buttonNamed('Quick match').disabled).toBe(false)
    const ticket=document.querySelector('.entry-ticket')!
    expect(ticket.querySelector('.entry-ticket-test')?.textContent).toBe('+10000000 free test dBONK')
    expect(ticket.querySelectorAll('details li')[1]?.textContent).toBe(
      'Receive 10000000 dBONK in test tokens. Your wallet may show +9999999 dBONK as unknown.')
  }finally{
    act(()=>root.unmount())
    vi.resetAllMocks()
    vi.unstubAllGlobals()
  }
})

test.each(['setup','pool'])('mainnet %s warns before connection and preserves network',async page=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet&'+page)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {connectWallet}=await import('./network')
    await act(async()=>root.render(<Live/>))
    expect(document.querySelector('header')?.textContent).toBe('Solana mainnet · Real BONK, PENGU, WIF, POPCAT, FARTCOIN, and MEW')
    expect(document.body.textContent?.split('Real tokens. $1 or $5 per side.')).toHaveLength(2)
    expect(document.body.textContent).not.toMatch(/devnet|test mints|test tokens/i)
    expect(document.querySelector('nav a')?.getAttribute('href')).toBe(page==='pool'?'?live&net=mainnet':'?live&net=mainnet&pool')
    if(page==='setup') expect(document.querySelector('a[href="?net=mainnet"]')?.textContent).toBe('Free trial')
    const button=buttonNamed('Connect Phantom')
    expect(button.textContent).toBe('Connect Phantom')
    await act(async()=>button.click())
    expect(connectWallet).not.toHaveBeenCalled()
  }finally{
    act(()=>root.unmount())
    vi.unstubAllGlobals()
  }
})
