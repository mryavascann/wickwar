import {byName, type Side} from '../coins'
import type {Round} from '../engine/rules'

export function playerView(self:Side,rival:Side) {
  const flip=byName(self).index>byName(rival).index
  // The same reflection takes samples and picks to the screen and picks back to the engine.
  const convert=(value:number)=>flip && value!==0 ? -value : value
  const round=(r:Round)=>({...r,a:convert(r.a),b:convert(r.b)})
  return {self,rival,pair:self+' / '+rival,convert,round}
}
export type PlayerView=ReturnType<typeof playerView>
