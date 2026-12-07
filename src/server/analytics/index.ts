import { createHmac, randomBytes } from 'node:crypto'
import type { AppConfig } from '../config'
import type { AppDatabase } from '../db'
import { logFailure, type Principal } from '../errors'
import type { SiteModule } from '../sites'
import { createSettings, type Settings } from '../settings'
import { canLocate, openCountryLookup, type CountryLookup } from './geo'
import { clientAddress, primaryLanguage, referrerHost, skipReason, software } from './visitor'

export const statsDimensions = ['page', 'referrer', 'country', 'browser', 'os', 'device', 'language'] as const
export type StatsDimension = typeof statsDimensions[number]

export type StatsEntry = Readonly<{ value: string; pageviews: number; visitors: number }>
export type DailyStats = Readonly<{ date: string; pageviews: number; visitors: number; notFound: number }>
export type SiteStatsSummary = Readonly<{ siteId: string; name: string; pageviews: number; visitors: number }>
export type Stats = Readonly<{
  /**
   * Whether visits are being counted now: the owner has a privacy policy and, for a site, it is public
   * with statistics turned on; for the installation, at least one such site exists. Stored statistics
   * remain readable either way.
   */
  collecting: boolean
  /** Whether the owner has a privacy policy; without one nothing is counted. */
  privacyPolicy: boolean
  /** The site these statistics describe, or null for all active sites of the owner. */
  site: Readonly<{ id: string; name: string }> | null
  days: number
  from: string
  to: string
  totals: Readonly<{ pageviews: number; visitors: number; notFound: number }>
  daily: readonly DailyStats[]
  top: Readonly<Record<StatsDimension, readonly StatsEntry[]>>
  /** Per-site totals for the installation scope, busiest first; empty for a single site. */
  sites: readonly SiteStatsSummary[]
}>

export type ContentHit = Readonly<{
  site: Readonly<{ id: string; ownerId: string; visibility: 'public' | 'private'; analytics: boolean }>
  path: string
  notFound: boolean
}>

export interface Analytics {
  /**
   * Count a response served by a site. Only public sites with statistics turned on are counted,
   * and only while their owner has a privacy policy.
   * Never throws; it must not affect serving.
   */
  record(request: Request, hit: ContentHit): void
  getStats(principal: Principal, query: Readonly<{ siteId?: string; days?: number }>): Promise<Stats>
  /** Whether a country database is loaded; without one, every country is unknown. */
  readonly countries: boolean
  flush(): void
  close(): void
}

type PendingHit = Readonly<{
  siteId: string
  day: string
  notFound: boolean
  visitor: Buffer
  dimensions: ReadonlyArray<readonly [StatsDimension, string | null]>
}>

/** Retention of aggregated statistics, after which whole days are deleted. */
export const retentionMonths = 25
const topLimit = 10
/** Distinct values kept per site, day and dimension; further values are counted as `(other)`. */
const maxValuesPerDay = 100
const maxPending = 5_000
const flushIntervalMs = 5_000

function utcDay(milliseconds: number) { return new Date(milliseconds).toISOString().slice(0, 10) }
function shiftDays(day: string, days: number) { return utcDay(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000) }
function retentionCutoff(day: string) {
  const date = new Date(`${day}T00:00:00Z`)
  return utcDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - retentionMonths, date.getUTCDate()))
}

function migrate(sql: AppDatabase['sql']) {
  sql.transaction(() => {
    if (sql.prepare('SELECT 1 FROM __migrations WHERE name=?').get('0006_analytics')) return
    sql.exec(`
      CREATE TABLE analytics_salts (day TEXT PRIMARY KEY, salt BLOB NOT NULL);
      CREATE TABLE analytics_seen (site_id TEXT NOT NULL, day TEXT NOT NULL, scope TEXT NOT NULL, visitor BLOB NOT NULL,
        PRIMARY KEY(site_id,day,scope,visitor)) WITHOUT ROWID;
      CREATE TABLE analytics_daily (site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE, day TEXT NOT NULL,
        pageviews INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0, not_found INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(site_id,day)) WITHOUT ROWID;
      CREATE INDEX analytics_daily_day ON analytics_daily(day);
      CREATE TABLE analytics_dimensions (site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE, day TEXT NOT NULL,
        dimension TEXT NOT NULL CHECK(dimension IN (${statsDimensions.map((name) => `'${name}'`).join(',')})), value TEXT NOT NULL,
        pageviews INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(site_id,day,dimension,value)) WITHOUT ROWID;
      CREATE INDEX analytics_dimensions_day ON analytics_dimensions(day);
      INSERT INTO __migrations(name) VALUES ('0006_analytics');
    `)
  })()
}

/**
 * First-party, cookieless audience measurement for public sites.
 *
 * A visitor is identified only within one site and one UTC day, by an HMAC of their address and
 * User-Agent under a random salt that is replaced, and the old one deleted, when the day changes.
 * Addresses are never stored. Only daily aggregates outlive the day.
 */
