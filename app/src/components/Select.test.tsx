// @vitest-environment jsdom
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,test} from 'vitest'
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
    const locked=document.querySelector('.roster .locked-fighter')
    expect(locked?.textContent).toBe('?Season 2 fighter · community vote')
    expect(locked?.previousElementSibling).toBe(buttons.at(-1))
    expect(locked?.querySelector('button, a, [tabindex]')).toBeNull()
    document.body.innerHTML=renderToStaticMarkup(<Select side={null} rival="waiting"/>)
    expect([...document.querySelectorAll('.roster button b')].map(b=>b.textContent)).toEqual(['BONK','PENGU'])
    expect([...document.querySelectorAll('.pose svg')].map(s=>s.getAttribute('viewBox'))).toEqual(['497 504 278 451','2 972 307 329'])
  }finally{playable.splice(0,playable.length,...roster)}
})

test('live roster shows a cropped pose for each fighter before turn images load',()=>{
  document.body.innerHTML=renderToStaticMarkup(<Select side={null} rival="waiting" cards={{disabled:false}}/>)
  expect([...document.querySelectorAll('.roster .pose image')].map(i=>i.getAttribute('href'))).toEqual([
    '/art/bonk/moon-bonk.webp','/art/pengu/iceberg-drop.webp','/art/wif/hat-drop.webp','/art/popcat/mega-pop.webp',
    '/art/fartcoin/turn.webp','/art/mew/turn.webp'
  ])
})

test('a searching host has no assigned opponent until a guest joins',()=>{
  document.body.innerHTML=renderToStaticMarkup(<Select side="WIF" rival="searching"><p>Waiting</p></Select>)
  expect(document.querySelector('.eyebrow')?.textContent).toContain('QUICK MATCH')
  expect(document.querySelector('.slot + .slot')?.textContent).toContain('Searching')
})
