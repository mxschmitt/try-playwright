import { CodeLanguage } from '../constants'
import { browserExamples } from './browserExample'
import type { ExecutionBackend } from './types'

type BrowserRuntime = typeof import('../unkernelExecution')
let runtime: Promise<BrowserRuntime> | undefined
const loadRuntime = () => runtime ??= import('../unkernelExecution')

// Register retirement before any lazy-import wait. A later activation must
// never join a session that an earlier activation is still about to close.
let generation = 0
let retirement: Promise<void> = Promise.resolve()
function retire(reason: string): Promise<void> {
  ++generation
  const previous = retirement
  const loaded = runtime
  retirement = (async () => {
    await previous
    // A failed module import created no guest. Failed worker cleanup remains
    // a barrier here and in browserSession until the page reloads.
    const api = await loaded?.catch(() => undefined)
    if (!api) return
    api.cancelLocalExecution()
    try {
      await api.resetLocalKernel(reason)
    } finally {
      api.releaseLocalFiles()
    }
  })()
  void retirement.catch(() => undefined)
  return retirement
}

export const browserBackend: ExecutionBackend = {
  id: 'unkernel',
  label: 'This browser (experimental)',
  languages: [CodeLanguage.JAVASCRIPT],
  supportsSharing: false,
  requiresToken: false,
  examples: browserExamples,
  session: {
    async prepare() {
      const activation = generation
      await retirement
      const api = await loadRuntime()
      if (activation !== generation) return
      await api.prepareLocalKernel('chromium')
    },
    reset: () => retire('Reset Linux selected'),
    cancel() {
      const activation = generation
      void runtime?.then(api => {
        if (activation === generation) api.cancelLocalExecution()
      }, () => undefined)
    },
    dispose: () => retire('Browser execution closed'),
  },
  async run({ code, language }, onUpdate) {
    if (language !== CodeLanguage.JAVASCRIPT) {
      return { success: false, error: 'Browser-local mode supports JavaScript only.' }
    }
    const activation = generation
    await retirement
    const api = await loadRuntime()
    if (activation !== generation) return { success: false, error: 'Browser execution closed.' }
    return api.runLocalCode(code, onUpdate)
  },
}
