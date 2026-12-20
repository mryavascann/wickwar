export function readyOutcome(winner:number,seat:0|1){
  if(winner!==1 && winner!==2) return 'Time is up · Stakes return'
  return winner===seat+1 ? 'Your rival did not press Ready · You win'
    : 'You did not press Ready · Your rival wins'
}
