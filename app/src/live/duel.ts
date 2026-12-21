import {coins,playable} from '../coins'
import {guestAmount} from './matchmaking'
import {net,explorer} from './config'
import {isUpdateError} from './clientVersion'
import {assertEntriesOpen} from './entryFreeze'
import {loadSession,saveSession,removeSession} from './session'
import {sendSwap} from './swapBatch'
import {checkEntry,estimateEntry,EntryError,type Ticket} from './entry'
import {Keypair,PublicKey,SYSVAR_CLOCK_PUBKEY,type AccountInfo,type Connection,type TransactionInstruction} from '@solana/web3.js'
import {decodeRoom,type Room} from './room'
import * as ix from './transactions'
import {login,quote,send,sweep,wait,type Wallet} from './network'
import {acceptable,action,READY_SECONDS,canSendPick,roomTier,scaleStakes,type Tier} from './policy'

// Covers settlement account rent and fees. Delegation is paid in the join transaction.
export function sessionReserve(tokenRent:number){
  // Six token accounts (two pools and up to four replacement ATAs), plus
  // league, pair, winner and session rent together fit in eight token rents.
  return Math.max(8_000_000,8*tokenRent+100_000)
}
type Step=NonNullable<ReturnType<typeof action>>
function invitationTier(room:Room,mint:PublicKey,base:readonly bigint[]){
  const host=ix.coinIndex(room.mintA),guest=ix.coinIndex(mint)
  const offer:bigint[]=[]
  offer[host]=room.stake[0]
  offer[guest]=guestAmount(room,mint)
  const tier=roomTier(room.stake[0],base[host])
  if(!tier || !coins[host].playable || !coins[guest].playable ||
    !acceptable(offer,scaleStakes(base,tier),[host,guest])) throw Error('Invalid invitation')
  return tier
}

const UNDELIVERED=/failed to fetch|fetch failed|network error|NetworkError|load failed|ECONNRESET|TEE unavailable|\b(429|502|503|504)\b/i

export class Duel {
  tier:Tier=1
  room?:Room
  seat?:0|1
  // Quotes use permanent coin indices. Room stakes are in host/guest order.
  stakes?:readonly bigint[]
  links:{label:string,url:string}[]=[]
  complete=false
  private doneAt=0
  private fallbackAt=0
  private fallbackStep?:Step
  private nextBaseRead=0
  private delegated=false
  privatePick?:number
  private pending?:Step
  private submitted=false
  private sendingReady=false
  private readySent=false
  private clockOffset=0
  private lastLogin=Date.now()
  private sessionConfirmed?:boolean
  static async open(wallet:Wallet,l1:Connection,address?:PublicKey,reserve?:number){
    const saved=address && loadSession(address,wallet.publicKey)
    const session=saved?.session??Keypair.generate()
    const duel=new Duel(wallet,session,l1,await login(session),address,reserve)
    duel.sessionConfirmed=saved?.confirmed
    return duel
  }
  constructor(readonly wallet:Wallet,private session:Keypair,readonly l1:Connection,
    public tee:Connection,public address?:PublicKey,readonly reserve=sessionReserve(0)){}

  get active(){
    return this.seat!==undefined && (this.seat===0?this.room?.sessionA:this.room?.sessionB)?.equals(this.session.publicKey)
  }
  get recovery(){return !this.active && this.seat!==undefined ? this.pending:undefined}
  get now(){return Math.floor((Date.now()+this.clockOffset)/1000)}
  get isReady(){
    return this.readySent || !!(this.room && this.seat!==undefined && (this.room.ready & (1<<this.seat)))
  }
  get playing(){return this.submitted || this.seat!==undefined}

  private record(label:string,tee:boolean,sig:string){
    this.links.push({label,url:explorer('tx',sig,tee)})
  }
  private approved?:Ticket
  async withTicket(ticket:Ticket,enter:()=>Promise<void>){
    assertEntriesOpen()
    this.approved=ticket
    try{await enter()}finally{this.approved=undefined}
  }

