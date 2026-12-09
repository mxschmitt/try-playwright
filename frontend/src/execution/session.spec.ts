import { test, expect, type Page } from '@playwright/test'

async function selectMode(page: Page, local: boolean) {
  await page.getByRole('combobox', { name: 'Execution location' }).click()
  await page.getByRole('option', { name: local ? /This browser/ : 'Server', exact: !local }).click()
  await expect(page.getByRole('combobox', { name: 'Execution location' }))
    .toContainText(local ? 'This browser' : 'Server')
}

test('an old disposer cannot retire the current activation after a delayed runtime import', async ({ mount, page }) => {
  let releaseImport!: () => void
  let importRequested!: () => void
  const released = new Promise<void>(resolve => { releaseImport = resolve })
  const requested = new Promise<void>(resolve => { importRequested = resolve })
  let runtimeRequests = 0
  await page.route(url => url.pathname === '/src/unkernelExecution.ts', async route => {
    runtimeRequests++
    importRequested()
    await released
    await route.continue()
  })
  // Unexpected service requests fail locally instead of reaching the proxy.
  await page.route('**/service/**', route => route.abort())
  await page.route('**/unkernel/config.json', route => route.fulfill({
    json: { sdk: '/unkernel/import-race-sdk.mjs' },
  }))
  await page.route('**/unkernel/import-race-sdk.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      export async function checkSupport() { return { ok: true, problems: [] }; }
      export async function createKernel() {
        const trace = window.importRaceTrace;
        const kernel = ++trace.kernels;
        return {
          transport: 'fabricated',
          async exec(file) {
            if (file !== '/bin/true') throw new Error('Only readiness may execute');
            trace.readyKernels.push(kernel);
            return { exitCode: 0 };
          },
          async stop() {
            trace.stops.push(kernel);
            return { kind: 'stopped', code: 0 };
          },
        };
      }`,
  }))
  await page.addInitScript(() => {
    const trace = (window as any).importRaceTrace = {
      kernels: 0, readyKernels: [] as number[], stops: [] as number[],
      states: [] as Array<{ state: string, sessionId?: string }>,
    }
    window.addEventListener('try-playwright:warm-kernel', event => {
      const { state, sessionId } = (event as CustomEvent).detail
      trace.states.push({ state, sessionId })
    })
  })
  try {
    await mount('try-playwright-frontend/components/App/index/Desktop')
    expect(runtimeRequests).toBe(0)
    await selectMode(page, true)
    await requested
    expect(await page.evaluate(() => (window as any).importRaceTrace.kernels)).toBe(0)

    await selectMode(page, false)
    await expect(page.getByRole('button', { name: 'Reset Linux', exact: true })).toHaveCount(0)
    await selectMode(page, true)
    releaseImport()

    await expect(page.getByRole('status')).toHaveText('Linux is ready')
    await expect(page.getByRole('button', { name: 'Reset Linux', exact: true })).toBeEnabled()
    await expect(page.getByTestId('app-editor-column').locator('p[role="alert"]')).toHaveCount(0)
    const trace = await page.evaluate(() => (window as any).importRaceTrace)
    expect(runtimeRequests).toBe(1)
    expect(trace.kernels).toBe(1)
    expect(trace.readyKernels).toEqual([1])
    expect(trace.stops).toEqual([])
    expect(trace.states.at(-1).state).toBe('ready')
    expect(trace.states.filter((row: { state: string }) => row.state === 'error')).toEqual([])

    // Only leaving the current activation should stop its fabricated kernel.
    await selectMode(page, false)
    await expect.poll(() => page.evaluate(() => (window as any).importRaceTrace.stops)).toEqual([1])
  } finally {
    releaseImport()
  }
})
