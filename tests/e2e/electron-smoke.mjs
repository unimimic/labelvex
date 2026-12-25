import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const mainEntry = path.join(repoRoot, 'out', 'main', 'index.js')

async function runSmokeTest() {
  const electronBinary = require('electron')
  const args = [mainEntry]
  if (process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage')
  }

  const app = await electron.launch({
    executablePath: electronBinary,
    args,
    env: {
      ...process.env,
      NODE_ENV: 'production'
    }
  })

  const pageErrors = []
  try {
    const window = await app.firstWindow()
    window.on('pageerror', (err) => {
      pageErrors.push(err.message)
    })

    await window.waitForLoadState('domcontentloaded')

    // 1. Verify window title and rendered shell
    const title = await window.title()
    assert.equal(title, 'LabelVex', `Expected window title "LabelVex", got "${title}"`)
    await window.getByText('LabelVex').waitFor({ state: 'visible', timeout: 10000 })

    // 2. Verify sandboxed preload isolation (window.api exposed, legacy window.electron absent)
    const preloadSurface = await window.evaluate(() => ({
      hasApi: typeof window.api === 'object' && window.api !== null,
      hasGetSaveSetting: typeof window.api?.getSaveSetting === 'function',
      hasReportLog: typeof window.api?.reportLog === 'function',
      hasLegacyElectron: typeof window.electron !== 'undefined',
      hasNodeRequire: typeof window.require !== 'undefined'
    }))
    assert.equal(preloadSurface.hasApi, true, 'window.api must be exposed by preload')
    assert.equal(preloadSurface.hasGetSaveSetting, true, 'window.api.getSaveSetting must exist')
    assert.equal(preloadSurface.hasReportLog, true, 'window.api.reportLog must exist')
    assert.equal(preloadSurface.hasLegacyElectron, false, 'window.electron must not be leaked')
    assert.equal(preloadSurface.hasNodeRequire, false, 'Node require must not exist in sandbox')

    // 3. Verify lazy-loaded route navigation works without crashing
    await window.locator('a[href="#/export"]').click()
    await window
      .getByText('Export', { exact: false })
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })

    await window.locator('a[href="#/analysis"]').click()
    await window
      .getByText('選擇資料夾', { exact: false })
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })

    await window.locator('a[href="#/"]').click()
    await window.getByText('LabelVex').waitFor({ state: 'visible', timeout: 10000 })

    // 4. Verify zero uncaught renderer exceptions and no ErrorBoundary fallback
    const hasCrashFallback = await window.getByText('發生未預期的介面錯誤').isVisible()
    assert.equal(hasCrashFallback, false, 'ErrorBoundary fallback must not be visible')
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)

    console.log(
      'Playwright Electron smoke test passed (launch, sandboxed preload, route navigation, clean shutdown).'
    )
  } finally {
    await app.close()
  }
}

runSmokeTest().catch((error) => {
  console.error('Playwright Electron smoke test failed:', error)
  process.exit(1)
})
