// @vitest-environment jsdom
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,test,vi} from 'vitest'
import {coins,playable} from '../coins'
import {Select} from './Select'

test.each([2,3,4,5,6])('renders %i live cards',count=>{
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
    expect([...document.querySelectorAll('.roster button b')].map(b=>b.textContent)).toEqual(playable.map(c=>c.name))
    expect([...document.querySelectorAll('.pose svg')].slice(0,2).map(s=>s.getAttribute('viewBox'))).toEqual(['497 504 278 451','2 972 307 329'])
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

test('trial shows six cards and reveals the actual bot only when found',()=>{
  document.body.innerHTML=renderToStaticMarkup(<Select side={null} rival="waiting"/>)
  expect(document.querySelectorAll('.roster.expanded button')).toHaveLength(6)
  expect(document.querySelector('.locked-fighter')?.textContent).toContain('Season 2')
  for(const rival of ['searching','found'] as const){
    document.body.innerHTML=renderToStaticMarkup(<Select side="MEW" otherSide="WIF" rival={rival}/>)
    expect(document.body.textContent?.includes('WIF')).toBe(rival==='found')
    if(rival==='found') expect(document.body.textContent).toContain('WIF / MEW')
  }
})

test('production shows the devnet duel as under maintenance on the landing page',()=>{
  vi.stubEnv('PROD',true)
  try{
    document.body.innerHTML=renderToStaticMarkup(<Select side={null} rival="waiting"/>)
    const link=document.querySelector('.live-link')!
    expect(link.tagName).toBe('SPAN')
    expect(link.textContent).toBe('Devnet duel · Under maintenance')
    expect(document.querySelector('.play-modes a')?.getAttribute('href')).toBe('?live&net=mainnet')
  }finally{vi.unstubAllEnvs()}
})
