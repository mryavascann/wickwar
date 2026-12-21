import {CLIENT_VERSION,RELOAD_MESSAGE} from './clientVersion'

export const proxyUrl=()=>new URL('/api/rpc',globalThis.location?.origin || 'http://localhost').href

export const request:typeof fetch=async(url,init)=>{
  const options:RequestInit={...init,redirect:'error',signal:init?.signal??AbortSignal.timeout(9000)}
  if(url!==proxyUrl()) return fetch(url,options)

  const headers=new Headers(init?.headers)
  headers.set('x-wickwar-client',CLIENT_VERSION)
  const response=await fetch(url,{...options,headers})
  if(response.status===409){
    const body=await response.clone().json().catch(()=>null)
    if(body?.error?.code===-32001) throw Error(RELOAD_MESSAGE)
  }
  return response
}
