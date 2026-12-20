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
  const MINTS=net.mints!.map(m=>new PublicKey(m))
  return {MINTS,PERIOD:net.period,ata:(_:PublicKey,mint:PublicKey)=>mint,emptyPda:(a:unknown)=>!a,
    coinIndex:(mint:PublicKey)=>MINTS.indexOf(mint),hasEntryFaucet:()=>false,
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
    expect(document.body.textContent).toContain('Lock 0.01111984 SOL for session funds and rent. Unused SOL returns after settlement.')
    expect(document.body.textContent).toContain('Spend 0.0045 SOL on MagicBlock + about 0.000005 SOL in network fees')
    expect(document.body.textContent).toContain('No PENGU yet')
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('.roster button')[1].click())
    expect(document.querySelector('.slot')?.textContent).toContain('P1 PENGU')
    expect(document.querySelector('.entry-summary')?.textContent).toContain('Stake 2 PENGU')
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
    expect(document.querySelector('.entry-summary')?.textContent).toContain('Stake 2.05 PENGU')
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
