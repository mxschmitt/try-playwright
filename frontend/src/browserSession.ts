import type { ExecutionResponse } from './execution/types'
import { readConfig, type Config, type LocalEngine } from './unkernelExecution'
import { collectLocalFiles, createWorkFs, releaseWorkFiles } from './localWork'

type KernelLifecycle = 'reuse'
type Session = {
  id: string
  engine: LocalEngine
  mode: KernelLifecycle
  controller: AbortController
  ready: Promise<Session>
  started: number
  readyAt?: number
  config?: Config
  sdk?: any
  vm?: any
  completedRuns: number
  runId?: string
  runStarted?: number
  stop?: Promise<void>
  lastStopResult?: unknown
  closed?: Promise<void>
  idle?: ReturnType<typeof setTimeout>
}
const IDLE_MS = 15 * 60 * 1000
const UNMOUNT_MS = 5000
const lifecycle: KernelLifecycle = 'reuse'
let current: Session | undefined
let running = false
let activeRun: AbortController | undefined
let closing: Promise<void> = Promise.resolve()

function retainCleanup(promise: Promise<void>): void {
  // A failed stop is an unknown worker state. Keep that failure across all
  // later boots, including when a failed Run has already cleared `current`.
  closing = Promise.all([closing, promise]).then(() => undefined)
  void closing.catch(() => undefined)
}

function state(session: Session | undefined, value: string, data?: unknown): void {
  try {
    window.dispatchEvent(new CustomEvent('try-playwright:warm-kernel', {
      detail: {
        version: 1, state: value, kernelLifecycle: session?.mode ?? lifecycle,
        sessionId: session?.id, kernelSessionId: session?.id, engine: session?.engine,
        completedRuns: session?.completedRuns ?? 0,
        at: new Date().toISOString(), elapsedMs: session ? Math.round(performance.now() - session.started) : 0,
        data,
      },
    }))
  } catch { /* Observers do not control session behavior. */ }
}

function diagnostic(session: Session, phase: string, data?: unknown): void {
  try {
    window.dispatchEvent(new CustomEvent('try-playwright:diagnostic', {
      detail: {
        version: 1, runId: session.runId ?? session.id, sessionId: session.id, kernelSessionId: session.id,
        engine: session.engine, phase, kernelLifecycle: session.mode,
        elapsedMs: Math.round(performance.now() - (session.runStarted ?? session.started)),
        sessionElapsedMs: Math.round(performance.now() - session.started),
        at: new Date().toISOString(), data,
      },
    }))
  } catch { /* Diagnostics do not change execution. */ }
}

function withSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    signal.addEventListener('abort', aborted, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
  })
}

async function stopVm(session: Session, reason: string): Promise<void> {
  if (!session.vm) return
  if (session.stop) return session.stop
  session.stop = (async () => {
    state(session, 'stopping', { reason })
    diagnostic(session, 'session-stop-start', { reason })
    // Published WorkerKernel.stop confirms and terminates its owned worker;
    // it also has its own finite fallback when the worker cannot answer.
    const result = await session.vm.stop({ code: 0, reason })
    session.lastStopResult = result
    diagnostic(session, 'session-stopped', { reason, result })
    state(session, 'stopped', { reason, result })
  })()
  retainCleanup(session.stop)
  // Return this stop, not `closing`: Reset can put a retirement in `closing`
  // that itself waits for the boot currently handling this stop.
  return session.stop
}

function retire(session: Session, reason: string): Promise<void> {
  if (session.closed) return session.closed
  if (session.idle) clearTimeout(session.idle)
  // stopVm is deliberately independent of ready, so an active command does
  // not have to finish before its worker is ended. Request the explicit stop
  // first: the SDK's abort listener otherwise changes a normal stop to 130.
  const earlyStop = stopVm(session, reason)
  session.controller.abort(new Error(reason))
  session.closed = (async () => {
    await earlyStop
    await session.ready.catch(() => undefined)
    // Covers a kernel that resolved after its boot was cancelled.
    await stopVm(session, reason)
    const retirement = {
      reason, complete: true, hadKernel: Boolean(session.vm),
      ...(session.vm ? { result: session.lastStopResult } : {}),
    }
    diagnostic(session, 'session-retired', retirement)
    // Report cancellation during config loading even before a VM exists.
    state(session, 'retired', retirement)
  })()
  retainCleanup(session.closed)
  return session.closed
}

function idle(session: Session): void {
  if (session.idle) clearTimeout(session.idle)
  session.idle = setTimeout(() => {
    if (current === session && !running) backgroundReset('Linux session idle timeout')
  }, IDLE_MS)
}

export async function resetLocalKernel(reason = 'Reset Linux selected'): Promise<void> {
  const old = current
  current = undefined
  if (old) {
    void retire(old, reason).catch(() => undefined)
  }
  activeRun?.abort(new Error(reason))
  await closing
  if (!old) state(undefined, 'stopped', { reason })
}

