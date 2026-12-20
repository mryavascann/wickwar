import {net,explorer} from './config'
import {checkEntry,estimateEntry} from './entry'
import {Keypair,PublicKey,SYSVAR_CLOCK_PUBKEY,type Connection,type TransactionInstruction} from '@solana/web3.js'
import {decodeRoom,type Room} from './room'
import * as ix from './transactions'
import {login,quote,send,sweep,type Wallet} from './network'
import {acceptable,action,selectionOpen,type Stakes} from './policy'

// Covers settlement account rent and fees. Delegation is paid in the join transaction.
export function sessionReserve(tokenRent:number){
  // Six token accounts (two pools and up to four replacement ATAs), plus
  // league, pair, winner and session rent together fit in eight token rents.
  return Math.max(8_000_000,8*tokenRent+100_000)
}
type Step=NonNullable<ReturnType<typeof action>>
export class Duel {
  room?:Room
  seat?:0|1
  // Quotes stay in BONK/PENGU order. Room stakes are in host/guest order.
  stakes?:Stakes
  links:{label:string,url:string}[]=[]
  complete=false
  private doneAt=0
  private fallbackAt=0
  private fallbackStep?:Step
  private nextBaseRead=0
  private delegated=false
  private pending?:Step
  private submitted=false
  private sendingReady=false
  private readySent=false
  private clockOffset=0
  private lastLogin=Date.now()
  constructor(readonly wallet:Wallet,private session:Keypair,readonly l1:Connection,
    public tee:Connection,public address?:PublicKey,readonly reserve=sessionReserve(0)){}

  get active(){
    return this.seat!==undefined && (this.seat===0?this.room?.sessionA:this.room?.sessionB)?.equals(this.session.publicKey)
  }
  get recovery(){return !this.active && this.seat!==undefined && this.pending!=='start' ? this.pending:undefined}
  get now(){return Math.floor((Date.now()+this.clockOffset)/1000)}
  get isReady(){
    return this.readySent || !!(this.room && this.seat!==undefined && (this.room.ready & (1<<this.seat)))
  }
  get playing(){return this.submitted || this.seat!==undefined}

  private record(label:string,tee:boolean,sig:string){
    this.links.push({label,url:explorer('tx',sig,tee)})
  }
  private async submit(label:string,items:TransactionInstruction[],tee=false,wallet=false,entry?:{side:0|1,stake:bigint,mint:PublicKey}){
    const block=net.mainnet && entry
      ? await checkEntry(this.l1,this.wallet.publicKey,entry.side,entry.stake,this.reserve,items,entry.mint)
      : undefined
    return send(tee?this.tee:this.l1,wallet?this.wallet:this.session,items,tee,sig=>{
      this.record(label,tee,sig)
      if(entry){
        this.submitted=true
        this.address??=ix.roomAddress(this.wallet.publicKey,this.session.publicKey)
      }
    },...(block?[Promise.resolve(block)]:[]))
  }
  async setup(){await this.submit('Test mints',ix.setupMints(this.wallet.publicKey),false,true)}

  private entryItems(mint:PublicKey,address?:PublicKey){
    const wallet=this.wallet.publicKey, key=this.session.publicKey
    return address ? ix.join(wallet,key,address,this.reserve,mint)
      : ix.create(wallet,key,this.stakes!,this.reserve,mint)
  }

  async preview(mint:PublicKey,stake:bigint,address?:PublicKey){
    return estimateEntry(this.l1,this.wallet.publicKey,address?1:0,stake,this.reserve,
      this.entryItems(mint,address),mint)
  }

  async joinRival(address:PublicKey,mint:PublicKey,stake:bigint){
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
    if(this.playing) throw Error('Already submitted')
    const stakes=await quote(this.tee)
    const wallet=this.wallet.publicKey, key=this.session.publicKey
    if(this.address){
      await this.read()
      if(this.room?.phase!==10 || this.seat!==undefined || !acceptable(this.stakes!,stakes) ||
         (picked && !this.room.mintB.equals(picked)) || (expectedStake!==undefined && expectedStake!==this.room.stake[1]))
        throw Error('Invalid invitation')
      const mint=this.room.mintB
      await this.submit('Join',this.entryItems(mint,this.address),false,true,{side:1,stake:this.room.stake[1],mint})
    } else {
      if(!this.stakes || !acceptable(this.stakes,stakes)){
        this.stakes=stakes
        throw Error('Review the new quote')
      }
      const mint=picked??ix.MINTS[0]
      await this.submit('Create',this.entryItems(mint),false,true,{side:0,stake:this.stakes[ix.coinIndex(mint)],mint})
      this.address=ix.roomAddress(wallet,key)
    }
    this.submitted=true
  }

