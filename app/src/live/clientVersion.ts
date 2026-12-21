export const CLIENT_VERSION='seed-freeze-1'
export const RELOAD_MESSAGE='WickWar was updated. Reload the page to keep playing.'
export function isUpdateError(error:unknown):error is Error{
  return error instanceof Error && error.message===RELOAD_MESSAGE
}
