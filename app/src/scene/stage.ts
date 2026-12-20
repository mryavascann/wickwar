import {Application, Assets, BlurFilter, Container, Rectangle, RenderTexture, Sprite, Texture} from 'pixi.js'
import {playable} from '../coins'
import {depthAt,ease,easeOut,elements,sample,scale,sheetsFor,w2s,type Clip,type Point,type Pose} from './timeline'
import {effects,motion,noise} from './effects'
import {highlights,plate,post,quad} from './shaders'

type Cell={x:number,y:number,w:number,h:number,ax:number,ay:number,cx:number,cy:number}
type Index=Record<string,{idleHeight:number,sourceWidth?:number,frames:Cell[]}>
type Drawing=Cell & {tex:Texture}
const root=import.meta.env.BASE_URL+'art/'
const image=(key:string)=>Assets.load<Texture>(root+key+'.webp')
// Fire also plays when the street sign falls, regardless of the attacker.
const shared=['vfx/fire','vfx/smoke','vfx/debris','vfx/speed-lines']
const sparks={fire:0xffa640,ice:0x62dfff,yarn:0xff7ab8,pop:0xffd45a,gas:0x7dff6a,claw:0xff4a5a}
const center:Point=[960,540]

function softDisc(shadow:boolean){
  const c=document.createElement('canvas')
  c.width=shadow?256:32
  c.height=shadow?64:32
  const ctx=c.getContext('2d')!
  ctx.translate(c.width/2,c.height/2)
  ctx.scale(shadow?90:12,shadow?20:12)
  const grad=ctx.createRadialGradient(0,0,0,0,0,1.5)
  for(let i=0;i<=16;i++){
    const a=Math.exp(-2.2*(i*1.5/16)**2)
    grad.addColorStop(i/16,shadow?'rgba(0,0,0,'+.75*a+')':'rgba(255,255,255,'+a+')')
  }
  ctx.fillStyle=grad
  ctx.fillRect(-2,-2,4,4)
  return Texture.from(c)
}

