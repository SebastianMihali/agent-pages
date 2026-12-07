import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAuth } from '../auth'
import { parseConfig } from '../config'
import { openDatabase } from '../db'
import { createSiteModule } from '../sites'
import { createAccess } from '../access'
import { createContentHandler } from '../content'
import { createApiHandler } from '../api'
import { createSettings } from '../settings'
import { createAnalytics } from '.'
import { clientAddress, primaryLanguage, referrerHost, skipReason, software } from './visitor'

const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const navigation = { 'user-agent': chrome, 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' }

describe('request classification', () => {
  const request = (headers: Record<string, string>, method = 'GET') => new Request('https://example.com/', { method, headers })

  it('counts only top-level navigations by people who did not opt out', () => {
    expect(skipReason(request(navigation))).toBeNull()
    // Clients without Fetch Metadata are still counted.
    expect(skipReason(request({ 'user-agent': chrome }))).toBeNull()
    expect(skipReason(request(navigation, 'HEAD'))).toBe('method')
    expect(skipReason(request({ ...navigation, 'sec-fetch-dest': 'iframe' }))).toBe('not-document')
    expect(skipReason(request({ ...navigation, 'sec-fetch-mode': 'cors' }))).toBe('not-document')
    expect(skipReason(request({ ...navigation, 'sec-purpose': 'prefetch;prerender' }))).toBe('prefetch')
    expect(skipReason(request({ ...navigation, purpose: 'prefetch' }))).toBe('prefetch')
    expect(skipReason(request({ ...navigation, dnt: '1' }))).toBe('opt-out')
    expect(skipReason(request({ ...navigation, 'sec-gpc': '1' }))).toBe('opt-out')
    expect(skipReason(request({ ...navigation, 'user-agent': 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' }))).toBe('bot')
    expect(skipReason(request({ ...navigation, 'user-agent': 'curl/8.7.1' }))).toBe('bot')
    expect(skipReason(request({ 'sec-fetch-dest': 'document' }))).toBe('bot')
  })

  it('trusts only the proxy-appended forwarded address', () => {
    const headers = (value: string, name = 'x-forwarded-for') => new Headers({ [name]: value })
    expect(clientAddress(headers('203.0.113.9, 198.51.100.4'), 'x-forwarded-for')).toBe('198.51.100.4')
    expect(clientAddress(headers('2001:db8::1'), 'x-forwarded-for')).toBe('2001:db8::1')
    expect(clientAddress(headers('198.51.100.4:4431'), 'x-forwarded-for')).toBe('198.51.100.4')
    expect(clientAddress(headers('[2001:db8::1]:443', 'x-real-ip'), 'x-real-ip')).toBe('2001:db8::1')
    expect(clientAddress(headers('not an address'), 'x-forwarded-for')).toBe('')
    expect(clientAddress(new Headers(), 'x-forwarded-for')).toBe('')
  })

  it('reduces referrers, languages and user agents to coarse values', () => {
    expect(referrerHost(new Headers({ referer: 'https://www.Example.org/post?id=1' }), 'site.test')).toBe('example.org')
    expect(referrerHost(new Headers({ referer: 'https://site.test/other' }), 'site.test')).toBeNull()
    expect(referrerHost(new Headers({ referer: 'android-app://com.example' }), 'site.test')).toBeNull()
    expect(primaryLanguage(new Headers({ 'accept-language': 'it-IT,it;q=0.9,en;q=0.8' }))).toBe('it')
    expect(primaryLanguage(new Headers({ 'accept-language': '*' }))).toBeNull()
    expect(software(chrome)).toEqual({ browser: 'Chrome', os: 'Windows', device: 'desktop' })
    expect(software(iphone)).toEqual({ browser: 'Safari', os: 'iOS', device: 'mobile' })
  })
})

describe('collection and reporting', () => {
  const cleanup: Array<() => Promise<void>> = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  async function setup() {
    const directory = await mkdtemp(join(tmpdir(), 'agp-analytics-'))
    const db = openDatabase(directory)
    const config = parseConfig({ DATA_DIR: directory, APP_ORIGIN: 'https://app.example.com', CONTENT_BASE_DOMAIN: 'sites.example.com',
      ADMIN_USERNAME: 'owner', ADMIN_PASSWORD_HASH: `scrypt$131072$8$1$${'a'.repeat(32)}$${'b'.repeat(64)}` })
    let clock = Date.parse('2026-12-07T10:00:00Z')
    const auth = createAuth(db, config)
    const settings = createSettings(db)
    const principal = { ownerId: auth.ownerId }
    // Collection needs a privacy policy that tells visitors about it.
    settings.update(principal, { privacyPolicy: { kind: 'external', url: 'https://example.com/privacy' } })
    const sites = await createSiteModule(config, db, { now: () => new Date(clock), settings })
    const analytics = await createAnalytics(config, db, sites, { now: () => clock, ownerSettings: settings,
      countryOf: (address) => address.startsWith('203.') ? 'IT' : null })
    cleanup.push(async () => { analytics.close(); await sites.close(); db.close(); await rm(directory, { recursive: true, force: true }) })
    const content = createContentHandler(config, sites, createAccess(db, auth, sites), analytics)
    async function publicSite(name: string, visibility: 'public' | 'private' = 'public', analytics = true) {
      const { site } = await sites.createSite(principal, { operationId: randomUUID(), name, analytics, files: [
        { path: 'index.html', content: '<h1>Home</h1>' }, { path: 'guide/index.html', content: '<h1>Guide</h1>' },
        { path: 'style.css', content: 'body{}' }, { path: '404.html', content: 'Missing' },
      ] })
      if (visibility === 'private') return site
      return (await sites.setVisibility(principal, { siteId: site.id, operationId: randomUUID(), expectedVersion: 1, visibility })).site
    }
    async function visit(site: { id: string; url: string }, path: string, headers: Record<string, string> = {}) {
      const response = await content(new Request(`${site.url}${path}`, { headers: { ...navigation, 'x-forwarded-for': '203.0.113.7', ...headers } }), site.id)
      await response.body?.cancel()
      return response.status
    }
    return { db, config, auth, settings, sites, analytics, principal, publicSite, visit, advance: (ms: number) => { clock += ms } }
  }

  it('counts page views, daily visitors, not-found pages and top values of public sites', async () => {
    const { analytics, principal, publicSite, visit } = await setup()
    const site = await publicSite('Measured')
    expect(await visit(site, '/', { referer: 'https://news.example.org/item', 'accept-language': 'it-IT,it' })).toBe(200)
    expect(await visit(site, '/guide/')).toBe(200)
    expect(await visit(site, '/guide/')).toBe(200)
    expect(await visit(site, '/', { 'x-forwarded-for': '198.51.100.20', 'user-agent': iphone })).toBe(200)
    // Not page views: assets, missing pages, HEAD, bots, opt-outs and prefetches.
    expect(await visit(site, '/style.css', { 'sec-fetch-dest': 'style', 'sec-fetch-mode': 'no-cors' })).toBe(200)
    expect(await visit(site, '/missing')).toBe(404)
    expect(await visit(site, '/', { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' })).toBe(200)
    expect(await visit(site, '/', { dnt: '1' })).toBe(200)
    expect(await visit(site, '/', { 'sec-purpose': 'prefetch' })).toBe(200)

    const stats = await analytics.getStats(principal, { siteId: site.id, days: 7 })
    expect(stats).toMatchObject({ collecting: true, site: { id: site.id, name: 'Measured' }, days: 7, from: '2026-12-01', to: '2026-12-07',
      totals: { pageviews: 4, visitors: 2, notFound: 1 }, sites: [] })
    expect(stats.daily).toHaveLength(7)
    expect(stats.daily.at(-1)).toEqual({ date: '2026-12-07', pageviews: 4, visitors: 2, notFound: 1 })
    expect(stats.top.page).toEqual([{ value: '/', pageviews: 2, visitors: 2 }, { value: '/guide/', pageviews: 2, visitors: 1 }])
    expect(stats.top.referrer).toEqual([{ value: 'news.example.org', pageviews: 1, visitors: 1 }])
    expect(stats.top.country).toEqual([{ value: 'IT', pageviews: 3, visitors: 1 }])
    expect(stats.top.browser.map((entry) => entry.value)).toEqual(['Chrome', 'Safari'])
    expect(stats.top.device.map((entry) => entry.value)).toEqual(['desktop', 'mobile'])
    expect(stats.top.language).toEqual([{ value: 'it', pageviews: 1, visitors: 1 }])
  })

  it('never stores visitor addresses or user agents', async () => {
    const { db, analytics, publicSite, visit } = await setup()
    const site = await publicSite('Private data')
    await visit(site, '/', { 'x-forwarded-for': '203.0.113.77' })
    analytics.flush()
    const tables = db.sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'analytics_%'").all() as Array<{ name: string }>
    const stored = tables.flatMap(({ name }) => db.sql.prepare(`SELECT * FROM ${name}`).all()).map((row) => JSON.stringify(row)).join('\n')
    expect(stored).not.toContain('203.0.113.77')
    expect(stored).not.toContain('Chrome/131')
  })

  it('measures only public sites with statistics turned on, and keeps history when turned off', async () => {
    const { sites, analytics, principal, publicSite, visit } = await setup()
    const hidden = await publicSite('Hidden', 'private')
    await visit(hidden, '/')
    expect(await analytics.getStats(principal, { siteId: hidden.id })).toMatchObject({ collecting: false, totals: { pageviews: 0 } })

    const unmeasured = await publicSite('Unmeasured', 'public', false)
    expect(unmeasured.analytics).toBe(false)
    expect(await visit(unmeasured, '/')).toBe(200)
    expect(await analytics.getStats(principal, { siteId: unmeasured.id })).toMatchObject({ collecting: false, totals: { pageviews: 0 } })

    const measured = await publicSite('Measured')
    await visit(measured, '/')
    const off = await sites.setAnalytics(principal, { siteId: measured.id, operationId: randomUUID(), expectedVersion: measured.version, analytics: false })
    expect(off.site).toMatchObject({ analytics: false, version: measured.version + 1 })
    await visit(measured, '/')
    expect(await analytics.getStats(principal, { siteId: measured.id })).toMatchObject({ collecting: false, totals: { pageviews: 1 } })
  })

  it('stops counting while the owner has no privacy policy', async () => {
    const { settings, analytics, principal, publicSite, visit } = await setup()
    const site = await publicSite('Policy')
    settings.update(principal, { privacyPolicy: null })
    await visit(site, '/')
    expect(await analytics.getStats(principal, { siteId: site.id })).toMatchObject({ collecting: false, totals: { pageviews: 0 } })
    expect(await analytics.getStats(principal, {})).toMatchObject({ collecting: false })
    settings.update(principal, { privacyPolicy: { kind: 'external', url: 'https://example.com/privacy' } })
    await visit(site, '/')
    expect(await analytics.getStats(principal, { siteId: site.id })).toMatchObject({ collecting: true, totals: { pageviews: 1 } })
  })

  it('defaults new sites to statistics off and replays analytics changes', async () => {
    const { sites, principal } = await setup()
    const { site } = await sites.createSite(principal, { operationId: randomUUID(), name: 'Default', files: [{ path: 'index.html', content: 'x' }] })
    expect(site.analytics).toBe(false)
    const command = { siteId: site.id, operationId: randomUUID(), expectedVersion: site.version, analytics: true }
    const first = await sites.setAnalytics(principal, command)
    expect(await sites.setAnalytics(principal, command)).toEqual(first)
    const unchanged = await sites.setAnalytics(principal, { ...command, operationId: randomUUID(), expectedVersion: first.site.version })
    expect(unchanged.site.version).toBe(first.site.version)
  })

  it('forgets visitors and deletes the salt when the day changes', async () => {
    const { db, analytics, principal, publicSite, visit, advance } = await setup()
    const site = await publicSite('Daily')
    await visit(site, '/')
    analytics.flush()
    const firstSalt = db.sql.prepare('SELECT day, salt FROM analytics_salts').all()
    expect(firstSalt).toHaveLength(1)
    advance(24 * 60 * 60 * 1000)
    analytics.flush()
    expect(db.sql.prepare('SELECT count(*) count FROM analytics_salts').get()).toEqual({ count: 0 })
    expect(db.sql.prepare('SELECT count(*) count FROM analytics_seen').get()).toEqual({ count: 0 })
    await visit(site, '/')
    const stats = await analytics.getStats(principal, { siteId: site.id, days: 2 })
    // The same person is a new visitor on a new day; days are never deduplicated against each other.
    expect(stats.daily.map((day) => day.visitors)).toEqual([1, 1])
    expect(stats.totals).toMatchObject({ pageviews: 2, visitors: 2 })
    expect(db.sql.prepare('SELECT day FROM analytics_salts').all()).toEqual([{ day: '2026-12-08' }])
  })

  it('keeps the salt across a restart on the same day', async () => {
    const { db, config, sites, analytics, principal, publicSite, visit } = await setup()
    const site = await publicSite('Restart')
    await visit(site, '/')
    analytics.close()
    const restarted = await createAnalytics(config, db, sites, { now: () => Date.parse('2026-12-07T18:00:00Z') })
    try {
      restarted.record(new Request(`${site.url}/`, { headers: { ...navigation, 'x-forwarded-for': '203.0.113.7' } }), { site: { id: site.id, ownerId: principal.ownerId, visibility: 'public', analytics: true }, path: '/', notFound: false })
      expect((await restarted.getStats(principal, { siteId: site.id, days: 1 })).totals).toMatchObject({ pageviews: 2, visitors: 1 })
    } finally { restarted.close() }
  })

  it('deletes aggregates beyond retention and with their site', async () => {
    const { db, sites, analytics, principal, publicSite, visit, advance } = await setup()
    const site = await publicSite('Retained')
    await visit(site, '/')
    analytics.flush()
    advance(400 * 24 * 60 * 60 * 1000)
    analytics.flush()
    expect(db.sql.prepare('SELECT count(*) count FROM analytics_daily').get()).toEqual({ count: 1 })
    advance(400 * 24 * 60 * 60 * 1000)
    analytics.flush()
    expect(db.sql.prepare('SELECT count(*) count FROM analytics_daily').get()).toEqual({ count: 0 })

    const deleted = await publicSite('Deleted')
    await visit(deleted, '/')
    analytics.flush()
    await sites.deleteSite(principal, { siteId: deleted.id, operationId: randomUUID(), expectedVersion: deleted.version })
    await sites.runCleanup()
    expect(db.sql.prepare('SELECT count(*) count FROM analytics_daily WHERE site_id=?').get(deleted.id)).toEqual({ count: 0 })
    expect(db.sql.prepare('SELECT count(*) count FROM analytics_dimensions WHERE site_id=?').get(deleted.id)).toEqual({ count: 0 })
  })

  it('reports every active site of the owner, busiest first, over REST', async () => {
    const { config, auth, sites, analytics, principal, publicSite, visit } = await setup()
    const quiet = await publicSite('Quiet')
    const busy = await publicSite('Busy')
    await visit(quiet, '/')
    await visit(busy, '/')
    await visit(busy, '/guide/', { 'x-forwarded-for': '198.51.100.1' })
    const api = createApiHandler(config, auth, sites, analytics)
    const key = auth.createKey(principal, 'Stats test').key
    const get = async (path: string) => (await api(new Request(`${config.appOrigin}${path}`, { headers: { authorization: `Bearer ${key}` } })))!
    const overview = await get('/api/stats?days=7')
    expect(overview.status).toBe(200)
    expect(await overview.json()).toMatchObject({ site: null, days: 7, totals: { pageviews: 3, visitors: 3 },
      sites: [{ siteId: busy.id, name: 'Busy', pageviews: 2, visitors: 2 }, { siteId: quiet.id, name: 'Quiet', pageviews: 1, visitors: 1 }] })
    const single = await get(`/api/sites/${busy.id}/stats`)
    expect(await single.json()).toMatchObject({ site: { id: busy.id }, days: 30, totals: { pageviews: 2 } })
    expect((await get('/api/stats?days=0')).status).toBe(400)
    expect((await get('/api/stats?days=7&days=8')).status).toBe(400)
    expect((await get(`/api/sites/${'f'.repeat(32)}/stats`)).status).toBe(404)
  })
})
