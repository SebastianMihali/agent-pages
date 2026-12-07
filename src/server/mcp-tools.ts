import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AppConfig } from './config'
import { DomainError, isDomainError, logFailure, type Principal } from './errors'
import { siteInputSchemas } from './site-input'
import type { SiteModule, SiteView } from './sites'
import { z } from 'zod'
import type { Analytics } from './analytics'
import type { Privacy } from './privacy'

async function result(operation: () => Promise<Record<string, unknown>>, summary: string): Promise<CallToolResult> {
  try {
    const structuredContent = await operation()
    const warned = Array.isArray(structuredContent.warnings) && structuredContent.warnings.includes('privacy_link_missing')
    return { structuredContent, content: [{ type: 'text', text: warned
      ? `${summary} Warning: this public site's index.html does not link to /_agent/privacy. Call get_publishing_requirements and add the privacy footer.`
      : summary }] }
  } catch (cause) {
    const error = isDomainError(cause) ? cause : new DomainError('STORAGE_UNAVAILABLE', 'The operation could not be completed', undefined, { cause })
    const requestId = crypto.randomUUID()
    logFailure('tool_failed', cause, { requestId })
    return { isError: true, structuredContent: { error: { code: error.code, message: error.message, retryable: error.retryable,
      requestId, ...(error.details ? { details: error.details } : {}) } },
    content: [{ type: 'text', text: `${error.code}: ${error.message}` }] }
  }
}

const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const writeAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }

async function boundedText(body: ReadableStream<Uint8Array>, maximumBytes: number): Promise<string | null> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let content = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) {
        try { return content + decoder.decode() } catch { return null }
      }
      bytes += chunk.value.byteLength
      if (bytes > maximumBytes) return null
      try { content += decoder.decode(chunk.value, { stream: true }) } catch { return null }
    }
  } finally { await reader.cancel(); reader.releaseLock() }
}

