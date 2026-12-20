// @vitest-environment jsdom
import {it,expect,vi} from 'vitest'
import {readFileSync} from 'node:fs'
import {clips} from './timeline'

it('assembles hits, misses and counters with the generated atlas and real Pixi sprites',async()=>{
  const index=JSON.parse(readFileSync('public/art/index.json','utf8'))
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null)
  try{
    const pixi=await import('pixi.js')
    const {createStage}=await import('./stage')
    const grad={addColorStop(){}}
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({
      translate(){},scale(){},createRadialGradient:()=>grad,fillRect(){}
    } as never)
    vi.spyOn(pixi.Application.prototype,'destroy').mockImplementation(()=>{})
    const render=vi.fn()
    vi.spyOn(pixi.Application.prototype,'init').mockImplementation(async function(this:InstanceType<typeof pixi.Application>){
      this.renderer={canvas:document.createElement('canvas'),render,destroy(){}} as unknown as typeof this.renderer
    })
    vi.spyOn(pixi.Assets,'load').mockImplementation(async (url)=>{
      if(String(url).endsWith('index.json')) return index
      return new pixi.Texture({source:new pixi.TextureSource({width:4096,height:4096})})
    })
    const stage=await createStage(document.createElement('div'))
    await stage.preload()
    expect(render).not.toHaveBeenCalled()
    const urls=vi.mocked(pixi.Assets.load).mock.calls.map(([url])=>url)
    expect(new Set(urls).size).toBe(urls.length)
    for(const key of Object.keys(index).filter(k=>/^(bonk|pengu)\//.test(k)))
      expect(urls).toContain('/art/'+key+'.webp')
    for(const clip of Object.values(clips)){
      await stage.load(clip)
      stage.draw(clip,105,false,true)
      for(const miss of [false,true]) for(let f=0;f<clip.end;f++) stage.draw(clip,f,miss,false)
    }
    expect(render).toHaveBeenCalledTimes(28*(252*2+1+9)*3) // 9 warm-up draws per load
    stage.destroy()
  }finally{vi.restoreAllMocks()}
},20000)

