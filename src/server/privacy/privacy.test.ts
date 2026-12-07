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
import { createSettings, type PrivacyPolicy } from '../settings'
import { renderMarkdown } from './markdown'
import { policyLanguage } from './page'
import { createPrivacy, hasPrivacyLink, privacyFooter } from '.'

const host = '0123456789abcdef0123456789abcdef.sites.example.com'
const generated: PrivacyPolicy = { kind: 'generated', controller: 'Example S.r.l.', address: 'Via Roma 1\n00100 Roma', email: 'privacy@example.com',
  taxId: 'IT01234567890', dpo: null, notes: '## Hosting\nThe server keeps **no** access logs. <script>alert(1)</script>\n- [Provider](https://provider.example)' }

describe('privacy link detection', () => {
  it('accepts relative and same-site absolute links to the privacy page', () => {
    for (const html of [
      privacyFooter,
      '<a href=/_agent/privacy>Privacy</a>',
      "<a class='x' href='_agent/privacy?lang=it'>Privacy</a>",
      `<a href="https://${host}/_agent/privacy">Privacy</a>`,
      '<A HREF = "/_agent/privacy#top">Privacy</A>',
    ]) expect(hasPrivacyLink(html, host), html).toBe(true)
  })

  it('rejects other paths, other hosts and text that only mentions the path', () => {
    for (const html of [
      '<p>See /_agent/privacy</p>',
      '<a href="/privacy">Privacy</a>',
      '<a href="https://other.sites.example.com/_agent/privacy">Privacy</a>',
      '<a href="/_agent/privacy/extra">Privacy</a>',
      '<a data-href="/_agent/privacy">Privacy</a>',
    ]) expect(hasPrivacyLink(html, host), html).toBe(false)
  })
})

