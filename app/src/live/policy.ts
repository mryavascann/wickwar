import {coins} from '../coins'
import {net,decimals} from './config'
import type {Room} from './room'
export type Stakes = readonly [bigint,bigint]

export const SELECT_SECONDS = 8
export const SELECT_SLOTS = 800
type RoundClock = Pick<Room['game'],'lastTime'|'startTime'|'lastSlot'|'startSlot'>

// Time opens the window. Both time and slots must have elapsed to close it.
export function selectionSeconds(game:RoundClock){
  if(game.lastTime<game.startTime) return 0
  const timeLeft = SELECT_SECONDS-(game.lastTime-game.startTime)
  const slotsLeft = SELECT_SLOTS-(game.lastSlot-game.startSlot)
  return Math.min(SELECT_SECONDS,Math.max(0,timeLeft,Math.ceil(slotsLeft*SELECT_SECONDS/SELECT_SLOTS)))
}

// Leave time for a new pick to reach the TEE before the engine locks.
export function canSendPick(game:RoundClock){
  return selectionSeconds(game)>2
}

export function stakeFor(data:Uint8Array, decimals:number, now:number, id:Uint8Array) {
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength)
  const price=view.getBigInt64(73,true)
  const precision=Math.abs(view.getInt32(89,true))
  const age=now-Number(view.getBigInt64(93,true))
  if ([234,161,14,36,172,239,15,232].some((b,i)=>data[i]!==b) ||
      data[40]!==1 || id.length!==32 || id.some((b,i)=>data[41+i]!==b) || !view.getBigUint64(125,true) ||
      price<=0n || precision>12 || age<0 || age>3) throw Error('Invalid or stale feed')
  const units=(10n**BigInt(decimals+precision)+price/2n)/price
  if (!units || units>2n**64n-1n) throw Error('Price out of range')
  return units
}

export const FAUCET=coins.map(c=>c.faucet)
export type Tier=1|5
export function scaleStakes(quote:readonly bigint[],tier:Tier){
  if(tier!==1 && !(net.mainnet && tier===5)) throw Error('Invalid stake tier')
  return quote.map(value=>{
    const amount=value*BigInt(tier)
    if(amount>2n**64n-1n) throw Error('Price out of range')
    return amount
  })
}

function withinQuote(value:bigint,target:bigint){
  return target>0n && value*10n>=9n*target && value*10n<=11n*target
}

export function roomTier(stake:bigint,quote:bigint):Tier|undefined{
  if(withinQuote(stake,quote)) return 1
  if(net.mainnet && withinQuote(stake,5n*quote)) return 5
}

export function acceptable(stakes:readonly bigint[], quote:readonly bigint[], indices=stakes.map((_,i)=>i)){
  return indices.every(i=>{
    const v=stakes[i]
    return v>=coins[i].minStake && (net.mainnet || v<=FAUCET[i]) && withinQuote(v,quote[i])
  })
}

export function format(value:bigint,i:number){
  const scale=10n**BigInt(decimals[i])
  const fraction=String(value%scale).padStart(decimals[i],'0').replace(/0+$/,'')
  return String(value/scale)+(fraction?'.'+fraction:'')+(net.mainnet?' ':' d')+coins[i].name
}

export function winnings(stakes:Stakes,result:number,hostCoin:number,guestCoin:number){
  if(result!==1 && result!==2) return (result===3?'Draw':'Void')+' · Full refund'
  const win=result-1, other=1-win
  const pair=[hostCoin,guestCoin], coin=pair[win]
  return coins[coin].name+' wins '+format(stakes[other]-stakes[other]*3n/100n,pair[other])+' + '+format(stakes[win],coin)+' returned'
}

export const READY_SECONDS=120
type State={phase:number,ready:number,createdAt:number,settled:boolean,game:{lastTime:number}}
export function action(r:State,now:number,tee:boolean,ready:boolean,doneMs:number){
  if (!tee){
    if (r.settled) return 'sweep'
    if (r.phase===11) return now>=r.createdAt+120?'expire':'delegate'
    if (r.phase===3 && ready) return 'settle'
  } else {
    if (r.phase===12){
      if (now>=r.createdAt+READY_SECONDS) return 'finish'
      return r.ready===3?'start':null
    }
    if (([1,2,4].includes(r.phase) && now>r.game.lastTime+15) ||
        (r.phase===3 && doneMs>=10000)) return 'finish'
  }
  return null
}