  private async submit(label:string,items:TransactionInstruction[],tee=false,wallet=false,entry?:{side:0|1,stake:bigint,mint:PublicKey},signers:Keypair[]=[]){
    const rpc=tee?this.tee:this.l1, payer=wallet?this.wallet:this.session
    const submitted=(sig:string)=>{
      this.record(label,tee,sig)
      if(entry){
        this.submitted=true
        this.address??=ix.roomAddress(this.wallet.publicKey,this.session.publicKey)
        // Keep the key even if confirmation times out after submission.
        this.sessionConfirmed=false
        saveSession(this.address,this.wallet.publicKey,this.session,false)
      }
    }
    if(net.mainnet && entry && this.approved?.swap){
      const previous=this.approved
      if(previous.receipt.coin!==ix.coinIndex(entry.mint) || previous.receipt.stake!==entry.stake)
        throw new EntryError('Review the new ticket.')
      const plan=await estimateEntry(rpc,this.wallet.publicKey,entry.side,entry.stake,this.reserve,items,entry.mint,previous,!!this.wallet.signV1)
      if(plan.warning || plan.external) throw new EntryError(plan.warning??'Swap unavailable. Review your ticket.')
      if(plan.swap){
        if(plan.swap.lamports>this.approved.swap.lamports || plan.requiredLamports>previous.requiredLamports ||
          (plan.transactions?.length??0)!==(previous.transactions?.length??0) || Date.now()-plan.swap.created>30000) throw new EntryError('Review the new swap price.')
        if(this.wallet.signV1) return send(rpc,payer,[...plan.swap.items,...items],false,submitted,Promise.resolve(plan.block))
        if(!plan.transactions) throw new EntryError('Missing swap transactions.')
        let bought=false
        try{
          return await sendSwap(rpc,this.wallet,plan.block,plan.transactions,sig=>{
            this.record('Swap',false,sig)
            bought=true
          },submitted,plan.swap.tables)
        }catch(e){
          if(bought) throw new EntryError('Swap confirmed. Entry not confirmed. '+
            (isUpdateError(e)?e.message:'Check your wallet before retrying.'))
          throw e
        }
      }
      // A deposit since preview can make the purchase unnecessary.
      return send(rpc,payer,items,tee,submitted,Promise.resolve(plan.block))
    }
    const block=net.mainnet && entry
      ? await checkEntry(this.l1,this.wallet.publicKey,entry.side,entry.stake,this.reserve,items,entry.mint)
      : undefined
    if(signers.length) return send(rpc,payer,items,tee,submitted,undefined,signers)
    return send(rpc,payer,items,tee,submitted,...(block?[Promise.resolve(block)]:[]))
  }
  async setup(){
    const infos=await this.l1.getMultipleAccountsInfo(ix.MINTS)
    for(const {index,name} of coins){
      if(!infos[index]) await this.submit('Test '+name,ix.setupMint(this.wallet.publicKey,index),false,true)
    }
  }

  private entryItems(mint:PublicKey,address?:PublicKey,host=this.room?.mintA){
    const wallet=this.wallet.publicKey, key=this.session.publicKey
    if(!address) return ix.create(wallet,key,this.stakes!,this.reserve,mint)
    if(!host) throw Error('Missing room host')
    return ix.join(wallet,key,address,this.reserve,mint,host)
  }

  async preview(mint:PublicKey,stake:bigint,address?:PublicKey,host?:PublicKey){
    assertEntriesOpen()
    const ticket=await estimateEntry(this.l1,this.wallet.publicKey,address?1:0,stake,this.reserve,
      this.entryItems(mint,address,host),mint,undefined,!!this.wallet.signV1)
    ticket.receipt.tier=this.tier
    return ticket
  }

  async joinRival(address:PublicKey,mint:PublicKey,stake:bigint){
    assertEntriesOpen()
    if(this.address || this.playing) throw Error('Already in a room')
    const quote=this.stakes
    this.address=address
    try {
      await this.enter(mint,stake)
    } finally {
      if(!this.playing){
        this.address=undefined
        this.room=undefined
        this.stakes=quote
      }
    }
  }

  async enter(picked?:PublicKey,expectedStake?:bigint){
    assertEntriesOpen()
    if(this.playing) throw Error('Already submitted')
    const base=await quote(this.tee)
    const wallet=this.wallet.publicKey, key=this.session.publicKey
    if(this.address){
      await this.read({base,picked,expectedStake})
      if(this.room?.phase!==10 || this.seat!==undefined) throw Error('Invalid invitation')
      const mint=picked??this.room.mintB
      const stake=guestAmount(this.room,mint)
      await this.submit('Join',this.entryItems(mint,this.address),false,true,{side:1,stake,mint})
    } else {
      const stakes=scaleStakes(base,this.tier)
      if(!this.stakes || !acceptable(this.stakes,stakes,playable.map(c=>c.index))){
        this.stakes=stakes
        throw Error('Review the new quote')
      }
      const mint=picked??ix.MINTS[0]
      await this.submit('Create',this.entryItems(mint),false,true,{side:0,stake:this.stakes[ix.coinIndex(mint)],mint})
      this.address=ix.roomAddress(wallet,key)
    }
    this.submitted=true
    this.confirmSession()
  }

  private confirmSession(){
    this.sessionConfirmed=true
    saveSession(this.address!,this.wallet.publicKey,this.session,true)
  }