export type Stage=Awaited<ReturnType<typeof createStage>>
export async function createStage(host:HTMLDivElement){
  const [index,clean,broken,depth,neon]=await Promise.all([
    Assets.load<Index>(root+'index.json'),image('arena/street'),image('arena/street-broken'),
    image('arena/synthetic'),image('arena/neon')
  ])
  const app=new Application()
  const width=Math.min(1920,Math.ceil((host.clientWidth||1280)*devicePixelRatio/16)*16)
  const ratio=width/1920
  await app.init({width,height:width*9/16,preference:'webgl',autoStart:false,backgroundAlpha:1})
  host.appendChild(app.canvas)
  const world=new Container()
  world.scale.set(ratio)
  const scene=RenderTexture.create({width,height:width*9/16})
  const bright=RenderTexture.create({width:320,height:180})
  const bg=quad(plate,{uClean:clean,uBroken:broken,uDepth:depth,uNeon:neon})
  const glow=quad(highlights,{uScene:scene})
  const finish=quad(post,{uScene:scene,uBright:bright},true)
  world.addChild(bg.mesh)
  app.stage.addChild(finish.mesh)
  const shadow=softDisc(true),spark=softDisc(false)
  const trail=new BlurFilter({strength:2*ratio,quality:1})
  const chunk=new BlurFilter({strength:1,quality:2})
  const sheets:Record<string,Drawing[]>={}
  const pool:Sprite[]=[]
  let used=0,dead=false
  // Fill the shared Pixi cache without drawing warm-up frames over the current clip.
  let warming=0
  async function preload(c:Clip){
    const run=++warming
    const keys=new Set(shared)
    for(const {character,moves} of playable){
      if(character!==c.attacker && character!==c.defender) continue
      for(const name of [...moves,'strike-front','react-front','react-back','cutin-hit'])
        keys.add(character+'/'+name)
      keys.add('vfx/'+elements[character])
    }
    for(const key of keys){
      if(dead || run!==warming) return
      if(!sheets[key]) await image(key).catch(()=>{}) // Retry on demand.
    }
  }
  async function load(c:Clip){
    const keys=new Set([...sheetsFor(c),c.defender+'/cutin-hit','vfx/'+c.effect,...shared])
    await Promise.all([...keys].map(async key=>{
      if(sheets[key]) return
      const {source}=await image(key)
      if(dead) return
      sheets[key]=index[key].frames.map(cell=>({...cell,tex:new Texture({
        source,frame:new Rectangle(cell.x,cell.y,cell.w,cell.h)
      })}))
    }))
    if(dead) return
    // Draw the clip's key moments once so textures upload and filters compile
    // before playback; otherwise the first impact, close-up and wide shot hitch.
    const last=c.end-1
    for(const [f,miss] of [[c.dive,false],[c.impact,false],[c.close,false],[c.world,false],
      [c.world+8,false],[c.world+30,false],[last,false],[c.impact,true],[0,false]] as [number,boolean][])
      draw(c,Math.max(0,Math.min(last,f)),miss,false)
  }
  function put(tex:Texture,pos:Point,k:number,rotation=0,alpha=1,add=false){
    const s=pool[used]??(pool[used]=world.addChild(new Sprite()))
    used++
    s.visible=true
    s.texture=tex
    s.position.set(...pos)
    s.anchor.set(.5)
    s.scale.set(k)
    s.rotation=rotation
    s.alpha=Math.min(1,alpha)
    s.blendMode=add?'add':'normal'
    s.tint=0xffffff
    if(s.filters?.length) s.filters=null
    return s
  }
  function draw(c:Clip,f:number,miss:boolean,idle:boolean){
    used=0
    const {a,b,cam,wf,kind,broken}=sample(c,f,miss,idle)
    const close=kind==='close'
    const t=(f-c.close)/(c.world-c.close)
    const fx=effects(idle?0:f,wf,c.dive,c.impact,c.events,c.airborne)
    const ice=c.effect==='ice'
    bg.uCam.set([...cam.C,cam.Z,cam.th])
    bg.uShake.set([...cam.sh,+broken,+close])
    bg.uEvent.set([fx.left,fx.right,fx.sign,0])
    bg.uFx[0]=+ice
    const ctr=w2s(cam,.8,c.focus)
    const speed=sheets['vfx/speed-lines'][0]
    const flip=Math.floor(f/2)%2?-1:1
    const debris=sheets['vfx/debris']
    function place(cell:Drawing,p:number,pos:Point,k:number,rot=0,alpha=1,add=false){
      return put(cell.tex,w2s(cam,p,pos),scale(cam,p,k,1),cam.th+rot,alpha,add)
    }
    function burst(key:string,j:number,p:number,pos:Point,k:number,alpha:number){
      const d=sheets['vfx/'+key][j]
      const smoke=key==='smoke'
      const spx=1456/(index['vfx/'+key].sourceWidth??2720)
      const spr=place(d,p,pos,k*spx,0,alpha,!smoke)
      spr.anchor.set(d.cx/d.w,(d.cy+(smoke?498*.22:0))/d.h)
      if(alpha>1) put(d.tex,[spr.x,spr.y],spr.scale.x,spr.rotation,alpha-1,true).anchor.copyFrom(spr.anchor)
    }
    function actor(key:string,pose:Pose,footprint:number){
      const d=sheets[key][pose.idx]
      const k=pose.height/index[key].idleHeight
      if(footprint) put(shadow,w2s(cam,pose.p,pose.ground),
        scale(cam,pose.p,k*d.w*footprint*(1-pose.lift/260),256),cam.th,1-pose.lift/200)
      const spr=place(d,pose.p,pose.pos,k)
      spr.anchor.set(d.ax/d.w,d.ay/d.h)
      return spr
    }
    if(close){
      put(speed.tex,center,1920/speed.w,0,.8,true).scale.y*=flip
      const face=sheets[c.defender+'/cutin-hit'][0]
      const amp=21*Math.exp(-3*t)
      put(face.tex,[900+(2*noise(f)-1)*amp,540+(2*noise(f+1)-1)*amp],
        (1.02+.1*easeOut(t))*1920/face.w)
    }else{
      if(fx.sign){
        const dt=(wf-c.events.sign)/60, fall=Math.min(.53,dt)
        const pos:Point=[1085+40*fall,443+900*fall*fall]
        const p=depthAt([pos[0],600])
        place(debris[5],p,pos,96/debris[5].w,-38*Math.PI/180*fall/.53)
        if(dt>=.53 && dt<.75) burst('fire',Math.min(3,Math.floor((dt-.53)*30)),p,pos,.45,1.2)
      }
      const [key,reaction]=sheetsFor(c)
      const drawDefender=()=>actor(reaction,b,b.idx===c.reaction.down?1.25:.85)
      if(!c.counter) drawDefender()
      if(!idle && c.airborne && f>=c.dive && f<c.impact){
        for(let back=3;back>0;back--){
          const prev=sample(c,f-back,miss).a
          const spr=actor(key,{...prev,p:a.p,idx:a.idx},0)
          spr.alpha=[0,.4,.28,.18][back]
          spr.filters=[trail]
        }
      }
      actor(key,a,!idle && (f>=c.impact || !c.airborne)?.75:0)
      if(c.counter) drawDefender()
      if(wf>=0){
        const j=1+Math.floor(wf/2),dust=Math.floor((wf-4)/3)
        const size=c.counter?1.15+.2*Math.abs(c.line):1.6
        if(j<12) burst(c.effect,j,.8,c.focus,size,1.25*Math.min(1,(12-j)/3))
        if(dust>=0 && dust<12) burst('smoke',dust,.8,[c.focus[0]+5,c.focus[1]+95],1.75,.8)
        for(let i=0;i<34;i++){
          const glass=i>=20,n=wf-(glass?c.events.glass:0)
          if(n<0) continue
          const r=(k:number)=>noise(i*23+k)
          const side=r(1)<.5?1:-1
          const d=debris[glass?r(2)<.5?6:7:[0,1,2,3,10,11,8,9][Math.floor(r(2)*8)]]
          const x=glass?(side>0?30:1270)+160*r(3):c.focus[0]-14+28*r(3)
          const y=glass?380+180*r(4):c.focus[1]+46+28*r(4)
          const dx=glass?side*(20+140*r(5)):1440*r(5)-720
          const dy=glass?-200*r(6):-1250+830*r(6)
          const size=glass?16+18*r(7):26+40*r(7)
          place(d,glass?.95:.72+.3*r(8),[x+motion(n,dx),y+motion(n,dy,glass?1500:2400)],
            size/Math.max(d.w,d.h),6.28*r(9)+(r(10)-.5)*(glass?24:18)*n/60)
        }
        if(wf>=6 && wf<26){
          const u=(wf-6)/20,d=debris[3]
          const spr=put(d.tex,[ctr[0]+(1890-ctr[0])*u**3,ctr[1]+(1260-ctr[1])*u**3],
            105*10**(1.1*u)/Math.max(d.w,d.h),140*u*Math.PI/180)
          chunk.strength=6*u*ratio
          if(u>.05) spr.filters=[chunk]
        }
      }
      const n=kind==='world'?f:c.impact
      for(let i=0;i<(wf>=0?220:50);i++){
        const r=(k:number)=>noise(2000+i*11+k)
        const ambient=i<50
        const life=ambient?.45*(1+Math.sin(n*.3+i)):(1-wf/60/(.6+1.6*r(0)))*(.6+.4*noise(i*123+n))
        if(life<=0) continue
        const x=ambient?300+1000*r(1)+motion(n,30*r(2)-15):
          c.focus[0]+60*(r(1)-.5)+motion(wf,640*(r(2)+r(6)-1),0,1.6)
        const y=ambient?250+570*r(3)+motion(n,-60+40*r(4),-4):
          c.focus[1]+60*(r(3)-.5)+motion(wf,-900+720*r(4),380,1.6)
        const pos=w2s(cam,.8,[x,y])
        if(pos[0]<-12||pos[0]>1932||pos[1]<-12||pos[1]>1092) continue
        put(spark,pos,.28+r(5)*(ambient?.26:.4),0,life,true).tint=
          ambient && c.effect==='fire'?0xff8026:sparks[c.effect]
      }
      if(!idle && f>=c.events.speed && f<c.impact){
        const target=w2s(cam,.85,a.pos)
        const k=1.04+.03*(Math.floor(f/2)%3)
        put(speed.tex,[960+.3*(target[0]-960),540+.3*(target[1]-540)],
          k*1920/speed.w,0,.85*ease((f-c.events.speed)/24),true).scale.x*=flip
      }
    }
    for(let i=used;i<pool.length;i++) pool[i].visible=false
    const ca=close?.01*(1-t):wf>=0?.012*Math.exp(-wf/8):0
    finish.uFx.set([...(fx.zoom?w2s(cam,.85,c.land):ctr),wf,fx.zoom])
    finish.uEvent.set([ca,{world:0,close:0,flash:1,mono:2,red:3}[kind],f%4,0])
    app.renderer.render({container:world,target:scene,clear:true})
    app.renderer.render({container:glow.mesh,target:bright,clear:true})
    app.render()
  }
  function destroy(){
    dead=true
    world.destroy({children:true})
    glow.mesh.destroy()
    app.destroy(true,{children:true})
    for(const pass of [bg,glow,finish]) pass.dispose()
    for(const tex of [shadow,spark,scene,bright]) tex.destroy(true)
    for(const sheet of Object.values(sheets)) for(const d of sheet) d.tex.destroy()
    trail.destroy()
    chunk.destroy()
  }
  return {load,preload,draw,destroy}
}
