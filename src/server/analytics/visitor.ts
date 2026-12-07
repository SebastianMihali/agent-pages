import { isIP } from 'node:net'
import Bowser from 'bowser'
import { isbot } from 'isbot'

/** Why a content response is not counted. Exported for tests and documentation. */
export type SkipReason = 'method' | 'not-document' | 'prefetch' | 'opt-out' | 'bot'

/**
 * Decide whether a response is a countable page view: a top-level GET navigation by a person
 * who has not asked not to be tracked. Every check uses headers the browser sends anyway.
 */
export function skipReason(request: Request): SkipReason | null {
  const headers = request.headers
  if (request.method !== 'GET') return 'method'
  // Fetch Metadata is absent from older clients; when present it must describe a document navigation.
  const destination = headers.get('sec-fetch-dest')
  if (destination !== null && destination !== 'document') return 'not-document'
  const mode = headers.get('sec-fetch-mode')
  if (mode !== null && mode !== 'navigate') return 'not-document'
  const purpose = [headers.get('sec-purpose'), headers.get('purpose'), headers.get('x-purpose'), headers.get('x-moz')]
    .filter((value) => value !== null).join(',').toLowerCase()
  if (/prefetch|prerender|preview/.test(purpose)) return 'prefetch'
  if (headers.get('dnt') === '1' || headers.get('sec-gpc') === '1') return 'opt-out'
  const agent = headers.get('user-agent')?.trim() ?? ''
  if (!agent || isbot(agent)) return 'bot'
  return null
}

/**
 * Read the visitor address from the configured proxy header. X-Forwarded-For lists every hop,
 * and only the last entry was appended by the trusted proxy; earlier entries are client-controlled.
 */
export function clientAddress(headers: Headers, headerName: string): string {
  const raw = headers.get(headerName)
  if (!raw) return ''
  const candidate = (headerName === 'x-forwarded-for' ? raw.split(',').at(-1)! : raw).trim()
  const unwrapped = candidate.startsWith('[') ? candidate.slice(1, candidate.indexOf(']')) : candidate
  if (isIP(unwrapped)) return unwrapped
  // IPv4 with a port, as some proxies send it.
  const withoutPort = unwrapped.replace(/:\d+$/, '')
  return isIP(withoutPort) === 4 ? withoutPort : ''
}

/** The referring host without `www.`, or null for same-site, missing or non-web referrers. */
export function referrerHost(headers: Headers, siteHost: string): string | null {
  const referrer = headers.get('referer')
  if (!referrer) return null
  let url: URL
  try { url = new URL(referrer) } catch { return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase()
  if (!host || host === siteHost.toLowerCase()) return null
  return host.startsWith('www.') ? host.slice(4) : host
}

/** The primary language subtag of the visitor's first preference, such as `it` or `en`. */
export function primaryLanguage(headers: Headers): string | null {
  const first = headers.get('accept-language')?.split(',')[0]?.split(';')[0]?.trim().toLowerCase()
  const language = first?.split('-')[0]
  return language && /^[a-z]{2,3}$/.test(language) ? language : null
}

export type Software = { browser: string | null; os: string | null; device: string | null }

/** Browser and OS family names without versions, and the device class. */
export function software(userAgent: string): Software {
  const parser = Bowser.getParser(userAgent)
  const clean = (value: string) => value.trim().slice(0, 64) || null
  return { browser: clean(parser.getBrowserName()), os: clean(parser.getOSName()), device: clean(parser.getPlatformType()) }
}
