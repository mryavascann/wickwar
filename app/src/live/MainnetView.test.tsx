// @vitest-environment jsdom
import {PublicKey} from '@solana/web3.js'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,test,vi} from 'vitest'

vi.mock('./network',()=>({
  verifiedRpc:vi.fn(async()=>{throw Error('Unexpected network')}),
  connectWallet:vi.fn(async()=>({name:'Phantom',publicKey:PublicKey.default})),
  walletChoices:()=>[{name:'Phantom',icon:''}],watchWallets:()=>()=>{},
  validateMints:vi.fn(),login:vi.fn(),quote:vi.fn(async()=>[100000n,2000000n]),reason:(e:unknown)=>String(e)
}))
vi.mock('./matchmaking',()=>({findRivals:vi.fn()}))
vi.mock('./Battle',()=>({Battle:()=>null}))
vi.mock('./transactions',async()=>{
  const {net}=await import('./config')
  const MINTS=net.mints?.map(m=>new PublicKey(m))??[PublicKey.default,new PublicKey('So11111111111111111111111111111111111111112')]
  return {MINTS,PERIOD:net.period,ata:(_:PublicKey,mint:PublicKey)=>mint,emptyPda:(a:unknown)=>!a,
    coinIndex:(mint:PublicKey)=>MINTS.indexOf(mint),hasEntryFaucet:vi.fn(()=>false),
    join:()=>[{keys:[],programId:MINTS[1],data:Buffer.alloc(0)}],
    create:()=>[{keys:[],programId:MINTS[0],data:Buffer.alloc(0)}]}
})
const buttonNamed=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===name)!

test('entry distinguishes session funds from the non-refundable MagicBlock fee',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc}=await import('./network')
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:vi.fn().mockResolvedValueOnce([{},{}]).mockResolvedValue([null,null]),getMinimumBalanceForRentExemption:async()=>700000,
      getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58(),lastValidBlockHeight:100}),
      getFeeForMessage:async()=>({value:5000})
    } as never)
    await act(async()=>root.render(<Live/>))
    await act(async()=>buttonNamed('Connect Phantom').click())
    const ticket=document.querySelector('.entry-ticket')!
    expect(ticket.querySelector('h2')?.textContent).toBe('ENTRY TICKET')
    expect([...ticket.querySelectorAll('dt')].map(label=>label.textContent)).toEqual(['Your stake','Win','SOL'])
    expect(ticket.querySelector('dl')?.textContent).toContain('1 BONK ≈ $1')
    expect(ticket.querySelector('dl')?.textContent).toContain("Your stake back + 97% of your rival's")
    expect(ticket.querySelector('dl')?.textContent).toContain('Up to 0.01111984 back after the fight')
    expect(ticket.textContent).not.toContain('free test')
    const details=ticket.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('Details')
    await act(async()=>details.querySelector('summary')!.click())
    expect(details.open).toBe(true)
    const lines=[...details.querySelectorAll('li')].map(item=>item.textContent)
    expect(lines).toEqual([
      'Stake 1 BONK (about $1)',
      'Lock 0.01111984 SOL for session funds and rent. Unused SOL returns after settlement.',
      'Lock 0.0014 SOL in your wallet token accounts',
      'Spend 0.0045 SOL on MagicBlock + about 0.000005 SOL in network fees',
    ])
    const lamports=(sol:string)=>Math.round(Number(sol)*1e9)
    const detailsTotal=[...lines.join(' ').matchAll(/([\d.]+) SOL/g)].reduce((sum,[,sol])=>sum+lamports(sol),0)
    const total=ticket.querySelector('.entry-ticket-total')!.textContent!
    expect(total).toBe('0.01702484 SOL')
    expect(lamports(total.split(' ')[0])).toBe(detailsTotal)
    expect(document.body.textContent).toContain('No PENGU yet')
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('.roster button')[1].click())
    expect(document.querySelector('.slot')?.textContent).toContain('P1 PENGU')
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('2 PENGU ≈ $1')
    expect(document.querySelector('.intro a')?.getAttribute('href')).toBe('https://jup.ag/swap/SOL-2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv')
    expect(document.querySelector('.intro a')?.getAttribute('target')).toBe('_blank')
    const {findRivals}=await import('./matchmaking')
    const {MINTS}=await import('./transactions')
    const {Duel}=await import('./duel')
    const join=vi.spyOn(Duel.prototype,'joinRival').mockResolvedValue(undefined)
    vi.mocked(findRivals).mockResolvedValueOnce([]).mockRejectedValueOnce(Error('RPC unavailable'))
      .mockResolvedValueOnce([{address:MINTS[0],rival:MINTS[1],rivalMint:MINTS[0],stake:102000n,guestStake:2050000n,createdAt:1}])
    await act(async()=>buttonNamed('Find rival').click())
    expect(document.body.textContent).toContain('No rival yet')
    await act(async()=>buttonNamed('Find rival').click())
    expect(document.body.textContent).toContain('Search unavailable')
    expect(buttonNamed('Create duel').disabled).toBe(false)
    await act(async()=>buttonNamed('Find rival').click())
    expect(document.body.textContent).toContain('1.02 BONK')
    expect(document.querySelector('.entry-ticket dl')?.textContent).toContain('2.05 PENGU ≈ $1')
    expect(join).not.toHaveBeenCalled()
    await act(async()=>buttonNamed('Join').click())
    expect(join).toHaveBeenCalledWith(MINTS[0],MINTS[1],2050000n)
    join.mockRestore()
  }finally{
    act(()=>root.unmount())
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  }
})

test('devnet prints a test token ticket after a fee preview retry',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live')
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
    expect(document.body.textContent).toContain('Printing your ticket…')
    expect(buttonNamed('Create duel').disabled).toBe(true)
    await act(async()=>rejectFee(Error('Fee unavailable')))
    expect(buttonNamed('Create duel').disabled).toBe(true)
    await act(async()=>buttonNamed('Ticket unavailable · Retry').click())
    expect(buttonNamed('Create duel').disabled).toBe(false)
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
    expect(document.querySelector('header')?.textContent).toBe('Solana mainnet · Real BONK and PENGU')
    expect(document.body.textContent?.split('Real tokens. About $1 per side.')).toHaveLength(2)
    expect(document.body.textContent).not.toMatch(/devnet|test mints|test tokens/i)
    expect(document.querySelector('nav a')?.getAttribute('href')).toBe(page==='pool'?'?live&net=mainnet':'?live&net=mainnet&pool')
    const button=buttonNamed('Connect Phantom')
    expect(button.textContent).toBe('Connect Phantom')
    await act(async()=>button.click())
    expect(connectWallet).not.toHaveBeenCalled()
  }finally{
    act(()=>root.unmount())
    vi.unstubAllGlobals()
  }
})
