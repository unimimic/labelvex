import { net, protocol } from 'electron'
import { pathToFileURL } from 'url'
import { pathAccessGuard } from './pathAccessGuard'

export const MEDIA_PROTOCOL_SCHEME = 'labelvex-media'

let protocolRegistered = false

export function resetMediaProtocolForTest(): void {
  protocolRegistered = false
}

export function buildMediaProtocolUrl(filePath: string): string {
  return `${MEDIA_PROTOCOL_SCHEME}://local?path=${encodeURIComponent(filePath)}`
}

export function registerMediaProtocolPrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: false,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

export function registerMediaProtocolHandler(): void {
  if (protocolRegistered) {
    return
  }
  protocolRegistered = true

  protocol.handle(MEDIA_PROTOCOL_SCHEME, async (request) => {
    try {
      if (request.method !== 'GET') {
        return new Response('Method Not Allowed', { status: 405 })
      }
      const parsed = new URL(request.url)
      if (parsed.hostname !== 'local') {
        return new Response('Forbidden', { status: 403 })
      }
      const requestedPath = parsed.searchParams.get('path')
      if (!requestedPath) {
        return new Response('Forbidden', { status: 403 })
      }

      const realImagePath = await pathAccessGuard.resolveAuthorizedWorkspaceImage(requestedPath)
      if (!realImagePath) {
        return new Response('Forbidden', { status: 403 })
      }

      const upstream = await net.fetch(pathToFileURL(realImagePath).toString())
      const headers = new Headers(upstream.headers)
      headers.set('X-Content-Type-Options', 'nosniff')
      headers.set('Cache-Control', 'private, no-store')
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers
      })
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  })
}
