import {byName,type Side} from '../coins'
export type {Side} from '../coins'

export function Fighter({side}:{side:Side}) {
  const coin=byName(side)
  if(coin.index>1) return <img className="fighter" alt={side} src={import.meta.env.BASE_URL+'art/'+coin.character+'/turn.webp'}/>
  const dog = coin.index===0
  return <svg className="fighter" viewBox="0 0 120 110" aria-label={side} role="img">
    <g stroke="#11151c" strokeWidth="5" strokeLinejoin="round">
      {dog ? <>
        <path fill="#ff952e" d="M12 65 16 9Q18 3 24 7L46 26Q60 22 74 26L96 7Q103 3 104 11L109 65Q112 99 60 105Q9 99 12 65Z"/>
        <path fill="#703a2d" stroke="none" d="m24 22 13 12-15 10m74-22L83 34l15 10"/>
        <path fill="#fff2cd" stroke="none" d="M15 66Q25 54 43 72Q60 51 77 72Q95 54 106 66Q107 96 60 102Q13 96 15 66"/>
        <path fill="#141820" d="M53 69H67L60 75Z"/>
        <path fill="none" strokeWidth="3" d="M47 78Q54 85 60 77Q66 85 73 78"/>
      </> : <>
        <path fill="#365690" d="M10 68Q8 8 60 8Q112 8 110 68Q110 103 60 105Q10 103 10 68Z"/>
        <path fill="#f2f8ff" stroke="none" d="M16 68Q21 20 60 42Q99 20 104 68Q103 100 60 101Q17 100 16 68"/>
        <path fill="#ffb645" d="M42 73Q60 54 78 73L60 83Z"/>
        <path fill="#6ee4ff" d="M20 28Q60 -8 100 28L104 38Q60 22 16 38Z"/>
      </>}
      <path d="m32 47 16 7m40-7-16 7" strokeLinecap="round"/>
      <path d="M42 54v5m36-5v5" strokeWidth="7" strokeLinecap="round"/>
    </g>
  </svg>
}
