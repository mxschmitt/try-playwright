import { test, expect, type Page } from '@playwright/test'

const localOutput = 'app-session-fixture completed successfully'

async function mountLocalApp(page: Page, deferStop = false, deferBoot = false) {
  // Keep the real App, provider and runtime; replace only the SDK transport.
  // No Linux worker, guest process or server execution is started.
  await page.addInitScript(() => {
    const fixture = (window as any).appSessionTrace = {
      kernels: 0, stops: 0, spawns: 0, unmounts: 0,
      readyKernels: [] as number[], states: [] as string[],
    }
    ;(window as any).appSessionRetired = new Promise<void>(resolve => {
      window.addEventListener('try-playwright:warm-kernel', event => {
        const state = (event as CustomEvent).detail.state
        fixture.states.push(state)
        if (state === 'retired') resolve()
      })
    })
  })
  await page.route('**/unkernel/config.json', route => route.fulfill({
    json: { sdk: '/unkernel/app-session-fixture.mjs' },
  }))
  await page.route('**/unkernel/app-session-fixture.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      const trace = window.appSessionTrace;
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
        const kernel = ++trace.kernels;
        if (${deferBoot} && kernel === 1)
          await new Promise(resolve => { window.releaseAppSessionKernel = resolve; });
        return {
          transport: 'fabricated',
          async exec() {
            trace.readyKernels.push(kernel);
            return { exitCode: 0 };
          },
          async mount() {
            return { async unmount() { trace.unmounts++; } };
          },
          async spawn() {
            trace.spawns++;
            const stream = text => new ReadableStream({
              start(controller) {
                if (text) controller.enqueue(new TextEncoder().encode(text));
                controller.close();
              },
            });
            return {
              pid: 7, stdin: { async close() {} },
              stdout: stream(${JSON.stringify(`${localOutput}\n`)}), stderr: stream(''),
              ended: Promise.resolve({ type: 'exit', code: 0 }),
            };
          },
          async stop() {
            trace.stops++;
            if (${deferStop})
              await new Promise(resolve => { window.releaseAppSessionStop = resolve; });
            return { type: 'exit', code: 0 };
          },
        };
      }`,
  }))
  await page.goto('/playwright/gallery/index.html')
  await page.evaluate(() => {
    localStorage.clear()
    history.replaceState(null, '', `${location.pathname}?execution=unkernel`)
  })
  await page.evaluate(() => window.mount({
    story: 'try-playwright-frontend/components/App/index/Desktop',
  }))
  if (deferBoot)
    await page.waitForFunction(() => typeof (window as any).releaseAppSessionKernel === 'function')
  else
    await page.waitForFunction(() => (window as any).appSessionTrace.states.includes('ready'))
}

async function switchToServer(page: Page) {
  await page.getByRole('combobox', { name: 'Execution location' }).click()
  await page.getByRole('option', { name: 'Server', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Execution location' })).toContainText('Server')
  await expect(page.getByRole('combobox', { name: 'Language' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Reset.*Linux/ })).toHaveCount(0)
}

test('a pending Reset cannot reboot Linux after switching to Server', async ({ page }) => {
  await mountLocalApp(page, true)
  await page.getByRole('button', { name: 'Reset Linux', exact: true }).click()
  await page.waitForFunction(() => typeof (window as any).releaseAppSessionStop === 'function')
  await expect(page.getByRole('button', { name: 'Resetting Linux…', exact: true })).toBeDisabled()
  await switchToServer(page)

  await page.evaluate(async () => {
    ;(window as any).releaseAppSessionStop()
    await (window as any).appSessionRetired
    // Retirement resolves before Reset's continuation. The next frame follows
    // that microtask checkpoint and React's queued mode-change effects.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  const trace = await page.evaluate(() => (window as any).appSessionTrace)
  expect(trace).toMatchObject({ kernels: 1, stops: 1, spawns: 0 })
  expect(trace.states.filter((state: string) => state === 'booting')).toHaveLength(1)
  expect(trace.states.filter((state: string) => state === 'retired')).toHaveLength(1)
  await expect(page.getByRole('combobox', { name: 'Execution location' })).toContainText('Server')
  await expect(page.getByRole('combobox', { name: 'Language' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
})

test('Reset during initial preparation ignores the superseded preparation error', async ({ page }) => {
  await mountLocalApp(page, false, true)
  expect(await page.evaluate(() => (window as any).appSessionTrace))
    .toMatchObject({ kernels: 1, readyKernels: [] })
  await page.getByRole('button', { name: 'Reset Linux', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Resetting Linux…', exact: true })).toBeDisabled()
  await page.evaluate(() => (window as any).releaseAppSessionKernel())

  await expect.poll(() => page.evaluate(() => (window as any).appSessionTrace.readyKernels))
    .toEqual([2])
  await expect(page.getByRole('button', { name: 'Reset Linux', exact: true })).toBeEnabled()
  await expect(page.getByRole('status')).toHaveText('Linux is ready')
  await expect(page.getByTestId('app-editor-column').locator('p[role="alert"]')).toHaveCount(0)
  const trace = await page.evaluate(() => (window as any).appSessionTrace)
  expect(trace).toMatchObject({ kernels: 2, stops: 1, spawns: 0, readyKernels: [2] })
  expect(trace.states.filter((state: string) => state === 'retired')).toHaveLength(1)
})

test('switching to Server clears completed local output', async ({ page }) => {
  await mountLocalApp(page)
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  const output = page.getByTestId('right-panel')
  await expect(output).toContainText(localOutput)
  await expect(output).toContainText('Playwright version local image')
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
  expect(await page.evaluate(() => (window as any).appSessionTrace))
    .toMatchObject({ kernels: 1, spawns: 1, unmounts: 1 })

  await switchToServer(page)
  await expect(output).not.toContainText(localOutput)
  await expect(output).not.toContainText('Playwright version local image')
})
