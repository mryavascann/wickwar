// @vitest-environment jsdom
import {expect,it,vi} from 'vitest'

it('builds every Pixi pass with a valid WebGL fragment output',async()=>{
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null)
  try{
    const {quad,plate,post,highlights}=await import('./shaders')
    for(const fragment of [plate,highlights,post]){
      const pass=quad(fragment,{},fragment===post)
      const code=pass.mesh.shader!.glProgram.fragment
      expect(code).toContain('gl_FragColor')
      expect(code).not.toMatch(/out vec4 \w+;/)
      expect(pass.mesh.batched).toBe(false)
      pass.dispose()
    }
  }finally{vi.restoreAllMocks()}
})
