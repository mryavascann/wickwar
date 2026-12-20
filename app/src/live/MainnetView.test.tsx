// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,test,vi} from 'vitest'

vi.mock('./network',()=>({
  verifiedRpc:vi.fn(async()=>{throw Error('Unexpected network')}),
  phantom:vi.fn(async()=>({publicKey:{toBase58:()=>'wallet'}})),
  validateMints:vi.fn(),login:vi.fn(),quote:vi.fn(),reason:(e:unknown)=>String(e)
}))
vi.mock('./Battle',()=>({Battle:()=>null}))
vi.mock('./transactions',()=>({MINTS:[],PERIOD:{title:'Weekly pool'}}))

test('entry distinguishes session funds from the non-refundable MagicBlock fee',async()=>{
  vi.resetModules()
  history.replaceState(null,'','?live&net=mainnet')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const root=createRoot(document.body)
  try{
    const {default:Live}=await import('./Live')
    const {verifiedRpc}=await import('./network')
    vi.mocked(verifiedRpc).mockResolvedValueOnce({
      getMultipleAccountsInfo:async()=>[],getMinimumBalanceForRentExemption:async()=>700000
    } as never)
    await act(async()=>root.render(<Live/>))
    await act(async()=>document.querySelector('button')!.click())
    expect(document.body.textContent).toContain('Includes 0.008 mainnet SOL for session costs. Unused SOL returns after settlement.')
    expect(document.body.textContent).toContain('MagicBlock fee: about 0.0045 SOL per player, not refunded.')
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
    const {phantom}=await import('./network')
    await act(async()=>root.render(<Live/>))
    expect(document.querySelector('header')?.textContent).toBe('Solana mainnet · Real BONK and PENGU')
    expect(document.body.textContent?.split('Real tokens. About $1 per side.')).toHaveLength(2)
    expect(document.body.textContent).not.toMatch(/devnet|test mints|test tokens/i)
    expect(document.querySelector('nav a')?.getAttribute('href')).toBe(page==='pool'?'?live&net=mainnet':'?live&net=mainnet&pool')
    const button=document.querySelector('button')!
    expect(button.textContent).toBe('Connect Phantom')
    await act(async()=>button.click())
    expect(phantom).not.toHaveBeenCalled()
  }finally{
    act(()=>root.unmount())
    vi.unstubAllGlobals()
  }
})
