import {byName,type Side} from '../coins'
import './Fighter.css'
export type {Side} from '../coins'

export function Fighter({side}:{side:Side}) {
  const coin=byName(side)
  return <img className="fighter" alt={side} src={import.meta.env.BASE_URL+'art/'+coin.character+'/face.webp'}/>
}
