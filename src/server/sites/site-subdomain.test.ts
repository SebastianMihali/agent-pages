import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseConfig } from '../config'
import { createSiteModule, type SiteModuleOptions } from '.'

const roots: string[] = []
const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(options: SiteModuleOptions = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-pages-subdomain-'))
  roots.push(dataDir)
  const config = parseConfig({
    NODE_ENV: 'test', APP_ORIGIN: 'https://app.example.com', CONTENT_BASE_DOMAIN: 'sites.example.com',
    DATA_DIR: dataDir, ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD_HASH: `scrypt$131072$8$1$${'aa'.repeat(16)}$${'bb'.repeat(32)}`, MIN_FREE_DISK_MB: '1',
  })
  const sql = new Database(join(dataDir, 'database.sqlite'))
  sql.pragma('foreign_keys = ON')
  const sites = await createSiteModule(config, { sql, close: () => sql.close() }, options)
  closers.push(async () => { await sites.close(); sql.close() })
  const owner = { ownerId: 'owner-1' }
  const create = (subdomain?: string | null, name = 'Site') => sites.createSite(owner, {
    operationId: crypto.randomUUID(), name, files: [{ path: 'index.html', content: name }], subdomain,
  })
  return { sites, owner, create, config, sql, dataDir }
}

describe('site subdomains', () => {
  it('keeps the generated host when creation omits a subdomain', async () => {
    const { create } = await fixture()
    const { site } = await create()
    expect(site.subdomain).toBeNull()
    expect(site.url).toBe(`https://${site.id}.sites.example.com`)
  })

  it('makes a chosen subdomain the canonical URL and normalizes its case', async () => {
    const { create, sites, owner } = await fixture()
    const { site } = await create('Portfolio')
    expect(site.subdomain).toBe('portfolio')
    expect(site.url).toBe('https://portfolio.sites.example.com')
    expect(site.openUrl).toBe(`https://app.example.com/sites/${site.id}/open`)
    expect((await sites.getSite(owner, site.id)).url).toBe('https://portfolio.sites.example.com')
  })

  it('rejects malformed subdomains as invalid input', async () => {
    const { create, sites, owner } = await fixture()
    for (const label of ['-bad', 'a.b', 'xn--abc', 'f'.repeat(32), '']) {
      await expect(create(label)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    expect((await sites.listSites(owner)).sites).toHaveLength(0)
  })

  it('refuses a subdomain held by a live private site without creating another site', async () => {
    const { create, sites, owner } = await fixture()
    await create('taken')
    await expect(create('TAKEN')).rejects.toMatchObject({ code: 'SUBDOMAIN_TAKEN', status: 409 })
    expect((await sites.listSites(owner)).sites).toHaveLength(1)
  })

  it('changes, keeps and removes a subdomain with version semantics', async () => {
    const { create, sites, owner } = await fixture()
    const { site } = await create('first')
    const changed = await sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: site.id, expectedVersion: 1, subdomain: 'Second' })
    expect(changed.site).toMatchObject({ subdomain: 'second', version: 2, url: 'https://second.sites.example.com' })
    const same = await sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: site.id, expectedVersion: 2, subdomain: 'second' })
    expect(same.site.version).toBe(2)
    await expect(sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: site.id, expectedVersion: 1, subdomain: 'third' }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const removed = await sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: site.id, expectedVersion: 2, subdomain: null })
    expect(removed.site).toMatchObject({ subdomain: null, version: 3, url: `https://${site.id}.sites.example.com` })
  })

  it('frees a subdomain as soon as its site changes it, is deleted or expires', async () => {
    let instant = new Date('2026-01-01T00:00:00Z')
    const { create, sites, owner, sql } = await fixture({ now: () => instant })
    const renamed = (await create('renamed')).site
    await sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: renamed.id, expectedVersion: 1, subdomain: 'elsewhere' })
    expect((await create('renamed')).site.subdomain).toBe('renamed')

    const deleted = (await create('deleted')).site
    await sites.deleteSite(owner, { operationId: crypto.randomUUID(), siteId: deleted.id, expectedVersion: 1 })
    expect((await create('deleted')).site.subdomain).toBe('deleted')

    const expiring = (await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Expiring', expiresInSeconds: 60,
      files: [{ path: 'index.html', content: 'soon' }], subdomain: 'expiring' })).site
    instant = new Date('2026-01-01T00:02:00Z')
    const successor = (await create('expiring')).site
    expect(successor.subdomain).toBe('expiring')
    // Cleanup has not run, so the expired row is still active; the claim cleared its subdomain.
    expect(sql.prepare('SELECT lifecycle,subdomain FROM sites WHERE id=?').get(expiring.id)).toEqual({ lifecycle: 'active', subdomain: null })
    expect(await sites.resolveContentHost('expiring')).toEqual({ siteId: successor.id })
  })

  it('replays the original result after another site has taken the subdomain', async () => {
    const { sites, owner } = await fixture()
    const { site } = await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Owner', files: [{ path: 'index.html', content: 'x' }] })
    const command = { operationId: crypto.randomUUID(), siteId: site.id, expectedVersion: 1, subdomain: 'shared' }
    const original = await sites.setSubdomain(owner, command)
    await sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: site.id, expectedVersion: 2, subdomain: null })
    await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Other', files: [{ path: 'index.html', content: 'y' }], subdomain: 'shared' })
    expect(await sites.setSubdomain(owner, command)).toEqual(original)
    await expect(sites.setSubdomain(owner, { ...command, operationId: crypto.randomUUID(), expectedVersion: 3 }))
      .rejects.toMatchObject({ code: 'SUBDOMAIN_TAKEN' })
  })

  it('replays a creation without a subdomain identically and rejects reuse with a different subdomain', async () => {
    const { sites, owner } = await fixture()
    const command = { operationId: crypto.randomUUID(), name: 'Replay', files: [{ path: 'index.html', content: 'x' }] }
    const original = await sites.createSite(owner, command)
    expect(await sites.createSite(owner, { ...command, subdomain: null })).toEqual(original)
    await expect(sites.createSite(owner, { ...command, subdomain: 'other' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
  })

  it('resolves content host labels to a site, a canonical redirect or nothing', async () => {
    let instant = new Date('2026-01-01T00:00:00Z')
    const { create, sites, owner } = await fixture({ now: () => instant })
    const plain = (await create()).site
    const named = (await create('named')).site
    expect(await sites.resolveContentHost(plain.id)).toEqual({ siteId: plain.id })
    expect(await sites.resolveContentHost('named')).toEqual({ siteId: named.id })
    expect(await sites.resolveContentHost(named.id)).toEqual({ redirectOrigin: 'https://named.sites.example.com' })
    expect(await sites.resolveContentHost('unknown')).toBeNull()
    expect(await sites.resolveContentHost('a.b')).toBeNull()
    await sites.setSubdomain(owner, { operationId: crypto.randomUUID(), siteId: named.id, expectedVersion: 1, subdomain: 'renamed' })
    expect(await sites.resolveContentHost('named')).toBeNull()
    instant = new Date('2026-02-01T00:00:00Z')
    expect(await sites.resolveContentHost('renamed')).toBeNull()
  })

  it('migrates an existing database without changing its sites', async () => {
    const { sites, owner, sql, config } = await fixture()
    const { site } = await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Before', files: [{ path: 'index.html', content: 'x' }] })
    await sites.close()
    sql.exec(`DROP INDEX sites_live_subdomain; ALTER TABLE sites DROP COLUMN subdomain; DELETE FROM __migrations WHERE name='0009_site_subdomain'`)
    const reopened = await createSiteModule(config, { sql, close: () => sql.close() })
    closers.unshift(() => reopened.close())
    expect(await reopened.getSite(owner, site.id)).toMatchObject({ subdomain: null, version: 1 })
  })
})
