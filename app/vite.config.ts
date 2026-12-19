import {cpSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {defineConfig} from 'vitest/config'

// Keep the full-resolution production sheets out of the published build.
export default defineConfig({
  test:{pool:'threads'},
  build:{copyPublicDir:false},
  plugins:[{
    name:'runtime-art',
    apply:'build',
    writeBundle({dir}){
      cpSync('public',resolve(dir ?? 'dist'),{
        recursive:true,filter:path=>resolve(path)!==resolve('public/art/src')
      })
      const atlas=resolve(dir ?? 'dist','art/index.json')
      writeFileSync(atlas,JSON.stringify(JSON.parse(readFileSync(atlas,'utf8'))))
    }
  }]
})
