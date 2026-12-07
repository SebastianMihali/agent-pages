import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AppConfig } from './config'
import type { SiteModule } from './sites'
import type { Access } from './access'
import type { Analytics } from './analytics'
import type { Privacy } from './privacy'
import { settingsUpdateSchema, type Settings } from './settings'
import type { SiteView } from './sites'
import { localReturnPath } from './access'
import { readBody, readJson } from './body'
import { DomainError, errorResponse, requireOrigin } from './errors'
import { exportResponse } from './site-export'
import { contentOrigin } from './hosts'
import { siteInputSchemas } from './site-input'
import { cookieNames, json, parseInput, readCookie, type Auth } from './web-auth'
import { editorByteLimit, readWebFile } from './web-file'
import { fileLanguage } from '../shared/site-file'
import { readMultipart } from './multipart'

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
function postForm(action: string, fields: Record<string, string>) {
  const nonce = randomBytes(24).toString('base64')
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Open site · Agent Pages</title><body><p>Opening the private site…</p><form method="post" action="${escape(action)}">${Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('')}<button type="submit">Open site</button></form><script nonce="${nonce}">document.forms[0].submit()</script></body></html>`
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    // Form navigations need a non-null Origin for the exact-origin CSRF check.
    // Only the origin is disclosed; tickets stay exclusively in the POST body.
    'referrer-policy': 'origin', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${action}; base-uri 'none'; frame-ancestors 'none'`,
  } })
}

