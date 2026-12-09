import type { ExecutionMode } from './types'

export const LOCAL_ONLY = import.meta.env.VITE_LOCAL_ONLY === '1'

export function initialExecutionMode(): ExecutionMode {
  return LOCAL_ONLY || new URLSearchParams(location.search).get('execution') === 'unkernel'
    ? 'unkernel' : 'server'
}

export function updateExecutionModeURL(mode: ExecutionMode): void {
  const query = new URLSearchParams(location.search)
  if (mode === 'server') query.delete('execution')
  else query.set('execution', mode)
  history.replaceState(null, '', `${location.pathname}${query.size ? `?${query}` : ''}${location.hash}`)
}
