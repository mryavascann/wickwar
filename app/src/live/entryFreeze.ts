// Build-time policy for the rollout on both networks. No URL or storage override.
export const ENTRY_FREEZE='WickWar is updating. New duels open again in a few minutes. Matches already running finish normally.'

export function assertEntriesOpen(){
  if(ENTRY_FREEZE) throw Error(ENTRY_FREEZE)
}
