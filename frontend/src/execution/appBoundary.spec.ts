import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

test('App keeps execution implementations behind the React facade', () => {
  const source = readFileSync(path.resolve(__dirname, '../components/App/index.tsx'), 'utf8')
  // App is the shell: concrete implementation details also stay out of comments.
  const imports = [...source.matchAll(
    /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"`]([^'"`]+)['"`]/g,
  )].map(match => match[1])
  const executionImports = imports.filter(module => /(?:^|\/)execution(?:\/|$)/.test(module))
  expect([...new Set(executionImports)]).toEqual(['../../execution/react'])
  expect(imports.filter(module => /\/(?:browser|server|runtime|presentation)(?:\/|$)/.test(module)))
    .toEqual([])
  expect(source).not.toMatch(/unkernel|kernel|linux|chromium|firefox|webkit/i)
  expect(source).not.toMatch(/\b(?:LocalProgress|browserSession|browserBackend|serverBackend|LOCAL_ONLY)\b/)
  expect(source).not.toMatch(/(['"`])(?:server|local|browser|unkernel)\1/)
})
