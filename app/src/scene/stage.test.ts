// @vitest-environment jsdom
import {it,expect,vi} from 'vitest'
import {readFileSync} from 'node:fs'
import {clips} from './timeline'
import {playable} from '../coins'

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
    const host=document.createElement('div')
    vi.stubGlobal('devicePixelRatio',1.25)
    for(const [clientWidth,width] of [[1905,2384],[2560,2560]]){
      Object.defineProperty(host,'clientWidth',{value:clientWidth,configurable:true})
      const preview=await createStage(host)
      const size={width,height:width*9/16}
      expect(pixi.Application.prototype.init).toHaveBeenLastCalledWith(expect.objectContaining(size))
      await preview.load(clips['moon-bonk'])
      const {container,target}=render.mock.calls[0][0]
      expect(target).toMatchObject(size)
      expect(container.scale.x).toBeCloseTo(width/1920)
      expect(container.scale.y).toBeCloseTo(width/1920)
      preview.destroy()
      render.mockClear()
    }
    const stage=await createStage(document.createElement('div'))
    const effects=['fire','ice','yarn','pop','gas','claw']
    for(const a of playable) for(const b of playable){
      if(a.index>=b.index) continue
      vi.mocked(pixi.Assets.load).mockClear()
      await stage.preload({...clips[a.moves[0]],defender:b.character})
      const urls=vi.mocked(pixi.Assets.load).mock.calls.map(([url])=>url)
      const keys=[...[a,b].flatMap(fighter=>[...fighter.moves,'strike-front','react-front','react-back','cutin-hit']
        .map(move=>fighter.character+'/'+move)),
        ...new Set(['fire','smoke','debris','speed-lines',effects[a.index],effects[b.index]].map(name=>'vfx/'+name))]
      expect(urls.sort()).toEqual(keys.map(key=>'/art/'+key+'.webp').sort())
      for(const key of keys) expect(index[key],key).toBeDefined()
    }
    expect(render).not.toHaveBeenCalled()
    const matchups=[
      ...Object.values(clips),
      {...clips['mew/tail-sweep'],defender:'fartcoin'},
      {...clips['fartcoin-counter-3'],defender:'mew'},
    ]
    expect(matchups).toHaveLength(86)
    for(const clip of matchups){
      await stage.load(clip)
      stage.draw(clip,105,false,true)
      for(const miss of [false,true]) for(let f=0;f<clip.end;f++) stage.draw(clip,f,miss,false)
    }
    expect(render).toHaveBeenCalledTimes(matchups.length*(252*2+1+9)*3) // 9 warm-up draws per load
    stage.destroy()
  }finally{vi.unstubAllGlobals();vi.restoreAllMocks()}
},20000)

