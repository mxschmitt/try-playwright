import { useState, useContext, useEffect, useRef } from 'react';
import { Col, Container, Content, CustomProvider, Grid, HStack, IconButton, Loader, Panel, Row, SelectPicker } from 'rsuite'
import PlayIcon from '@rsuite/icons/PlayOutline';

import { ExecutionResponse, runCode, trackEvent } from '../../utils'
import { createTurnstileGate, type TurnstileGate } from '../../turnstile'
import RightPanel from '../RightPanel'
import Header from '../Header'
import Footer from '../Footer'
import Editor from '../Editor'
import { CodeContext } from '../CodeContext'

import CodeLanguageSelector from '../CodeLanguageSelector';
import useDarkMode from '../../hooks/useDarkMode';
import styles from './index.module.css'
import { CodeLanguage } from '../../constants'
import { LOCAL_ONLY, localExample, cancelLocalExecution,
  prepareLocalKernel, resetLocalKernel, releaseLocalFiles, type ExecutionMode } from '../../unkernelExecution'
import LocalProgress from '../LocalProgress'

const VITE_TURNSTILE_SITEKEY = '0x4AAAAAAA_K0T_2LZ0rgUtv';

const filledPanelBody = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
} as const

const App: React.FunctionComponent = () => {
  const { getCode, onChange, onChangeRightPanelMode, codeLanguage, onLanguageChange,
    executionMode, onExecutionModeChange } = useContext(CodeContext)
  const local = executionMode === 'unkernel'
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
    if (!local) return
    onLanguageChange(CodeLanguage.JAVASCRIPT)
    const timer = setTimeout(() => onChange(localExample()), 0)
    let live = true
    void prepareLocalKernel('chromium').catch(error => { if (live) setKernelError(String(error)) })
    return () => {
      live = false
      clearTimeout(timer)
      cancelLocalExecution()
      void resetLocalKernel('Local editor closed').catch(() => undefined)
      releaseLocalFiles()
    }
  }, [local])

  const resetLinux = async () => {
    setResetting(true)
    setKernelError('')
    try {
      await resetLocalKernel()
      await prepareLocalKernel('chromium')
    } catch (error) {
      setKernelError(String(error))
    } finally {
      setResetting(false)
    }
  }

  const handleExecution = async (): Promise<void> => {
    if (runningRef.current) {
      return
    }
    runningRef.current = true
    setRunning(true)
    setResponse(null)

    if (!local) trackEvent()
    try {
      // Keep the loader off until the widget has a token so an interactive
      // challenge is not covered by the editor backdrop (z-index 10).
      const turnstileToken = local ? '' : await gateRef.current!.getToken(turnstileRef.current)
      if (!local && gateRef.current!.mode === 'cloudflare' && !turnstileToken) {
        throw new Error('Could not complete bot check. Please try again.')
      }
      setLoading(true)
      // After await: do not use render-time `code` (stale vs example select).
      const result = await runCode(getCode(), codeLanguage, turnstileToken, (partial) => {
        setLoading(false)
        onChangeRightPanelMode(false)
        setResponse(partial)
      }, { mode: executionMode })
      setResponse(result)
    } catch (error) {
      setResponse({ error: String(error) })
    } finally {
      runningRef.current = false
      setRunning(false)
      setLoading(false)
      onChangeRightPanelMode(false)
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
                          data={[{ label: 'Server', value: 'server' }, { label: 'This browser (experimental)', value: 'unkernel' }]}
                          value={executionMode} searchable={false} cleanable={false} disabled={running}
                          style={{ width: 200 }}
                          onChange={value => {
                            if (!value) return
                            const query = new URLSearchParams(location.search)
                            if (value === 'unkernel') query.set('execution', value)
                            else query.delete('execution')
                            history.replaceState(null, '', `${location.pathname}?${query}`)
                            onExecutionModeChange(value)
                          }}
                        />}
                        {local ? <span>Chromium · JavaScript</span>
                          : <CodeLanguageSelector codeLanguage={codeLanguage} onLanguageChange={onLanguageChange} />}
                        <IconButton onClick={handleExecution} icon={<PlayIcon />} disabled={running}>
                            Run
                        </IconButton>
                        {local && running && <button onClick={cancelLocalExecution}>Cancel</button>}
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
                <RightPanel resp={resp} local={local} />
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
