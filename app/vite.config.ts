import {cpSync} from 'node:fs'
import {resolve} from 'node:path'
import {defineConfig} from 'vite'

// Keep the full-resolution production sheets out of the published build.
export default defineConfig({
  build:{copyPublicDir:false},
  plugins:[{
    name:'runtime-art',
    apply:'build',
    writeBundle({dir}){
      cpSync('public',resolve(dir ?? 'dist'),{
        recursive:true,filter:path=>resolve(path)!==resolve('public/art/src')
      })
    }
  }]
})
