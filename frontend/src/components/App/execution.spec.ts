import { test, expect, type Page } from '@playwright/test'

async function editorCode(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as any).monacoEditorModel?.getValue() ?? null)
}

async function editCode(page: Page, code: string) {
  await page.waitForFunction(() => Boolean((window as any).monacoEditorModel))
  await page.evaluate(value => (window as any).monacoEditorModel.setValue(value), code)
  await expect.poll(() => editorCode(page)).toBe(code)
}

async function selectMode(page: Page, local: boolean) {
  await page.getByRole('combobox', { name: 'Execution location' }).click()
  await page.getByRole('option', { name: local ? /This browser/ : 'Server', exact: !local }).click()
  await expect(page.getByRole('combobox', { name: 'Execution location' }))
    .toContainText(local ? 'This browser' : 'Server')
  await expect.poll(() => {
    const url = new URL(page.url())
    return {
      execution: url.searchParams.getAll('execution'),
      keep: url.searchParams.getAll('keep'),
      language: url.searchParams.get('l'),
      hash: url.hash,
    }
  }).toEqual({
    execution: local ? ['unkernel'] : [],
    keep: ['one', 'two+three'],
    language: 'python',
    hash: '#execution-route',
  })
}

test('explicit Server selection controls the URL, drafts and actual Run destination', async ({ page }) => {
  // Use the real App/provider/controller. Fabricate only external boundaries:
  // SDK transport, bot-check callback and the service response.
  await page.addInitScript(() => {
    const trace = (window as any).executionRouteTrace = {
      kernels: 0, stops: 0, mounts: 0, spawns: 0,
      challenges: 0, states: [] as string[],
    }
    window.addEventListener('try-playwright:warm-kernel', event => {
      trace.states.push((event as CustomEvent).detail.state)
    })
    window.__TRY_PLAYWRIGHT_TURNSTILE__ = 'cloudflare'
    let complete: ((token: string) => void) | undefined
    window.turnstile = {
      render(_container, options) {
        complete = options.callback
        return 'execution-route-widget'
      },
      execute() {
        trace.challenges++
        complete?.('execution-route-token')
      },
      reset() {},
      remove() {},
    }
  })
  await page.route('**/unkernel/config.json', route => route.fulfill({
    json: { sdk: '/unkernel/execution-route-fixture.mjs' },
  }))
  await page.route('**/unkernel/execution-route-fixture.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      const trace = window.executionRouteTrace;
      export class FsError extends Error {}
      export class MemoryFs {
        open() { return { getattr: () => ({ size: 0 }) }; }
        create() { return this.open(); }
        mkdir() {}
        setattr() {}
        readdir() { return []; }
      }
      export const checkSupport = async () => ({ ok: true, problems: [] });
      export async function createKernel() {
        trace.kernels++;
        return {
          transport: 'fabricated',
          async exec() { return { exitCode: 0 }; },
          async mount() { trace.mounts++; return { async unmount() {} }; },
          async spawn() {
            trace.spawns++;
            const empty = () => new ReadableStream({ start(controller) { controller.close(); } });
            return {
              pid: 7, stdin: { async close() {} }, stdout: empty(), stderr: empty(),
              ended: Promise.resolve({ type: 'exit', code: 0 }),
            };
          },
          async stop() { trace.stops++; return { type: 'exit', code: 0 }; },
        };
      }`,
  }))
  const unexpectedServicePaths: string[] = []
  await page.route('**/service/**', async route => {
    unexpectedServicePaths.push(new URL(route.request().url()).pathname)
    await route.abort()
  })
  const requests: Array<{ method: string; body: unknown }> = []
  await page.route('**/service/control/run', async route => {
    requests.push({ method: route.request().method(), body: route.request().postDataJSON() })
    await route.fulfill({
      json: { success: true, output: 'explicit Server route completed', files: [], version: 'server-fixture' },
    })
  })
  await page.goto('/playwright/gallery/index.html?execution=unkernel&keep=one&keep=two%2Bthree&l=python#execution-route')
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('language', 'python')
    localStorage.setItem('code', 'print("saved server draft")')
    localStorage.setItem('code:unkernel', 'console.log("saved local draft")')
  })
  await page.evaluate(() => window.mount({
    story: 'try-playwright-frontend/components/App/index/Desktop',
  }))
  await expect(page.getByRole('combobox', { name: 'Execution location' })).toContainText('This browser')
  await page.waitForFunction(() => (window as any).executionRouteTrace.states.includes('ready'))
  await expect.poll(() => editorCode(page)).toBe('console.log("saved local draft")')
  await editCode(page, 'console.log("edited local draft")')

  await selectMode(page, false)
  await expect(page.getByRole('combobox', { name: 'Language' })).toContainText('Python')
  await expect.poll(() => editorCode(page)).toBe('print("saved server draft")')
  await editCode(page, 'print("edited server draft")')
  await selectMode(page, true)
  await expect.poll(() => editorCode(page)).toBe('console.log("edited local draft")')
  await page.waitForFunction(() =>
    (window as any).executionRouteTrace.states.filter((state: string) => state === 'ready').length === 2)
  await selectMode(page, false)
  await expect.poll(() => editorCode(page)).toBe('print("edited server draft")')
  await expect(page.getByRole('combobox', { name: 'Language' })).toContainText('Python')
  await page.waitForFunction(() =>
    (window as any).executionRouteTrace.states.filter((state: string) => state === 'retired').length === 2)

  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('right-panel')).toContainText('explicit Server route completed')
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
  expect(requests).toEqual([{
    method: 'POST',
    body: { code: 'print("edited server draft")', language: 'python', token: 'execution-route-token' },
  }])
  expect(await page.evaluate(() => (window as any).executionRouteTrace))
    .toMatchObject({ kernels: 2, stops: 2, mounts: 0, spawns: 0, challenges: 1 })
  expect(unexpectedServicePaths).toEqual([])
  expect(await page.evaluate(() => localStorage.getItem('code:unkernel')))
    .toBe('console.log("edited local draft")')
})

test('default Server Run never loads the local runtime or SDK', async ({ page }) => {
  const guestRequests: string[] = []
  await page.route(url => url.pathname.startsWith('/unkernel/')
    || url.pathname === '/src/unkernelExecution.ts'
    || url.pathname === '/src/browserSession.ts', async route => {
    guestRequests.push(new URL(route.request().url()).pathname)
    await route.abort()
  })
  const unexpectedServicePaths: string[] = []
  await page.route('**/service/**', async route => {
    unexpectedServicePaths.push(new URL(route.request().url()).pathname)
    await route.abort()
  })
  const requests: Array<{ method: string; body: unknown }> = []
  await page.route('**/service/control/run', async route => {
    requests.push({ method: route.request().method(), body: route.request().postDataJSON() })
    await route.fulfill({
      json: { success: true, output: 'default Server route completed', files: [], version: 'server-fixture' },
    })
  })
  await page.goto('/playwright/gallery/index.html')
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('language', 'javascript')
    localStorage.setItem('code', 'console.log("default Server draft")')
  })
  await page.evaluate(() => window.mount({
    story: 'try-playwright-frontend/components/App/index/Desktop',
  }))
  await expect(page.getByRole('combobox', { name: 'Execution location' })).toContainText('Server')
  await expect.poll(() => editorCode(page)).toBe('console.log("default Server draft")')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('right-panel')).toContainText('default Server route completed')
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
  expect(requests).toEqual([{
    method: 'POST',
    body: { code: 'console.log("default Server draft")', language: 'javascript', token: '' },
  }])
  expect(guestRequests).toEqual([])
  expect(unexpectedServicePaths).toEqual([])
})
