import { test, expect, type Page } from '@playwright/test'

async function currentCode(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as any).monacoEditorModel?.getValue() ?? null)
}

async function editCode(page: Page, code: string) {
  await page.waitForFunction(() => Boolean((window as any).monacoEditorModel))
  await page.evaluate(value => (window as any).monacoEditorModel.setValue(value), code)
  await expect.poll(() => currentCode(page)).toBe(code)
}

async function switchMode(page: Page, local: boolean) {
  await page.getByRole('combobox', { name: 'Execution location' }).click()
  await page.getByRole('option', { name: local ? /This browser/ : 'Server', exact: !local }).click()
  await expect(page.getByRole('combobox', { name: 'Execution location' }))
    .toContainText(local ? 'This browser' : 'Server')
}

async function mountApp(page: Page) {
  await page.evaluate(() => window.mount({
    story: 'try-playwright-frontend/components/App/index/Desktop',
  }))
}

test.beforeEach(async ({ page }) => {
  // Exercise the real App/provider/editor without starting a Linux guest.
  await page.route('**/unkernel/config.json', route => route.fulfill({
    status: 503, contentType: 'application/json', body: '{}',
  }))
  await page.goto('/playwright/gallery/index.html')
  await page.evaluate(() => {
    localStorage.clear()
    history.replaceState(null, '', location.pathname)
  })
})

test('mode switches retain separate drafts and the server language', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem('language', 'python')
    localStorage.setItem('code', 'print("saved server draft")')
  })
  await mountApp(page)
  await expect.poll(() => currentCode(page)).toBe('print("saved server draft")')
  await editCode(page, 'print("edited server draft")')
  await switchMode(page, true)
  await expect.poll(() => currentCode(page)).not.toBe('print("edited server draft")')
  await editCode(page, 'console.log("edited local draft")')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code:unkernel')))
    .toBe('console.log("edited local draft")')
  expect(await page.evaluate(() => localStorage.getItem('code'))).toBe('print("edited server draft")')

  await switchMode(page, false)
  await expect.poll(() => currentCode(page)).toBe('print("edited server draft")')
  await expect(page.locator('[role="combobox"]').filter({ hasText: 'Python' })).toBeVisible()
  await switchMode(page, true)
  await expect.poll(() => currentCode(page)).toBe('console.log("edited local draft")')
})

test('a late shared-code reply cannot replace a draft in the other mode', async ({ page }) => {
  await page.evaluate(() => {
    const url = new URL(location.href)
    url.searchParams.set('s', 'delayed-shared-code')
    history.replaceState(null, '', url)
  })
  let finishShare!: () => Promise<void>
  let onRequest!: () => void
  const requested = new Promise<void>(resolve => { onRequest = resolve })
  await page.route('**/service/control/share/get/delayed-shared-code', async route => {
    finishShare = () => route.fulfill({
      contentType: 'text/plain', body: 'console.log("late server share")',
    })
    onRequest()
  })
  await mountApp(page)
  await requested
  await switchMode(page, true)
  await editCode(page, 'console.log("new local edit")')
  await finishShare()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code:unkernel')))
    .toBe('console.log("new local edit")')
  await expect.poll(() => currentCode(page)).toBe('console.log("new local edit")')
})

test('a late shared-code reply cannot replace a newer edit in the same mode', async ({ page }) => {
  await page.evaluate(() => {
    const url = new URL(location.href)
    url.searchParams.set('s', 'edited-before-share')
    history.replaceState(null, '', url)
  })
  let finishShare!: () => Promise<void>
  let onRequest!: () => void
  const requested = new Promise<void>(resolve => { onRequest = resolve })
  await page.route('**/service/control/share/get/edited-before-share', async route => {
    finishShare = () => route.fulfill({
      contentType: 'text/plain', body: 'console.log("older shared code")',
    })
    onRequest()
  })
  await mountApp(page)
  await requested
  await editCode(page, 'console.log("newer user edit")')
  await finishShare()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code')))
    .toBe('console.log("newer user edit")')
  await expect.poll(() => currentCode(page)).toBe('console.log("newer user edit")')
})


test('browser examples do not load server shares from the URL', async ({ page }) => {
  const serviceRequests: string[] = []
  await page.route('**/service/**', async route => {
    serviceRequests.push(route.request().url())
    await route.abort()
  })
  await page.evaluate(() => history.replaceState(null, '', `${location.pathname}?execution=unkernel&s=server-share`))
  await mountApp(page)
  await page.getByRole('button', { name: 'Show Examples', exact: true }).click()
  await expect(page.getByText('Chromium: offline page', { exact: true })).toBeVisible()
  expect(serviceRequests).toEqual([])
})

test('a pending Share cannot replace the browser-mode URL after switching', async ({ page }) => {
  let finishShare!: () => Promise<void>
  let onRequest!: () => void
  const requested = new Promise<void>(resolve => { onRequest = resolve })
  await page.route('**/service/control/share/create', async route => {
    finishShare = () => route.fulfill({ json: { key: 'old-server-share' } })
    onRequest()
  })
  await mountApp(page)
  await editCode(page, 'console.log("custom server draft to share")')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await requested
  await switchMode(page, true)
  await finishShare()
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  expect(new URL(page.url()).searchParams.get('execution')).toBe('unkernel')
  expect(new URL(page.url()).searchParams.has('s')).toBe(false)
})
