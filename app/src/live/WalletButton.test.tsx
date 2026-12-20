// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {localWalletChoices,walletChoices,watchWallets} from './network'
import {WalletButton} from './WalletButton'

vi.mock('./network',()=>({localWalletChoices:vi.fn(async()=>[]),walletChoices:vi.fn(),watchWallets:vi.fn(()=>()=>{})}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
let root:Root|undefined
afterEach(()=>{act(()=>root?.unmount());vi.mocked(localWalletChoices).mockResolvedValue([]);localStorage.clear();document.body.innerHTML=''})
async function show(names:string[],onPick=vi.fn(),autoConnect=false){
  vi.mocked(walletChoices).mockImplementation(()=>names.map(name=>({name,icon:''})))
  root=createRoot(document.body.appendChild(document.createElement('div')))
  await act(async()=>root!.render(<WalletButton disabled={false} onPick={onPick} autoConnect={autoConnect}/>))
  return [...document.querySelectorAll('button')].map(b=>b.textContent)
}

test('one wallet connects in one click', async () => {
  const onPick=vi.fn()
  expect(await show(['Solflare'],onPick)).toEqual(['Connect Solflare'])
  await act(async()=>document.querySelector('button')!.click())
  expect(onPick).toHaveBeenCalledWith('Solflare')
})
test('several wallets each get a button and the last used one comes first', async () => {
  localStorage.setItem('wickwar-wallet','Backpack')
  const onPick=vi.fn()
  expect(await show(['Phantom','Solflare','Backpack'],onPick)).toEqual(['Backpack','Phantom','Solflare'])
  expect(onPick).not.toHaveBeenCalled()
})
test('quietly tries the remembered wallet once it registers and leaves manual connect available', async () => {
  localStorage.setItem('wickwar-wallet','Backpack')
  const onPick=vi.fn()
  const names=['Phantom']
  expect(await show(names,onPick,true)).toEqual(['Connect Phantom'])
  expect(onPick).not.toHaveBeenCalled()

  const update=vi.mocked(watchWallets).mock.lastCall![0]
  names.push('Backpack')
  await act(async()=>update())
  await act(async()=>update())
  expect(onPick.mock.calls).toEqual([['Backpack',true]])

  await act(async()=>document.querySelector('button')!.click())
  expect(onPick.mock.calls).toEqual([['Backpack',true],['Backpack']])
})
test('without a wallet it offers to get one', async () => {
  expect(await show([])).toEqual([])
  expect(document.body.textContent).toContain('No Solana wallet found')
  expect([...document.querySelectorAll('a')].map(a=>a.textContent)).toEqual(['Get Phantom ↗','Get Solflare ↗','Get Backpack ↗'])
})

test('shows each local wallet address and leaves the choice explicit across tabs', async () => {
  const local=[{name:'Test wallet A',icon:'',address:'address-a'}, {name:'Test wallet B',icon:'',address:'address-b'}]
  vi.mocked(localWalletChoices).mockResolvedValue(local)
  localStorage.setItem('wickwar-wallet','Test wallet B')
  const onPick=vi.fn()
  expect(await show([],onPick,true)).toEqual(local.map(w=>w.name))
  expect(document.body.textContent).toContain('address-a')
  expect(document.body.textContent).toContain('address-b')
  expect(onPick).not.toHaveBeenCalled()
  await act(async()=>document.querySelector('button')!.click())
  expect(onPick).toHaveBeenCalledWith('Test wallet A')
  expect(localStorage.getItem('wickwar-wallet')).toBe('Test wallet B')
})
