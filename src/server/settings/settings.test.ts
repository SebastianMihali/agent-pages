import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../config'
import { createSiteModule } from '../sites'
import { createSettings } from '.'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))) })

const policy = { kind: 'generated', controller: 'Example S.r.l.', address: 'Via Roma 1, 00100 Roma', email: 'privacy@example.com',
  taxId: 'IT01234567890', dpo: null, notes: null } as const
const owner = { ownerId: 'owner-1' }

async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-pages-settings-'))
  roots.push(dataDir)
  const sql = new Database(join(dataDir, 'database.sqlite'))
  sql.pragma('foreign_keys = ON')
  let clock = Date.parse('2026-12-07T10:00:00Z')
  const settings = createSettings({ sql }, { now: () => new Date(clock) })
  return { dataDir, sql, settings, advance: (ms: number) => { clock += ms } }
}

describe('owner settings', () => {
  it('starts with a seven-day expiration, statistics off and no privacy policy', async () => {
    const { settings, sql } = await fixture()
    expect(settings.get(owner.ownerId)).toEqual({ defaultExpiresInSeconds: 604_800, defaultAnalytics: false, privacyPolicy: null, privacyPolicyUpdatedAt: null })
    sql.close()
  })

  it('updates only the given fields and rejects values outside the allowlists', async () => {
    const { settings, sql } = await fixture()
    expect(settings.update(owner, { defaultExpiresInSeconds: null })).toMatchObject({ defaultExpiresInSeconds: null, privacyPolicy: null })
    expect(settings.update(owner, { privacyPolicy: policy })).toMatchObject({ defaultExpiresInSeconds: null, privacyPolicy: policy })
    expect(settings.update(owner, { defaultExpiresInSeconds: 86_400 })).toMatchObject({ defaultExpiresInSeconds: 86_400, privacyPolicy: policy })
    for (const invalid of [
      { defaultExpiresInSeconds: 60 },
      { privacyPolicy: { ...policy, email: 'not an address' } },
      { privacyPolicy: { ...policy, controller: ' ' } },
      { privacyPolicy: { kind: 'external', url: 'http://example.com/privacy' } },
      { privacyPolicy: { kind: 'external', url: 'javascript:alert(1)' } },
      { unexpected: true },
    ]) expect(() => settings.update(owner, invalid as never)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
    expect(settings.get(owner.ownerId)).toMatchObject({ defaultExpiresInSeconds: 86_400, privacyPolicy: policy })
    sql.close()
  })

  it('stores blank optional policy fields as null and dates only policy changes', async () => {
    const { settings, sql, advance } = await fixture()
    const first = settings.update(owner, { privacyPolicy: { ...policy, taxId: '  ', notes: '' } })
    expect(first.privacyPolicy).toMatchObject({ taxId: null, notes: null })
    expect(first.privacyPolicyUpdatedAt).toBe('2026-12-07T10:00:00.000Z')
    advance(60_000)
    expect(settings.update(owner, { defaultExpiresInSeconds: null }).privacyPolicyUpdatedAt).toBe('2026-12-07T10:00:00.000Z')
    expect(settings.update(owner, { privacyPolicy: first.privacyPolicy }).privacyPolicyUpdatedAt).toBe('2026-12-07T10:00:00.000Z')
    const external = settings.update(owner, { privacyPolicy: { kind: 'external', url: 'https://example.com/privacy' } })
    expect(external.privacyPolicyUpdatedAt).toBe('2026-12-07T10:01:00.000Z')
    sql.close()
  })

  it('turns the statistics default on only with a policy, and off when the policy is cleared', async () => {
    const { settings, sql } = await fixture()
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    expect(() => settings.update(owner, { defaultAnalytics: true })).toThrow(expect.objectContaining({ code: 'PRIVACY_POLICY_REQUIRED' }))
    expect(settings.update(owner, { privacyPolicy: policy, defaultAnalytics: true })).toMatchObject({ defaultAnalytics: true })
    expect(settings.update(owner, { privacyPolicy: null })).toEqual({ defaultExpiresInSeconds: 604_800, defaultAnalytics: false,
      privacyPolicy: null, privacyPolicyUpdatedAt: null })
    expect(settings.update(owner, { privacyPolicy: policy }).defaultAnalytics).toBe(false)
    log.mockRestore()
    sql.close()
  })

  it('applies the statistics default to new sites and requires a policy to turn statistics on', async () => {
    const { dataDir, sql, settings } = await fixture()
    const config = parseConfig({ NODE_ENV: 'test', APP_ORIGIN: 'https://app.example.com', CONTENT_BASE_DOMAIN: 'sites.example.com',
      DATA_DIR: dataDir, ADMIN_USERNAME: 'owner', ADMIN_PASSWORD_HASH: `scrypt$131072$8$1$${'aa'.repeat(16)}$${'bb'.repeat(32)}`, MIN_FREE_DISK_MB: '1' })
    const sites = await createSiteModule(config, { sql, close: () => sql.close() }, { settings })
    const files = [{ path: 'index.html', content: 'x' }]
    await expect(sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Refused', analytics: true, files }))
      .rejects.toMatchObject({ code: 'PRIVACY_POLICY_REQUIRED' })
    const plain = (await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Plain', files })).site
    await expect(sites.setAnalytics(owner, { siteId: plain.id, operationId: crypto.randomUUID(), expectedVersion: 1, analytics: true }))
      .rejects.toMatchObject({ code: 'PRIVACY_POLICY_REQUIRED' })
    expect((await sites.setAnalytics(owner, { siteId: plain.id, operationId: crypto.randomUUID(), expectedVersion: 1, analytics: false })).site.version).toBe(1)

    settings.update(owner, { privacyPolicy: policy, defaultAnalytics: true })
    const measured = (await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Measured', files })).site
    expect(measured.analytics).toBe(true)
    expect((await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'Opted out', analytics: false, files })).site.analytics).toBe(false)
    const explicit = { operationId: crypto.randomUUID(), name: 'Explicit', analytics: true, files }
    const stored = await sites.createSite(owner, explicit)
    // Clearing the policy leaves site switches alone; collection stops because it needs the policy.
    settings.update(owner, { privacyPolicy: null })
    // A retried creation replays its receipt instead of failing on the removed policy.
    expect(await sites.createSite(owner, explicit)).toEqual(stored)
    await expect(sites.createSite(owner, { ...explicit, operationId: crypto.randomUUID() })).rejects.toMatchObject({ code: 'PRIVACY_POLICY_REQUIRED' })
    expect((await sites.getSite(owner, measured.id)).analytics).toBe(true)
    expect((await sites.createSite(owner, { operationId: crypto.randomUUID(), name: 'After clearing', files })).site.analytics).toBe(false)
    await sites.close(); sql.close()
  })
})
