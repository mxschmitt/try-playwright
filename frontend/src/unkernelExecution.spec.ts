import { test, expect } from '@playwright/test'

test('browser configuration accepts bounded same-origin assets and an optional relay', async ({ page }) => {
  await page.goto('/playwright/gallery/index.html')
  const result = await page.evaluate(async () => {
    const { validateConfig } = await import(new URL('/src/unkernelExecution.ts', location.href).href)
    return {
      defaults: validateConfig({}),
      custom: validateConfig({
        sdk: '/assets/web.mjs', images: { chromium: '/assets/browser.erofs' },
        memoryMiB: 512, cpus: 1, timeoutMs: 1000, wisp: 'ws://127.0.0.1:8080/wisp/',
      }),
    }
  })
  expect(result.defaults.sdk).toBe('http://localhost:3100/unkernel/sdk/web.mjs')
  expect(result.defaults.images.chromium).toBe('http://localhost:3100/unkernel/chromium.erofs')
  expect(result.defaults.wisp).toBeUndefined()
  expect(result.custom).toMatchObject({ memoryMiB: 512, cpus: 1, timeoutMs: 1000, wisp: 'ws://127.0.0.1:8080/wisp/' })
})

test('browser configuration refuses remote code, unsupported options and unbounded resources', async ({ page }) => {
  await page.goto('/playwright/gallery/index.html')
  const accepted = await page.evaluate(async () => {
    const { validateConfig } = await import(new URL('/src/unkernelExecution.ts', location.href).href)
    return [
      null, [], { diagnostics: true }, { sdk: 'https://other.example/web.mjs' },
      { sdk: '/sdk.mjs?token=secret' }, { images: { chromium: 'https://other.example/image.erofs' } },
      { images: { firefox: '/firefox.erofs' } }, { images: [] },
      { memoryMiB: 4097 }, { memoryMiB: 0 }, { cpus: 1.5 }, { cpus: 9 },
      { timeoutMs: 180001 }, { timeoutMs: 0 }, { nodePath: 'relative' },
      { browsersPath: '/opt/\ninvalid' }, { wisp: 'ws://public.example/wisp/' },
      { wisp: 'wss://user:password@relay.example/wisp/' },
      { wisp: 'wss://relay.example/wisp/?token=secret' },
    ].map(value => {
      try { validateConfig(value); return true } catch { return false }
    })
  })
  expect(accepted).toEqual(accepted.map(() => false))
})

test('work quotas reject sparse allocation, oversize truncation and symlinks before delegation', async ({ page }) => {
  await page.goto('/playwright/gallery/index.html')
  const result = await page.evaluate(async () => {
    const { createWorkFs } = await import(new URL('/src/localWork.ts', location.href).href)
    let allocations = 0
    const file = {
      getattr: () => ({ size: 0 }),
      write: () => { allocations++ },
      setattr: () => { allocations++ },
    }
    class MemoryFs {
      open() { return file }
      create() { return file }
      mkdir() {}
      getattr() { return { size: 0 } }
      setattr() { allocations++ }
    }
    class FsError extends Error {
      constructor(public code: string, message: string) { super(message) }
    }
    const work = createWorkFs({ MemoryFs, FsError }, 'console.log("hello")')
    const rejected = []
    for (const operation of [
      () => work.open('/a').write(20 * 1024 * 1024, new Uint8Array([1])),
      () => work.open('/a').write(-1, new Uint8Array([1])),
      () => work.open('/a').setattr({ size: 21 * 1024 * 1024 }),
      () => work.setattr('/a', { size: Number.MAX_SAFE_INTEGER }),
      () => work.symlink('/outside', '/a'),
    ]) {
      try { operation(); rejected.push(false) } catch { rejected.push(true) }
    }
    return { rejected, allocations }
  })
  expect(result).toEqual({ rejected: [true, true, true, true, true], allocations: 0 })
})

test('server mode remains the default and does not prepare a guest', async ({ mount, page }) => {
  let guestRequests = 0
  await page.route('**/unkernel/**', async route => {
    guestRequests++
    await route.abort()
  })
  await mount('try-playwright-frontend/components/App/index/Desktop')
  await expect(page.getByRole('combobox', { name: 'Execution location' })).toContainText('Server')
  await expect(page.getByRole('button', { name: 'Reset Linux' })).toHaveCount(0)
  expect(guestRequests).toBe(0)
})
