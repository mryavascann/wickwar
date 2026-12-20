import {Keypair,type PublicKey} from '@solana/web3.js'
import bs58 from 'bs58'
import {net} from './config'

const prefix='wickwar:session:'+net.name+':'
const storageKey=(room:PublicKey,wallet:PublicKey)=>prefix+room+':'+wallet

function read(key:string){
  try{
    const value=localStorage.getItem(key)
    if(value) return JSON.parse(value)
  }catch{ /* Storage may be unavailable or the entry damaged. */ }
}

export function loadSession(room:PublicKey,wallet:PublicKey){
  const entry=read(storageKey(room,wallet))
  if(typeof entry?.secretKey!=='string') return
  try{
    const session=Keypair.fromSecretKey(bs58.decode(entry.secretKey))
    return {session,confirmed:entry.confirmed===true}
  }catch{ /* Invalid key. Use a fresh session. */ }
}

export function saveSession(room:PublicKey,wallet:PublicKey,session:Keypair,confirmed:boolean){
  const key=storageKey(room,wallet)
  const timestamp=Date.now()
  try{
    for(let i=localStorage.length-1;i>=0;i--){
      const other=localStorage.key(i)
      if(!other || other===key || !other.startsWith(prefix) || !other.endsWith(':'+wallet)) continue
      if(read(other)?.timestamp<timestamp-86400000) localStorage.removeItem(other)
    }
  }catch{ /* Still try to save the current room. */ }
  try{
    localStorage.setItem(key,JSON.stringify({secretKey:bs58.encode(session.secretKey),timestamp,confirmed}))
  }catch{ /* Keep playing in memory. */ }
}

export function removeSession(room:PublicKey,wallet:PublicKey,session:Keypair){
  const key=storageKey(room,wallet)
  try{
    if(read(key)?.secretKey===bs58.encode(session.secretKey)) localStorage.removeItem(key)
  }catch{ /* Storage may be blocked. */ }
}
