// @vitest-environment jsdom
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
vi.hoisted(()=>{history.replaceState(null,'','?live&net=devnet&pool')})
import {Pool} from './Pool'
import {MINTS,PROGRAM,claim} from './transactions'
import {connectWallet,send} from './network'
import {coins,playable} from '../coins'
import {net,selectNetwork} from './config'
import {readPools,share} from './poolData'
import type {Stakes} from './policy'

vi.mock('./network',()=>({
  verifiedRpc:async()=>({}),connectWallet:vi.fn(async()=>({name:'Phantom',publicKey:PROGRAM})),
  localWalletChoices:async()=>[],walletChoices:()=>[{name:'Phantom',icon:''}],watchWallets:()=>()=>{},
  send:vi.fn(async()=>'signature')
}))
vi.mock('./transactions',()=>{
  const MINTS=Array.from({length:6},(_,index)=>({index,equals:(other:{index:number})=>other.index===index}))
  return {MINTS,coinIndex:(mint:{index:number})=>mint.index,PROGRAM:{toBase58:()=> 'fixture'},
    get PERIOD(){return net.period},
    claim:(wallet:unknown,week:number,pair:unknown)=>[wallet,week,pair]}
})
vi.mock('./poolData',async importOriginal=>({...await importOriginal<typeof import('./poolData')>(),readPools:vi.fn()}))

function row(a:number,b:number,wins:Stakes=[0n,0n],amounts:Stakes=[0n,0n],mine:Stakes=[0n,0n]){
  const pair=[MINTS[a],MINTS[b]] as const
  return {pair,ordered:[...pair],week:10,time:10*net.period.seconds,wins,mine,amounts,settled:wins.some(Boolean),
    pay:share(wins,mine,amounts),claims:[] as {week:number,pay:Stakes}[],pending:undefined}
}
const active=()=>row(0,1,[7n,6n],[500000n,4000000n],[3n,1n])
const buttons=()=>Array.from(document.querySelectorAll('button'))
const button=(label:string)=>buttons().find(b=>b.textContent===label)!
const titles=()=>Array.from(document.querySelectorAll('article h3'),h=>h.textContent)
const fetchPrices=vi.fn<typeof fetch>()
const prices=(values:number[],status=200)=>Response.json(Object.fromEntries(values.map((usdPrice,i)=>
  [coins[i].mint,{usdPrice,decimals:coins[i].decimals}])),{status})
