// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {walletChoices} from './network'
import {WalletButton} from './WalletButton'

vi.mock('./network',()=>({walletChoices:vi.fn(),watchWallets:()=>()=>{}}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
let root:Root|undefined
afterEach(()=>{act(()=>root?.unmount());localStorage.clear();document.body.innerHTML=''})
async function show(names:string[],onPick=vi.fn()){
  vi.mocked(walletChoices).mockImplementation(()=>names.map(name=>({name,icon:''})))
  root=createRoot(document.body.appendChild(document.createElement('div')))
  await act(async()=>root!.render(<WalletButton disabled={false} onPick={onPick}/>))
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
  expect(await show(['Phantom','Solflare','Backpack'])).toEqual(['Backpack','Phantom','Solflare'])
})
test('without a wallet it offers to get one', async () => {
  expect(await show([])).toEqual([])
  expect(document.body.textContent).toContain('No Solana wallet found')
  expect([...document.querySelectorAll('a')].map(a=>a.textContent)).toEqual(['Get Phantom ↗','Get Solflare ↗','Get Backpack ↗'])
})
