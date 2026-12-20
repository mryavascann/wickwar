import lines from './data/lines.json'

const names=['BONK','PENGU','WIF','POPCAT','FARTCOIN','MEW'] as const
const minimums=[500_000_000n,3_000_000n,100_000n,400_000_000n,150_000n,4_000_000n]
export type Side=typeof names[number]
function coin(index:number,mint:string,decimals:number,feed:string,color:string,faucet:bigint,
  playable=false,moves?:string[],pose?:readonly [string,number,number],poseSheet=moves?.[0]){
  const name=names[index], character=name.toLowerCase()
  return {index,minStake:minimums[index],name,character,mint,decimals,feed,color,playable,pose,poseSheet,
    faucet:faucet*10n**BigInt(decimals),
    moves:moves??['up3','up2','up1','center','down1','down2','down3'].map(move=>character+'-'+move)}
}
export const coins=[
  coin(0,'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',5,'4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss','#ff952e',10_000_000n,true,
    ['moon-bonk','burn-arc','pup-leap','bonk-tap','tail-sweep','dig-strike','dog-pile'],['497 504 278 451',1909,1375]),
  coin(1,'2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv',6,'4guYu7di8tSfFgt7hWntxr2v4ZJLf6yp4X8Dq7ECEbqW','#6ee4ff',10_000n,true,
    ['iceberg-drop','aurora-spin','icicle-hop','flipper-slap','belly-slide','frost-spikes','huddle-avalanche'],['2 972 307 329',2169,1303]),
  coin(2,'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',6,'Cy6KSY9DCcJ5HiKL3H4ir6XiSC1PczCCJj7LEe9Y8A7x','#f6a3c4',173n,true,
    ['hat-drop','pom-pom-comet','beanie-hop','wif-tap','yarn-trip','knit-snare','unravel'],['388 973 185 387',2118,1364]),
  coin(3,'7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',9,'AuiyyRtjbTfrnoALr48n8yzXTNYN96Q2Rrh9bBirLHdc','#ffdb75',818n,true,
    ['mega-pop','bubble-uppercut','pounce-pop','pop-tap','paw-sweep','echo-quake','bass-drop'],['1213 471 304 383',2271,1253]),
  coin(4,'9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump',6,'CVFcoSKcJZGMDv9xJWNERXxHjs7KcT3RYBPLCHdG2Jok','#aff677',301n,true,
    ['nitro-blast','jet-uppercut','boost-hop','toot-tap','skid-sweep','gas-leak','big-stink'],['58 22 289 422',1672,941],'turn'),
  coin(5,'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5',5,'2rJdmzvSY6AAH5DvE2rXsMtg8nfLkuwTmGz9eMTGu6BM','#e6dafb',75_308n,true,
    ['moon-claw','rising-scratch','scarf-flip','mew-tap','tail-sweep','shadow-step','nine-lives'],['50 15 283 442',1672,941],'turn'),
]
export const playable=coins.filter(c=>c.playable)
export const trial=coins.slice(0,2)
export const trialPair=trial.map(c=>c.name).join(' / ')
export const byName=(side:Side)=>coins.find(c=>c.name===side)!
export function pairLines(a:number,b:number){
  const key=[Math.min(a,b),Math.max(a,b)].join('-')
  const values=lines[key as keyof typeof lines]
  if(!values) throw Error('Invalid pair')
  return values
}
