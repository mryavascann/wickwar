import type { Round } from '../engine/rules'
import {byName,type Side} from '../coins'
import { roundCall } from './roundCall'

export function RoundBanner({round,self,rival}:{round:Round,self:Side,rival:Side}) {
  const {coin,title,detail} = roundCall(round,self,rival)
  return <div className="round-banner" role="status" aria-label="Round result">
    <strong data-coin={coin} style={coin?{color:byName(coin).color}:undefined}>{title}</strong>
    <span>{detail}</span>
  </div>
}
