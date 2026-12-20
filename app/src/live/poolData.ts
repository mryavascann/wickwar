import {playable} from '../coins'
import {SYSVAR_CLOCK_PUBKEY,type AccountInfo,type Connection,type PublicKey} from '@solana/web3.js'
import {MINTS,PERIOD,PROGRAM,TOKEN,periodAccounts,emptyPda} from './transactions'
import type {Stakes} from './policy'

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
  return {wins,mine,amounts,pay:p && share(wins,mine,pot)}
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
  for(let i=1;i<=4;i++){
    const {pay}=decode(infos.slice(4*i,4*i+4))
    if(pay && time>=(week-i+1)*PERIOD.seconds+PERIOD.delay) claims.push({week:week-i,pay})
  }
  return {week,claims,...decode(infos)}
}
