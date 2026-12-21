import {net,decimals} from './config'
import {request} from './rpcRequest'
import { getWallets } from '@wallet-standard/app'
import { type AddressLookupTableAccount, ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction, TransactionMessage, SYSVAR_CLOCK_PUBKEY, VersionedTransaction } from '@solana/web3.js'
import bs58 from 'bs58'
import nacl from 'tweetnacl'
import { ata, withPriority, FEEDS, VALIDATOR, TOKEN } from './transactions'
import {playable} from '../coins'
import { stakeFor } from './policy'

export const TEE=net.tee
function connect(url:string){
  return new Connection(url,{commitment:'confirmed',fetch:request,disableRetryOnRateLimit:true})
}
export async function verifiedRpc(rpc=connect(net.rpc)){
  if(await rpc.getGenesisHash()!==net.genesis)
    throw Error('Unexpected network')
  return rpc
}

export function validateMints(mints:({owner:PublicKey,data:Uint8Array}|null)[]){
  if(mints.length!==playable.length || mints.some((m,i)=>!m?.owner.equals(TOKEN) || m.data.length!==82 ||
    m.data[45]!==1 || m.data[44]!==decimals[playable[i].index])) throw Error('Unexpected SPL mint')
}

export async function login(session:Keypair,http=request){
  const pubkey=session.publicKey.toBase58()
  async function json(url:string,body?:object){
    const response=await http(url,body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    if(!response.ok) throw Error('TEE unavailable')
    return response.json()
  }
  const {challenge}=await json(TEE+'/auth/challenge?pubkey='+pubkey)
  if(!challenge || typeof challenge!=='string') throw Error('Missing challenge')
  const signature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(challenge),session.secretKey))
  const {token}=await json(TEE+'/auth/login',{pubkey,challenge,signature})
  if(!token || typeof token!=='string') throw Error('Missing token')
  const url=TEE+'/?'+new URLSearchParams({token})
  const identity=await json(url,{jsonrpc:'2.0',id:1,method:'getIdentity'})
  if(identity.result?.identity!==String(VALIDATOR)) throw Error('Unexpected validator')
  return connect(url)
}

export async function quote(tee:Connection){
  const accounts=await tee.getMultipleAccountsInfo([...playable.map(c=>FEEDS[c.index]),SYSVAR_CLOCK_PUBKEY])
  const clock=accounts.pop()
  if(!clock) throw Error('Missing clock')
  const now=Number(clock.data.readBigInt64LE(32))
  const oracle='PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd'
  const amounts:bigint[]=[], times:number[]=[]
  for(const [i,c] of playable.entries()){
    const a=accounts[i]
    if(!a || String(a.owner)!==oracle) throw Error('Missing price pair')
    times.push(Number(a.data.readBigInt64LE(93)))
    const units=stakeFor(a.data,c.decimals,now,FEEDS[c.index].toBytes())
    amounts[c.index]=units<c.minStake?c.minStake:units
  }
  if(Math.max(...times)-Math.min(...times)>2) throw Error('Missing price pair')
  return amounts
}


type Account={publicKey:Uint8Array,features?:readonly string[]}
type Features={
  'standard:connect':{version:string,connect(options?:{silent:boolean}):Promise<{accounts:readonly Account[]}>}
  'solana:signTransaction':{
    supportedTransactionVersions?:readonly ('legacy'|0|1)[]
    signTransaction(...inputs:{account:Account,chain:string,transaction:Uint8Array}[]):Promise<readonly {signedTransaction:Uint8Array}[]>
  }
}
type StandardWallet={name:string,icon?:string,accounts?:readonly Account[],features:Record<string,unknown>}
export type WalletChoice={name:string,icon:string,address?:string}
const loadTestWallets=import.meta.env.DEV && net.mainnet===false?()=>import('./testWallets'):undefined
export async function localWalletChoices():Promise<WalletChoice[]>{
  if(!loadTestWallets) return []
  return (await loadTestWallets()).testWalletChoices()
}
const KNOWN=['Phantom','Solflare','Backpack']
const registered=()=>getWallets().get() as unknown as readonly StandardWallet[]
const usable=(w:StandardWallet)=>!!w.features['standard:connect'] && !!w.features['solana:signTransaction']

