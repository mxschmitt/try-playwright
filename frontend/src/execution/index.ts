import { browserBackend } from './browser'
import { serverBackend } from './server'
import type { ExecutionBackend, ExecutionMode } from './types'

export { initialExecutionMode, LOCAL_ONLY } from './preferences'
export type {
  ExecutionBackend, ExecutionMode, ExecutionRequest, ExecutionResponse,
  ExecutionSession, ExecutionUpdate, FileWrapper,
} from './types'

export const executionBackends: readonly ExecutionBackend[] = [serverBackend, browserBackend]

export function getExecutionBackend(mode: ExecutionMode): ExecutionBackend {
  return mode === 'unkernel' ? browserBackend : serverBackend
}
