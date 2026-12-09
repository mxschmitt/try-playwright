import type { ComponentType } from 'react'
import type { ExecutionMode } from '../types'
import BrowserSessionStatus from '../browser/SessionStatus'

export interface SessionStatusProps {
  running: boolean
  resetting: boolean
  error: string
  reset(): Promise<void>
}

interface ExecutionPresentation {
  languageSummary?: string
  SessionStatus?: ComponentType<SessionStatusProps>
}

// Presentation stays separate from the React-free execution backend contract.
// These small views subscribe eagerly; the SDK and runtime still load on demand.
const presentations: Record<ExecutionMode, ExecutionPresentation> = {
  server: {},
  unkernel: {
    languageSummary: 'Chromium · JavaScript',
    SessionStatus: BrowserSessionStatus,
  },
}

export const getExecutionPresentation = (mode: ExecutionMode): ExecutionPresentation =>
  presentations[mode]
