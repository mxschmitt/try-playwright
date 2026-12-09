import { test, expect, type Page } from '@playwright/test'
import { CodeLanguage } from '../constants'

// Use the real fetch/EventSource boundary in an unmounted gallery. No server
// execution, emulator SDK, Linux instance or guest browser is needed.
async function forbidGuestLoading(page: Page): Promise<string[]> {
  const requests: string[] = []
  // Expected service routes are installed afterwards. An unexpected path
  // must fail locally instead of reaching the dev server's production proxy.
  await page.route('**/service/**', route => route.abort())
  await page.route(url =>
    url.pathname.startsWith('/unkernel/') ||
    url.pathname === '/src/unkernelExecution.ts' ||
    url.pathname === '/src/browserSession.ts',
  async route => {
    requests.push(new URL(route.request().url()).pathname)
    await route.abort()
  })
  return requests
}

async function runServer(page: Page) {
  return page.evaluate(async () => {
    const { getExecutionBackend } = await import(new URL('/src/execution/index.ts', location.href).href)
    return getExecutionBackend('server').run({
      code: 'console.log("execution boundary")',
      language: 'javascript',
      token: 'fixture-token',
    })
  })
}

test('explicit server execution wins over the browser URL and preserves the request contract', async ({ page }) => {
  const guestRequests = await forbidGuestLoading(page)
  const requests: Array<{ method: string, headers: Record<string, string>, body: unknown }> = []
  const response = { success: true, output: 'server result', version: 'fixture-version', files: [] }
  await page.route('**/service/control/run', async route => {
    const request = route.request()
    requests.push({ method: request.method(), headers: request.headers(), body: request.postDataJSON() })
    await route.fulfill({ json: response })
  })
  await page.goto('/playwright/gallery/index.html?execution=unkernel')
  const result = await page.evaluate(async () => {
    window.__TRY_PLAYWRIGHT_TEST_ID__ = 'execution-boundary-test'
    const { getExecutionBackend } = await import(new URL('/src/execution/index.ts', location.href).href)
    return getExecutionBackend('server').run({
      code: 'test("kept as written", async () => {})',
      language: 'playwright-test',
      token: 'caller-turnstile-token',
    })
  })
  expect(result).toEqual(response)
  expect(requests).toHaveLength(1)
  expect(requests[0].method).toBe('POST')
  expect(requests[0].headers).toMatchObject({
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-test-id': 'execution-boundary-test',
  })
  expect(requests[0].body).toEqual({
    code: 'test("kept as written", async () => {})',
    language: 'javascript',
    token: 'caller-turnstile-token',
  })
  expect(guestRequests).toEqual([])
})

for (const scenario of [
  {
    name: 'rate limiting',
    status: 429,
    contentType: 'text/plain',
    body: 'untrusted rate-limit body',
    expected: { error: 'You are rate limited, please try again in a few minutes.' },
  },
  {
    name: 'JSON application errors',
    status: 422,
    contentType: 'application/json',
    body: JSON.stringify({ success: false, error: 'fixture code was rejected', output: 'diagnostic' }),
    expected: { success: false, error: 'fixture code was rejected', output: 'diagnostic' },
  },
  {
    name: 'non-JSON service errors',
    status: 503,
    contentType: 'text/plain',
    body: 'internal service detail must not replace the existing friendly error',
    expected: { error: 'Execution was not successful, please try again in a few minutes.' },
  },
  {
    name: 'accepted responses without a run identifier',
    status: 202,
    contentType: 'application/json',
    body: '{}',
    expected: { error: 'Execution was not successful, please try again in a few minutes.' },
  },
]) {
  test(`server execution preserves ${scenario.name}`, async ({ page }) => {
    const guestRequests = await forbidGuestLoading(page)
    const unexpectedWatchRequests: string[] = []
    await page.route('**/service/control/run/**', async route => {
      unexpectedWatchRequests.push(route.request().url())
      await route.abort()
    })
    await page.route('**/service/control/run', route => route.fulfill({
      status: scenario.status,
      contentType: scenario.contentType,
      body: scenario.body,
    }))
    await page.goto('/playwright/gallery/index.html?execution=unkernel')
    expect(await runServer(page)).toEqual(scenario.expected)
    expect(unexpectedWatchRequests).toEqual([])
    expect(guestRequests).toEqual([])
  })
}

for (const finalOutput of [undefined, 'authoritative final output']) {
  test(`server SSE streams logs and ${finalOutput === undefined ? 'retains accumulated output' : 'preserves final output'}`, async ({ page }) => {
    const guestRequests = await forbidGuestLoading(page)
    const id = 'run with / and ? characters'
    const watchPath = `/service/control/run/${encodeURIComponent(id)}/log-watch`
    const watchRequests: Array<{ path: string, method: string }> = []
    await page.route('**/service/control/run', route => route.fulfill({
      status: 202,
      json: { id },
    }))
    await page.route(url => url.pathname === watchPath, async route => {
      watchRequests.push({ path: new URL(route.request().url()).pathname, method: route.request().method() })
      await route.fulfill({
        contentType: 'text/event-stream',
        headers: { 'Cache-Control': 'no-cache' },
        body: [
          'event: log',
          'data: {"line":"first line"}',
          '',
          'event: log',
          'data: {"line":"second line"}',
          '',
          'event: done',
          `data: ${JSON.stringify({ success: true, version: 'stream-version', output: finalOutput, files: [] })}`,
          '',
          '',
        ].join('\n'),
      })
    })
    await page.goto('/playwright/gallery/index.html?execution=unkernel')
    const result = await page.evaluate(async () => {
      const { getExecutionBackend } = await import(new URL('/src/execution/index.ts', location.href).href)
      const updates: unknown[] = []
      const response = await getExecutionBackend('server').run({
        code: 'console.log("stream")', language: 'javascript', token: 'stream-token',
      }, (update: unknown) => updates.push(update))
      return { response, updates }
    })
    expect(result.updates).toEqual([{ output: 'first line' }, { output: 'first line\nsecond line' }])
    expect(result.response).toEqual({
      success: true,
      version: 'stream-version',
      output: finalOutput ?? 'first line\nsecond line',
      files: [],
    })
    expect(watchRequests).toEqual([{ path: watchPath, method: 'GET' }])
    expect(guestRequests).toEqual([])
  })
}

