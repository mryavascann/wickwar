import sharp from 'sharp'
import {readFileSync} from 'node:fs'
import {expect,test,vi} from 'vitest'
// Check preferred-guest encoding with the pre-freeze entry policy.
vi.mock('./live/entryFreeze',()=>({ENTRY_FREEZE:'',assertEntriesOpen:()=>{}}))
vi.hoisted(()=>{vi.stubGlobal('location',{search:'?live&net=devnet'})})
import {Keypair,PublicKey} from '@solana/web3.js'
import {coins,playable,pairLines} from './coins'
import {MINTS,FEEDS,periodAccounts,validPair,create,claim,settle,setupMint} from './live/transactions'
import {format,winnings} from './live/policy'
import {clips,sheetsFor} from './scene/timeline'
import {battle} from './components/battle'

test('six canonical mints, feeds and fifteen unordered pairs',()=>{
  expect(playable.map(c=>c.name)).toEqual(['BONK','PENGU','WIF','POPCAT','FARTCOIN','MEW'])
  expect(coins.map(c=>c.decimals)).toEqual([5,6,6,9,6,5])
  const oracle=new PublicKey('PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd')
  for(const [i,m] of MINTS.entries()){
    expect(FEEDS[i]).toEqual(PublicKey.findProgramAddressSync(['price_feed','pyth-lazer',String([9,97,10,130,182,137][i])].map(s=>Buffer.from(s)),oracle)[0])
    for(const [j,n] of MINTS.entries()){
      expect(validPair(m,n)).toBe(i!==j)
      if(i===j) continue
      const [near,mid,far]=pairLines(i,j)
      expect(pairLines(j,i)).toEqual([near,mid,far])
      expect(near).toBeGreaterThan(0)
      expect(mid).toBeGreaterThan(near!)
      expect(far).toBeGreaterThan(mid!)
      if(i===4 || j===4) expect(far).toBe([653,606,705,721,0,707][i===4?j:i])
    }
    expect(validPair(m,PublicKey.default)).toBe(false)
  }
  expect(pairLines(0,1)).toEqual([138,263,443])
})
test('WIF and POPCAT settle and claim against their own league in either order',()=>{
  const [a,b,r]=Array.from({length:3},()=>Keypair.generate().publicKey)
  const p=periodAccounts(0,a,[MINTS[2],MINTS[3]])
  expect(p).toEqual(periodAccounts(0,a,[MINTS[3],MINTS[2]]))
  expect(p.league).not.toEqual(periodAccounts(0,a).league)
  const adjacent=periodAccounts(0,a,[MINTS[2],MINTS[4]])
  expect(p.pools.some(m=>adjacent.pools.some(n=>n.equals(m)))).toBe(false)
  for(const items of [claim(a,0,[MINTS[2],MINTS[3]]),settle(a,r,a,b,0,1,MINTS[3],MINTS[2])]){
    for(const key of [p.league,p.record,...p.pools]) expect(items.at(-1)!.keys.some(k=>k.pubkey.equals(key))).toBe(true)
  }
  expect(format(123n,3)).toBe('0.000000123 dPOPCAT')
  expect(winnings([1000000000n,1000000n],2,3,2)).toBe('WIF wins 0.97 dPOPCAT + 1 dWIF returned')
  expect(setupMint(a,3).at(-1)!.keys[1].pubkey).toEqual(MINTS[3])
  expect(create(a,b,[1n,2n,3n,4n],1,MINTS[3],MINTS[2]).at(-1)!.keys[3].pubkey).toEqual(MINTS[2])
})
test('the two original opening shots retain both sheets',()=>{
  expect(sheetsFor(clips[battle('BONK').move])).toEqual(['bonk/moon-bonk','pengu/react-front'])
  expect(sheetsFor(clips[battle('PENGU').move])).toEqual(['pengu/iceberg-drop','bonk/react-front'])
})

test('devnet grants use whole tokens rounded to the reference BONK value',()=>{
  const prices=[20141/1e10,333203/1e8,11655842/1e8,2462880/1e8,6685940/1e8,26745/1e8]
  for(const c of coins.slice(2))
    expect(c.faucet).toBe(BigInt(Math.round(10_000_000*prices[0]/prices[c.index]))*10n**BigInt(c.decimals))
})

test.each(coins.slice(0,4))('$name uses the first idle frame as its selection pose',async c=>{
  const key=c.character+'/'+c.moves[0]
  const {x,y,w,h}=JSON.parse(readFileSync('public/art/index.json','utf8'))[key].frames[0]
  const {width,height}=await sharp('public/art/'+key+'.webp').metadata()
  expect(c.pose).toEqual([[x,y,w,h].join(' '),width,height])
})

test.each(coins.slice(4))('$name uses the front view of its turn sheet as its selection pose',async c=>{
  const sheet='public/art/'+c.character+'/turn.webp'
  const {data,info:{width,height}}=await sharp(sheet).ensureAlpha().raw().toBuffer({resolveWithObject:true})
  let left=width,top=height,right=-1,bottom=-1
  for(let y=0;y<Math.round(height/2);y++) for(let x=0;x<Math.round(width/4);x++){
    if(data[4*(y*width+x)+3]<8) continue
    left=Math.min(left,x)
    top=Math.min(top,y)
    right=Math.max(right,x)
    bottom=Math.max(bottom,y)
  }
  expect(c.pose).toEqual([[left,top,right-left+1,bottom-top+1].join(' '),width,height])
})
