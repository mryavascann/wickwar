import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import proxy from '../../api/rpc'
import {CLIENT_VERSION,isUpdateError,RELOAD_MESSAGE} from './clientVersion'
import {proxyUrl,request} from './rpcRequest'

const fetchMock=vi.fn<typeof fetch>()
beforeEach(()=>{
  vi.stubGlobal('location',{origin:'https://wickwar.xyz'})
  vi.stubGlobal('fetch',fetchMock.mockReset().mockImplementation(async()=>Response.json({result:123})))
})
afterEach(()=>vi.unstubAllGlobals())

test('adds the freeze header to the same-origin RPC proxy and preserves other headers',async()=>{
  await request(proxyUrl(),{headers:{'content-type':'application/json','x-wickwar-client':'old'}})
  const headers=new Headers(fetchMock.mock.calls[0][1]?.headers)
  expect(proxyUrl()).toBe('https://wickwar.xyz/api/rpc')
  expect(CLIENT_VERSION).toBe('seed-freeze-1')
  expect(headers.get('x-wickwar-client')).toBe(CLIENT_VERSION)
  expect(headers.get('content-type')).toBe('application/json')
})

test.each(['https://mainnet-tee.magicblock.app','https://other.example/api/rpc','https://wickwar.xyz/api/rpc-stats'])(
  'leaves headers unchanged for %s',async url=>{
    const headers={'content-type':'application/json'}
    await request(url,{headers})
    expect(fetchMock.mock.calls[0][1]?.headers).toBe(headers)
  },
)

test('surfaces the reload message only for the proxy update response',async()=>{
  const conflict=()=>Response.json({error:{code:-32001}},{status:409})
  fetchMock.mockImplementationOnce(async()=>conflict())
  await expect(request(proxyUrl())).rejects.toThrow(RELOAD_MESSAGE)
  expect(isUpdateError(new Error(RELOAD_MESSAGE))).toBe(true)
  expect(isUpdateError(new Error('Unrelated error'))).toBe(false)

  const otherConflict=Response.json({error:{code:-32002}},{status:409})
  fetchMock.mockResolvedValueOnce(otherConflict)
  expect(await request(proxyUrl())).toBe(otherConflict)
  expect(await otherConflict.json()).toEqual({error:{code:-32002}})

  const externalConflict=conflict()
  fetchMock.mockResolvedValueOnce(externalConflict)
  expect(await request('https://other.example/api/rpc')).toBe(externalConflict)
})

test('the proxy accepts the client version and returns the client reload message for old bundles',async()=>{
  fetchMock.mockImplementationOnce(async(input,init)=>proxy.fetch(new Request(input,init)))
  const url=proxyUrl()
  const headers={origin:new URL(url).origin,'content-type':'application/json'}
  const body=JSON.stringify({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[]})
  const response=await request(url,{method:'POST',headers,body})
  expect(response.status).toBe(200)

  const stale=await proxy.fetch(new Request(url,{method:'POST',headers:{...headers,'x-wickwar-client':'seed-1'},body}))
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({error:{code:-32001,message:RELOAD_MESSAGE}})
})
