import { readFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf-8')) as {
  version: string
}
const changelogRaw = readFileSync(resolve('CHANGELOG.md'), 'utf-8')

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      externalizeDeps: {
        // Bundle pure-ESM electron-store into the CommonJS main bundle
        exclude: ['electron-store']
      }
    }
  },
  preload: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    define: {
      __APP_VERSION__: JSON.stringify(packageJson.version),
      __CHANGELOG_RAW__: JSON.stringify(changelogRaw)
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared'),
        paper: resolve('node_modules/paper/dist/paper-core.js')
      }
    },
    build: {
      minify: 'oxc',
      rolldownOptions: {
        output: {
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [
              {
                name: 'vendor-zrender',
                test: /node_modules[\\/]zrender[\\/]/
              },
              {
                name: 'vendor-echarts',
                test: /node_modules[\\/]echarts[\\/]/
              },
              {
                name: 'vendor-paper',
                test: /node_modules[\\/]paper[\\/]/
              },
              {
                name: 'vendor-react',
                test: /node_modules[\\/](?:react|react-dom|react-router(?:-dom)?)[\\/]/
              },
              {
                name: 'vendor-redux',
                test: /node_modules[\\/](?:@reduxjs[\\/]toolkit|react-redux|immer)[\\/]/
              }
            ]
          }
        }
      }
    },
    plugins: [
      react(),
      {
        name: 'dev-csp-hmr',
        apply: 'serve',
        transformIndexHtml(html) {
          return html
            .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
            .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*")
        }
      }
    ]
  }
})
