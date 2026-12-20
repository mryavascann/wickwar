import {expect,test} from 'vitest'
import {readFileSync} from 'node:fs'
import {clips,sample,scale,w2s} from './timeline'

const sheets=JSON.parse(readFileSync('public/art/index.json','utf8'))
const css=readFileSync('src/style.css','utf8')
const cap=Number(css.match(/clamp\(100vw,177.78dvh,(\d+)vw\)/)?.[1])/100

test.each([[375,812],[1440,900],[812,375],[1920,1080]])('idle fighters fit the horizontal crop at %i x %i',(width,height)=>{
  const stageWidth=Math.min(height*16/9,width*cap)
  const trim=960*Math.max(0,1-width/stageWidth)
  let margin=960
  for(const clip of Object.values(clips).filter(c=>c.line===3)){
    for(let frame=0;frame<240;frame++){
      const {a,b,cam}=sample(clip,frame,false,true)
      for(const [pose,key] of [[a,clip.attacker+'/'+clip.move],[b,clip.defender+'/react-front']] as const){
        const sheet=sheets[key], cell=sheet.frames[pose.idx]
        const k=scale(cam,pose.p,pose.height,sheet.idleHeight)
        const [x]=w2s(cam,pose.p,pose.pos)
        margin=Math.min(margin,x-cell.ax*k,1920-x-(cell.w-cell.ax)*k)
      }
    }
  }
  expect(margin).toBeGreaterThan(trim)
})
