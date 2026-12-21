import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import rpc from '../../api/rpc'
import {CLIENT_VERSION,RELOAD_MESSAGE} from './clientVersion'

const origin='https://wickwar.xyz'
const program='B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ'
const call={jsonrpc:'2.0',id:'1',method:'getLatestBlockhash',params:[]}
const send={...call,id:'2',method:'sendTransaction'}
const simulate={...send,method:'simulateTransaction'}
const upstream=vi.fn<typeof fetch>()
beforeEach(()=>{
  vi.stubEnv('MAINNET_UPSTREAM','')
  vi.stubGlobal('fetch',upstream.mockReset().mockImplementation(async()=>new Response('{"result":123}',{status:429})))
})
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})

function post(data:unknown,headers:Record<string,string>={}){
  return rpc.fetch(new Request(origin+'/api/rpc',{method:'POST',
    headers:{origin,referer:origin+'/','content-type':'application/json; charset=utf-8',...headers},
    body:typeof data==='string'?data:JSON.stringify(data)}))
}

test.each([
  {data:send},{data:simulate},{data:send,version:'old'},{data:[call,send]},{data:[call,simulate]},
  {data:[{...call,method:'getBlock'},send]},
  {data:send,version:'seed-1'},{data:[call,simulate],version:'seed-1'},
  {data:send,version:'freeze-1'},{data:simulate,version:'Seed-freeze-1'},
])('blocks the entire stale transaction request before forwarding %#',async({data,version})=>{
  const response=await post(data,version?{'x-wickwar-client':version}:{})
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({jsonrpc:'2.0',error:{
    code:-32001,message:RELOAD_MESSAGE
  }})
  expect(upstream).not.toHaveBeenCalled()
})
test.each([{data:send},{data:[call,simulate]}])('forwards current transactions without the client header %#',async({data})=>{
  const response=await post(data,{'x-wickwar-client':CLIENT_VERSION})
  expect(response.status).toBe(429)
  expect(upstream).toHaveBeenCalledOnce()
  const [,options]=upstream.mock.calls[0]
  expect(options?.body).toBe(JSON.stringify(data))
  expect(new Headers(options?.headers).has('x-wickwar-client')).toBe(false)
})

test('forwards unversioned reads without browser headers and preserves upstream status and body',async()=>{
  const response=await post(call)
  const [url,options]=upstream.mock.calls[0]
  expect(url).toBe('https://api.mainnet-beta.solana.com')
  expect(options?.method).toBe('POST')
  expect(options?.body).toBe(JSON.stringify(call))
  const headers=new Headers(options?.headers)
  expect(headers.has('origin')).toBe(false)
  expect(headers.has('referer')).toBe(false)
  expect(response.status).toBe(429)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.text()).toBe('{"result":123}')
})
test('forwards the validated JSON when the body repeats the method key',async()=>{
  const data=call
  const body=JSON.stringify(data).replace('"method":','"method":"getBalance","method":')
  await post(body)
  expect(upstream).toHaveBeenCalledOnce()
  const [,options]=upstream.mock.calls[0]
  expect(options?.body).toBe(JSON.stringify(data))
})
test('allows filtered room queries on the configured upstream',async()=>{
  vi.stubEnv('MAINNET_UPSTREAM','https://rpc.example')
  await post({...call,method:'getProgramAccounts',params:[program,{filters:[{dataSize:1134}]}]})
  expect(upstream.mock.calls[0][0]).toBe('https://rpc.example')
})
const forbidden={...call,method:'getBlock'}
test.each([
  {data:forbidden},{data:[call,forbidden]},{data:[]},{data:'{'},{data:null},
  ...[['other',{filters:[{dataSize:1134}]}],[program],[program,{filters:[]}],[program,{filters:[{}]}]]
    .map(params=>({data:{...call,method:'getProgramAccounts',params}})),
])('rejects invalid calls before forwarding %#',async({data})=>{
  const response=await post(data)
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({jsonrpc:'2.0',error:{code:expect.any(Number)}})
  expect(upstream).not.toHaveBeenCalled()
})
test('limits batches to 20 calls',async()=>{
  expect((await post(Array(21).fill(call))).status).toBe(400)
  await post(Array(20).fill(call))
  expect(upstream).toHaveBeenCalledTimes(1)
})
test('counts UTF-8 bytes even without content length',async()=>{
  expect((await post({...call,id:'ğ'.repeat(32768)})).status).toBe(413)
  expect(upstream).not.toHaveBeenCalled()
})
test('requires same-origin JSON POST',async()=>{
  expect((await rpc.fetch(new Request(origin+'/api/rpc'))).status).toBe(405)
  expect((await post(call,{origin:'https://other.example'})).status).toBe(400)
  expect((await post(call,{'content-type':'text/plain'})).status).toBe(400)
  expect(upstream).not.toHaveBeenCalled()
})

test('allows checking a wallet-refreshed blockhash',async()=>{
  await post({...call,method:'isBlockhashValid',params:[program,{commitment:'confirmed'}]})
  expect(upstream).toHaveBeenCalledOnce()
})
