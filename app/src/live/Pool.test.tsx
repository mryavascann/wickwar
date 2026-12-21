// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,test,vi} from 'vitest'
vi.hoisted(()=>{history.replaceState(null,'','?live&net=devnet&pool')})
import {Pool} from './Pool'
import {MINTS,PROGRAM,claim} from './transactions'
import {connectWallet,send} from './network'

vi.mock('./network',()=>({
  verifiedRpc:async()=>({}),connectWallet:vi.fn(async()=>({name:'Phantom',publicKey:PROGRAM})),
  localWalletChoices:async()=>[],walletChoices:()=>[{name:'Phantom',icon:''}],watchWallets:()=>()=>{},send:vi.fn(async()=>'signature')
}))
vi.mock('./transactions',()=>({
  MINTS:[0,1].map(i=>({equals:(other:{index:number})=>other.index===i,index:i})),
  PROGRAM:{toBase58:()=> 'fixture'},
  PERIOD:{title:'Pool · 15-minute periods on devnet',delay:60},
  claim:(wallet:unknown,week:number)=>[wallet,week]
}))
vi.mock('./poolData',()=>({
  readPools:async()=>[{pair:MINTS,week:10,ordered:MINTS,wins:[7n,6n],mine:[3n,1n],amounts:[500000n,4000000n],
    claims:[{week:9,pay:[0n,0n]}]}]
}))

test('the pool restores the wallet without claiming anything',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  localStorage.setItem('wickwar-wallet','Phantom')
  const root=createRoot(document.body)
  try{
    await act(async()=>root.render(<Pool/>))
    expect(connectWallet).toHaveBeenCalledExactlyOnceWith('Phantom',undefined,true)
    expect(document.body.textContent).toContain('3 yours')
    expect(send).not.toHaveBeenCalled()
  }finally{
    act(()=>root.unmount())
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})

test('a stale claim shows the reload message',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  localStorage.setItem('wickwar-wallet','Phantom')
  const root=createRoot(document.body)
  const reload='WickWar was updated. Reload the page to keep playing.'
  try{
    await act(async()=>root.render(<Pool/>))
    vi.mocked(send).mockRejectedValueOnce(Error(reload))
    await act(async()=>document.querySelector('button')!.click())
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(reload)
  }finally{
    act(()=>root.unmount())
    localStorage.clear()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  }
})

test('the pool shows public amounts, then wallet wins and a single rent-only claim',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    await act(async()=>root.render(<Pool/>))
    expect(document.body.textContent).toContain('Pool · 15-minute periods on devnet')
    expect(document.body.textContent).toContain('5 dBONK')
    expect(document.body.textContent).toContain('4 dPENGU')
    const button=()=>document.querySelector('button')!
    expect(button().textContent).toBe('Connect Phantom')
    await act(async()=>button().click())
    expect(document.body.textContent).toContain('3 yours')
    expect(document.body.textContent).toContain('Rent only')
    expect(button().textContent).toBe('Claim')
    await act(async()=>button().click())
    expect(send).toHaveBeenCalledExactlyOnceWith({},{name:'Phantom',publicKey:PROGRAM},claim(PROGRAM,9))
    expect(document.body.textContent).toContain('Claim confirmed')
  }finally{
    act(()=>root.unmount())
    vi.unstubAllGlobals()
  }
})