  async cancel(){
    if(this.seat!==0 || this.room?.phase!==10) throw Error('Room unavailable')
    await this.submit('Cancel',ix.cancel(this.wallet.publicKey,this.address!,this.room.mintA),false,true)
  }

  async ready(){
    if(this.sendingReady || this.isReady || this.room?.phase!==12 || this.seat===undefined) return
    this.sendingReady=true
    try{
      await this.read()
      if(this.pending!=='start' || this.seat===undefined || this.isReady || this.room.settled) return
      await this.execute('start',!this.active)
      this.readySent=true
    }finally{this.sendingReady=false}
  }

  async choose(line:number,round:number){
    if(!this.active || this.room?.settled || this.room?.phase!==1 || this.room.game.round!==round || !selectionOpen(this.room.game))
      throw Error('Selection closed')
    await this.submit('Round '+(round+1),ix.choose(this.session.publicKey,this.address!,this.seat!,line),true)
  }

  private async read(){
    const key=this.address!
    const clock=SYSVAR_CLOCK_PUBKEY
    let ready=false
    let accounts
    if(!this.delegated || Date.now()>=this.nextBaseRead){
      const base=await this.l1.getMultipleAccountsInfo([key,clock,ix.choiceAddress(key,0),ix.choiceAddress(key,1)])
      if(!base[0] || ix.emptyPda(base[0])){
        // Only a previously observed participant can finish from a closed PDA.
        if(!this.room || this.seat===undefined || !base.slice(2).every(ix.emptyPda)) throw Error('Missing room')
        this.room.settled=true
        this.pending='sweep'
        return
      }
      this.delegated=base[0].owner.equals(ix.DELEGATION)
      if(!this.delegated){
        accounts=base
        ready=base.slice(2).every(info=>info?.owner.equals(ix.PROGRAM))
      }
      this.nextBaseRead=Date.now()+3000
    }
    if(!accounts && Date.now()-this.lastLogin>300000){
      this.tee=await login(this.session)
      this.lastLogin=Date.now()
    }
    const [account,time]=accounts??await this.tee.getMultipleAccountsInfo([key,clock])
    if(!time || !account?.owner.equals(ix.PROGRAM)) throw Error('Waiting for room')
    const r=decodeRoom(account.data)
    if(!ix.roomAddress(r.a,r.sessionA).equals(key) || !ix.validPair(r.mintA,r.mintB))
      throw Error('Invalid room')
    this.room=r
    this.stakes=ix.coinIndex(r.mintA)===0?r.stake:[r.stake[1],r.stake[0]]
    this.seat=r.a.equals(this.wallet.publicKey)?0:r.b.equals(this.wallet.publicKey)?1:undefined
    if(r.phase===3){
      this.nextBaseRead=0
      this.doneAt ||= Date.now()
    }
    const now=Number(time.data.readBigInt64LE(32))
    this.clockOffset=now*1000-Date.now()
    this.pending=action(r,now,this.delegated,ready,Date.now()-this.doneAt)??undefined
  }

  async tick(){
    if(!this.address || this.complete) return
    await this.read()
    const step=this.pending
    if(this.fallbackStep!==step){this.fallbackStep=step;this.fallbackAt=0}
    if(!step || step==='start') return
    if(step==='sweep'){
      if(this.active){
        const sig=await sweep(this.l1,this.session,this.wallet.publicKey)
        if(sig) this.record('SOL returned',false,sig)
      }
      this.complete=true
      return
    }
    if(!this.active) return
    // The winner pays for their record. The host leads other actions and refunds.
    const first=step==='settle' && this.room?.game.result===2 ? 1 : 0
    if(this.seat!==first){
      this.fallbackAt ||= Date.now()+4000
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
      case 'start': return this.submit('Ready',ix.start(payer,key),true,wallet)
      case 'finish': return this.submit('Finish',ix.finish(payer,key),true,wallet)
      case 'expire': return this.submit('Expire',ix.expire(key),false,wallet)
      case 'settle': return this.submit('Settle',ix.settle(payer,key,r.a,r.b,r.createdAt,r.game.result,r.mintA),false,wallet)
    }
  }
}
