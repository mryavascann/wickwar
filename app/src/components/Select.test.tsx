// @vitest-environment jsdom
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,test,vi} from 'vitest'
import {coins,playable} from '../coins'
import {Select} from './Select'

test.each([2,3,4,5,6])('renders %i live cards, keeping the trial and its poses unchanged',count=>{
  const roster=playable.slice()
  playable.splice(0,playable.length,...coins.slice(0,count))
  try{
    document.body.innerHTML=renderToStaticMarkup(<Select side="BONK" rival="waiting" cards={{disabled:false,labels:coins.map(c=>'Balance '+c.index)}}/>)
    const buttons=[...document.querySelectorAll('.roster button')]
    expect(buttons.map(b=>b.textContent)).toEqual(playable.map(c=>c.name+'Balance '+c.index))
    expect(document.querySelector('.roster')!.classList.contains('expanded')).toBe(count>2)
    document.body.innerHTML=renderToStaticMarkup(<Select side={null} rival="waiting"/>)
    expect([...document.querySelectorAll('.roster button b')].map(b=>b.textContent)).toEqual(['BONK','PENGU'])
    expect([...document.querySelectorAll('.pose svg')].map(s=>s.getAttribute('viewBox'))).toEqual(['497 504 278 451','2 972 307 329'])
  }finally{playable.splice(0,playable.length,...roster)}
})

test('a new attacker and defender use their own sprite directories',async()=>{
  vi.resetModules()
  const table=await import('../coins')
  table.playable.push(...table.coins.slice(2))
  try{
    const {battle}=await import('./battle')
    const {clips,sheetsFor}=await import('../scene/timeline')
    const shot=battle('WIF',undefined,'POPCAT')
    expect(sheetsFor({...clips[shot.move],...shot})).toEqual(['wif/wif-up3','popcat/react-front'])
  }finally{table.playable.splice(2)}
})
