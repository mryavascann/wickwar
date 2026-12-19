export function poolRules(mainnet:boolean){
  // A wallet pair counts once per day. A devnet day equals one short period.
  return mainnet ? {title:'Weekly pool',seconds:604800,delay:3600,day:86400}
    : {title:'Pool · 15-minute periods on devnet',seconds:900,delay:60,day:900}
}
export const decimals=[5,6] as const
export function selectNetwork(search:string,override?:string){
  const mainnet=new URLSearchParams(search).get('net')==='mainnet'
  const name=mainnet?'mainnet':'devnet'
  return {
    mainnet,name,chain:'solana:'+name,period:poolRules(mainnet),
    live:mainnet?'?live&net=mainnet':'?live',
    header:mainnet?'Solana mainnet · Real BONK and PENGU':'Solana devnet · Test tokens only · No real coins',
    rpc:mainnet?(override?.trim() || 'https://api.mainnet-beta.solana.com'):'https://api.devnet.solana.com',
    tee:'https://'+name+'-tee.magicblock.app',
    genesis:mainnet?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    mints:mainnet?['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263','2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv'] as const:undefined,
  }
}
export const net=selectNetwork(globalThis.location?.search??'',import.meta.env.VITE_MAINNET_RPC)
export function explorer(kind:'address'|'tx',id:string,tee=false){
  const suffix=net.mainnet?'':tee?'?cluster=custom&customUrl='+encodeURIComponent(net.tee):'?cluster=devnet'
  return 'https://explorer.solana.com/'+kind+'/'+id+suffix
}
