import { HStack, IconButton, SelectPicker } from 'rsuite'
import PlayIcon from '@rsuite/icons/PlayOutline'
import CodeLanguageSelector from '../../components/CodeLanguageSelector'
import { executionBackends } from '..'
import { LOCAL_ONLY } from '../preferences'
import type { ExecutionMode } from '../types'
import { getExecutionPresentation } from './presentation'
import type { ExecutionController } from './useExecutionController'

export function ExecutionControls({ execution }: { execution: ExecutionController }) {
  const { backend, running, resetting } = execution
  const presentation = getExecutionPresentation(backend.id)
  return <HStack spacing={10} align="center">
    <div ref={execution.authorizationContainerRef} />
    {LOCAL_ONLY ? <span>{backend.label}</span> : <SelectPicker<ExecutionMode>
      aria-label="Execution location"
      data={executionBackends.map(({ id, label }) => ({ label, value: id }))}
      value={backend.id} searchable={false} cleanable={false} disabled={running}
      style={{ width: 200 }}
      onChange={value => { if (value) execution.selectBackend(value) }}
    />}
    {presentation.languageSummary ? <span>{presentation.languageSummary}</span>
      : <CodeLanguageSelector codeLanguage={execution.codeLanguage}
        onLanguageChange={execution.onLanguageChange} disabled={running} />}
    <IconButton onClick={execution.execute} icon={<PlayIcon />} disabled={running || resetting}>
      Run
    </IconButton>
    {execution.cancel && running && <button onClick={execution.cancel}>Cancel</button>}
  </HStack>
}
