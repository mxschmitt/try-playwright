import { useContext, useEffect, useRef, useState } from 'react'
import { CodeContext } from '../../components/CodeContext'
import { trackEvent } from '../../utils'
import { getExecutionBackend } from '..'
import { updateExecutionModeURL } from '../preferences'
import type { ExecutionMode, ExecutionResponse } from '../types'
import { useExecutionAuthorization } from './authorization'

/** Coordinates the selected backend without knowing its transport or runtime. */
export function useExecutionController() {
  const { getCode, codeLanguage, onLanguageChange, onChangeRightPanelMode,
    executionMode, onExecutionModeChange } = useContext(CodeContext)
  const backend = getExecutionBackend(executionMode)
  const session = backend.session
  const authorization = useExecutionAuthorization()
  const activation = useRef(0)
  const runningRef = useRef(false)
  const executeRef = useRef<() => Promise<void>>(undefined)
  const [preparationError, setPreparationError] = useState('')
  const [resetting, setResetting] = useState(false)
  const [loading, setLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [response, setResponse] = useState<ExecutionResponse | null>(null)

  useEffect(() => {
    const generation = ++activation.current
    setResponse(null)
    setPreparationError('')
    setResetting(false)
    void session?.prepare().catch(error => {
      if (activation.current === generation) setPreparationError(String(error))
    })
    return () => {
      ++activation.current
      session?.cancel()
      // The backend retains unsuccessful disposal as a barrier to preparation.
      void session?.dispose().catch(() => undefined)
    }
  }, [backend, session])

  const selectBackend = (mode: ExecutionMode) => {
    if (mode === executionMode || runningRef.current) return
    ++activation.current
    setResponse(null)
    setPreparationError('')
    setResetting(false)
    updateExecutionModeURL(mode)
    onExecutionModeChange(mode)
  }

  const reset = async () => {
    if (!session || resetting || runningRef.current) return
    const generation = ++activation.current
    setResetting(true)
    setPreparationError('')
    setResponse(null)
    try {
      await session.reset()
      if (activation.current !== generation) return
      await session.prepare()
    } catch (error) {
      if (activation.current === generation) setPreparationError(String(error))
    } finally {
      if (activation.current === generation) setResetting(false)
    }
  }

  const execute = async (): Promise<void> => {
    if (runningRef.current || resetting) return
    const generation = activation.current
    const current = () => activation.current === generation
    runningRef.current = true
    setRunning(true)
    setResponse(null)
    if (backend.requiresToken) trackEvent()
    try {
      // Keep an interactive challenge visible until it supplies authorization.
      const token = backend.requiresToken ? await authorization.authorize() : ''
      if (!current()) return
      setLoading(true)
      const result = await backend.run({ code: getCode(), language: codeLanguage, token }, partial => {
        if (!current()) return
        setLoading(false)
        onChangeRightPanelMode(false)
        setResponse(partial)
      })
      if (current()) setResponse(result)
    } catch (error) {
      if (current()) setResponse({ error: String(error) })
    } finally {
      runningRef.current = false
      if (current()) {
        setRunning(false)
        setLoading(false)
        onChangeRightPanelMode(false)
      }
    }
  }
  executeRef.current = execute

  return {
    backend, selectBackend, codeLanguage, onLanguageChange,
    canShare: backend.supportsSharing,
    authorizationContainerRef: authorization.containerRef,
    response, loading, running, resetting, preparationError,
    execute, executeRef, reset, cancel: session ? () => session.cancel() : undefined,
  }
}

export type ExecutionController = ReturnType<typeof useExecutionController>