// Wallets in this browser that can connect and sign a Solana transaction.
export function walletChoices(list:readonly StandardWallet[]=registered()):WalletChoice[]{
  const rank=(name:string)=>KNOWN.includes(name)?KNOWN.indexOf(name):KNOWN.length
  const names=new Set<string>()
  return list.filter(w=>usable(w) && !names.has(w.name) && !!names.add(w.name))
    .map(w=>({name:w.name,icon:w.icon??''}))
    .sort((a,b)=>rank(a.name)-rank(b.name) || a.name.localeCompare(b.name))
}
// Wallet extensions can register after the page loads.
export function watchWallets(update:()=>void){
  const api=getWallets()
  const off=[api.on('register',update),api.on('unregister',update)]
  return ()=>off.forEach(stop=>stop())
}
export async function connectWallet(name:string,list:readonly StandardWallet[]=registered(),silent=false){
  const local=loadTestWallets && !silent?await (await loadTestWallets()).testWallet(name):undefined
  const found:StandardWallet|undefined=local??list.find(w=>w.name===name && usable(w))
  if(!found) throw Error(name+' unavailable')
  const features=found.features as unknown as Features
  const feature=features['standard:connect']
  // Never retry a silent request with an interactive connection.
  if(silent && feature.version!=='1.0.0') throw Error('Unknown connect version')
  const {accounts}=silent?await feature.connect({silent:true}):await feature.connect()
  const account=accounts[0]??(silent?undefined:found.accounts?.[0])
  if(!account) throw Error(name+' shared no account')
  const signer=features['solana:signTransaction']
  const publicKey=new PublicKey(account.publicKey)
  const v1=net.mainnet && account.features?.includes('solana:signTransaction') && signer.supportedTransactionVersions?.includes(1)
  return {
    name,
    publicKey,
    signV1:v1?async(bytes:Uint8Array)=>{
      const {inspectV1}=await import('./v1')
      const original=inspectV1(bytes)
      const results=await signer.signTransaction({account,chain:net.chain,transaction:bytes.slice()})
      if(results.length!==1) throw Error('Expected one wallet transaction')
      const raw=Uint8Array.from(results[0].signedTransaction)
      const signed=inspectV1(raw)
      const change=messageChange(original,signed,true)
      if(change || !signed.payerKey.equals(publicKey)) throw Error('Transaction changed: '+(change??'payer'))
      if(!signed.signature || !nacl.sign.detached.verify(signed.message,Uint8Array.from(signed.signature),publicKey.toBytes()))
        throw Error('Invalid wallet signature')
      return {raw,sig:bs58.encode(Uint8Array.from(signed.signature)),hash:signed.recentBlockhash}
    }:undefined,
    async signBatch(txs:VersionedTransaction[],tables:AddressLookupTableAccount[]=[]){
      if(signer.supportedTransactionVersions && !signer.supportedTransactionVersions.includes(0))
        throw Error(name+' does not support v0 transactions')
      const results=await signer.signTransaction(...txs.map(tx=>({account,chain:net.chain,transaction:tx.serialize()})))
      if(results.length!==txs.length) throw Error(name+' did not sign all transactions')
      // Validate the entire batch before releasing even the swap to RPC.
      return results.map(({signedTransaction},i)=>{
        const tx=VersionedTransaction.deserialize(signedTransaction)
        const message=tx.message.serialize()
        const sent=txs[i].message
        if(sent.version!==0 || tx.message.version!==0) throw Error('Transaction changed: version')
        if(tx.message.addressTableLookups.some(lookup=>
          !sent.addressTableLookups.some(original=>original.accountKey.equals(lookup.accountKey))))
          throw Error('Transaction changed: lookup table')
        const options={addressLookupTableAccounts:tables}
        const change=messageChange(TransactionMessage.decompile(sent,options),TransactionMessage.decompile(tx.message,options))
        if(change) throw Error('Transaction changed: '+change)
        if(tx.signatures.length!==1 || !nacl.sign.detached.verify(message,tx.signatures[0],this.publicKey.toBytes()))
          throw Error('Invalid wallet signature')
        return tx
      })
    },
    async sign(tx:Transaction){
      const original=tx.serializeMessage()
      const [result]=await features['solana:signTransaction'].signTransaction({
        account,chain:net.chain,transaction:tx.serialize({requireAllSignatures:false})
      })
      let signed:Transaction
      try { signed=Transaction.from(result.signedTransaction) }
      catch { throw Error(name+' returned a transaction this page cannot read') }
      if(!original.equals(signed.serializeMessage())){
        const change=walletChange(tx,signed)
        if(change){
          console.error('Wallet changed the transaction',change)
          throw Error('Transaction changed: '+change)
        }
      }
      return signed
    }
  }
}
export const phantom=(list?:readonly StandardWallet[])=>connectWallet('Phantom',list)
// Wallets may replace our compute budget with their own unit limit and priority
// fee, add Lighthouse guard checks (Phantom), and open the signer's own token accounts.
// Accept only those changes: every other instruction of ours must remain, in
// order and unchanged. Only v1 allows a refreshed blockhash.
const BUDGET=ComputeBudgetProgram.programId
const GUARD=new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95')
const ASSOCIATED=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
function walletAddition(ix:TransactionInstruction,payer:PublicKey,v1:boolean){
  const signers=ix.keys.filter(k=>k.isSigner)
  if(ix.programId.equals(BUDGET)) return signers.length===0
  // Decoders mark the fee payer as a signer even when Lighthouse only reads the account.
  if(ix.programId.equals(GUARD)) return signers.every(k=>k.pubkey.equals(payer))
  // CreateIdempotent or Create: the wallet pays for and owns the new account.
  return ix.programId.equals(ASSOCIATED) && ix.data.length<=1 && (ix.data[0]??0)<=1
    && ix.keys.length===6 && ix.keys[0].isSigner && signers.every(k=>k.pubkey.equals(payer))
    && ix.keys[0].pubkey.equals(payer) && ix.keys[2].pubkey.equals(payer)
    && (!v1 || (ix.keys[4].pubkey.equals(SystemProgram.programId) && ix.keys[5].pubkey.equals(TOKEN)
      && ix.keys[1].pubkey.equals(ata(payer,ix.keys[3].pubkey))))
}
export function walletChange(sent:Transaction,signed:Transaction){
  // Decode both sides so every use of a signing account has the signer flag.
  const decoded=Transaction.from(sent.serialize({requireAllSignatures:false,verifySignatures:false}))
  return messageChange({...decoded,payerKey:decoded.feePayer!},{...signed,payerKey:signed.feePayer!})
}
type WalletMessage={payerKey:PublicKey,recentBlockhash?:string,instructions:TransactionInstruction[]}
function messageChange(sent:WalletMessage,signed:WalletMessage,v1=false){
  if(!signed.payerKey?.equals(sent.payerKey)) return 'fee payer'
  if(!v1 && signed.recentBlockhash!==sent.recentBlockhash) return 'blockhash'
  const same=(a:TransactionInstruction,b:TransactionInstruction)=>a.programId.equals(b.programId)
    && a.data.equals(b.data) && a.keys.length===b.keys.length
    && a.keys.every((k,i)=>k.pubkey.equals(b.keys[i].pubkey) && k.isSigner===b.keys[i].isSigner && (!v1 || k.isWritable===b.keys[i].isWritable))
  const ours=sent.instructions.filter(ix=>!ix.programId.equals(BUDGET))
  let next=0
  for(const ix of signed.instructions){
    if(next<ours.length && same(ix,ours[next])) next++
    else if(!walletAddition(ix,sent.payerKey,v1)) return 'added '+ix.programId.toBase58()
  }
  return next===ours.length?undefined:'removed or edited instruction '+next
}
type ConnectedWallet=Awaited<ReturnType<typeof connectWallet>>
export type Wallet=Omit<ConnectedWallet,'signBatch'|'signV1'> & Partial<Pick<ConnectedWallet,'signBatch'|'signV1'>>
export const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))

