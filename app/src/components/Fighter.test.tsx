import {renderToStaticMarkup} from 'react-dom/server'
import sharp from 'sharp'
import {expect,test} from 'vitest'
import {coins} from '../coins'
import {Fighter} from './Fighter'

test.each(coins)('$name displays its square face portrait',async ({name,character})=>{
  const path=`art/${character}/face.webp`
  const markup=renderToStaticMarkup(<Fighter side={name}/>)
  expect(markup).toContain('<img ')
  expect(markup).toContain(`src="${import.meta.env.BASE_URL}${path}"`)
  expect(markup).toContain(`alt="${name}"`)
  expect(await sharp('public/'+path).metadata()).toMatchObject({width:320,height:320,format:'webp'})
})
