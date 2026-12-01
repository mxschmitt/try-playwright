import { test, expect, type Page } from '@playwright/test'

// These use the exported runtime and its ordinary same-origin SDK config,
// with a fabricated SDK. They create no Linux worker or browser guest.
async function fixture(page: Page, scenario: string) {
  await page.route('**/unkernel/config.json', route => route.fulfill({
    json: { sdk: '/unkernel/fixture-sdk.mjs' },
  }))
  await page.route('**/unkernel/fixture-sdk.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      const scenario = ${JSON.stringify(scenario)};
      window.fixtureTrace = { kernels: 0, stops: 0, spawns: 0 };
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
        window.fixtureTrace.kernels++;
        if (scenario === 'delayed-boot')
          await new Promise(resolve => { window.releaseFixtureKernel = resolve; });
        return {
          transport: 'fabricated',
          async exec() {
            if (scenario === 'boot') throw new Error('fixture readiness failed');
            return { exitCode: 0 };
          },
          async mount() { return { async unmount() {
            if (scenario === 'unmount') throw new Error('fixture unmount failed');
          } }; },
          async spawn() {
            window.fixtureTrace.spawns++;
            const stream = () => new ReadableStream({
              start(controller) { if (scenario !== 'cancel') controller.close(); }
            });
            return {
              pid: 7, stdin: { async close() {} }, stdout: stream(), stderr: stream(),
              ended: Promise.resolve({ type: 'exit', code: scenario === 'run' ? 1 : 0 }),
            };
          },
          async stop() {
            window.fixtureTrace.stops++;
            throw new Error('fixture stop failed');
          },
        };
      }`,
  }))
  await page.goto('/playwright/gallery/index.html')
  await page.evaluate(async () => {
    (window as any).fixtureApi = await import(new URL('/src/unkernelExecution.ts', location.href).href)
  })
}

async function nextBootIsBlocked(page: Page) {
  return page.evaluate(async () => {
    const api = (window as any).fixtureApi
    const nextRun = await api.runLocalCode('console.log("must not run")')
    let preparationError = ''
    try { await api.prepareLocalKernel('chromium') } catch (error) { preparationError = String(error) }
    return { nextRun, preparationError, trace: (window as any).fixtureTrace }
  })
}

for (const scenario of ['run', 'unmount']) {
  test(`unconfirmed stop after ${scenario} failure blocks every later boot`, async ({ page }) => {
    await fixture(page, scenario)
    const failed = await page.evaluate(() => (window as any).fixtureApi.runLocalCode(''))
    expect(failed.success).toBe(false)
    expect(failed.error).toContain('fixture stop failed')
    const result = await nextBootIsBlocked(page)
    expect(result.nextRun.success).toBe(false)
    expect(result.preparationError).toContain('fixture stop failed')
    expect(result.trace).toEqual({ kernels: 1, stops: 1, spawns: 1 })
  })
}

test('unconfirmed boot cleanup blocks a new worker', async ({ page }) => {
  await fixture(page, 'boot')
  const error = await page.evaluate(async () => {
    try { await (window as any).fixtureApi.prepareLocalKernel('chromium') }
    catch (error) { return String(error) }
  })
  expect(error).toContain('fixture stop failed')
  const result = await nextBootIsBlocked(page)
  expect(result.nextRun.success).toBe(false)
  expect(result.preparationError).toContain('fixture stop failed')
  expect(result.trace).toEqual({ kernels: 1, stops: 1, spawns: 0 })
})

test('unconfirmed Cancel cleanup blocks a new worker', async ({ page }) => {
  await fixture(page, 'cancel')
  await page.evaluate(() => {
    (window as any).fixtureRun = (window as any).fixtureApi.runLocalCode('')
  })
  await page.waitForFunction(() => (window as any).fixtureTrace?.spawns === 1)
  const failed = await page.evaluate(async () => {
    (window as any).fixtureApi.cancelLocalExecution()
    return (window as any).fixtureRun
  })
  expect(failed.success).toBe(false)
  const result = await nextBootIsBlocked(page)
  expect(result.nextRun.success).toBe(false)
  expect(result.preparationError).toContain('fixture stop failed')
  expect(result.trace).toEqual({ kernels: 1, stops: 1, spawns: 1 })
})

test('Reset during delayed boot retains stop failure without waiting for its own barrier', async ({ page }) => {
  await fixture(page, 'delayed-boot')
  await page.evaluate(() => {
    (window as any).fixturePreparation = (window as any).fixtureApi.prepareLocalKernel('chromium')
      .then(() => '', (error: unknown) => String(error))
  })
  await page.waitForFunction(() => typeof (window as any).releaseFixtureKernel === 'function')
  const resetError = await page.evaluate(async () => {
    const reset = (window as any).fixtureApi.resetLocalKernel()
      .then(() => '', (error: unknown) => String(error))
    ;(window as any).releaseFixtureKernel()
    return reset
  })
  expect(resetError).toContain('fixture stop failed')
  const result = await nextBootIsBlocked(page)
  expect(result.nextRun.success).toBe(false)
  expect(result.preparationError).toContain('fixture stop failed')
  expect(result.trace).toEqual({ kernels: 1, stops: 1, spawns: 0 })
})
