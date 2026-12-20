import {coins,playable} from '../coins'
export function poolRules(mainnet:boolean){
  // A wallet pair counts once per day. A devnet day equals one short period.
  return mainnet ? {title:'Weekly pool',seconds:604800,delay:3600,day:86400}
    : {title:'Pool · 15-minute periods on devnet',seconds:900,delay:60,day:900}
}
export const decimals=coins.map(c=>c.decimals)
// The devnet duel runs a newer program than this client until the client catches up.
// Production shows it as under maintenance; tests and local builds keep it open.
export const devnetPaused=()=>import.meta.env.PROD===true
export function selectNetwork(search:string,override?:string){
  const requested=new URLSearchParams(search).get('net')
  const mainnet=requested===null || requested==='mainnet'
  const name=mainnet?'mainnet':'devnet'
  return {
    mainnet,name,chain:'solana:'+name,period:poolRules(mainnet),
    live:'?live&net='+name,
    header:mainnet?'Solana mainnet · Real '+new Intl.ListFormat('en').format(playable.map(c=>c.name)):'Solana devnet · Test tokens only · No real coins',
    rpc:mainnet?(override?.trim() || new URL('/api/rpc',globalThis.location?.origin || 'http://localhost').href):'https://api.devnet.solana.com',
    tee:'https://'+name+'-tee.magicblock.app',
    genesis:mainnet?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    mints:mainnet?coins.map(c=>c.mint):undefined,
  }
}
export const net=selectNetwork(globalThis.location?.search??'',import.meta.env.VITE_MAINNET_RPC)
export function explorer(kind:'address'|'tx',id:string,tee=false){
  const suffix=net.mainnet?'':tee?'?cluster=custom&customUrl='+encodeURIComponent(net.tee):'?cluster=devnet'
  return 'https://explorer.solana.com/'+kind+'/'+id+suffix
}
