import type { CodeLanguage } from '../constants'
import type { Example } from '../examples'

export type ExecutionMode = 'server' | 'unkernel'

export interface FileWrapper {
  publicURL: string
  fileName?: string
  extension: string
}

export type ExecutionResponse = Partial<{
  success: boolean
  error: string
  version: string
  duration: number
  files: FileWrapper[]
  output: string
}>

export interface ExecutionRequest {
  code: string
  language: CodeLanguage
  token: string
}

export type ExecutionUpdate = (response: ExecutionResponse) => void

/** Optional lifecycle for a backend that keeps a session between Runs. */
export interface ExecutionSession {
  prepare(): Promise<void>
  reset(): Promise<void>
  cancel(): void
  dispose(): Promise<void>
}

/** The editor owns presentation and bot checks; a backend owns execution. */
export interface ExecutionBackend {
  readonly id: ExecutionMode
  readonly label: string
  readonly languages: readonly CodeLanguage[]
  readonly supportsSharing: boolean
  readonly requiresToken: boolean
  readonly examples?: Example[]
  readonly session?: ExecutionSession
  run(request: ExecutionRequest, onUpdate?: ExecutionUpdate): Promise<ExecutionResponse>
}
