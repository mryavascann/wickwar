// Build-time policy for the rollout on both networks. No URL or storage override.
export const ENTRY_FREEZE='WickWar is paused for a fix. New duels are closed for now. Matches already running finish normally.'

export function assertEntriesOpen(){
  if(ENTRY_FREEZE) throw Error(ENTRY_FREEZE)
}
