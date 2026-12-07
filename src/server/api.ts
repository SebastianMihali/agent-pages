import type { createAuth } from './auth'
import { readJson } from './body'
import type { AppConfig } from './config'
import { DomainError, errorResponse, requireOrigin, type Principal } from './errors'
import { readMultipart } from './multipart'
import { parseSiteInput, siteInputSchemas } from './site-input'
import type { SiteModule } from './sites'
import type { Analytics } from './analytics'
import type { Privacy } from './privacy'
import type { SiteView } from './sites'
import { exportResponse } from './site-export'

const responseHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: responseHeaders })

function queryInput(url: URL): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(result, key)) throw new DomainError('INVALID_INPUT', 'Duplicate query parameters are not permitted')
    Object.defineProperty(result, key, { value: (key === 'limit' || key === 'days') && /^\d+$/.test(value) ? Number(value) : value, enumerable: true })
  }
  return result
}

export function createApiHandler(config: AppConfig, auth: ReturnType<typeof createAuth>, sites: SiteModule, analytics?: Analytics, privacy?: Privacy) {
  const schemas = siteInputSchemas(config)
  // Production dispatch authenticates before admission; direct users authenticate here.
  return async (request: Request, authenticatedPrincipal?: Principal): Promise<Response | null> => {
    const url = new URL(request.url)
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return null
    try {
      requireOrigin(request, config.appOrigin, false)
      const principal = authenticatedPrincipal ?? auth.readBearer(request)
      // Results of changes to site content or visibility say which publishing requirements the site misses.
      const checked = async <T extends { site: SiteView }>(result: Promise<T>) => privacy ? privacy.annotate(principal, await result) : result
      if (url.pathname === '/api/publishing-requirements' && privacy) {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...responseHeaders, allow: 'GET' } })
        if (url.search) throw new DomainError('INVALID_INPUT', 'Publishing requirements accept no query parameters')
        return json(privacy.requirements(principal.ownerId))
      }
      if (url.pathname === '/api/stats' && analytics) {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...responseHeaders, allow: 'GET' } })
        const query = queryInput(url)
        if (Object.hasOwn(query, 'siteId')) throw new DomainError('INVALID_INPUT', 'Site identity belongs in the route path')
        return json(await analytics.getStats(principal, parseSiteInput(schemas.stats, query)))
      }
      const match = /^\/api\/sites(?:\/([a-f0-9]{32})(?:\/(file|files|files\/delete|visibility|expiration|analytics|subdomain|export|revisions|restore|stats))?)?$/.exec(url.pathname)
      if (!match) throw new DomainError('NOT_FOUND', 'Not found')
      const [, siteId, resource] = match
      if (siteId && resource === 'export') return await exportResponse(request, sites, principal, siteId)
      const query = queryInput(url)
      if (Object.hasOwn(query, 'siteId')) throw new DomainError('INVALID_INPUT', 'Site identity belongs in the route path')
      if (request.method !== 'GET' && request.method !== 'HEAD' && url.search) {
        throw new DomainError('INVALID_INPUT', 'Query parameters are not accepted for mutations')
      }
      if (!siteId && request.method === 'POST') {
        if (url.search) throw new DomainError('INVALID_INPUT', 'Query parameters are not accepted for mutations')
        return json(await checked(sites.createSite(principal, parseSiteInput(schemas.create, await readJson(request, config.limits.maxJsonBodyBytes)))), 201)
      }
      if (!siteId && request.method === 'GET') return json(await sites.listSites(principal, parseSiteInput(schemas.list, query)))
      if (siteId && !resource && request.method === 'GET') {
        parseSiteInput(schemas.get, { ...query, siteId })
        return json(await sites.getSite(principal, siteId))
      }
      if (siteId && resource === 'stats' && analytics && request.method === 'GET') {
        return json(await analytics.getStats(principal, parseSiteInput(schemas.stats, { ...query, siteId })))
      }
      if (siteId && resource === 'revisions' && request.method === 'GET') {
        parseSiteInput(schemas.revisions, { ...query, siteId })
        return json(await sites.listRevisions(principal, { siteId }))
      }
      if (siteId && resource === 'restore' && request.method === 'POST') {
        return json(await checked(sites.restoreRevision(principal, { siteId,
          ...parseSiteInput(schemas.restore, await readJson(request, config.limits.maxJsonBodyBytes)) })))
      }
      if (siteId && resource === 'file' && request.method === 'GET') {
        const file = await sites.openOwnedFile(principal, parseSiteInput(schemas.read, { ...query, siteId }))
        return new Response(file.body, { headers: { ...responseHeaders, 'content-type': file.contentType, 'content-length': String(file.sizeBytes),
          'x-agent-pages-revision': file.revisionId, 'x-agent-pages-digest': file.digest } })
      }
      if (siteId && resource === 'files' && request.method === 'GET') {
        return json(await sites.listFiles(principal, parseSiteInput(schemas.listFiles, { ...query, siteId })))
      }
      if (siteId && resource === 'files' && request.method === 'PUT') {
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'multipart/form-data') {
          const upload = await readMultipart(request, config, { fields: schemas.delete })
          try {
            return json(await checked(sites.writeFiles(principal, { siteId, operationId: upload.manifest.operationId,
              expectedVersion: upload.manifest.expectedVersion, files: upload.files, maximumUploadBytes: upload.maximumUploadBytes })))
          } finally { await upload.close() }
        }
        return json(await checked(sites.writeFiles(principal, { ...parseSiteInput(schemas.write, await readJson(request, config.limits.maxJsonBodyBytes)), siteId })))
      }
      if (siteId && resource === 'files/delete' && request.method === 'POST') {
        return json(await checked(sites.deleteFiles(principal, { ...parseSiteInput(schemas.deleteFiles, await readJson(request, config.limits.maxJsonBodyBytes)), siteId })))
      }
      if (siteId && resource === 'visibility' && request.method === 'PUT') {
        return json(await checked(sites.setVisibility(principal, { ...parseSiteInput(schemas.visibility, await readJson(request, config.limits.maxJsonBodyBytes)), siteId })))
      }
      if (siteId && resource === 'expiration' && request.method === 'PUT') {
        return json(await sites.setExpiration(principal, { ...parseSiteInput(schemas.expiration, await readJson(request, config.limits.maxJsonBodyBytes)), siteId }))
      }
      if (siteId && resource === 'analytics' && request.method === 'PUT') {
        return json(await sites.setAnalytics(principal, { ...parseSiteInput(schemas.analytics, await readJson(request, config.limits.maxJsonBodyBytes)), siteId }))
      }
      if (siteId && resource === 'subdomain' && request.method === 'PUT') {
        return json(await sites.setSubdomain(principal, { ...parseSiteInput(schemas.subdomain, await readJson(request, config.limits.maxJsonBodyBytes)), siteId }))
      }
      if (siteId && !resource && request.method === 'DELETE') {
        return json(await sites.deleteSite(principal, { ...parseSiteInput(schemas.delete, await readJson(request, config.limits.maxJsonBodyBytes)), siteId }))
      }
      const allow = !siteId ? 'GET, POST' : !resource ? 'GET, DELETE' : resource === 'files' ? 'GET, PUT' : resource === 'files/delete' || resource === 'restore' ? 'POST' : resource === 'visibility' || resource === 'expiration' || resource === 'analytics' || resource === 'subdomain' ? 'PUT' : 'GET'
      return new Response(null, { status: 405, headers: { ...responseHeaders, allow } })
    } catch (error) { return errorResponse(error) }
  }
}
