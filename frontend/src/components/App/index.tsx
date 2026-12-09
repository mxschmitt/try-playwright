import { useState, useContext, useEffect, useRef } from 'react';
import { Col, Container, Content, CustomProvider, Grid, HStack, IconButton, Loader, Panel, Row, SelectPicker } from 'rsuite'
import PlayIcon from '@rsuite/icons/PlayOutline';

import { trackEvent } from '../../utils'
import { executionBackends, getExecutionBackend, LOCAL_ONLY, type ExecutionMode, type ExecutionResponse } from '../../execution'
import { createTurnstileGate, type TurnstileGate } from '../../turnstile'
import RightPanel from '../RightPanel'
import Header from '../Header'
import Footer from '../Footer'
import Editor from '../Editor'
import { CodeContext } from '../CodeContext'

import CodeLanguageSelector from '../CodeLanguageSelector';
import useDarkMode from '../../hooks/useDarkMode';
import styles from './index.module.css'
import LocalProgress from '../LocalProgress'

const VITE_TURNSTILE_SITEKEY = '0x4AAAAAAA_K0T_2LZ0rgUtv';

const filledPanelBody = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
} as const

const App: React.FunctionComponent = () => {
  const { getCode, onChangeRightPanelMode, codeLanguage, onLanguageChange,
    executionMode, onExecutionModeChange } = useContext(CodeContext)
  const backend = getExecutionBackend(executionMode)
  const session = backend.session
  const local = Boolean(session)
  const activation = useRef(0)
  const [kernelError, setKernelError] = useState('')
  const [resetting, setResetting] = useState(false)
  const [loading, setLoading] = useState<boolean>(false)
  const [running, setRunning] = useState<boolean>(false)
  const [resp, setResponse] = useState<ExecutionResponse|null>(null)
  const handleExecutionRef = useRef<() => Promise<void>>(undefined)
  const runningRef = useRef(false)
  const [darkMode] = useDarkMode()
  const turnstileRef = useRef<HTMLDivElement>(null)
  const gateRef = useRef<TurnstileGate | null>(null)

  if (!LOCAL_ONLY && !gateRef.current) {
    gateRef.current = createTurnstileGate({ sitekey: VITE_TURNSTILE_SITEKEY })
  }

  useEffect(() => {
    return () => {
      gateRef.current?.remove()
    }
  }, [])

  useEffect(() => {
    const generation = ++activation.current
    setResponse(null)
    setKernelError('')
    setResetting(false)
    void session?.prepare().catch(error => {
      if (activation.current === generation) setKernelError(String(error))
    })
    return () => {
      ++activation.current
      session?.cancel()
      // The runtime retains failed shutdowns as a barrier to another boot.
      void session?.dispose().catch(() => undefined)
    }
  }, [backend, session])

  const resetLinux = async () => {
    if (!session || resetting || runningRef.current) return
    const generation = ++activation.current
    setResetting(true)
    setKernelError('')
    setResponse(null)
    try {
      await session.reset()
      if (activation.current !== generation) return
      await session.prepare()
    } catch (error) {
      if (activation.current === generation) setKernelError(String(error))
    } finally {
      if (activation.current === generation) setResetting(false)
    }
  }

  const handleExecution = async (): Promise<void> => {
    if (runningRef.current || resetting) return
    const generation = activation.current
    const current = () => activation.current === generation
    runningRef.current = true
    setRunning(true)
    setResponse(null)

    if (backend.requiresToken) trackEvent()
    try {
      // Leave an interactive challenge visible until it produces a token.
      const token = backend.requiresToken ? await gateRef.current!.getToken(turnstileRef.current) : ''
      if (!current()) return
      if (backend.requiresToken && gateRef.current!.mode === 'cloudflare' && !token) {
        throw new Error('Could not complete bot check. Please try again.')
      }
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
  handleExecutionRef.current = handleExecution

  return (
    <CustomProvider theme={darkMode ? 'dark' : 'light'}>
      <Container h="100%">
        <Header />
        <Content minh={0} overflow="auto" display="flex" direction="column">
          <Grid fluid data-testid="app-main" w="100%" flex={1} minh={0} display="flex" direction="column">
            <Row flex={1} minh={0} w="100%">
              <Col span={{ xs: 24, md: 12 }} minw={0} minh={0} pos="relative" display="flex" direction="column" className={styles.editorColumn} data-testid="app-editor-column">
                {loading && <Loader center content="loading" backdrop style={{ zIndex: 10 }} />}
                <Panel
                  bodyFill
                  flex={1}
                  minh={0}
                  w="100%"
                  display="flex"
                  direction="column"
                  overflow="hidden"
                  bodyProps={{ style: filledPanelBody }}
                  header={
                    <HStack justify="space-between" align="center" w="100%" spacing={12}>
                      <span>Editor</span>
                      <HStack spacing={10} align="center">
                        <div ref={turnstileRef} />
                        {LOCAL_ONLY ? <span>This browser</span> : <SelectPicker<ExecutionMode>
                          aria-label="Execution location"
                          data={executionBackends.map(({ id, label }) => ({ label, value: id }))}
                          value={executionMode} searchable={false} cleanable={false} disabled={running}
                          style={{ width: 200 }}
                          onChange={value => {
                            if (!value || value === executionMode) return
                            ++activation.current
                            setResponse(null)
                            setKernelError('')
                            setResetting(false)
                            const query = new URLSearchParams(location.search)
                            if (value === 'unkernel') query.set('execution', value)
                            else query.delete('execution')
                            history.replaceState(null, '', `${location.pathname}${query.size ? `?${query}` : ''}${location.hash}`)
                            onExecutionModeChange(value)
                          }}
                        />}
                        {local ? <span>Chromium · JavaScript</span>
                          : <CodeLanguageSelector codeLanguage={codeLanguage} onLanguageChange={onLanguageChange} disabled={running} />}
                        <IconButton onClick={handleExecution} icon={<PlayIcon />} disabled={running || resetting}>
                            Run
                        </IconButton>
                        {local && running && <button onClick={() => session?.cancel()}>Cancel</button>}
                      </HStack>
                    </HStack>
                  }
                >
                  {local && <div style={{ margin: 8 }}>
                    <p>Linux stays ready between Runs. Each Run starts a new Node process and browser.
                      Files and processes outside the Run folder persist until Reset or 15 idle minutes.</p>
                    <p>External websites need a configured network relay. The supplied example works offline.</p>
                    <button onClick={resetLinux} disabled={running || resetting}>
                      {resetting ? 'Resetting Linux…' : 'Reset Linux'}
                    </button>
                    {kernelError && <p role="alert">{kernelError}</p>}
                    <LocalProgress />
                  </div>}
                  <Editor onExecution={handleExecutionRef} />
                </Panel>
              </Col>
              <Col span={{ xs: 24, md: 12 }} minw={0} display="flex" direction="column" data-testid="app-examples-column">
                <RightPanel resp={resp} allowSharing={backend.supportsSharing} />
              </Col>
            </Row>
          </Grid>
        </Content>
        <Footer />
      </Container>
    </CustomProvider>
  );
}

export default App;