  async cancel(){
    if(this.seat!==0 || this.room?.phase!==10) throw Error('Room unavailable')
    await this.submit('Cancel',ix.cancel(this.wallet.publicKey,this.address!,this.room.mintA),false,true)
  }

  private canReady(){
    return this.seat!==undefined && !this.isReady && this.room?.phase===12 &&
      !this.room.settled && this.now<this.room.createdAt+READY_SECONDS
  }

  async ready(){
    if(this.sendingReady || !this.canReady()) return
    this.sendingReady=true
    try{
      for(let attempt=1;attempt<=3 && this.canReady();attempt++){
        try{
          await this.read()
          if(!this.canReady() || !this.delegated) return
          const wallet=!this.active
          const signer=wallet?this.wallet.publicKey:this.session.publicKey
          await this.submit('Ready',ix.getReady(signer,this.address!),true,wallet)
          this.readySent=true
          return
        }catch(error){
          const transient=/failed to fetch|fetch failed|network error|NetworkError|load failed|timed? ?out|ECONNRESET|TEE unavailable|Waiting for room|\b(429|502|503|504)\b/i
          if(attempt===3 || !transient.test(String(error))) throw error
          await wait(1000)
        }
      }
    }finally{this.sendingReady=false}
  }

  private canChoose(round:number){
    return this.delegated && this.active && !this.room?.settled && this.room?.phase===1 &&
      this.room.game.round===round && canSendPick(this.room.game)
  }

  async choose(line:number,round:number){
    if(!this.canChoose(round)) throw Error('Selection closed')
    const key=this.address!, seat=this.seat!, crank=this.room!.crank
    const items=ix.choose(this.session.publicKey,key,crank,seat,line)
    for(let attempt=1;;attempt++){
      try{
        await this.submit('Round '+(round+1),items,true)
        return
      }catch(error){
        // A dropped confirmation can leave a valid pick. Check the room and
        // our private Choice in the same authenticated TEE snapshot.
        const accepted=await this.hasPick(key,crank,seat,round,line).catch(()=>false)
        if(accepted) return
        // A rate limit or a dropped connection usually means the pick never
        // reached the TEE, so send it once more while the window is open.
        if(attempt===2 || !UNDELIVERED.test(String(error)) || !this.canChoose(round)) throw error
        await wait(300)
        if(!this.canChoose(round) || !this.room!.crank.equals(crank)) throw error
      }
    }
  }

  private async hasPick(key:PublicKey,crank:PublicKey,seat:0|1,round:number,line:number){
    const [room,choice]=await this.tee.getMultipleAccountsInfo([key,ix.choiceAddress(key,crank,seat)])
    if(!room?.owner.equals(ix.PROGRAM)) return false
    const r=decodeRoom(room.data)
    return r.phase===1 && r.crank.equals(crank) && r.game.round===round && !r.settled && this.pendingLine(choice,seat)===line
  }

  private pendingLine(choice:AccountInfo<Buffer>|null|undefined,seat:0|1){
    if(!choice?.owner.equals(ix.PROGRAM)) return
    const {data}=choice
    if(data.length!==44 || [220,136,1,221,134,178,41,92].some((byte,i)=>data[i]!==byte) ||
      !this.wallet.publicKey.equals(new PublicKey(data.subarray(8,40))) || data[40]!==seat) return
    const line=data.readInt8(41)
    if(Math.abs(line)<=3) return line
  }

