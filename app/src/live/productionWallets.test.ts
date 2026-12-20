import {build} from 'vite'
import {expect,test,vi} from 'vitest'

test('the production bundle excludes local test wallets',async()=>{
  vi.stubEnv('NODE_ENV','production')
  try{
    const result=await build({configLoader:'runner',logLevel:'silent',build:{write:false}})
    const outputs=Array.isArray(result)?result:[result]
    const chunks=outputs.flatMap(out=>'output' in out?out.output:[])
      .flatMap(chunk=>chunk.type==='chunk'?[chunk.code]:[]).join('\n')
    expect(chunks).toContain('Connect with')
    expect(chunks).not.toContain('Test wallet A')
    expect(chunks).not.toContain('Test wallet B')
  }finally{vi.unstubAllEnvs()}
},30000)
