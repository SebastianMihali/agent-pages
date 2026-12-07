import { z } from 'zod'
import type { AppDatabase } from '../db'
import { DomainError, type Principal } from '../errors'
import { audit } from '../audit'
import { allowedDefaultExpiresInSeconds, initialDefaultExpiresInSeconds } from '../sites/expiration'

const optionalText = (max: number) => z.string().trim().max(max).transform((value) => value || null).nullable()

/**
 * The owner's privacy policy, shared by every site. `generated` builds the page at `/_agent/privacy`
 * from these fields; `external` redirects that path to a policy published elsewhere.
 */
export const privacyPolicySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('generated'),
    controller: z.string().trim().min(1).max(200),
    address: z.string().trim().min(1).max(500),
    email: z.email().max(254),
    taxId: optionalText(50),
    dpo: optionalText(254),
    notes: optionalText(20_000),
  }),
  z.strictObject({
    kind: z.literal('external'),
    url: z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(2048),
  }),
])
export type PrivacyPolicy = z.output<typeof privacyPolicySchema>

export type OwnerSettings = Readonly<{
  /** Expiration applied when a new site omits one. */
  defaultExpiresInSeconds: number | null
  /** Whether new sites start with statistics on. Applies only while a privacy policy is configured. */
  defaultAnalytics: boolean
  /** Null until the owner configures a policy; public sites then need no privacy link. */
  privacyPolicy: PrivacyPolicy | null
  /** When the policy last changed, shown as its "last updated" date. */
  privacyPolicyUpdatedAt: string | null
}>

export const settingsUpdateSchema = z.strictObject({
  defaultExpiresInSeconds: z.number().int().refine((value) => allowedDefaultExpiresInSeconds.has(value)).nullable().optional(),
  defaultAnalytics: z.boolean().optional(),
  privacyPolicy: privacyPolicySchema.nullable().optional(),
})
export type SettingsUpdate = z.input<typeof settingsUpdateSchema>

/** Owner-wide preferences: site defaults and the privacy policy. Edited from the dashboard only. */
export interface Settings {
  get(ownerId: string): OwnerSettings
  /** Apply the given fields and leave the others unchanged. Clearing the policy also turns the statistics default off. */
  update(principal: Principal, update: SettingsUpdate): OwnerSettings
}

type Row = { default_expires_in_seconds: number | null; default_analytics: 0 | 1; privacy_json: string | null; privacy_updated_at_ms: number | null }

function migrate(sql: AppDatabase['sql']) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS __migrations (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS owner_settings (owner_id TEXT PRIMARY KEY, default_expires_in_seconds INTEGER, updated_at_ms INTEGER NOT NULL);
    INSERT OR IGNORE INTO __migrations(name) VALUES ('0004_owner_settings');
  `)
  sql.transaction(() => {
    if (sql.prepare('SELECT 1 FROM __migrations WHERE name=?').get('0008_owner_privacy')) return
    sql.exec(`
      ALTER TABLE owner_settings ADD COLUMN default_analytics INTEGER NOT NULL DEFAULT 0 CHECK(default_analytics IN (0,1));
      ALTER TABLE owner_settings ADD COLUMN privacy_json TEXT;
      ALTER TABLE owner_settings ADD COLUMN privacy_updated_at_ms INTEGER;
      INSERT INTO __migrations(name) VALUES ('0008_owner_privacy');
    `)
  })()
}

export function createSettings(database: Pick<AppDatabase, 'sql'>, options: Readonly<{ now?: () => Date }> = {}): Settings {
  const { sql } = database
  migrate(sql)
  const now = () => (options.now?.() ?? new Date()).getTime()
  const select = sql.prepare<[string], Row>(`SELECT default_expires_in_seconds, default_analytics, privacy_json, privacy_updated_at_ms
    FROM owner_settings WHERE owner_id=?`)
  const upsert = sql.prepare(`INSERT INTO owner_settings(owner_id,default_expires_in_seconds,default_analytics,privacy_json,privacy_updated_at_ms,updated_at_ms)
    VALUES (?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET default_expires_in_seconds=excluded.default_expires_in_seconds,
    default_analytics=excluded.default_analytics, privacy_json=excluded.privacy_json, privacy_updated_at_ms=excluded.privacy_updated_at_ms,
    updated_at_ms=excluded.updated_at_ms`)

  const read = (ownerId: string) => select.get(ownerId) ?? { default_expires_in_seconds: initialDefaultExpiresInSeconds,
    default_analytics: 0, privacy_json: null, privacy_updated_at_ms: null } satisfies Row
  const view = (row: Row): OwnerSettings => {
    const privacyPolicy = row.privacy_json === null ? null : privacyPolicySchema.parse(JSON.parse(row.privacy_json))
    return {
      defaultExpiresInSeconds: row.default_expires_in_seconds,
      defaultAnalytics: row.default_analytics === 1 && privacyPolicy !== null,
      privacyPolicy,
      privacyPolicyUpdatedAt: privacyPolicy && row.privacy_updated_at_ms !== null ? new Date(row.privacy_updated_at_ms).toISOString() : null,
    }
  }

  return {
    get: (ownerId) => view(read(ownerId)),
    update(principal, input) {
      const parsed = settingsUpdateSchema.safeParse(input)
      if (!parsed.success) throw new DomainError('INVALID_INPUT', 'Settings are invalid', { issues: parsed.error.issues.map((issue) => issue.path.join('.')) })
      const update = parsed.data
      return sql.transaction(() => {
        const current = read(principal.ownerId)
        const timestamp = now()
        const privacyJson = update.privacyPolicy === undefined ? current.privacy_json
          : update.privacyPolicy === null ? null : JSON.stringify(update.privacyPolicy)
        const policyChanged = privacyJson !== current.privacy_json
        const defaultAnalytics = privacyJson === null ? false : update.defaultAnalytics ?? current.default_analytics === 1
        if (update.defaultAnalytics && privacyJson === null) {
          throw new DomainError('PRIVACY_POLICY_REQUIRED', 'Configure a privacy policy before turning statistics on')
        }
        const row: Row = {
          default_expires_in_seconds: update.defaultExpiresInSeconds === undefined ? current.default_expires_in_seconds : update.defaultExpiresInSeconds,
          default_analytics: defaultAnalytics ? 1 : 0,
          privacy_json: privacyJson,
          privacy_updated_at_ms: privacyJson === null ? null : policyChanged ? timestamp : current.privacy_updated_at_ms,
        }
        upsert.run(principal.ownerId, row.default_expires_in_seconds, row.default_analytics, row.privacy_json, row.privacy_updated_at_ms, timestamp)
        if (policyChanged) audit({ event: 'privacy_policy_changed', ownerId: principal.ownerId, configured: privacyJson !== null })
        return view(row)
      })()
    },
  }
}