export function createSitesWebHandler(config: AppConfig, auth: Auth, sites: SiteModule, access: Access,
  owner: Readonly<{ settings: Settings; privacy: Privacy }>, analytics?: Analytics) {
  const schemas = siteInputSchemas(config)
  const deletion = schemas.delete.extend({ csrfToken: z.string().max(128) })
  const fileDeletion = schemas.deleteFiles.extend({ csrfToken: z.string().max(128) })
  const visibility = schemas.visibility.extend({ csrfToken: z.string().max(128) })
  const expiration = schemas.expiration.extend({ csrfToken: z.string().max(128) })
  const analyticsToggle = schemas.analytics.extend({ csrfToken: z.string().max(128) })
  const subdomain = schemas.subdomain.extend({ csrfToken: z.string().max(128) })
  const restore = schemas.restore.extend({ csrfToken: z.string().max(128) })
  const fileRead = schemas.read.extend({ mode: z.enum(['download', 'preview']).optional() })
    .refine((input) => !input.revisionId || input.mode !== undefined)
  const fileWrite = schemas.delete.extend({ csrfToken: z.string().max(128), path: z.string().min(1).max(512), content: z.string() })
  const settingsChange = settingsUpdateSchema.extend({ csrfToken: z.string().max(128) })
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url)
    const web = /^\/web\/sites(?:\/([a-f0-9]{32})(?:\/(file|files|files\/delete|visibility|expiration|analytics|subdomain|export|revisions|restore|stats))?)?$/.exec(url.pathname)
    const overview = url.pathname === '/web/overview'
    const stats = analytics && (url.pathname === '/web/stats' || web?.[2] === 'stats')
    const ownerSettings = url.pathname === '/web/settings'
    const policyPreview = url.pathname === '/web/settings/privacy-preview'
    const opening = /^\/sites\/([a-f0-9]{32})\/open$/.exec(url.pathname)
    if (!web && !opening && !ownerSettings && !policyPreview && !overview && !stats) return null
    try {
      const sessionToken = readCookie(request, cookieNames(config).session)
      if (overview || stats || web?.[2] === 'file' || web?.[2] === 'revisions' || web?.[2] === 'restore') {
        requireOrigin(request, config.appOrigin, request.method !== 'GET')
        const fetchSite = request.headers.get('sec-fetch-site')
        if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') throw new DomainError('UNAUTHENTICATED', 'Request origin is not permitted')
        if (new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length) throw new DomainError('INVALID_INPUT', 'Duplicate query parameters')
        if (url.searchParams.has('siteId')) throw new DomainError('INVALID_INPUT', 'Site identity belongs in the route path')
      }
      if (opening) {
        if (!['GET', 'POST'].includes(request.method)) return new Response(null, { status: 405 })
        if (request.method === 'POST') requireOrigin(request, config.appOrigin)
        const session = auth.getSession(sessionToken)
        if (!session && request.method === 'GET') {
          const query = new URLSearchParams({ site: opening[1], returnPath: localReturnPath(url.searchParams.get('returnPath') ?? '/') })
          return new Response(null, { status: 303, headers: { location: `${config.appOrigin}/?${query}`, 'cache-control': 'no-store' } })
        }
        auth.requireSession(sessionToken)
        const site = await sites.getSite(session!, opening[1])
        if (request.method === 'GET') return postForm(`${config.appOrigin}${url.pathname}`, {
          csrfToken: session!.csrfToken, returnPath: localReturnPath(url.searchParams.get('returnPath') ?? '/'),
        })
        if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return new Response(null, { status: 415 })
        const body = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(await readBody(request, 4096)))
        const fields = parseInput(z.object({ csrfToken: z.string().max(128), returnPath: z.string().max(2048) }).strict(), Object.fromEntries(body))
        if ([...body.keys()].length !== 2) return new Response(null, { status: 400 })
        auth.verifySessionCsrf(sessionToken, fields.csrfToken)
        const ticket = await access.issue(session!, opening[1], fields.returnPath)
        // The grant is set on the canonical origin; a generated host with a subdomain only forwards reads.
        return postForm(`${site.url}/_agent/session`, { ticket })
      }
      if (web?.[2] === 'export') {
        requireOrigin(request, config.appOrigin, false)
        const fetchSite = request.headers.get('sec-fetch-site')
        if (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none') {
          throw new DomainError('UNAUTHENTICATED', 'Request origin is not permitted')
        }
        return await exportResponse(request, sites, auth.requireSession(sessionToken), web[1])
      }
      if (request.method !== 'GET') requireOrigin(request, config.appOrigin)
      const session = auth.requireSession(sessionToken)
      const checked = async <T extends { site: SiteView }>(result: Promise<T>) => owner.privacy.annotate(session, await result)
      const creating = Boolean(web && !web[1] && request.method === 'POST')
      const writing = web?.[2] === 'files' && request.method === 'PUT'
      const deletingFiles = web?.[2] === 'files/delete'
      const restoring = web?.[2] === 'restore'
      if (creating || writing || deletingFiles || restoring) {
        if (request.headers.has('authorization')) throw new DomainError('UNAUTHENTICATED', 'An owner session is required')
        const fetchSite = request.headers.get('sec-fetch-site')
        if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') throw new DomainError('UNAUTHENTICATED', 'Request origin is not permitted')
        if (url.search) throw new DomainError('INVALID_INPUT', 'Query parameters are not accepted for publication')
      }
      if (creating || writing) {
        // The multipart parser must never read untrusted bytes before session CSRF validation.
        auth.verifySessionCsrf(sessionToken, request.headers.get('x-csrf-token') ?? '')
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'multipart/form-data') {
          throw new DomainError('UNSUPPORTED_MEDIA_TYPE', 'Browser publication requires multipart/form-data')
        }
        if (creating) {
          const upload = await readMultipart(request, config, { fields: schemas.create.omit({ files: true }), deadlineMs: 120_000 })
          try {
            return json(await checked(sites.createSite(session, { ...upload.manifest, files: upload.files, maximumUploadBytes: upload.maximumUploadBytes })), 201)
          } finally { await upload.close() }
        }
        const upload = await readMultipart(request, config, { fields: schemas.delete, deadlineMs: 120_000 })
        try {
          return json(await checked(sites.writeFiles(session, { ...upload.manifest, siteId: web![1], files: upload.files, maximumUploadBytes: upload.maximumUploadBytes })))
        } finally { await upload.close() }
      }
      if (deletingFiles) {
        if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
        const input = parseInput(fileDeletion, await readJson(request, config.limits.maxJsonBodyBytes))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await checked(sites.deleteFiles(session, { siteId: web![1], operationId: input.operationId,
          expectedVersion: input.expectedVersion, paths: input.paths })))
      }
      if (restoring) {
        if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
        const input = parseInput(restore, await readJson(request, config.limits.maxJsonBodyBytes))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await checked(sites.restoreRevision(session, { siteId: web![1], revisionId: input.revisionId,
          operationId: input.operationId, expectedVersion: input.expectedVersion })))
      }
      if (stats) {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
        const query: Record<string, unknown> = Object.fromEntries(url.searchParams)
        if (typeof query.days === 'string' && /^\d+$/.test(query.days)) query.days = Number(query.days)
        return json(await analytics.getStats(session, parseInput(schemas.stats, { ...query, ...(web ? { siteId: web[1] } : {}) })))
      }
      if (overview) {
        if (url.search) throw new DomainError('INVALID_INPUT', 'Overview accepts no query parameters')
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
        return json(await sites.getOverview(session))
      }
      if (policyPreview) {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
        const lang = url.searchParams.get('lang')
        if ([...url.searchParams.keys()].some((key) => key !== 'lang') || (lang !== null && lang !== 'en' && lang !== 'it')) {
          throw new DomainError('INVALID_INPUT', 'The preview accepts only lang=en or lang=it')
        }
        const page = owner.privacy.preview(request, session.ownerId, `your-site.${config.contentBaseDomain}`)
        if (!page) throw new DomainError('NOT_FOUND', 'No privacy policy is configured')
        for (const [name, value] of Object.entries({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" })) page.headers.set(name, value)
        return page
      }
      if (ownerSettings) {
        if (url.search) throw new DomainError('INVALID_INPUT', 'Settings accept no query parameters')
        if (request.method === 'GET') {
          const { maxFileBytes, maxBatchFiles, maxMultipartBodyBytes, maxFilesPerSite, maxSiteBytes } = config.limits
          // The dashboard previews subdomain addresses from the content origin.
          return json({ ...owner.settings.get(session.ownerId), countries: analytics?.countries ?? false, contentOrigin: contentOrigin(config),
            limits: { maxFileBytes, maxBatchFiles, maxMultipartBodyBytes, maxFilesPerSite, maxSiteBytes } })
        }
        if (request.method === 'POST') {
          const { csrfToken, ...update } = parseInput(settingsChange, await readJson(request, config.limits.maxJsonBodyBytes))
          auth.verifySessionCsrf(sessionToken, csrfToken)
          return json(owner.settings.update(session, update))
        }
        return new Response(null, { status: 405, headers: { allow: 'GET, POST' } })
      }
      const [, siteId, action] = web!
      if (action === 'revisions') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
        return json(await sites.listRevisions(session, parseInput(schemas.revisions, { ...Object.fromEntries(url.searchParams), siteId })))
      }
      if (action === 'file') {
        if (request.method === 'GET') return await readWebFile(sites, session, config,
          parseInput(fileRead, { ...Object.fromEntries(url.searchParams), siteId }))
        if (request.method !== 'PUT') return new Response(null, { status: 405, headers: { allow: 'GET, PUT' } })
        if (url.search) throw new DomainError('INVALID_INPUT', 'File writes accept no query parameters')
        const input = parseInput(fileWrite, await readJson(request, config.limits.maxJsonBodyBytes))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        if (!fileLanguage(input.path)) throw new DomainError('UNSUPPORTED_MEDIA_TYPE', 'Only supported text files can be edited')
        if (Buffer.byteLength(input.content) > editorByteLimit(config)) throw new DomainError('PAYLOAD_TOO_LARGE', 'File exceeds the editor limit')
        return json(await checked(sites.editFile(session, { siteId, operationId: input.operationId, expectedVersion: input.expectedVersion,
          path: input.path, content: input.content })))
      }
      if (request.method === 'GET' && action !== 'visibility' && action !== 'expiration' && action !== 'analytics' && action !== 'subdomain') {
        const query: Record<string, unknown> = Object.fromEntries(url.searchParams)
        if (query.limit !== undefined) query.limit = Number(query.limit)
        if (!siteId) return json(await sites.listSites(session, parseInput(schemas.list, query)))
        if (action === 'files') return json(await sites.listFiles(session, parseInput(schemas.listFiles, { ...query, siteId })))
        const site = await sites.getSite(session, siteId)
        const warnings = await owner.privacy.warnings(session, site)
        return json(warnings.length ? { ...site, warnings } : site)
      }
      if (request.method === 'DELETE' && siteId && !action) {
        if (url.search) throw new DomainError('INVALID_INPUT', 'Query parameters are not accepted for deletion')
        const input = parseInput(deletion, await readJson(request, 4096))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await sites.deleteSite(session, { siteId, operationId: input.operationId, expectedVersion: input.expectedVersion }))
      }
      if (request.method === 'POST' && action === 'visibility') {
        const input = parseInput(visibility, await readJson(request, 4096))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await checked(sites.setVisibility(session, { operationId: input.operationId,
          expectedVersion: input.expectedVersion, visibility: input.visibility, siteId })))
      }
      if (request.method === 'POST' && action === 'expiration') {
        const input = parseInput(expiration, await readJson(request, 4096))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await sites.setExpiration(session, { operationId: input.operationId,
          expectedVersion: input.expectedVersion, expiresInSeconds: input.expiresInSeconds, siteId }))
      }
      if (request.method === 'POST' && action === 'analytics') {
        const input = parseInput(analyticsToggle, await readJson(request, 4096))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await sites.setAnalytics(session, { operationId: input.operationId,
          expectedVersion: input.expectedVersion, analytics: input.analytics, siteId }))
      }
      if (request.method === 'POST' && action === 'subdomain') {
        const input = parseInput(subdomain, await readJson(request, 4096))
        auth.verifySessionCsrf(sessionToken, input.csrfToken)
        return json(await sites.setSubdomain(session, { operationId: input.operationId,
          expectedVersion: input.expectedVersion, subdomain: input.subdomain, siteId }))
      }
      return new Response(null, { status: 405 })
    } catch (error) { return errorResponse(error) }
  }
}
