export const levelY = (line:number)=>50-38*line/3

export function priceY(ppm:number,q:number[],peak:number) {
  const distance = Math.abs(ppm)
  // Reserve the last 10% beyond either outer line for long wicks.
  if(distance>q[2]) return 50-Math.sign(ppm)*(38+10*(distance-q[2])/(peak-q[2]))
  const band = distance<=q[0] ? 0 : distance<=q[1] ? 1 : 2
  const lower = band===0 ? 0 : q[band-1]
  const fraction = (distance-lower)/(q[band]-lower)
  return levelY(Math.sign(ppm)*(band+fraction))
}
