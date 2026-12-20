import {useEffect,useState} from 'react'
import {walletChoices,watchWallets,type WalletChoice} from './network'

const INSTALL=[['Phantom','https://phantom.com/download'],['Solflare','https://solflare.com/download'],
  ['Backpack','https://backpack.app/downloads']] as const
const LAST='wickwar-wallet'

function ordered(){
  const list=walletChoices()
  let last:string|null=null
  try { last=localStorage.getItem(LAST) } catch { /* Storage may be blocked. */ }
  return list.sort((a,b)=>Number(b.name===last)-Number(a.name===last))
}

// One button per Solana wallet in this browser. A single wallet connects in one click.
export function WalletButton({disabled,onPick}:{disabled:boolean,onPick:(name:string)=>void}){
  const [choices,setChoices]=useState<WalletChoice[]>(ordered)
  useEffect(()=>{
    const update=()=>setChoices(ordered())
    update()
    return watchWallets(update)
  },[])
  function pick(name:string){
    try { localStorage.setItem(LAST,name) } catch { /* Keep going without the memory. */ }
    onPick(name)
  }
  if(!choices.length) return <div className="wallets none">
    <p>No Solana wallet found in this browser.</p>
    {INSTALL.map(([name,url])=><a key={name} href={url} target="_blank" rel="noreferrer">Get {name} ↗</a>)}
  </div>
  const button=(w:WalletChoice,label:string)=><button key={w.name} type="button" className="primary wallet"
    disabled={disabled} onClick={()=>pick(w.name)}>{w.icon && <img src={w.icon} alt=""/>}{label}</button>
  if(choices.length===1) return button(choices[0],'Connect '+choices[0].name)
  return <div className="wallets"><small>Connect with</small>{choices.map(w=>button(w,w.name))}</div>
}
