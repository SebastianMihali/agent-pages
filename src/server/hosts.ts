import type { AppConfig } from './config'
import { generatedSiteHostLabel, siteSubdomainProblem } from '../shared/site-subdomain'

type Handler = (request: Request) => Response | Promise<Response>

/** A content host label is either a generated site identity or a chosen site subdomain. */
function isSiteHostLabel(label: string) {
  return generatedSiteHostLabel.test(label) || siteSubdomainProblem(label) === null
}

export function createHostHandler(config: AppConfig, handlers: {
  app: Handler
  content: (request: Request, hostLabel: string) => Response | Promise<Response>
  ready: () => boolean
}): Handler {
  return (request) => {
    const url = new URL(request.url)
    // Some Fetch adapters construct the URL from forwarded headers. They must
    // agree with the original Host; only the configured proxy may preserve it.
    const host = request.headers.get('host')
    if (host !== null && host.toLowerCase() !== url.host) {
      return new Response('Not found', { status: 404 })
    }
    if (url.host === config.appAuthority || url.host === `127.0.0.1:${config.port}`) {
      if (request.method === 'GET' && (url.pathname === '/health/live' || url.pathname === '/health/ready')) {
        const ready = url.pathname === '/health/live' || handlers.ready()
        return Response.json({ status: ready ? 'ok' : 'unavailable' }, {
          status: ready ? 200 : 503,
          headers: { 'cache-control': 'no-store' },
        })
      }
    }
    const port = config.contentPort ? `:${config.contentPort}` : ''
    if (url.host === config.appAuthority) return handlers.app(request)
    const suffix = `.${config.contentBaseDomain}${port}`
    if (url.host.endsWith(suffix)) {
      const label = url.host.slice(0, -suffix.length)
      if (isSiteHostLabel(label)) return handlers.content(request, label)
    }
    return new Response('Not found', { status: 404 })
  }
}

/** The content base origin; every site origin is one label under it. */
export function contentOrigin(config: AppConfig) {
  return `${config.secureCookies ? 'https' : 'http'}://${config.contentBaseDomain}${config.contentPort ? `:${config.contentPort}` : ''}`
}

/** The origin for a site host label: the site's subdomain when it has one, otherwise its identity. */
export function siteOrigin(config: AppConfig, hostLabel: string) {
  if (!isSiteHostLabel(hostLabel)) throw new Error('Invalid site host label')
  const base = new URL(contentOrigin(config))
  return `${base.protocol}//${hostLabel}.${base.host}`
}
