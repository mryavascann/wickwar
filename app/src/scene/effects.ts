export function frameAt(ms:number,end:number,loop:boolean){
  const n=Math.floor(ms*60/1000)
  return loop?n%end:Math.min(n,end-1)
}

// Closed form of velocity-first integration. Skipped frames never change a trajectory.
export function motion(n:number,v:number,g=0,drag=0){
  if(!drag) return n*v/60+g*n*(n+1)/7200
  const r=1-drag/60, limit=r*g/drag
  return (n*limit+(v-limit)*r*(1-r**n)/(1-r))/60
}

export function noise(i:number){
  const v=Math.sin(i*12.9898+11)*43758.5453
  return v-Math.floor(v)
}

export function effects(f:number,wf:number,dive:number,impact:number,
  events:{sign:number,flicker:number},air:boolean){
  const flick=wf>=0 && wf<events.flicker
  return {
    left:flick && noise(f)<.45?.25:1,
    right:flick && noise(f+500)<.35?.25:1,
    sign:wf>=events.sign?.55:0,
    zoom:air && f>=dive && f<impact?.09*((f-dive)/(impact-dive))**3:0
  }
}