export function registerSiteTools(server: McpServer, principal: Principal, sites: SiteModule, config: AppConfig, analytics?: Analytics, privacy?: Privacy) {
  const schemas = siteInputSchemas(config)
  const siteId = schemas.get.shape.siteId
  const checked = async <T extends { site: SiteView }>(result: Promise<T>) => privacy ? privacy.annotate(principal, await result) : result
  if (privacy) server.registerTool('get_publishing_requirements', {
    description: 'Read what the owner requires on every site before publishing, such as the privacy policy link public sites must include. Call it before creating or updating a site.',
    inputSchema: z.strictObject({}), annotations: readAnnotations,
  }, () => result(async () => privacy.requirements(principal.ownerId), 'Publishing requirements read.'))
  server.registerTool('create_site', {
    description: 'Create a private static site. Optionally choose a subdomain (one lowercase DNS label) to serve it at <subdomain>.<content domain> instead of a generated host. The operationId UUID makes retries safe within the returned operation receipt lifetime.',
    inputSchema: schemas.create, annotations: { ...writeAnnotations, destructiveHint: false },
  }, (input) => result(() => checked(sites.createSite(principal, input)), 'Private site created.'))
  server.registerTool('list_sites', {
    description: 'List owned sites, up to 50 per page.', inputSchema: schemas.list, annotations: readAnnotations,
  }, (input) => result(() => sites.listSites(principal, input), 'Owned sites listed.'))
  server.registerTool('get_site', {
    description: 'Read an owned site’s metadata.', inputSchema: schemas.get, annotations: readAnnotations,
  }, (input) => result(() => sites.getSite(principal, input.siteId), 'Site metadata read.'))
  server.registerTool('list_site_revisions', {
    description: 'List retained revisions of an owned site, including the active revision and restore metadata.',
    inputSchema: schemas.revisions, annotations: readAnnotations,
  }, (input) => result(() => sites.listRevisions(principal, input), 'Site revisions listed.'))
  server.registerTool('list_files', {
    description: 'List up to 100 file entries, with the selected revision ID. Send that revisionId on subsequent pages and reads.',
    inputSchema: schemas.listFiles, annotations: readAnnotations,
  }, (input) => result(() => sites.listFiles(principal, input), 'Site files listed.'))
  server.registerTool('read_file', {
    description: 'Read bounded text from an owned site. Binary or large files return metadata and a bearer-authenticated REST download path.',
    inputSchema: schemas.read, annotations: readAnnotations,
  }, (input) => result(async () => {
    const file = await sites.openOwnedFile(principal, input)
    const { body, ...metadata } = file
    const downloadPath = `/api/sites/${input.siteId}/file?${new URLSearchParams({ path: file.path, revisionId: file.revisionId })}`
    if (!/\.(?:html?|css|m?js|json|svg|txt|md|xml|webmanifest|map)$/i.test(file.path) || file.sizeBytes > config.limits.maxMcpTextBytes) {
      await body.cancel()
      return { ...metadata, downloadPath }
    }
    const content = await boundedText(body, config.limits.maxMcpTextBytes)
    return content === null ? { ...metadata, downloadPath } : { ...metadata, content }
  }, 'Site file read.'))
  server.registerTool('write_files', {
    description: 'Atomically replace or add UTF-8 site files while preserving visibility. Requires current expectedVersion and an operationId UUID.',
    inputSchema: schemas.write.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => checked(sites.writeFiles(principal, input)), 'Site files written.'))
  server.registerTool('delete_files', {
    description: 'Atomically delete named site files; root index.html must remain. Requires expectedVersion and an operationId UUID.',
    inputSchema: schemas.deleteFiles.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => checked(sites.deleteFiles(principal, input)), 'Site files deleted.'))
  server.registerTool('restore_site_revision', {
    description: 'Restore a retained revision as the active site content. Requires current expectedVersion and an operationId UUID.',
    inputSchema: schemas.restore.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => checked(sites.restoreRevision(principal, input)), 'Site revision restored.'))
  server.registerTool('set_site_visibility', {
    description: 'Explicitly make a site public, allowing anyone to read it, or private, revoking subsequent anonymous access. Does not recall downloaded copies.',
    inputSchema: schemas.visibility.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => checked(sites.setVisibility(principal, input)), 'Site visibility changed.'))
  server.registerTool('set_site_analytics', {
    description: 'Turn cookieless visit statistics on or off for an owned site. Visits are counted only while the site is public and the owner has a privacy policy; turning statistics on without one fails with PRIVACY_POLICY_REQUIRED. Turning statistics off keeps earlier statistics. Requires current expectedVersion and an operationId UUID.',
    inputSchema: schemas.analytics.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => sites.setAnalytics(principal, input), 'Site statistics setting changed.'))
  server.registerTool('set_site_expiration', {
    description: 'Set an owned site expiration relative to this call, or remove expiration with null. Expired sites cannot be revived.',
    inputSchema: schemas.expiration.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => sites.setExpiration(principal, input), 'Site expiration changed.'))
  server.registerTool('set_site_subdomain', {
    description: 'Serve a site at <subdomain>.<content domain>, change that subdomain, or remove it with null to return to the generated host. Old links to a previous subdomain stop working. Fails with SUBDOMAIN_TAKEN when another live site uses the name. Requires current expectedVersion and an operationId UUID.',
    inputSchema: schemas.subdomain.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => sites.setSubdomain(principal, input), 'Site subdomain changed.'))
  if (analytics) server.registerTool('get_site_stats', {
    description: 'Read cookieless visit statistics for public sites with statistics turned on: daily page views, unique visitors per day, 404s and top pages, referrers, countries, browsers, operating systems, devices and languages. Pass siteId for one site, or omit it for every active site. days defaults to 30 (1–365).',
    inputSchema: schemas.stats, annotations: readAnnotations,
  }, (input) => result(() => analytics.getStats(principal, input), 'Site statistics read.'))
  server.registerTool('delete_site', {
    description: 'Delete an owned site and deny new reads; disk cleanup may remain pending. Requires expectedVersion and an operationId UUID.',
    inputSchema: schemas.delete.extend({ siteId }), annotations: writeAnnotations,
  }, (input) => result(() => sites.deleteSite(principal, input), 'Site deleted.'))
}
