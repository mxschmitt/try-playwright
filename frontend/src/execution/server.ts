import { CodeLanguage, LANGUAGES } from '../constants'
import type { ExecutionBackend, ExecutionResponse, ExecutionUpdate } from './types'

const watchRunLogs = (id: string, onUpdate?: ExecutionUpdate): Promise<ExecutionResponse> => {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/service/control/run/${encodeURIComponent(id)}/log-watch`)
    let output = ''
    let settled = false
    const finish = (value: ExecutionResponse) => {
      if (settled) return
      settled = true
      es.close()
      resolve(value)
    }
    es.addEventListener('log', ev => {
      const data = JSON.parse((ev as MessageEvent).data) as { line?: string }
      const line = data.line ?? ''
      output = output ? `${output}\n${line}` : line
      onUpdate?.({ output })
    })
    es.addEventListener('done', ev => {
      const data = JSON.parse((ev as MessageEvent).data) as ExecutionResponse
      if (data.output === undefined || data.output === '') data.output = output
      finish(data)
    })
    es.onerror = () => {
      if (settled) return
      settled = true
      es.close()
      reject(new Error('log watch failed'))
    }
  })
}

export const serverBackend: ExecutionBackend = {
  id: 'server',
  label: 'Server',
  languages: LANGUAGES,
  supportsSharing: true,
  requiresToken: true,
  async run({ code, language, token }, onUpdate) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    }
    if (window.__TRY_PLAYWRIGHT_TEST_ID__) {
      headers['X-Test-ID'] = window.__TRY_PLAYWRIGHT_TEST_ID__
    }
    const response = await fetch('/service/control/run', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        code,
        language: language === CodeLanguage.PLAYWRIGHT_TEST ? CodeLanguage.JAVASCRIPT : language,
        token,
      }),
    })
    if (response.status === 429) {
      return { error: 'You are rate limited, please try again in a few minutes.' }
    }
    if (response.status === 202) {
      const body = await response.json() as { id?: string }
      if (!body.id) {
        return { error: 'Execution was not successful, please try again in a few minutes.' }
      }
      return watchRunLogs(body.id, onUpdate)
    }
    if (!response.ok && !response.headers.get('Content-Type')?.includes('application/json')) {
      return { error: 'Execution was not successful, please try again in a few minutes.' }
    }
    return await response.json()
  },
}