function backgroundReset(reason: string): void {
  void resetLocalKernel(reason).catch(error => state(undefined, 'error', { error: String(error) }))
}

export function cancelWarmExecution(): void {
  if (activeRun) activeRun.abort(new Error('Local execution cancelled.'))
}

async function boot(session: Session, previous?: Session): Promise<Session> {
  const signal = session.controller.signal
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // A new VM must wait for the prior Reset to finish stopping its worker.
    // Failed cleanup blocks subsequent boots.
    await closing
    if (previous) await retire(previous, 'Selected browser engine or session changed')
    if (signal.aborted) throw signal.reason
    state(session, 'booting')
    if (!crossOriginIsolated)
      throw new Error('Browser-local mode requires COOP/COEP isolation headers. See UNKERNEL.md.')
    timer = setTimeout(() => session.controller.abort(new Error('Linux preparation timed out.')), 180000)
    diagnostic(session, 'session-config-loading')
    const config = session.config = await readConfig(signal)
    diagnostic(session, 'session-boot-start', { cpus: config.cpus, memoryMiB: config.memoryMiB })
    const sdk = session.sdk = await withSignal(import(/* @vite-ignore */ new URL(config.sdk, location.href).href), signal)
    const support = await withSignal<{ ok: boolean; problems: string[] }>(sdk.checkSupport(), signal)
    if (!support.ok) throw new Error(support.problems.join('\n'))
    const wisp = config.wisp
    // No host filesystem is mounted during preparation. Each Run mounts its
    // own bounded MemoryFs after the operating system has become ready.
    session.vm = await sdk.createKernel({
      worker: true,
      distro: {
        kind: 'http', url: new URL(config.images[session.engine], location.href).href, readOnly: true,
      },
      cpus: config.cpus, memoryMiB: config.memoryMiB, signal,
      ...(wisp ? { net: { kind: 'net', backend: { kind: 'wisp', servers: [wisp] } } } : {}),
      onProgress: (progress: unknown) => diagnostic(session, 'session_kernel_progress', progress),
    })
    if (signal.aborted || current !== session) {
      await stopVm(session, 'Linux preparation was superseded or cancelled')
      throw signal.reason ?? new Error('Linux session was superseded.')
    }
    diagnostic(session, 'session_kernel_created', { transport: session.vm.transport })
    // A completed no-op establishes guest command readiness after kernel creation.
    const ready = await session.vm.exec('/bin/true', [], { signal })
    if (ready.exitCode !== 0) throw new Error('Linux did not reach command readiness.')
    if (signal.aborted || current !== session) throw signal.reason ?? new Error('Linux session was superseded.')
    session.readyAt = performance.now()
    diagnostic(session, 'session-ready', { preparationMs: Math.round(session.readyAt - session.started) })
    state(session, 'ready')
    idle(session)
    return session
  } catch (error) {
    try {
      await stopVm(session, 'Linux preparation failed')
    } finally {
      if (current === session) {
        current = undefined
        state(session, 'error', { error: String(error) })
      }
    }
    throw error
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function ensureSession(engine: LocalEngine): Promise<Session> {
  if (current?.engine === engine && !current.controller.signal.aborted) return current.ready
  const previous = current
  const session: Session = {
    id: crypto.randomUUID(), engine, mode: lifecycle, controller: new AbortController(),
    ready: undefined as unknown as Promise<Session>, started: performance.now(),
    completedRuns: 0,
  }
  current = session
  session.ready = boot(session, previous)
  // Public preparation can be cancelled by an effect cleanup; the caller
  // still receives the rejection, while this branch prevents an unhandled one.
  void session.ready.catch(() => undefined)
  return session.ready
}

export async function prepareLocalKernel(engine: LocalEngine): Promise<void> {
  await ensureSession(engine)
}

export async function runWarmLocalCode(
  code: string, engine: LocalEngine, mode: KernelLifecycle,
  onUpdate?: (response: ExecutionResponse) => void,
): Promise<ExecutionResponse> {
  if (running) throw new Error('A local program is already running.')
  running = true
  releaseWorkFiles()
  const started = performance.now()
  const controller = new AbortController()
  activeRun = controller
  let timer = setTimeout(() => controller.abort(new Error('Local execution timed out.')), 180000)
  let session: Session | undefined
  let work: any
  let mount: any
  let output = ''
  let response: ExecutionResponse = { success: false }
  const runId = crypto.randomUUID()
  const append = (text: string) => {
    if (output.length < 1024 * 1024) {
      output += text.slice(0, 1024 * 1024 - output.length)
      onUpdate?.({ output })
    }
  }
  const cancelled = () => { backgroundReset('Local run cancelled or timed out') }
  controller.signal.addEventListener('abort', cancelled, { once: true })
  try {
    session = await withSignal(ensureSession(engine), controller.signal)
    session.runId = runId
    session.runStarted = started
    if (session.idle) clearTimeout(session.idle)
    const config = session.config!
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(new Error('Local execution timed out.')),
      Math.max(0, config.timeoutMs - (performance.now() - started)))
    diagnostic(session, 'warm_run_start', {
      runId, runElapsedMs: Math.round(performance.now() - started), mode,
      previousRuns: session.completedRuns, sessionPreparationMs: Math.round(session.readyAt! - session.started),
      sessionReadyBeforeClick: session.readyAt! <= started,
    })
    diagnostic(session, session.completedRuns ? 'session-reuse' : 'session-acquire', {
      mode, previousRuns: session.completedRuns, runElapsedMs: Math.round(performance.now() - started),
      readyBeforeClick: session.readyAt! <= started,
    })
    state(session, 'running')
    append(`Loading ${engine} in this browser. ${config.wisp ? 'Networking uses the configured proxy.' : 'Networking is off.'}\n`)
    append('Using this Linux session. Files and other guest state persist until Reset Linux.\n')
    work = createWorkFs(session.sdk, code)
    diagnostic(session, 'work_mount_start', { freshMemoryFs: true })
    mount = await withSignal(session.vm.mount('/work', work, { timeout: 10000 }), controller.signal)
    diagnostic(session, 'control_mount_ready', { path: '/work', freshMemoryFs: true, stats: mount.stats })
    diagnostic(session, 'work-mounted', { path: '/work', freshMemoryFs: true })
    diagnostic(session, 'spawn_request', { file: 'node', args: ['/work/run.cjs'], freshProcess: true })
    append('Starting the local program.\n')
    const process = await withSignal<any>(session.vm.spawn('node', ['/work/run.cjs'], {
      pty: false, cwd: '/work',
      env: {
        NODE_OPTIONS: '--unhandled-rejections=strict',
        NODE_PATH: config.nodePath,
        PLAYWRIGHT_BROWSERS_PATH: config.browsersPath, TRY_PLAYWRIGHT_ENGINE: engine,
      },
    }), controller.signal)
    diagnostic(session, 'spawn_ready', { pid: process.pid, freshProcess: true })
    await process.stdin.close()
    const consume = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader()
      const decoder = new TextDecoder()
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          append(decoder.decode(value, { stream: true }))
        }
        append(decoder.decode())
      } finally { reader.releaseLock() }
    }
    await withSignal(Promise.all([consume(process.stdout), consume(process.stderr)]), controller.signal)
    const ended = await withSignal<{ type: string; code?: number }>(process.ended, controller.signal)
    diagnostic(session, 'fixture_exit', { ended, runElapsedMs: Math.round(performance.now() - started) })
    const success = ended.type === 'exit' && ended.code === 0
    response = {
      success, output, files: collectLocalFiles(work), version: 'local image',
      ...(success ? {} : { error: `Guest program ended: ${JSON.stringify(ended)}` }),
    }
  } catch (error) {
    response = { success: false, error: String(error), output, files: collectLocalFiles(work) }
  } finally {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', cancelled)
    if (session) {
      let unmounted = !mount
      if (mount) {
        diagnostic(session, 'work_unmount_start')
        try {
          await mount.unmount({ timeout: UNMOUNT_MS })
          unmounted = true
          diagnostic(session, 'work_unmount_end', { freshMemoryFsReleased: true })
          diagnostic(session, 'work-unmounted', { freshMemoryFsReleased: true })
        } catch (error) {
          response = { ...response, success: false, error: `Work cleanup failed: ${String(error)}` }
          diagnostic(session, 'work_unmount_error', { error: String(error) })
        }
      }
      if (controller.signal.aborted || current !== session) {
        response = { ...response, success: false,
          error: String(controller.signal.reason ?? new Error('Linux session was reset during cleanup.')) }
      }
      if (response.success && unmounted && !controller.signal.aborted) session.completedRuns++
      if (!response.success || !unmounted
        || controller.signal.aborted || current !== session) {
        if (current === session) current = undefined
        try { await retire(session, 'Local run finished; Linux instance discarded') }
        catch (error) { response = { ...response, success: false, error: `Linux cleanup failed: ${String(error)}` } }
      } else {
        diagnostic(session, 'session_retained', { completedRuns: session.completedRuns })
        state(session, 'ready')
        idle(session)
      }
      // Reset/Cancel can arrive while the awaited stop above is completing.
      if (controller.signal.aborted)
        response = { ...response, success: false, error: String(controller.signal.reason) }
      diagnostic(session, 'warm_run_end', {
        success: response.success, mode, runElapsedMs: Math.round(performance.now() - started),
      })
      session.runId = undefined
      session.runStarted = undefined
    }
    activeRun = undefined
    running = false
  }
  return { ...response, output, duration: Math.round(performance.now() - started) }
}
