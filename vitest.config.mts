import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

const packageJson = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf-8')) as {
  version: string
}
const changelogRaw = readFileSync(resolve(rootDir, 'CHANGELOG.md'), 'utf-8')

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __CHANGELOG_RAW__: JSON.stringify(changelogRaw)
  },
  plugins: [react()],
  resolve: {
    alias: {
      '@renderer': resolve(rootDir, 'src/renderer/src'),
      '@shared': resolve(rootDir, 'src/shared'),
      paper: resolve(rootDir, 'node_modules/paper/dist/paper-core.js')
    }
  },
  test: {
    include: ['tests/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['tests/e2e/**'],
    setupFiles: ['tests/setup-canvas-stub.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts', 'src/shared/contracts.ts', 'src/renderer/src/components/ui/**'],
      thresholds: {
        lines: 75,
        statements: 75,
        functions: 75,
        branches: 60
      }
    }
  }
})
