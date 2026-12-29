import { app, session, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { IPC_EVENT_CHANNELS } from '@shared/channels'
import icon from '../../resources/icon.png?asset'
import Store, { Schema } from 'electron-store'
import { initUpdate, isInstallingUpdate } from './update'
import { registerIpcHandlers } from './ipcHandlers'
import { initLogger, logger } from './logger'
import { registerMediaProtocolHandler, registerMediaProtocolPrivileges } from './mediaProtocol'

initLogger()

// Must be called synchronously before app.whenReady()
registerMediaProtocolPrivileges()

interface MySettingsSchema {
  labels: string[]
  autoSaveEmptyLabel: boolean
}

const schema: Schema<MySettingsSchema> = {
  labels: {
    type: 'array',
    default: [],
    items: {
      type: 'string'
    }
  },
  autoSaveEmptyLabel: {
    type: 'boolean',
    default: false
  }
}

const store = new Store<MySettingsSchema>({ schema, clearInvalidConfig: true })

process.on('uncaughtException', (error) => {
  logger.error('Main', 'Uncaught Exception', error)
})

process.on('unhandledRejection', (reason) => {
  logger.error('Main', 'Unhandled Rejection', reason)
})

const pendingCloseWindows = new WeakSet<BrowserWindow>()
const readyToCloseWindows = new WeakSet<BrowserWindow>()
let isAppQuitting = false

app.on('before-quit', () => {
  isAppQuitting = true
})

registerIpcHandlers({
  getSavedLabels: () => store.get('labels'),
  saveLabels: (labels) => store.set('labels', labels),
  getAppPreferences: () => ({
    autoSaveEmptyLabel: Boolean(store.get('autoSaveEmptyLabel'))
  }),
  saveAppPreferences: (prefs) => {
    if (typeof prefs.autoSaveEmptyLabel === 'boolean') {
      store.set('autoSaveEmptyLabel', prefs.autoSaveEmptyLabel)
    }
  },
  onAppCloseReady: (win) => {
    if (pendingCloseWindows.has(win)) {
      readyToCloseWindows.add(win)
      win.close()
    }
  }
})

function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  // Flush unsaved annotations in renderer before allowing window close (with 3s fallback timeout)
  mainWindow.on('close', (event) => {
    if (
      isInstallingUpdate() ||
      readyToCloseWindows.has(mainWindow) ||
      mainWindow.webContents.isDestroyed()
    ) {
      return
    }
    event.preventDefault()
    if (pendingCloseWindows.has(mainWindow)) {
      return
    }
    pendingCloseWindows.add(mainWindow)
    mainWindow.webContents.send(IPC_EVENT_CHANNELS.APP_BEFORE_CLOSE)
    setTimeout(() => {
      if (!mainWindow.isDestroyed() && !readyToCloseWindows.has(mainWindow)) {
        readyToCloseWindows.add(mainWindow)
        mainWindow.close()
      }
    }, 3000)
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isSafeExternalUrl(details.url)) {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  // Prevent unexpected navigation away from the app shell (e.g. dropped files or links)
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      try {
        const devOrigin = new URL(process.env['ELECTRON_RENDERER_URL']).origin
        if (new URL(navigationUrl).origin === devOrigin) {
          return
        }
      } catch {
        // Deny malformed URLs
      }
    }
    event.preventDefault()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.labelvex.app')

  // Deny all browser permission requests (camera, microphone, geolocation, notifications, etc.)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })

  // Enforce frame-ancestors and defense-in-depth CSP response header on HTTP(S) responses
  const responseCsp = is.dev
    ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: labelvex-media:; font-src 'self' data:; connect-src 'self' ws://localhost:* http://localhost:*; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: labelvex-media:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'"

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [responseCsp]
      }
    })
  })

  registerMediaProtocolHandler()

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  createWindow()

  // Defer auto-updater network check until after initial window startup
  setTimeout(() => {
    initUpdate()
  }, 3000)

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (isAppQuitting || process.platform !== 'darwin') {
    app.quit()
  }
})
