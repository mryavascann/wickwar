import {coins,playable} from '../coins'
import {SYSVAR_CLOCK_PUBKEY,type AccountInfo,type Connection,type PublicKey} from '@solana/web3.js'
import {MINTS,PERIOD,PROGRAM,TOKEN,periodAccounts,emptyPda,coinIndex} from './transactions'
import {net} from './config'
import type {Stakes} from './policy'

const smallAmount=new Intl.NumberFormat('en-US',{maximumSignificantDigits:4})
export function formatPoolAmount(value:bigint,index:number){
  const {decimals,name}=coins[index]
  const unit=10n**BigInt(decimals)
  const token=(net.mainnet?' ':' d')+name
  if(value<unit) return smallAmount.format(Number(value)/Number(unit))+token
  // Round before grouping so even large raw balances keep their last two digits.
  const hundredths=(value*100n+unit/2n)/unit
  const fraction=String(hundredths%100n).padStart(2,'0').replace(/0+$/,'')
  return (hundredths/100n).toLocaleString('en-US')+(fraction?'.'+fraction:'')+token
}

// Display only. Jupiter quotes USD per whole token, independent of duel stakes.
export async function readPoolPrices(signal:AbortSignal):Promise<number[]>{
  const ids=playable.map(c=>c.mint).join(',')
  const response=await fetch('https://lite-api.jup.ag/price/v3?ids='+ids,{signal})
  if(!response.ok) throw Error('Pool prices unavailable')
  const data=await response.json()
  return coins.map(c=>data[c.mint]?.usdPrice??0)
}

export function duration(seconds:number,long=false){
  let left=Math.max(0,Math.ceil(seconds))
  const parts:string[]=[]
  for(const [size,unit] of [[86400,'day'],[3600,'hour'],[60,'minute'],[1,'second']] as const){
    const n=Math.floor(left/size)
    left%=size
    if(n || (!long && parts.length) || (size===1 && !parts.length))
      parts.push(long?n+' '+unit+(n===1?'':'s'):n+unit[0])
  }
  return parts.join(' ')
}

type Pot={ordered:readonly PublicKey[],amounts:Stakes,wins:Stakes,settled?:boolean}
export function summarizePools<T extends Pot>(rows:readonly T[],prices?:readonly number[]){
  const totals=coins.map(()=>0n)
  const hasPotOrWins=(pool:Pot)=>pool.wins.some(Boolean) || pool.amounts.some(Boolean)
  const active=rows.filter(hasPotOrWins)
  const settledEmpty=rows.some(pool=>pool.settled && !hasPotOrWins(pool))
  for(const pool of active){
    pool.ordered.forEach((mint,i)=>{totals[coinIndex(mint)]+=pool.amounts[i]})
  }
  const priced=prices && totals.some(Boolean) &&
    totals.every((amount,i)=>!amount || (Number.isFinite(prices[i]) && prices[i]>0))
  const matchups=active.map(pool=>{
    const usd=priced?pool.ordered.reduce((sum,mint,i)=>{
      if(!pool.amounts[i]) return sum
      const index=coinIndex(mint)
      return sum+Number(pool.amounts[i])/10**coins[index].decimals*prices[index]
    },0):undefined
    return {pool,usd,wins:pool.wins[0]+pool.wins[1]}
  })
  matchups.sort((a,b)=>(b.usd??0)-(a.usd??0) || Number(b.wins-a.wins))
  const usd=priced?matchups.reduce((sum,m)=>sum+m.usd!,0):undefined
  return {totals,usd,matchups,empty:rows.length-active.length,settledEmpty}
}

export function share(wins:Stakes,mine:Stakes,pot:Stakes):Stakes|undefined{
  const leader=wins[0]>wins[1]?wins[0]:wins[1]
  if(!leader) return
  const count=(n:Stakes)=>(wins[0]===leader?n[0]:0n)+(wins[1]===leader?n[1]:0n)
  const pay=(amount:bigint)=>amount*count(mine)/count(wins)
  return [pay(pot[0]),pay(pot[1])]
}

type Info=AccountInfo<Buffer>|null
function checked(info:Info,owner:PublicKey,size:number,tag:number[]=[]){
  if(!info || emptyPda(info)) return
  if(!info.owner.equals(owner) || info.data.length!==size || tag.some((v,i)=>info.data[i]!==v))
    throw Error('Invalid pool account')
  return info.data
}

function decode([league,player,lo,hi]:Info[]){
  const l=checked(league,PROGRAM,41,[65,23,216,206,217,174,87,182])
  const p=checked(player,PROGRAM,16,[205,222,112,7,165,155,206,218])
  const amount=(info:Info)=>checked(info,TOKEN,165)?.readBigUInt64LE(64)??0n
  const amounts:Stakes=[amount(lo),amount(hi)]
  const wins:Stakes=[l?.readBigUInt64LE(8)??0n,l?.readBigUInt64LE(16)??0n]
  const mine:Stakes=[BigInt(p?.readUInt32LE(8)??0),BigInt(p?.readUInt32LE(12)??0)]
  const pot:Stakes=l?.[40]?[l.readBigUInt64LE(24),l.readBigUInt64LE(32)]:amounts
  return {wins,mine,amounts,settled:!!l,pay:p && share(wins,mine,pot)}
}

export async function readPools(rpc:Connection,owner:PublicKey,indices=playable.map(c=>c.index)){
  const pairs=indices.flatMap((a,i)=>indices.slice(i+1).map(b=>[MINTS[a],MINTS[b]] as const))
  const clock=await rpc.getAccountInfo(SYSVAR_CLOCK_PUBKEY)
  if(!clock) throw Error('Missing clock')
  const week=Math.floor(Number(clock.data.readBigInt64LE(32))/PERIOD.seconds)
  const rows=[]
  // Four pairs x five periods x four accounts plus the clock fits one RPC batch.
  for(let start=0;start<pairs.length;start+=4){
    const batch=pairs.slice(start,start+4).map(pair=>({
      pair,periods:Array.from({length:5},(_,i)=>periodAccounts(week-i,owner,pair))
    }))
    const [now,...infos]=await rpc.getMultipleAccountsInfo([SYSVAR_CLOCK_PUBKEY,
      ...batch.flatMap(row=>row.periods.flatMap(p=>[p.league,p.record,...p.pools]))])
    const time=Number(now?.data.readBigInt64LE(32))
    if(Math.floor(time/PERIOD.seconds)!==week) throw Error('Period changed')
    for(const [i,{pair,periods}] of batch.entries()){
      rows.push({pair,ordered:periods[0].ordered,...snapshot(week,time,infos.slice(i*20,i*20+20))})
    }
  }
  return rows
}

export async function readPool(rpc:Connection,owner:PublicKey){
  return (await readPools(rpc,owner,[0,1]))[0]
}

function snapshot(week:number,time:number,infos:Info[]){
  const claims:{week:number,pay:Stakes}[]=[]
  let pending:typeof claims[number]|undefined
  for(let i=1;i<=4;i++){
    const {pay}=decode(infos.slice(4*i,4*i+4))
    if(!pay) continue
    if(time>=(week-i+1)*PERIOD.seconds+PERIOD.delay) claims.push({week:week-i,pay})
    else pending={week:week-i,pay}
  }
  return {week,time,claims,pending,...decode(infos)}
}
