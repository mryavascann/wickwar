import {Keypair,Transaction} from '@solana/web3.js'
import bs58 from 'bs58'

const names=['Test wallet A','Test wallet B']

function storedKey(name:string){
  const key='wickwar-devnet-'+name
  const load=()=>{
    const saved=localStorage.getItem(key)
    if(saved!==null) return Keypair.fromSecretKey(bs58.decode(saved))
    const fresh=Keypair.generate()
    localStorage.setItem(key,bs58.encode(fresh.secretKey))
    return fresh
  }
  // Serialize first use when two localhost tabs open together.
  return globalThis.navigator?.locks?.request(key,load)??Promise.resolve().then(load)
}

export async function testWalletChoices(){
  return Promise.all(names.map(async name=>({name,icon:'',address:(await storedKey(name)).publicKey.toBase58()})))
}

export async function testWallet(name:string){
  if(!names.includes(name)) return
  const key=await storedKey(name)
  return {name,features:{
    'standard:connect':{version:'1.0.0',connect:async()=>({accounts:[{publicKey:key.publicKey.toBytes()}]})},
    'solana:signTransaction':{
      supportedTransactionVersions:['legacy'],
      async signTransaction(...inputs:{chain:string,transaction:Uint8Array}[]){
        return inputs.map(({chain,transaction})=>{
          if(chain!=='solana:devnet') throw Error('Local wallet requires devnet')
          const tx=Transaction.from(transaction)
          tx.partialSign(key)
          return {signedTransaction:tx.serialize({requireAllSignatures:false})}
        })
      },
    },
  }}
}