let root:Root
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('fetch',fetchPrices.mockRejectedValue(Error('Offline')))
  Object.assign(net,selectNetwork('?net=devnet'))
  root=createRoot(document.body)
})
afterEach(()=>{
  act(()=>root.unmount())
  localStorage.clear()
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
async function render(rows:Awaited<ReturnType<typeof readPools>>=[active()],remember=false){
  if(remember) localStorage.setItem('wickwar-wallet','Phantom')
  vi.mocked(readPools).mockResolvedValue(rows)
  await act(async()=>root.render(<Pool/>))
}

test('the pool restores the wallet without claiming anything',async()=>{
  await render([active()],true)
  expect(connectWallet).toHaveBeenCalledExactlyOnceWith('Phantom',undefined,true)
  expect(document.body.textContent).toContain('3 BONK wins')
  expect(document.body.textContent).toContain('1 PENGU win')
  expect(document.body.textContent).toContain('Estimated payout · 2.14 dBONK + 1.71 dPENGU')
  expect(send).not.toHaveBeenCalled()
})

test('a stale claim shows the reload message',async()=>{
  const reload='WickWar was updated. Reload the page to keep playing.'
  await render([{...active(),claims:[{week:9,pay:[0n,0n]}]}],true)
  vi.mocked(send).mockRejectedValueOnce(Error(reload))
  await act(async()=>button('Claim').click())
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(reload)
})

test('public amounts, disabled guest action and an enabled past rent-only claim on an inactive pair',async()=>{
  const past=row(2,3)
  past.claims.push({week:9,pay:[0n,0n]})
  await render([active(),past])
  expect(document.body.textContent).toContain('Pool · 15-minute periods on devnet')
  expect(document.body.textContent).toContain('5 dBONK')
  expect(document.body.textContent).toContain('4 dPENGU')
  expect(document.body.textContent).toContain('Your share')
  expect(button('Connect a wallet to see your share').disabled).toBe(true)
  await act(async()=>button('Connect Phantom').click())
  expect(document.body.textContent).toContain('Rent only')
  expect(button('Claim').disabled).toBe(false)
  await act(async()=>button('Claim').click())
  expect(send).toHaveBeenCalledExactlyOnceWith({},{name:'Phantom',publicKey:PROGRAM},claim(PROGRAM,9,past.pair))
  expect(document.body.textContent).toContain('Claim confirmed')
})

test('only active matchups appear, ordered by wins, including a funded 0–0 pot',async()=>{
  const rows=MINTS.flatMap((_,i)=>MINTS.slice(i+1).map((_,j)=>row(i,i+j+1)))
  rows[0]=row(0,1,[0n,0n],[1n,0n])
  rows[1]=row(0,2,[1n,1n])
  rows[2]=row(0,3,[0n,4n])
  await render(rows)
  expect(titles()).toEqual(['BONK vs POPCAT','BONK vs WIF','BONK vs PENGU'])
  expect(document.body.textContent).toContain('12 other matchups: no duels yet this period.')
  expect(document.body.textContent).toContain('POPCAT leads')
  expect(document.body.textContent).toContain('Tied: both sides share')
  expect(document.body.textContent).toContain('Duels played, no counted wins yet. Two wallets score once per 15-minute period.')
  expect(fetchPrices).not.toHaveBeenCalled()
})

test('a funded mainnet matchup with no counted wins explains the daily limit',async()=>{
  Object.assign(net,selectNetwork('?net=mainnet'))
  await render([row(0,3,[0n,0n],[1n,0n])])
  expect(document.querySelector('article p')?.textContent).toBe(
    'Duels played, no counted wins yet. Two wallets score once per UTC day.')
})

test('chips, pots and payouts use the same rounded amount and omit the zero token',async()=>{
  Object.assign(net,selectNetwork('?net=mainnet'))
  const funded=row(0,3,[1n,0n],[0n,1_488_464_400n],[1n,0n])
  funded.ordered.reverse()
  await render([funded],true)
  expect(document.querySelector('.pool-totals')?.textContent).toBe('14,884.64 BONK')
  expect(document.querySelector('.pool-pot')?.textContent).toBe('Pot 14,884.64 BONK')
  expect(document.querySelector('.pool-estimate strong')?.textContent).toBe('Estimated payout · 14,884.64 BONK')
})

test('two zero amounts read Empty on both the pot and estimated payout',async()=>{
  await render([row(0,1,[2n,1n],[0n,0n],[1n,0n])],true)
  expect(document.querySelector('.pool-pot')?.textContent).toBe('Pot Empty')
  expect(document.querySelector('.pool-estimate strong')?.textContent).toBe('Estimated payout · Empty')
})

test('chain-based countdown ticks between ten-second reads and includes the claim delay',async()=>{
  vi.useFakeTimers()
  await render([active()],true)
  expect(document.body.textContent).toContain('Period #10')
  expect(document.body.textContent).toContain('Ends in 15m 0s')
  expect(document.body.textContent).toContain('Claims open 1 minute after the period ends')
  expect(button('Claim opens in 16m 0s').disabled).toBe(true)
  // Public and wallet reads have settled. Measure only the polling interval.
  vi.mocked(readPools).mockClear()
  await act(async()=>vi.advanceTimersByTimeAsync(1000))
  expect(button('Claim opens in 15m 59s').disabled).toBe(true)
  expect(document.body.textContent).toContain('Ends in 14m 59s')
  await act(async()=>vi.advanceTimersByTimeAsync(8999))
  expect(readPools).not.toHaveBeenCalled()
  await act(async()=>vi.advanceTimersByTimeAsync(1))
  expect(readPools).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

test('a wallet with no current wins sees a duel link and its pending previous payout',async()=>{
  await render([{...row(0,1),pending:{week:9,pay:[100000n,0n]}}],true)
  expect(document.body.textContent).toContain('No share yet. Win a duel to earn one.')
  expect(document.querySelector('section a')?.getAttribute('href')).toBe(net.live)
  expect(document.body.textContent).toContain('#9 · 1 dBONK')
  expect(document.body.textContent).not.toContain('0 dPENGU')
  expect(button('Claim opens in 1m 0s').disabled).toBe(true)
  expect(button('Claim')).toBeUndefined()
})

test('an eligible token claim uses the past period and exact pair, even with no active matchups',async()=>{
  const past=row(3,5)
  past.ordered.reverse()
  past.claims.push({week:8,pay:[100000n,2000000000n]})
  await render([past],true)
  expect(titles()).toEqual([])
  expect(document.body.textContent).toContain('No tokens yet')
  expect(document.body.textContent).toContain('1 dMEW + 2 dPOPCAT')
  await act(async()=>button('Claim').click())
  expect(send).toHaveBeenCalledExactlyOnceWith({},{name:'Phantom',publicKey:PROGRAM},claim(PROGRAM,8,past.pair))
})

test('settled draws do not imply that nobody dueled',async()=>{
  await render([{...row(0,1),settled:true},row(0,2)])
  expect(titles()).toEqual([])
  expect(document.body.textContent).toContain('2 matchups: no counted wins or tokens this period.')
})

test('mainnet aggregates by token even when prices fail and mint order is reversed',async()=>{
  Object.assign(net,selectNetwork('?net=mainnet'))
  const first=active()
  first.ordered.reverse()
  await render([first,row(0,2,[1n,0n],[500000n,0n]),row(3,4)])
  expect(fetchPrices).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain("This week's pool")
  expect(document.body.textContent).toContain('Claims open 1 hour after the week ends')
  expect(document.body.textContent).toContain('45 BONK')
  expect(document.body.textContent).toContain('0.5 PENGU')
  expect(document.querySelector('article [aria-label="BONK: 6 counted wins"]')?.textContent).toContain('6')
  expect(document.querySelector('article [aria-label="PENGU: 7 counted wins"]')?.textContent).toContain('7')
  expect(document.body.textContent).not.toContain('≈ $')
  expect(document.body.textContent).toContain('1 other matchup: no duels yet this week.')
})

test('one nonblocking Jupiter read prices the hero and sorts matchup cards by USD',async()=>{
  Object.assign(net,selectNetwork('?net=mainnet'))
  let finish!:(reply:Response)=>void
  fetchPrices.mockReturnValueOnce(new Promise(resolve=>{finish=resolve}))
  await render([active(),row(0,2,[1n,0n],[0n,4000000n])])
  expect(titles()).toEqual(['BONK vs PENGU','BONK vs WIF'])
  expect(document.body.textContent).toContain('4 WIF')
  expect(fetchPrices).toHaveBeenCalledOnce()
  expect(fetchPrices.mock.calls[0][0]).toBe('https://lite-api.jup.ag/price/v3?ids='+playable.map(c=>c.mint).join(','))
  await act(async()=>finish(prices([.002,.01,.03])))
  expect(document.querySelector('.pool-usd')?.textContent).toBe('≈ $0.17')
  expect(Array.from(document.querySelectorAll('article strong'),e=>e.textContent)).toEqual(['≈ $0.12','≈ $0.05'])
  expect(titles()).toEqual(['BONK vs WIF','BONK vs PENGU'])
})

test.each(['missing price','HTTP error'])('%s hides all USD values, including previously loaded prices',async failure=>{
  vi.useFakeTimers()
  Object.assign(net,selectNetwork('?net=mainnet'))
  fetchPrices.mockResolvedValueOnce(prices([.002,.01])).mockResolvedValueOnce(
    failure==='missing price'?prices([.002]):prices([.002,.01],429))
  await render([active()])
  expect(document.querySelector('.pool-usd')?.textContent).toBe('≈ $0.05')
  vi.mocked(readPools).mockResolvedValue([active(),row(0,2,[0n,1n],[500000n,0n])])
  await act(async()=>vi.advanceTimersByTimeAsync(10000))
  expect(fetchPrices).toHaveBeenCalledTimes(2)
  expect(document.querySelector('.pool-usd,article strong')).toBeNull()
  expect(document.querySelector('.pool-totals')?.textContent).toContain('10 BONK')
})

test('an unresponsive Jupiter read is aborted after five seconds without retrying',async()=>{
  vi.useFakeTimers()
  Object.assign(net,selectNetwork('?net=mainnet'))
  fetchPrices.mockReturnValueOnce(new Promise(()=>{}))
  await render([active()])
  expect(fetchPrices).toHaveBeenCalledOnce()
  const signal=fetchPrices.mock.calls[0][1]?.signal
  expect(signal?.aborted).toBe(false)
  await act(async()=>vi.advanceTimersByTimeAsync(5000))
  expect(signal?.aborted).toBe(true)
  expect(fetchPrices).toHaveBeenCalledOnce()
  expect(document.querySelector('.pool-totals')?.textContent).toContain('5 BONK')
})
