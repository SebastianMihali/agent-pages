import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAuth } from './auth'
import { createApiHandler } from './api'
import { parseConfig } from './config'
import { openDatabase } from './db'
import { createMcpHandler } from './mcp'
import { registerSiteTools } from './mcp-tools'
import { createSiteModule } from './sites'
import { createAnalytics } from './analytics'
import { createSettings } from './settings'
import { agentInstructions, createPrivacy } from './privacy'

const dispose: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of dispose.splice(0)) await close() })

async function fixture(overrides: Record<string, string> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-pages-tools-'))
  const config = parseConfig({ NODE_ENV: 'test', APP_ORIGIN: 'https://app.example.com', CONTENT_BASE_DOMAIN: 'sites.example.com', DATA_DIR: dataDir,
    ADMIN_USERNAME: 'owner', ADMIN_PASSWORD_HASH: `scrypt$131072$8$1$${'aa'.repeat(16)}$${'bb'.repeat(32)}`, MIN_FREE_DISK_MB: '1', ...overrides })
  const db = openDatabase(dataDir)
  const auth = createAuth(db, config)
  const settings = createSettings(db)
  const sites = await createSiteModule(config, db, { settings })
  const analytics = await createAnalytics(config, db, sites, { ownerSettings: settings })
  const privacy = createPrivacy(settings, sites)
  dispose.push(async () => { analytics.close(); await sites.close(); db.close(); await rm(dataDir, { recursive: true, force: true }) })
  const key = auth.createKey({ ownerId: auth.ownerId }, 'Fixture').key
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  const handle = createMcpHandler(config, { authenticate: auth.readBearer,
    register: (server, principal) => registerSiteTools(server, principal, sites, config, analytics, privacy),
    instructions: (principal) => agentInstructions(privacy.requirements(principal.ownerId)) })
  const rpc = async (method: string, params?: unknown) => (await handle(new Request(`${config.appOrigin}/mcp`, {
    method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }))).json()
  const call = async (name: string, args: unknown) => (await rpc('tools/call', { name, arguments: args })).result
  return { config, auth, settings, sites, headers, api: createApiHandler(config, auth, sites, analytics, privacy), rpc, call }
}

