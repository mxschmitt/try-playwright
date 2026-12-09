import { useEffect, useState } from 'react'

type Row = { label: string; elapsedMs: number }
const labels: Record<string, string> = {
  'session-config-loading': 'Loading browser settings',
  'session-boot-start': 'Loading browser runtime',
  'session_kernel_created': 'Waiting for Linux readiness',
  'session-ready': 'Linux is ready',
  'warm_run_start': 'Preparing this Run',
  'work_mount_start': 'Preparing a fresh working folder',
  'spawn_request': 'Starting program process',
  'spawn_ready': 'Running your program',
  'fixture_exit': 'Collecting screenshots and output',
  'work_unmount_start': 'Releasing working folder',
  'warm_run_end': 'Run finished',
}

function kernelProgress(data: any): string {
  if (data?.stage === 'download') {
    const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
    const loaded = Number.isFinite(data.loaded) ? `${megabytes(data.loaded)} MiB` : ''
    const total = Number.isFinite(data.total) && data.total > 0 ? ` of ${megabytes(data.total)} MiB` : ''
    return `Downloading Linux ${data.what === 'initrd' ? 'boot files' : 'kernel'}: ${loaded}${total}`
  }
  return ({
    worker: 'Starting Linux worker', compile: 'Compiling Linux',
    compiled: 'Linux compiled', memory: 'Preparing Linux memory',
    instantiate: 'Creating Linux instance', start: 'Starting Linux',
  } as Record<string, string>)[data?.stage] ?? 'Preparing Linux'
}

export default function BrowserProgress() {
  const [state, setState] = useState('Preparing Linux')
  const [rows, setRows] = useState<Row[]>([])
  const [sessionId, setSessionId] = useState<string>()
  const [runId, setRunId] = useState<string>()
  useEffect(() => {
    let currentSession: string | undefined
    let currentRun: string | undefined
    const observe = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (event.type === 'try-playwright:warm-kernel') {
        if (detail.state === 'booting') {
          currentSession = detail.sessionId
          setSessionId(currentSession)
          currentRun = undefined
          setRunId(undefined)
          setRows([])
        } else if (detail.sessionId && detail.sessionId !== currentSession) return
        setState(({ booting: 'Preparing Linux', ready: 'Linux is ready', running: 'Running your program',
          stopping: 'Stopping Linux', stopped: 'Linux stopped', retired: 'Linux discarded',
          error: 'Linux preparation failed' } as Record<string, string>)[detail.state] ?? detail.state)
        return
      }
      if (detail.sessionId !== currentSession) return
      if (detail.phase === 'warm_run_start') {
        currentRun = detail.runId
        setRunId(currentRun)
        setRows([])
      }
      if (currentRun && detail.runId !== currentRun) return
      const label = detail.phase === 'session_kernel_progress' ? kernelProgress(detail.data) : labels[detail.phase]
      if (!label || !Number.isFinite(detail.elapsedMs)) return
      setRows(previous => [...previous, { label, elapsedMs: detail.elapsedMs }].slice(-80))
      setState(label)
    }
    window.addEventListener('try-playwright:warm-kernel', observe)
    window.addEventListener('try-playwright:diagnostic', observe)
    return () => {
      window.removeEventListener('try-playwright:warm-kernel', observe)
      window.removeEventListener('try-playwright:diagnostic', observe)
    }
  }, [])
  const download = () => {
    const data = JSON.stringify({ version: 1, sessionId, runId,
      clock: 'Outer-page observation clock, milliseconds since preparation or Run start.',
      programStage: 'Running includes Node initialization, Playwright loading, browser startup and the script.',
      rows }, null, 2)
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'local-playwright-timings.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  return <div style={{ margin: 8 }}>
    <p role="status">{state}</p>
    <details>
      <summary>Show timing timeline</summary>
      <p>Program time includes Node initialization, Playwright loading, browser startup and your script.</p>
      <ol>{rows.map((row, index) => <li key={index}>
        {row.label}: {(row.elapsedMs / 1000).toFixed(1)} s since {runId ? 'Run start' : 'preparation'}
      </li>)}</ol>
      <button onClick={download}>Download timings</button>
    </details>
  </div>
}
