// Kept inline so the Vercel function has no cross-folder import.
// src/live/rpc.test.ts checks they match src/live/clientVersion.ts.
const CLIENT_VERSION='seed-freeze-1'
const RELOAD_MESSAGE='WickWar was updated. Reload the page to keep playing.'

const limit=64*1024
const program='B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ'
const methods=new Set([
  'getLatestBlockhash','getBalance','getMultipleAccounts','getAccountInfo','getProgramAccounts',
  'sendTransaction','simulateTransaction','getMinimumBalanceForRentExemption','getFeeForMessage',
  'getSignatureStatuses','getGenesisHash','getBlockHeight','isBlockhashValid','getTokenAccountsByOwner','getSlot','getEpochInfo',
])
const noStore={'Cache-Control':'no-store'}

function error(status=400,message='Invalid request',code=-32600){
  const headers=new Headers(noStore)
  if(status===405) headers.set('Allow','POST')
  return Response.json({jsonrpc:'2.0',id:null,error:{code,message}},{status,headers})
}

function object(value:unknown):value is Record<string,unknown>{
  return !!value && typeof value==='object' && !Array.isArray(value)
}

function validFilter(filter:unknown){
  if(!object(filter)) return false
  if(typeof filter.dataSize==='number') return Number.isSafeInteger(filter.dataSize) && filter.dataSize>0
  const m=filter.memcmp
  return object(m) && typeof m.offset==='number' && Number.isSafeInteger(m.offset) && m.offset>=0 &&
    typeof m.bytes==='string' && m.bytes.trim().length>0
}

function allowed(call:unknown){
  if(!object(call) || call.jsonrpc!=='2.0' || typeof call.method!=='string' || !methods.has(call.method)) return false
  const params=call.params
  if(params!==undefined && !Array.isArray(params)) return false
  if(call.method!=='getProgramAccounts') return true
  const filters=params?.[1]?.filters
  return params?.[0]===program && Array.isArray(filters) && filters.length>0 && filters.every(validFilter)
}

// Enforce the byte limit even for streamed requests without Content-Length.
async function readBody(request:Request){
  if(Number(request.headers.get('content-length'))>limit) return null
  if(!request.body) return ''
  const reader=request.body.getReader()
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let size=0,body=''
  for(;;){
    const {done,value}=await reader.read()
    if(done) return body+decoder.decode()
    size+=value.byteLength
    if(size>limit){
      void reader.cancel().catch(()=>{})
      return null
    }
    body+=decoder.decode(value,{stream:true})
  }
}

export default {
  async fetch(request:Request):Promise<Response>{
    if(request.method!=='POST') return error(405,'POST required')
    if(request.headers.get('origin')!==new URL(request.url).origin ||
      request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') return error()
    let body:string
    try{
      const rawBody=await readBody(request)
      if(rawBody===null) return error(413,'Request too large')
      const data=JSON.parse(rawBody)
      const calls=Array.isArray(data)?data:[data]
      if(request.headers.get('x-wickwar-client')!==CLIENT_VERSION &&
        calls.some(call=>call?.method==='sendTransaction' || call?.method==='simulateTransaction'))
        return error(409,RELOAD_MESSAGE,-32001)
      if(!calls.length || calls.length>20 || !calls.every(allowed)) return error()
      body=JSON.stringify(data)
    }catch{
      return error(400,'Invalid JSON',-32700)
    }
    try{
      const url=process.env.MAINNET_UPSTREAM?.trim() || 'https://api.mainnet-beta.solana.com'
      const response=await fetch(url,{
        method:'POST',headers:{'Content-Type':'application/json'},body,redirect:'error',
        signal:AbortSignal.timeout(9000),
      })
      const headers=new Headers(noStore)
      for(const name of ['content-type','retry-after']){
        const value=response.headers.get(name)
        if(value) headers.set(name,value)
      }
      return new Response(response.body,{status:response.status,headers})
    }catch{
      return error(502,'RPC unavailable',-32000)
    }
  },
}