describe('site tools through the official MCP HTTP transport', () => {
  it('discovers exactly the site tools and replays a REST creation through MCP without a second site', async () => {
    const { config, headers, api, rpc, call } = await fixture()
    const discovery = await rpc('tools/list')
    expect(discovery.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
      'create_site', 'delete_files', 'delete_site', 'get_publishing_requirements', 'get_site', 'get_site_stats', 'list_files', 'list_site_revisions', 'list_sites', 'read_file',
      'restore_site_revision', 'set_site_analytics', 'set_site_expiration', 'set_site_subdomain', 'set_site_visibility', 'write_files',
    ])
    expect(discovery.result.tools.find((tool: { name: string }) => tool.name === 'set_site_expiration').annotations)
      .toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true })
    const command = { operationId: crypto.randomUUID(), name: 'Cross transport', files: [{ path: 'index.html', content: 'private text' }] }
    const rest = await api(new Request(`${config.appOrigin}/api/sites`, { method: 'POST', headers, body: JSON.stringify(command) }))
    const created = await rest!.json()
    const result = await call('create_site', command)
    expect(result.structuredContent).toEqual(created)
    expect(result.isError).not.toBe(true)
    expect((await call('list_sites', {})).structuredContent.sites).toHaveLength(1)
    expect((await call('read_file', { siteId: created.site.id, path: 'index.html' })).structuredContent)
      .toMatchObject({ path: 'index.html', content: 'private text', sizeBytes: 12 })
  })

  it('tells agents the privacy link requirement and warns about public sites that miss it', async () => {
    const { auth, settings, call, rpc } = await fixture()
    const initialize = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }
    expect((await rpc('initialize', initialize)).result.instructions).toContain('has not configured a privacy policy')
    expect((await call('get_publishing_requirements', {})).structuredContent).toEqual({ privacyPolicy: null })

    settings.update({ ownerId: auth.ownerId }, { privacyPolicy: { kind: 'external', url: 'https://example.com/privacy' } })
    expect((await rpc('initialize', initialize)).result.instructions).toContain('<footer><a href="/_agent/privacy">Privacy</a></footer>')
    const requirements = (await call('get_publishing_requirements', {})).structuredContent
    expect(requirements.privacyPolicy).toMatchObject({ path: '/_agent/privacy', appliesTo: 'public sites',
      footer: '<footer><a href="/_agent/privacy">Privacy</a></footer>' })

    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'Footer',
      files: [{ path: 'index.html', content: '<h1>No footer</h1>' }] })).structuredContent
    expect(created.warnings).toBeUndefined()
    const published = await call('set_site_visibility', { siteId: created.site.id, operationId: crypto.randomUUID(), expectedVersion: 1, visibility: 'public' })
    expect(published.structuredContent.warnings).toEqual(['privacy_link_missing'])
    expect(published.content[0].text).toContain('get_publishing_requirements')
    const fixed = await call('write_files', { siteId: created.site.id, operationId: crypto.randomUUID(), expectedVersion: 2,
      files: [{ path: 'index.html', content: `<h1>Footer</h1>${requirements.privacyPolicy.footer}` }] })
    expect(fixed.structuredContent.warnings).toBeUndefined()
    expect(fixed.content[0].text).toBe('Site files written.')
  })

  it('reads site and installation statistics as a read-only tool', async () => {
    const { auth, settings, call, rpc } = await fixture()
    settings.update({ ownerId: auth.ownerId }, { privacyPolicy: { kind: 'external', url: 'https://example.com/privacy' } })
    const tool = (await rpc('tools/list')).result.tools.find((entry: { name: string }) => entry.name === 'get_site_stats')
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'MCP stats', analytics: true,
      files: [{ path: 'index.html', content: 'measured' }] })).structuredContent
    expect(created.site.analytics).toBe(true)
    const off = await call('set_site_analytics', { siteId: created.site.id, operationId: crypto.randomUUID(), expectedVersion: 1, analytics: false })
    expect(off.structuredContent.site).toMatchObject({ analytics: false, version: 2 })
    expect((await call('get_site_stats', { siteId: created.site.id, days: 7 })).structuredContent)
      .toMatchObject({ collecting: false, site: { id: created.site.id }, days: 7, totals: { pageviews: 0, visitors: 0, notFound: 0 } })
    expect((await call('get_site_stats', {})).structuredContent).toMatchObject({ site: null, days: 30, sites: [] })
    expect((await call('get_site_stats', { days: 0 })).isError).toBe(true)
  })

  it('lists and restores history across MCP and REST using the same receipt', async () => {
    const { call, rpc, api, config, headers } = await fixture()
    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'Restore across transports',
      files: [{ path: 'index.html', content: 'first' }] })).structuredContent
    const changed = await call('write_files', { siteId: created.site.id, operationId: crypto.randomUUID(), expectedVersion: 1,
      files: [{ path: 'index.html', content: 'second' }] })
    expect(changed.structuredContent.site.version).toBe(2)
    const history = await call('list_site_revisions', { siteId: created.site.id })
    expect(history.structuredContent.revisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ revisionId: created.site.revisionId, active: false }),
      expect.objectContaining({ revisionId: changed.structuredContent.site.revisionId, active: true }),
    ]))
    const tools = (await rpc('tools/list')).result.tools
    expect(tools.find((tool: { name: string }) => tool.name === 'restore_site_revision').annotations)
      .toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true })
    const command = { operationId: crypto.randomUUID(), expectedVersion: 2, revisionId: created.site.revisionId }
    const restored = await call('restore_site_revision', { siteId: created.site.id, ...command })
    expect(restored.structuredContent.site.version).toBe(3)
    const replay = await api(new Request(`${config.appOrigin}/api/sites/${created.site.id}/restore`, {
      method: 'POST', headers, body: JSON.stringify(command),
    }))
    expect(replay!.status).toBe(200)
    expect(await replay!.json()).toEqual(restored.structuredContent)
    expect((await call('restore_site_revision', { siteId: created.site.id, ...command, revisionId: changed.structuredContent.site.revisionId }))
      .isError).toBe(true)
  })

  it('deletes through MCP and replays the same command through REST after cleanup', async () => {
    const { call, rpc, config, headers, api, sites } = await fixture()
    const discovery = await rpc('tools/list')
    expect(discovery.result.tools.find((tool: { name: string }) => tool.name === 'delete_site').annotations)
      .toMatchObject({ destructiveHint: true, idempotentHint: true, readOnlyHint: false })
    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'Delete across transports',
      files: [{ path: 'index.html', content: 'gone' }] })).structuredContent
    const command = { operationId: crypto.randomUUID(), expectedVersion: 1 }
    const conflict = await call('delete_site', { ...command, siteId: created.site.id, expectedVersion: 2 })
    expect(conflict).toMatchObject({ isError: true, structuredContent: { error: { code: 'VERSION_CONFLICT' } } })
    const deleted = await call('delete_site', { ...command, siteId: created.site.id })
    expect(deleted).toMatchObject({ structuredContent: { siteId: created.site.id, deleted: true, version: 2, cleanupPending: true } })
    expect((await call('get_site', { siteId: created.site.id })).isError).toBe(true)
    expect((await call('list_sites', {})).structuredContent.sites).toEqual([])
    await sites.runCleanup()
    const replay = await api(new Request(`${config.appOrigin}/api/sites/${created.site.id}`, {
      method: 'DELETE', headers, body: JSON.stringify(command),
    }))
    expect(replay!.status).toBe(200)
    expect(await replay!.json()).toEqual(deleted.structuredContent)
    expect((await call('delete_site', { ...command, siteId: created.site.id })).structuredContent).toEqual(deleted.structuredContent)
  })

  it('changes expiration with structured results and reports conflicts and invalid input', async () => {
    const { call } = await fixture()
    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'Expiration tool',
      expiresInSeconds: null, files: [{ path: 'index.html', content: 'live' }] })).structuredContent
    const changed = await call('set_site_expiration', {
      operationId: crypto.randomUUID(), siteId: created.site.id, expectedVersion: 1, expiresInSeconds: 86_400,
    })
    expect(changed).toMatchObject({ content: [{ type: 'text', text: 'Site expiration changed.' }], structuredContent: { site: { version: 2 } } })
    const conflict = await call('set_site_expiration', {
      operationId: crypto.randomUUID(), siteId: created.site.id, expectedVersion: 1, expiresInSeconds: null,
    })
    expect(conflict).toMatchObject({ isError: true, structuredContent: { error: { code: 'VERSION_CONFLICT', details: { currentVersion: 2 } } } })
    const invalid = await call('set_site_expiration', {
      operationId: crypto.randomUUID(), siteId: created.site.id, expectedVersion: 2, expiresInSeconds: 59,
    })
    expect(invalid.isError).toBe(true)
  })

  it('creates a site at a subdomain and changes it through set_site_subdomain', async () => {
    const { call } = await fixture()
    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'Subdomain tool', subdomain: 'launch',
      files: [{ path: 'index.html', content: 'live' }] })).structuredContent
    expect(created.site).toMatchObject({ subdomain: 'launch', url: 'https://launch.sites.example.com' })
    const changed = await call('set_site_subdomain', { operationId: crypto.randomUUID(), siteId: created.site.id, expectedVersion: 1, subdomain: 'release' })
    expect(changed).toMatchObject({ content: [{ type: 'text', text: 'Site subdomain changed.' }],
      structuredContent: { site: { subdomain: 'release', version: 2 } } })
    await call('create_site', { operationId: crypto.randomUUID(), name: 'Other', files: [{ path: 'index.html', content: 'x' }], subdomain: 'launch' })
    const taken = await call('set_site_subdomain', { operationId: crypto.randomUUID(), siteId: created.site.id, expectedVersion: 2, subdomain: 'launch' })
    expect(taken).toMatchObject({ isError: true, structuredContent: { error: { code: 'SUBDOMAIN_TAKEN' } } })
  })

  it('returns authenticated download metadata for large text and binary and structured owner-scoped errors', async () => {
    const { call, sites, auth } = await fixture({ MAX_MCP_TEXT_BYTES: '8' })
    const created = (await call('create_site', { operationId: crypto.randomUUID(), name: 'Bounded',
      files: [{ path: 'index.html', content: 'too large for tool text' }] })).structuredContent
    await sites.writeFiles({ ownerId: auth.ownerId }, { operationId: crypto.randomUUID(), siteId: created.site.id, expectedVersion: 1,
      files: [{ path: 'image.png', body: new Uint8Array([137, 80, 78, 71]), maximumBytes: 4 }] })
    for (const path of ['index.html', 'image.png']) {
      const read = await call('read_file', { siteId: created.site.id, path })
      expect(read.structuredContent).not.toHaveProperty('content')
      expect(read.structuredContent.downloadPath).toMatch(new RegExp(`^/api/sites/${created.site.id}/file\\?`))
      expect(read.structuredContent.downloadPath).toContain('revisionId=')
    }
    const denied = await call('get_site', { siteId: 'a'.repeat(32) })
    expect(denied).toMatchObject({ isError: true, structuredContent: { error: { code: 'NOT_FOUND', retryable: false } } })
    const invalid = await call('create_site', { operationId: crypto.randomUUID(), name: 'Exposed', visibility: 'public', files: [{ path: 'index.html', content: 'no' }] })
    expect(invalid.isError).toBe(true)
  })
})

