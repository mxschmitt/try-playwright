import type { ExecutionResponse } from './utils'
import { cancelWarmExecution, prepareLocalKernel, resetLocalKernel, runWarmLocalCode } from './browserSession'
import { releaseWorkFiles } from './localWork'

export { prepareLocalKernel, resetLocalKernel }
export const cancelLocalExecution = cancelWarmExecution
export const releaseLocalFiles = releaseWorkFiles
export type ExecutionMode = 'server' | 'unkernel'
export type LocalEngine = 'chromium'
export const LOCAL_ONLY = import.meta.env.VITE_LOCAL_ONLY === '1'

export function initialExecutionMode(): ExecutionMode {
  return LOCAL_ONLY || new URLSearchParams(location.search).get('execution') === 'unkernel'
    ? 'unkernel' : 'server'
}

export function localExample(): string {
  return `console.log('Program entered; Node uptime:', process.uptime().toFixed(3), 's');
console.time('Load Playwright');
const { chromium } = require('playwright');
console.timeEnd('Load Playwright');

(async () => {
  console.time('Launch Chromium');
  const browser = await chromium.launch();
  console.timeEnd('Launch Chromium');
  try {
    console.time('Create page');
    const page = await browser.newPage();
    console.timeEnd('Create page');
    console.time('Page content and click');
    await page.setContent(\`
      <title>Playwright in your browser</title>
      <h1>Hello from Chromium</h1>
      <button onclick="document.querySelector('h1').textContent='It works!'">Try it</button>
    \`);
    await page.getByRole('button', { name: 'Try it' }).click();
    console.log(await page.title());
    console.log(await page.getByRole('heading').textContent());
    console.timeEnd('Page content and click');
    console.time('Take screenshot');
    await page.screenshot({ path: 'example.png' });
    console.timeEnd('Take screenshot');
  } finally {
    console.time('Close Chromium');
    await browser.close();
    console.timeEnd('Close Chromium');
  }
})();`
}

export type Config = {
  sdk: string
  images: Record<LocalEngine, string>
  memoryMiB: number
  cpus: number
  timeoutMs: number
  nodePath: string
  browsersPath: string
  wisp?: string
}

const defaults: Config = {
  sdk: '/unkernel/sdk/web.mjs',
  images: { chromium: '/unkernel/chromium.erofs' },
  memoryMiB: 2048,
  cpus: 4,
  timeoutMs: 180000,
  nodePath: '/opt/node_modules:/usr/lib/node_modules:/usr/local/lib/node_modules',
  browsersPath: '/opt/ms-playwright',
}

function asset(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a same-origin asset URL.`)
  const url = new URL(value, location.href)
  if (url.origin !== location.origin || url.username || url.password || url.hash || url.search)
    throw new Error(`${label} must be a same-origin asset URL without credentials, query or fragment.`)
  return url.href
}

/** The site owner supplies config; query strings cannot select SDK code or proxies. */
export function validateConfig(value: unknown): Config {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Local execution configuration must be an object.')
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => ![...Object.keys(defaults), 'wisp'].includes(key)))
    throw new Error('Unknown local execution configuration option.')
  const config = { ...defaults, ...input } as Config
  config.sdk = asset(config.sdk, 'sdk')
  if (!config.images || typeof config.images !== 'object'
    || Object.keys(config.images).some(key => key !== 'chromium'))
    throw new Error('This experiment supports only a Chromium image.')
  config.images = { chromium: asset(config.images.chromium, 'images.chromium') }
  for (const [key, min, max] of [['memoryMiB', 512, 4096], ['cpus', 1, 8], ['timeoutMs', 1000, 180000]] as const) {
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max)
      throw new Error(`${key} must be an integer between ${min} and ${max}.`)
  }
  for (const key of ['nodePath', 'browsersPath'] as const) {
    if (typeof config[key] !== 'string' || !config[key].startsWith('/')
      || /[\0\r\n]/.test(config[key]))
      throw new Error(`${key} must contain absolute guest paths.`)
  }
  if (config.wisp !== undefined) {
    if (typeof config.wisp !== 'string') throw new Error('wisp must be a WebSocket URL.')
    const url = new URL(config.wisp, location.href)
    if (url.username || url.password || url.search || url.hash
      || !(url.protocol === 'wss:' || (url.protocol === 'ws:'
        && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))))
      throw new Error('wisp requires wss://, or loopback ws://, without credentials or query.')
    config.wisp = url.href
  }
  return config
}

export async function readConfig(signal: AbortSignal): Promise<Config> {
  const response = await fetch('/unkernel/config.json', { signal })
  if (response.status === 404) return validateConfig({})
  if (!response.ok) throw new Error('Could not load local execution configuration.')
  return validateConfig(await response.json())
}

export function runLocalCode(code: string, onUpdate?: (response: ExecutionResponse) => void): Promise<ExecutionResponse> {
  return runWarmLocalCode(code, 'chromium', 'reuse', onUpdate)
}
