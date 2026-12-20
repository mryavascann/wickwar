import {byName,type Side} from '../coins'
import './Fighter.css'
export type {Side} from '../coins'

export function portraitUrl(side:Side) {
  return import.meta.env.BASE_URL+'art/'+byName(side).character+'/face.webp'
}

export function Fighter({side}:{side:Side}) {
  return <img className="fighter" alt={side} src={portraitUrl(side)}/>
}