it('publishes and reads Markdown text through MCP without making it executable', async () => {
  const { call } = await fixture()
  const created = await call('create_site', { operationId: crypto.randomUUID(), name: 'Markdown tool',
    files: [{ path: 'index.html', content: 'home' }, { path: 'notes.md', content: '# Notes\n<script>inert</script>' }] })
  expect(created.isError).not.toBe(true)
  const siteId = created.structuredContent.site.id
  expect((await call('read_file', { siteId, path: 'notes.md' })).structuredContent).toMatchObject({
    path: 'notes.md', content: '# Notes\n<script>inert</script>', contentType: 'text/markdown; charset=utf-8',
  })
  expect((await call('write_files', { siteId, operationId: crypto.randomUUID(), expectedVersion: 1,
    files: [{ path: 'notes.md', content: '# Updated' }] })).isError).not.toBe(true)
  expect((await call('read_file', { siteId, path: 'notes.md' })).structuredContent.content).toBe('# Updated')
  expect(await call('write_files', { siteId, operationId: crypto.randomUUID(), expectedVersion: 2,
    files: [{ path: 'video.mp4', content: 'unsupported' }] })).toMatchObject({ isError: true, structuredContent: { error: { code: 'UNSUPPORTED_MEDIA_TYPE' } } })
})
