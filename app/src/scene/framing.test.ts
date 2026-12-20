import {expect,test} from 'vitest'
import {readFileSync} from 'node:fs'
import {playable} from '../coins'
import {clips,sample,scale,sheetsFor,w2s} from './timeline'

const sheets=JSON.parse(readFileSync('public/art/index.json','utf8'))
const css=readFileSync('src/style.css','utf8')
const cap=Number(css.match(/clamp\(100vw,177.78dvh,(\d+)vw\)/)?.[1])/100
const pairs=Object.values(clips).flatMap(c=>playable.filter(f=>f.character!==c.attacker)
  .map(f=>({...c,defender:f.character})))

test('all fighter sheets project the idle drawing at the same height for a given position',()=>{
  const {cam,a}=sample(clips['moon-bonk'],0)
  const expected=scale(cam,a.p,a.height,1)
  for(const key of new Set(pairs.flatMap(sheetsFor))){
    const {frames,idleHeight}=sheets[key]
    expect(scale(cam,a.p,a.height,idleHeight)*frames[0].h,key).toBeCloseTo(expected)
  }
})

test('both fighters stay in view through the approach, throw and recovery',()=>{
  for(const clip of pairs.filter(c=>c.counter)){
    const keys=sheetsFor(clip)
    let margin=Infinity
    for(let frame=0;frame<clip.end;frame++){
      const {a,b,cam,kind}=sample(clip,frame)
      if(kind!=='world') continue
      for(const [i,pose] of [a,b].entries()){
        const sheet=sheets[keys[i]], cell=sheet.frames[pose.idx]
        const k=scale(cam,pose.p,pose.height,sheet.idleHeight)
        const [x,y]=w2s(cam,pose.p,pose.pos)
        // The foreground feet can extend below the screen during anticipation.
        margin=Math.min(margin,x-cell.ax*k,1920-x-(cell.w-cell.ax)*k,y-cell.ay*k,1080-y+cell.ay*k/2)
      }
    }
    expect(margin,clip.move).toBeGreaterThan(0)
  }
})

test.each([[375,812],[1440,900],[812,375],[1920,1080]])('idle fighters fit the horizontal crop at %i x %i',(width,height)=>{
  const stageWidth=Math.min(height*16/9,width*cap)
  const trim=960*Math.max(0,1-width/stageWidth)
  let margin=960
  for(const clip of pairs.filter(c=>c.line===3)){
    for(let frame=0;frame<240;frame++){
      const {a,b,cam}=sample(clip,frame,false,true)
      const [attack,reaction]=sheetsFor(clip)
      for(const [pose,key] of [[a,attack],[b,reaction]] as const){
        const sheet=sheets[key], cell=sheet.frames[pose.idx]
        const k=scale(cam,pose.p,pose.height,sheet.idleHeight)
        const [x]=w2s(cam,pose.p,pose.pos)
        margin=Math.min(margin,x-cell.ax*k,1920-x-(cell.w-cell.ax)*k)
      }
    }
  }
  expect(margin).toBeGreaterThan(trim)
})