// A short, readable cause for a failed transaction: the program's own error
// line from simulation logs when there is one, otherwise the error message.
export function reason(e:unknown){
  const logs:unknown=(e as {logs?:unknown})?.logs
  if(Array.isArray(logs)){
    for(const line of [...logs].reverse()){
      const m=/Error Code: (\w+)\..*Error Message: (.+?)\.?$/.exec(String(line))
      if(m) return `${m[1]}: ${m[2]}.`
    }
  }
  const text=e instanceof Error?e.message:e===undefined?'unknown error':String(e)
  return text.slice(0,160)
}

export async function send(rpc:Connection,payer:Wallet|Keypair,ix:TransactionInstruction[],tee=false,
  submitted?:(sig:string)=>void, block=rpc.getLatestBlockhash(), signers:Keypair[]=[]){
  // MagicBlock's TEE is not known to accept v1, so wallet recovery calls there stay legacy.
  if(net.mainnet && !tee && !(payer instanceof Keypair) && payer.signV1){
    if(signers.length) throw Error('Unexpected extra v1 signer')
    const lifetime=await block
    const {prepareV1}=await import('./v1')
    const {bytes}=await prepareV1(rpc,payer.publicKey,ix,lifetime)
    const {raw,sig,hash}=await payer.signV1(bytes)
    if(await rpc.sendRawTransaction(raw,{skipPreflight:false,preflightCommitment:'confirmed'})!==sig)
      throw Error('Signature mismatch')
    submitted?.(sig)
    for(;;){
      const {value:[status]}=await rpc.getSignatureStatuses([sig])
      if(status?.err) throw Error('Transaction failed: '+JSON.stringify(status.err))
      if(status?.confirmationStatus==='confirmed'||status?.confirmationStatus==='finalized') return sig
      // A refreshed blockhash has its own lifetime, unrelated to the initial height.
      const expired=hash===lifetime.blockhash
        ? await rpc.getBlockHeight('confirmed')>lifetime.lastValidBlockHeight
        : !(await rpc.isBlockhashValid(hash,{commitment:'confirmed'})).value
      if(expired) throw Error('Confirmation timeout')
      await wait(1000)
    }
  }
  const tx=new Transaction({feePayer:payer.publicKey,...await block}).add(...withPriority(ix))
  if(payer instanceof Keypair) tx.sign(payer)
  const signed=payer instanceof Keypair?tx:await payer.sign(tx)
  if(signers.length) signed.partialSign(...signers)
  const raw=signed.serialize()
  const sig=bs58.encode(signed.signature!)
  if(await rpc.sendRawTransaction(raw,{preflightCommitment:'confirmed'})!==sig) throw Error('Signature mismatch')
  submitted?.(sig)
  const deadline=Date.now()+40000
  do {
    const {value:[status]}=await rpc.getSignatureStatuses([sig])
    if(status?.err) throw Error('Transaction failed: '+JSON.stringify(status.err))
    if(status?.confirmationStatus==='confirmed'||status?.confirmationStatus==='finalized') return sig
    await wait(tee?150:750)
  } while(Date.now()<deadline)
  throw Error('Confirmation timeout')
}

export async function sweep(rpc:Connection,session:Keypair,owner:PublicKey){
  const fromPubkey=session.publicKey
  const balance=await rpc.getBalance(fromPubkey)
  if(!balance) return
  const block=await rpc.getLatestBlockhash()
  const transfer=(lamports:number)=>SystemProgram.transfer({fromPubkey,toPubkey:owner,lamports})
  const message=new Transaction({feePayer:fromPubkey,...block}).add(...withPriority([transfer(1)])).compileMessage()
  const {value:fee}=await rpc.getFeeForMessage(message)
  if(fee===null || balance<=fee) throw Error('No spendable remainder')
  return send(rpc,session,[transfer(balance-fee)],false,undefined,Promise.resolve(block))
}