test('server SSE failure rejects instead of leaving execution pending', async ({ page }) => {
  const guestRequests = await forbidGuestLoading(page)
  await page.route('**/service/control/run', route => route.fulfill({ status: 202, json: { id: 'failed-stream' } }))
  await page.route('**/service/control/run/failed-stream/log-watch', route => route.fulfill({
    status: 503, contentType: 'text/plain', body: 'stream unavailable',
  }))
  await page.goto('/playwright/gallery/index.html?execution=unkernel')
  const result = await page.evaluate(async () => {
    const { getExecutionBackend } = await import(new URL('/src/execution/index.ts', location.href).href)
    try {
      await getExecutionBackend('server').run({ code: '', language: 'javascript', token: '' })
      return { resolved: true }
    } catch (error) {
      return { resolved: false, error: String(error) }
    }
  })
  expect(result).toEqual({ resolved: false, error: 'Error: log watch failed' })
  expect(guestRequests).toEqual([])
})

test('unsupported browser languages fail before loading the runtime, SDK, assets or server', async ({ page }) => {
  const guestRequests = await forbidGuestLoading(page)
  const serverRequests: string[] = []
  await page.route('**/service/**', async route => {
    serverRequests.push(route.request().url())
    await route.abort()
  })
  await page.goto('/playwright/gallery/index.html?execution=server')
  const result = await page.evaluate(async () => {
    const fetches: string[] = []
    const responses = []
    const originalFetch = window.fetch
    window.fetch = async input => {
      fetches.push(input instanceof Request ? input.url : String(input))
      throw new Error('Unsupported language must not fetch')
    }
    try {
      const { getExecutionBackend } = await import(new URL('/src/execution/index.ts', location.href).href)
      const backend = getExecutionBackend('unkernel')
      for (const language of ['python', 'java', 'csharp', 'playwright-test']) {
        responses.push(await backend.run({ code: 'must not execute', language, token: '' }))
      }
    } finally {
      window.fetch = originalFetch
    }
    return { responses, fetches }
  })
  expect(result.responses).toHaveLength(4)
  for (const response of result.responses) {
    expect(response.success).not.toBe(true)
    expect(response.error).toMatch(/JavaScript/i)
  }
  expect(result.fetches).toEqual([])
  expect(guestRequests).toEqual([])
  expect(serverRequests).toEqual([])
})

test('registry capabilities describe the supported paths without preparing either backend', async ({ page }) => {
  const guestRequests = await forbidGuestLoading(page)
  const serverRequests: string[] = []
  await page.route('**/service/**', async route => {
    serverRequests.push(route.request().url())
    await route.abort()
  })
  await page.goto('/playwright/gallery/index.html')
  const result = await page.evaluate(async () => {
    const { getExecutionBackend } = await import(new URL('/src/execution/index.ts', location.href).href)
    const server = getExecutionBackend('server')
    const browser = getExecutionBackend('unkernel')
    return {
      stable: server === getExecutionBackend('server') && browser === getExecutionBackend('unkernel'),
      different: server !== browser,
      ids: [server.id, browser.id],
      serverLanguages: [...server.languages],
      browserLanguages: [...browser.languages],
      sharing: [server.supportsSharing, browser.supportsSharing],
      tokens: [server.requiresToken, browser.requiresToken],
      serverHasSession: Boolean(server.session),
      browserSession: ['prepare', 'reset', 'cancel', 'dispose'].map(name => typeof browser.session?.[name]),
      examples: browser.examples,
    }
  })
  expect(result.stable).toBe(true)
  expect(result.different).toBe(true)
  expect(result.ids).toEqual(['server', 'unkernel'])
  expect(result.serverLanguages.slice().sort()).toEqual(Object.values(CodeLanguage).sort())
  expect(result.browserLanguages).toEqual([CodeLanguage.JAVASCRIPT])
  expect(new Set(result.serverLanguages).size).toBe(result.serverLanguages.length)
  expect(result.sharing).toEqual([true, false])
  expect(result.tokens).toEqual([true, false])
  expect(result.serverHasSession).toBe(false)
  expect(result.browserSession).toEqual(['function', 'function', 'function', 'function'])
  if (result.examples !== undefined) {
    expect(new Set(result.examples.map((example: { id: string }) => example.id)).size).toBe(result.examples.length)
    for (const example of result.examples) {
      expect(example.id).toBeTruthy()
      expect(example.title).toBeTruthy()
      expect(example.code).toBeTruthy()
    }
  }
  expect(guestRequests).toEqual([])
  expect(serverRequests).toEqual([])
})