  private async read(join?:{base:readonly bigint[],picked?:PublicKey,expectedStake?:bigint}){
    const key=this.address!
    const clock=SYSVAR_CLOCK_PUBKEY
    let accounts
    if(!this.delegated || Date.now()>=this.nextBaseRead){
      const base=await this.l1.getMultipleAccountsInfo([key,clock])
      if(!base[0] || ix.emptyPda(base[0])){
        // Only a previously observed participant can finish from a closed PDA.
        if(!this.room || this.seat===undefined){
          // An unconfirmed create may still be invisible with a zero balance.
          if(this.sessionConfirmed && await this.l1.getBalance(this.session.publicKey)===0){
            removeSession(key,this.wallet.publicKey,this.session)
            this.complete=true
            return
          }
          throw Error('Missing room')
        }
        this.room.settled=true
        this.pending='sweep'
        return
      }
      this.delegated=base[0].owner.equals(ix.DELEGATION)
      if(!this.delegated) accounts=base
      this.nextBaseRead=Date.now()+3000
    }
    if(!accounts && Date.now()-this.lastLogin>300000){
      this.tee=await login(this.session)
      this.lastLogin=Date.now()
    }
    // Only request our own PDA after observing an open round. A closing
    // permission must never block the room clock or manual recovery.
    const keys=[key,clock]
    const pickCrank=this.room?.phase===1 ? this.room.crank : undefined
    if(!accounts && this.active && pickCrank) keys.push(ix.choiceAddress(key,pickCrank,this.seat!))
    const [account,time,choice]=accounts??await this.tee.getMultipleAccountsInfo(keys).catch(error=>{
      if(keys.length===2) throw error
      return this.tee.getMultipleAccountsInfo([key,clock])
    })
    if(!time || !account?.owner.equals(ix.PROGRAM)) throw Error('Waiting for room')
    const r=decodeRoom(account.data)
    if(!ix.roomAddress(r.a,r.sessionA).equals(key) || !ix.validPair(r.mintA,r.mintB))
      throw Error('Invalid room')
    const seat=r.a.equals(this.wallet.publicKey)?0:r.b.equals(this.wallet.publicKey)?1:undefined
    // Recheck a changed invitation before preview, and always refresh prices on join.
    if(seat===undefined && r.phase===10 && (join || !this.stakes || !this.room ||
      this.room.stake[0]!==r.stake[0] || this.room.stake[1]!==r.stake[1] ||
      !this.room.mintA.equals(r.mintA) || !this.room.mintB.equals(r.mintB))){
      this.stakes=undefined
      const mint=join?.picked??r.mintB
      const tier=invitationTier(r,mint,join?.base??await quote(this.tee))
      if(join?.expectedStake!==undefined && (join.expectedStake!==guestAmount(r,mint) || tier!==this.tier))
        throw Error('Invalid invitation')
      this.tier=tier
    }
    this.room=r
    const offer:bigint[]=[]
    offer[ix.coinIndex(r.mintA)]=r.stake[0]
    offer[ix.coinIndex(r.mintB)]=r.stake[1]
    this.seat=seat
    if(this.sessionConfirmed===false && this.active) this.confirmSession()
    this.privatePick=r.phase===1 && pickCrank?.equals(r.crank) && this.active && seat!==undefined?this.pendingLine(choice,seat):undefined
    if(this.seat===0 && r.phase===10 && r.b.equals(PublicKey.default)){
      for(const {index} of playable){
        const amount=guestAmount(r,ix.MINTS[index])
        if(amount>0n) offer[index]=amount
      }
    }
    this.stakes=offer
    if(r.phase===3){
      this.nextBaseRead=0
      this.doneAt ||= Date.now()
    }
    const now=Number(time.data.readBigInt64LE(32))
    this.clockOffset=now*1000-Date.now()
    this.pending=action(r,now,this.delegated,Date.now()-this.doneAt)??undefined
  }

  async tick(){
    if(!this.address || this.complete) return
    await this.read()
    const step=this.pending
    if(this.fallbackStep!==step){this.fallbackStep=step;this.fallbackAt=0}
    if(!step) return
    if(step==='sweep'){
      if(this.active){
        const sig=await sweep(this.l1,this.session,this.wallet.publicKey)
        if(sig) this.record('SOL returned',false,sig)
        removeSession(this.address,this.wallet.publicKey,this.session)
      }
      this.complete=true
      return
    }
    if(!this.active) return
    // The winner pays for their record. The host leads other actions and refunds.
    const first=step==='settle' && this.room?.game.result===2 ? 1 : 0
    if(this.seat!==first){
      this.fallbackAt ||= Date.now()+(step==='start'?1500:4000)
      if(Date.now()<this.fallbackAt) return
    }
    await this.execute(step,false)
  }

  async recover(){
    await this.read()
    if(this.recovery && this.recovery!=='sweep') await this.execute(this.recovery,true)
  }

  private async execute(step:Step,wallet:boolean){
    const payer=wallet?this.wallet.publicKey:this.session.publicKey
    const key=this.address!, r=this.room!
    switch(step){
      case 'delegate': return this.submit('Delegate',ix.delegate(payer,key),false,wallet)
      case 'start': return this.submit('Start',ix.start(payer,key,crypto.getRandomValues(new Uint8Array(32))),true,wallet)
      case 'finish': return this.submit('Finish',ix.finish(payer,key,r.crank),true,wallet)
      case 'expire': return this.submit('Expire',ix.expire(key),false,wallet)
      case 'settle': {
        const batches=await ix.prepareSettlement(this.l1,payer,key,r.a,r.b,r.createdAt,r.game.result,r.mintA,r.mintB,wallet && !!this.wallet.signV1)
        for(const [i,{items,signers}] of batches.entries()){
          await this.submit(i===batches.length-1?'Settle':'Prepare recipients',items,false,wallet,undefined,signers)
        }
        return
      }
    }
  }
}