export async function createAnalytics(config: AppConfig, database: AppDatabase, sites: SiteModule, options: {
  now?: () => number
  countryOf?: CountryLookup
  /** Owner settings; read from the same database when omitted. */
  ownerSettings?: Settings
} = {}): Promise<Analytics> {
  const { sql } = database
  migrate(sql)
  const settings = config.analytics
  const ownerSettings = options.ownerSettings ?? createSettings(database)
  const hasPolicy = (ownerId: string) => ownerSettings.get(ownerId).privacyPolicy !== null
  const now = options.now ?? Date.now
  const countryOf = options.countryOf ?? await openCountryLookup(settings.geoipDatabasePath)
  let salt: { day: string; value: Buffer } | undefined
  let maintainedDay: string | undefined
  let pending: PendingHit[] = []

  const statements = {
    salt: sql.prepare('SELECT salt FROM analytics_salts WHERE day=?'),
    replaceSalts: sql.transaction((day: string, value: Buffer) => {
      sql.prepare('DELETE FROM analytics_salts').run()
      sql.prepare('INSERT INTO analytics_salts(day,salt) VALUES (?,?)').run(day, value)
    }),
    siteExists: sql.prepare('SELECT 1 FROM sites WHERE id=?'),
    ensureDay: sql.prepare('INSERT OR IGNORE INTO analytics_daily(site_id,day) VALUES (?,?)'),
    notFound: sql.prepare('UPDATE analytics_daily SET not_found=not_found+1 WHERE site_id=? AND day=?'),
    pageview: sql.prepare('UPDATE analytics_daily SET pageviews=pageviews+1, visitors=visitors+? WHERE site_id=? AND day=?'),
    seen: sql.prepare('INSERT OR IGNORE INTO analytics_seen(site_id,day,scope,visitor) VALUES (?,?,?,?)'),
    bump: sql.prepare('UPDATE analytics_dimensions SET pageviews=pageviews+1, visitors=visitors+? WHERE site_id=? AND day=? AND dimension=? AND value=?'),
    distinct: sql.prepare('SELECT count(*) count FROM analytics_dimensions WHERE site_id=? AND day=? AND dimension=?'),
    insertValue: sql.prepare(`INSERT INTO analytics_dimensions(site_id,day,dimension,value,pageviews,visitors) VALUES (?,?,?,?,1,?)
      ON CONFLICT(site_id,day,dimension,value) DO UPDATE SET pageviews=pageviews+1, visitors=visitors+excluded.visitors`),
  }

  function saltFor(day: string) {
    if (salt?.day === day) return salt.value
    const stored = statements.salt.get(day) as { salt: Buffer } | undefined
    let value = stored?.salt
    if (!value) {
      value = randomBytes(32)
      statements.replaceSalts(day, value)
    }
    salt = { day, value }
    return value
  }

  function countValue(hit: PendingHit, dimension: StatsDimension, value: string, fresh: boolean) {
    const visitors = fresh ? 1 : 0
    if (statements.bump.run(visitors, hit.siteId, hit.day, dimension, value).changes > 0) return
    const { count } = statements.distinct.get(hit.siteId, hit.day, dimension) as { count: number }
    statements.insertValue.run(hit.siteId, hit.day, dimension, count >= maxValuesPerDay ? '(other)' : value, visitors)
  }

  const apply = sql.transaction((hits: readonly PendingHit[]) => {
    for (const hit of hits) {
      // The site may have been removed since the hit was served.
      if (!statements.siteExists.get(hit.siteId)) continue
      statements.ensureDay.run(hit.siteId, hit.day)
      if (hit.notFound) { statements.notFound.run(hit.siteId, hit.day); continue }
      const newVisitor = statements.seen.run(hit.siteId, hit.day, '', hit.visitor).changes > 0
      statements.pageview.run(newVisitor ? 1 : 0, hit.siteId, hit.day)
      for (const [dimension, value] of hit.dimensions) {
        if (value === null) continue
        // Page and referrer vary within a visit, so their visitors are deduplicated per value.
        const fresh = dimension === 'page' || dimension === 'referrer'
          ? statements.seen.run(hit.siteId, hit.day, `${dimension}:${value}`, hit.visitor).changes > 0
          : newVisitor
        countValue(hit, dimension, value, fresh)
      }
    }
  })

  /** Delete salts and visitor hashes from earlier days, and aggregates beyond retention. */
  function maintain() {
    const today = utcDay(now())
    if (maintainedDay === today) return
    sql.transaction(() => {
      sql.prepare('DELETE FROM analytics_salts WHERE day<>?').run(today)
      sql.prepare('DELETE FROM analytics_seen WHERE day<>?').run(today)
      const cutoff = retentionCutoff(today)
      sql.prepare('DELETE FROM analytics_daily WHERE day<?').run(cutoff)
      sql.prepare('DELETE FROM analytics_dimensions WHERE day<?').run(cutoff)
    })()
    if (salt && salt.day !== today) salt = undefined
    maintainedDay = today
  }

  function flush() {
    const hits = pending
    pending = []
    try {
      if (hits.length) apply(hits)
    } catch (error) {
      // The batch is one transaction, so nothing was written: keep the hits for the next flush.
      // Half the buffer stays free, so a persistent failure is retried every few thousand hits.
      pending = hits.concat(pending).slice(-Math.floor(maxPending / 2))
      logFailure('analytics_flush_failed', error)
    }
    try { maintain() } catch (error) { logFailure('analytics_maintenance_failed', error) }
  }

  maintain()
  const timer = setInterval(flush, flushIntervalMs)
  timer.unref()

  function top(dimension: StatsDimension, range: readonly unknown[], scope: string) {
    return sql.prepare(`SELECT d.value value, sum(d.pageviews) pageviews, sum(d.visitors) visitors FROM analytics_dimensions d
      ${scope} AND d.dimension=? GROUP BY d.value ORDER BY visitors DESC, pageviews DESC, d.value LIMIT ?`)
      .all(...range, dimension, topLimit) as StatsEntry[]
  }

  return {
    countries: canLocate(countryOf),
    record(request, hit) {
      if (hit.site.visibility !== 'public' || !hit.site.analytics) return
      try {
        // Header checks are cheap; the policy lookup reads SQLite.
        if (skipReason(request) !== null || !hasPolicy(hit.site.ownerId)) return
        const day = utcDay(now())
        const agent = request.headers.get('user-agent')!.trim()
        const address = clientAddress(request.headers, settings.clientIpHeader)
        const visitor = createHmac('sha256', saltFor(day)).update(`${hit.site.id}\n${address}\n${agent}`).digest().subarray(0, 16)
        const { browser, os, device } = software(agent)
        pending.push({ siteId: hit.site.id, day, notFound: hit.notFound, visitor, dimensions: hit.notFound ? [] : [
          ['page', hit.path.slice(0, 512)],
          ['referrer', referrerHost(request.headers, new URL(request.url).hostname)],
          ['country', countryOf(address)],
          ['browser', browser], ['os', os], ['device', device],
          ['language', primaryLanguage(request.headers)],
        ] })
        if (pending.length >= maxPending) flush()
      } catch (error) { logFailure('analytics_record_failed', error) }
    },

    async getStats(principal, query) {
      // Buffered hits become visible immediately to the owner.
      flush()
      const days = query.days ?? 30
      const to = utcDay(now())
      const from = shiftDays(to, 1 - days)
      const site = query.siteId ? await sites.getSite(principal, query.siteId) : null
      const scope = site
        ? 'WHERE d.site_id=? AND d.day BETWEEN ? AND ?'
        : "JOIN sites s ON s.id=d.site_id WHERE s.owner_id=? AND s.lifecycle='active' AND d.day BETWEEN ? AND ?"
      const range = [site ? site.id : principal.ownerId, from, to] as const
      const rows = sql.prepare(`SELECT d.day date, sum(d.pageviews) pageviews, sum(d.visitors) visitors, sum(d.not_found) notFound
        FROM analytics_daily d ${scope} GROUP BY d.day`).all(...range) as DailyStats[]
      const byDay = new Map(rows.map((row) => [row.date, row]))
      const daily = Array.from({ length: days }, (_, index) => {
        const date = shiftDays(from, index)
        return byDay.get(date) ?? { date, pageviews: 0, visitors: 0, notFound: 0 }
      })
      const totals = daily.reduce((sum, day) => ({ pageviews: sum.pageviews + day.pageviews,
        visitors: sum.visitors + day.visitors, notFound: sum.notFound + day.notFound }), { pageviews: 0, visitors: 0, notFound: 0 })
      const summaries = site ? [] : sql.prepare(`SELECT s.id siteId, s.name name, sum(d.pageviews) pageviews, sum(d.visitors) visitors
        FROM analytics_daily d ${scope} GROUP BY s.id HAVING sum(d.pageviews)>0 ORDER BY pageviews DESC, visitors DESC, s.name LIMIT 50`)
        .all(...range) as SiteStatsSummary[]
      const privacyPolicy = hasPolicy(principal.ownerId)
      const collecting = privacyPolicy && (site
        ? site.visibility === 'public' && site.analytics && (site.expiresAt === null || Date.parse(site.expiresAt) > now())
        : !!sql.prepare(`SELECT 1 FROM sites WHERE owner_id=? AND lifecycle='active' AND visibility='public' AND analytics=1
            AND (expires_at_ms IS NULL OR expires_at_ms>?) LIMIT 1`).get(principal.ownerId, now()))
      return {
        collecting,
        privacyPolicy,
        site: site ? { id: site.id, name: site.name } : null,
        days, from, to, totals, daily,
        top: {
          page: top('page', range, scope), referrer: top('referrer', range, scope), country: top('country', range, scope),
          browser: top('browser', range, scope), os: top('os', range, scope), device: top('device', range, scope),
          language: top('language', range, scope),
        },
        sites: summaries,
      }
    },

    flush,
    close() {
      clearInterval(timer)
      flush()
    },
  }
}
