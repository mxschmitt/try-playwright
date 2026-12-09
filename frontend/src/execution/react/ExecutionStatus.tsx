import { getExecutionPresentation } from './presentation'
import type { ExecutionController } from './useExecutionController'

export function ExecutionStatus({ execution }: { execution: ExecutionController }) {
  const Status = getExecutionPresentation(execution.backend.id).SessionStatus
  return Status ? <Status running={execution.running} resetting={execution.resetting}
    error={execution.preparationError} reset={execution.reset} /> : null
}