describe('policy rendering', () => {
  it('chooses Italian or English from the query, then Accept-Language', () => {
    const language = (url: string, acceptLanguage?: string) =>
      policyLanguage(new Request(url, { headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {} }))
    expect(language('https://x/_agent/privacy', 'it-IT,it;q=0.9,en;q=0.8')).toBe('it')
    expect(language('https://x/_agent/privacy', 'de-DE,en;q=0.5,it;q=0.4')).toBe('en')
    expect(language('https://x/_agent/privacy', 'it;q=0,en')).toBe('en')
    expect(language('https://x/_agent/privacy', 'fr')).toBe('en')
    expect(language('https://x/_agent/privacy')).toBe('en')
    expect(language('https://x/_agent/privacy?lang=it', 'en')).toBe('it')
    expect(language('https://x/_agent/privacy?lang=de', 'it')).toBe('it')
  })

  it('renders owner Markdown without raw HTML or unsafe links', () => {
    const html = renderMarkdown('# Title\nA *b* **c** [ok](https://example.com) [bad](javascript:alert(1))\n\n1. one\n2. two\n- x\n<img src=x onerror=alert(1)>')
    expect(html).toContain('<h3>Title</h3>')
    expect(html).toContain('<em>b</em> <strong>c</strong> <a href="https://example.com">ok</a> [bad](javascript:alert(1))')
    expect(html).toContain('<ol><li>one</li><li>two</li></ol>\n<ul><li>x</li></ul>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
  })
})

describe('privacy page and warnings', () => {
  const cleanup: Array<() => Promise<void>> = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  async function setup() {
    const directory = await mkdtemp(join(tmpdir(), 'agp-privacy-'))
    const db = openDatabase(directory)
    const config = parseConfig({ DATA_DIR: directory, APP_ORIGIN: 'https://app.example.com', CONTENT_BASE_DOMAIN: 'sites.example.com',
      ADMIN_USERNAME: 'owner', ADMIN_PASSWORD_HASH: `scrypt$131072$8$1$${'a'.repeat(32)}$${'b'.repeat(64)}` })
    const auth = createAuth(db, config)
    const settings = createSettings(db, { now: () => new Date('2026-12-07T10:00:00Z') })
    const sites = await createSiteModule(config, db, { settings })
    cleanup.push(async () => { await sites.close(); db.close(); await rm(directory, { recursive: true, force: true }) })
    const privacy = createPrivacy(settings, sites)
    const principal = { ownerId: auth.ownerId }
    const content = createContentHandler(config, sites, createAccess(db, auth, sites), undefined, privacy)
    const api = createApiHandler(config, auth, sites, undefined, privacy)
    const key = auth.createKey(principal, 'Privacy').key
    const rest = async (path: string, method = 'GET', body?: unknown) => (await api(new Request(`${config.appOrigin}${path}`, { method,
      headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) })))!
    async function site(index: string, visibility: 'public' | 'private' = 'public') {
      const { site } = await sites.createSite(principal, { operationId: randomUUID(), name: 'Policy', files: [{ path: 'index.html', content: index }] })
      if (visibility === 'private') return site
      return (await sites.setVisibility(principal, { siteId: site.id, operationId: randomUUID(), expectedVersion: 1, visibility })).site
    }
    const page = (target: { id: string; url: string }, query = '', headers: Record<string, string> = {}, method = 'GET') =>
      content(new Request(`${target.url}/_agent/privacy${query}`, { method, headers }), target.id)
    return { settings, sites, privacy, principal, rest, site, page }
  }

  it('returns 404 until a policy is configured, then serves it in the visitor language', async () => {
    const { settings, sites, principal, site, page } = await setup()
    const target = await site('<h1>Home</h1>')
    expect((await page(target)).status).toBe(404)

    settings.update(principal, { privacyPolicy: generated })
    const english = await page(target)
    expect(english.status).toBe(200)
    expect(english.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(english.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(english.headers.get('vary')).toBe('accept-language')
    const text = await english.text()
    expect(text).toContain('<html lang="en">')
    expect(text).toContain('<strong>Example S.r.l.</strong><br>Via Roma 1<br>00100 Roma')
    expect(text).toContain('VAT or tax ID: IT01234567890')
    expect(text).not.toContain('Data protection officer')
    expect(text).toContain('<h3>Hosting</h3>')
    expect(text).toContain('&lt;script&gt;')
    expect(text).not.toContain('Visit statistics')
    expect(text).toContain('Last updated: 7 December 2026')
    expect(text).toContain('<a href="?lang=it"')

    const italian = await (await page(target, '', { 'accept-language': 'it-IT,it;q=0.9' })).text()
    expect(italian).toContain('<html lang="it">')
    expect(italian).toContain('Titolare del trattamento')
    expect(italian).toContain('Ultimo aggiornamento: 7 dicembre 2026')
    expect(await (await page(target, '?lang=en', { 'accept-language': 'it' })).text()).toContain('<html lang="en">')

    await sites.setAnalytics(principal, { siteId: target.id, operationId: randomUUID(), expectedVersion: target.version, analytics: true })
    expect(await (await page(target)).text()).toContain('<h2>Visit statistics</h2>')
    const head = await page(target, '', {}, 'HEAD')
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await page(target, '', {}, 'POST')).status).toBe(404)
  })

  it('redirects to an external policy and keeps private sites closed', async () => {
    const { settings, principal, site, page } = await setup()
    settings.update(principal, { privacyPolicy: { kind: 'external', url: 'https://example.com/privacy' } })
    const target = await site('<h1>Home</h1>')
    const redirect = await page(target)
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('location')).toBe('https://example.com/privacy')
    const hidden = await site('<h1>Hidden</h1>', 'private')
    expect((await page(hidden)).status).toBe(404)
    // Private sites are for the owner, who opens them from the dashboard.
    expect((await page(hidden, '', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).status).toBe(404)
  })

  it('warns about public sites whose index.html lacks the link, over REST', async () => {
    const { settings, principal, rest } = await setup()
    expect(await (await rest('/api/publishing-requirements')).json()).toEqual({ privacyPolicy: null })
    expect((await rest('/api/publishing-requirements?x=1')).status).toBe(400)
    expect((await rest('/api/publishing-requirements', 'POST')).status).toBe(405)
    const created = await (await rest('/api/sites', 'POST', { operationId: randomUUID(), name: 'Warned', files: [{ path: 'index.html', content: '<h1>Home</h1>' }] })).json()
    const base = `/api/sites/${created.site.id}`
    // Without a policy, public sites need no link.
    const published = await (await rest(`${base}/visibility`, 'PUT', { operationId: randomUUID(), expectedVersion: 1, visibility: 'public' })).json()
    expect(published.warnings).toBeUndefined()

    settings.update(principal, { privacyPolicy: generated })
    expect((await (await rest('/api/publishing-requirements')).json()).privacyPolicy).toMatchObject({ footer: privacyFooter })
    const written = await (await rest(`${base}/files`, 'PUT', { operationId: randomUUID(), expectedVersion: 2, files: [{ path: 'about.html', content: 'About' }] })).json()
    expect(written.warnings).toEqual(['privacy_link_missing'])
    const fixed = await (await rest(`${base}/files`, 'PUT', { operationId: randomUUID(), expectedVersion: 3,
      files: [{ path: 'index.html', content: `<h1>Home</h1>${privacyFooter}` }] })).json()
    expect(fixed.warnings).toBeUndefined()
    const hidden = await (await rest(`${base}/files`, 'PUT', { operationId: randomUUID(), expectedVersion: 4, files: [{ path: 'index.html', content: 'none' }] })).json()
    expect(hidden.warnings).toEqual(['privacy_link_missing'])
    const privateAgain = await (await rest(`${base}/visibility`, 'PUT', { operationId: randomUUID(), expectedVersion: 5, visibility: 'private' })).json()
    expect(privateAgain.warnings).toBeUndefined()
  })
})
