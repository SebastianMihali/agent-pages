import { ChevronRight, Info } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import type { DailyStats, Stats, StatsEntry } from '../../server/analytics'
import { cn } from '../ui/cn'
import { isUnauthorized, messageFrom, requestJson } from './api'
import { ErrorMessage } from './error-message'

const periods = [7, 30, 90] as const
const numbers = new Intl.NumberFormat('en-US')
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const longDate = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })
const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })
const series = [
  { key: 'pageviews', label: 'Page views', color: '#257de0' },
  { key: 'visitors', label: 'Visitors', color: '#f47230' },
] as const

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`)
function displayName(names: Intl.DisplayNames, code: string) {
  try { return names.of(code) ?? code } catch { return code }
}

/**
 * Statistics for one site, or for every active site when `site` is omitted.
 * The site's state explains why it may have no new data; `controls` sit beside the heading.
 */
export function StatsPanel({ site, controls, onSelectSite, onUnauthorized, className }: {
  site?: Readonly<{ id: string; version: number; visibility: 'public' | 'private'; analytics: boolean }>
  controls?: ReactNode
  onSelectSite?: (siteId: string) => void
  onUnauthorized: () => void
  className?: string
}) {
  const [days, setDays] = useState<number>(30)
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(0)
  const siteId = site?.id
  // A new site version can change what is collected; reload with it.
  const version = site?.version

  const load = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError(null)
    try {
      const base = siteId ? `/web/sites/${encodeURIComponent(siteId)}/stats` : '/web/stats'
      const result = await requestJson<Stats>(`${base}?days=${days}`)
      if (current === request.current) setStats(result)
    } catch (cause) {
      if (current !== request.current) return
      if (isUnauthorized(cause)) onUnauthorized()
      else setError(messageFrom(cause))
    } finally {
      if (current === request.current) setLoading(false)
    }
  }, [days, onUnauthorized, siteId, version])

  useEffect(() => {
    void load()
    return () => { request.current += 1 }
  }, [load])

  const installation = !siteId
  const Heading = installation ? 'h2' : 'h3'
  const level = installation ? 3 : 4
  return <section aria-labelledby={`stats-heading-${siteId ?? 'all'}`} className={className}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <Heading id={`stats-heading-${siteId ?? 'all'}`} className="text-sm font-semibold text-slate-900">Statistics</Heading>
        <p className="mt-1 text-xs leading-5 text-slate-500">Cookieless visits to public sites. Visitors are counted once per day{installation ? ' and site' : ''}.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
      {controls}
      <div role="group" aria-label="Statistics period" className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-sm">
        {periods.map((period) => <button key={period} type="button" aria-pressed={days === period} onClick={() => setDays(period)}
          className={cn('h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300',
            days === period ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900')}>
          {period} days
        </button>)}
      </div>
      </div>
    </div>

    {stats && !stats.collecting && <Notice>{!stats.privacyPolicy ? 'Statistics need a privacy policy that tells visitors about them. Add one in Settings to start counting visits.'
      : !site ? 'No site is counting visits. Turn statistics on in the detail of a public site.'
      : !site.analytics ? 'Statistics are off for this site. Earlier statistics stay available.'
      : site.visibility === 'private' ? 'Visits are counted only while the site is public.'
      : 'This site is not counting visits.'}</Notice>}
    {error && <div className="mt-4"><ErrorMessage>{error}</ErrorMessage></div>}

    {!stats && loading ? <div aria-label="Loading statistics" className="mt-4 h-72 animate-pulse rounded-lg bg-slate-100" /> : stats && <div aria-busy={loading} className="mt-4">
      <dl className="grid grid-cols-3 gap-3">
        <Total label="Page views" value={stats.totals.pageviews} />
        <Total label="Visitors" value={stats.totals.visitors} />
        <Total label="Not found" value={stats.totals.notFound} />
      </dl>
      <DailyChart daily={stats.daily} />
      <div className={cn('mt-4 grid gap-3', installation ? 'lg:grid-cols-3' : 'sm:grid-cols-2')}>
        {installation && <SiteRanking level={level} stats={stats} onSelectSite={onSelectSite} />}
        {!installation && <TopList level={level} title="Pages" entries={stats.top.page} label={(value) => <span className="font-mono">{value}</span>} />}
        <TopList level={level} title="Referrers" entries={stats.top.referrer} />
        <TopList level={level} title="Countries" entries={stats.top.country} label={(value) => displayName(regionNames, value)}
          footer={<>IP geolocation by <a className="underline hover:text-slate-700" href="https://db-ip.com" rel="noopener noreferrer" target="_blank">DB-IP</a></>} />
        {!installation && <>
          <TopList level={level} title="Browsers" entries={stats.top.browser} />
          <TopList level={level} title="Operating systems" entries={stats.top.os} />
          <TopList level={level} title="Devices" entries={stats.top.device} label={(value) => value.charAt(0).toUpperCase() + value.slice(1)} />
          <TopList level={level} title="Languages" entries={stats.top.language} label={(value) => displayName(languageNames, value)} />
        </>}
      </div>
    </div>}
  </section>
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="mt-4 flex gap-2 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">
    <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-slate-400" />
    <span>{children}</span>
  </p>
}

function Total({ label, value }: { label: string; value: number }) {
  return <div className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2.5">
    <dt className="text-[10px] font-semibold uppercase leading-4 tracking-[0.08em] text-slate-500 sm:text-[11px] sm:tracking-[0.1em]">{label}</dt>
    <dd className="mt-1 truncate text-xl font-semibold tabular-nums tracking-tight text-slate-950">{numbers.format(value)}</dd>
  </div>
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.clientWidth)
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

/** A ceiling of 1, 2 or 5 × 10ⁿ, so the gridlines land on round values. */
function niceCeiling(value: number) {
  if (value <= 4) return 4
  const magnitude = 10 ** Math.floor(Math.log10(value))
  return [1, 2, 2.5, 5, 10].map((step) => step * magnitude).find((candidate) => candidate >= value)!
}

const chartHeight = 176
const frame = { top: 8, right: 8, bottom: 24 }

function DailyChart({ daily }: { daily: readonly DailyStats[] }) {
  const [container, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const maximum = niceCeiling(Math.max(0, ...daily.map((day) => Math.max(day.pageviews, day.visitors))))
  const ticks = [0, maximum / 2, maximum]
  // Room for the widest axis label at 11px, such as "10,000", plus its gap to the plot.
  const plot = { ...frame, left: 16 + Math.max(...ticks.map((tick) => numbers.format(tick).length)) * 6.5 }
  const innerWidth = Math.max(0, width - plot.left - plot.right)
  const innerHeight = chartHeight - plot.top - plot.bottom
  const x = (index: number) => plot.left + (daily.length === 1 ? innerWidth / 2 : (index / (daily.length - 1)) * innerWidth)
  const y = (value: number) => plot.top + innerHeight - (value / maximum) * innerHeight
  const path = (key: 'pageviews' | 'visitors') => daily.map((day, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(day[key]).toFixed(1)}`).join('')
  const labels = [0, Math.floor((daily.length - 1) / 2), daily.length - 1]
  const empty = daily.every((day) => day.pageviews === 0)

  function pick(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - bounds.left - plot.left) / Math.max(1, innerWidth)
    setActive(Math.min(daily.length - 1, Math.max(0, Math.round(ratio * (daily.length - 1)))))
  }
  function step(event: KeyboardEvent<SVGSVGElement>) {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -daily.length, End: daily.length }
    if (!(event.key in moves)) return
    event.preventDefault()
    setActive((current) => Math.min(daily.length - 1, Math.max(0, (current ?? daily.length - 1) + moves[event.key]!)))
  }

  const point = active === null ? null : daily[active]
  return <figure className="mt-4">
    <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
      {series.map((item) => <span key={item.key} className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="h-0.5 w-3.5 rounded-full" style={{ backgroundColor: item.color }} />{item.label}
      </span>)}
    </figcaption>
    <div ref={container} className="relative mt-2">
      {width > 0 && <svg width={width} height={chartHeight} role="img" tabIndex={0}
        aria-label={`Daily page views and visitors, ${shortDate.format(dateOf(daily[0]!.date))} to ${shortDate.format(dateOf(daily.at(-1)!.date))}. Use the arrow keys to read each day.`}
        className="block touch-pan-y rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300"
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setActive(null)} onKeyDown={step} onBlur={() => setActive(null)}>
        {ticks.map((tick) => <g key={tick}>
          <line x1={plot.left} x2={width - plot.right} y1={y(tick)} y2={y(tick)} stroke="#e2e8f0" strokeDasharray={tick ? '2 3' : undefined} />
          <text x={plot.left - 8} y={y(tick)} dy="0.32em" textAnchor="end" className="fill-slate-500 text-[11px] tabular-nums">{numbers.format(tick)}</text>
        </g>)}
        {[...new Set(labels)].map((index) => <text key={index} x={x(index)} y={chartHeight - 6}
          textAnchor={index === 0 ? 'start' : index === daily.length - 1 ? 'end' : 'middle'} className="fill-slate-500 text-[11px]">
          {shortDate.format(dateOf(daily[index]!.date))}
        </text>)}
        {daily.length > 1 && <path d={`${path('pageviews')}L${x(daily.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`} fill={series[0].color} fillOpacity={0.08} />}
        {point && <line x1={x(active!)} x2={x(active!)} y1={plot.top} y2={plot.top + innerHeight} stroke="#94a3b8" />}
        {series.map((item) => <path key={item.key} d={path(item.key)} fill="none" stroke={item.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        {point && series.map((item) => <circle key={item.key} cx={x(active!)} cy={y(point[item.key])} r={4} fill={item.color} stroke="#fff" strokeWidth={2} />)}
      </svg>}
      {empty && width > 0 && <p className="pointer-events-none absolute inset-x-0 top-12 text-center text-xs text-slate-500">No visits in this period</p>}
      {point && <div role="status" className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
        style={x(active!) > width / 2 ? { right: width - x(active!) + 12 } : { left: x(active!) + 12 }}>
        <p className="font-medium text-slate-900">{longDate.format(dateOf(point.date))}</p>
        {series.map((item) => <p key={item.key} className="mt-1 flex items-center gap-2 text-slate-600">
          <span aria-hidden="true" className="h-0.5 w-3 rounded-full" style={{ backgroundColor: item.color }} />
          <strong className="font-semibold tabular-nums text-slate-950">{numbers.format(point[item.key])}</strong>{item.label.toLowerCase()}
        </p>)}
        {point.notFound > 0 && <p className="mt-1 text-slate-500">{numbers.format(point.notFound)} not found</p>}
      </div>}
    </div>
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer select-none text-slate-500 hover:text-slate-700">Daily table</summary>
      <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200">
        <table className="w-full text-left tabular-nums">
          <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr>
            <th className="px-3 py-2 font-medium">Date</th><th className="px-3 py-2 text-right font-medium">Page views</th>
            <th className="px-3 py-2 text-right font-medium">Visitors</th><th className="px-3 py-2 text-right font-medium">Not found</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">{[...daily].reverse().map((day) => <tr key={day.date}>
            <td className="px-3 py-1.5">{shortDate.format(dateOf(day.date))}</td><td className="px-3 py-1.5 text-right">{numbers.format(day.pageviews)}</td>
            <td className="px-3 py-1.5 text-right">{numbers.format(day.visitors)}</td><td className="px-3 py-1.5 text-right">{numbers.format(day.notFound)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </figure>
}

function TopList({ level, title, entries, label = (value) => value, footer }: {
  level: 3 | 4
  title: string
  entries: readonly StatsEntry[]
  label?: (value: string) => React.ReactNode
  footer?: React.ReactNode
}) {
  const top = Math.max(1, ...entries.map((entry) => entry.visitors))
  const Heading = level === 3 ? 'h3' : 'h4'
  return <section aria-label={title} className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
    <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">
      <Heading>{title}</Heading><span>Visitors</span>
    </div>
    {entries.length === 0 ? <p className="py-4 text-center text-xs text-slate-500">No data yet</p> : <ol className="mt-2 space-y-1">
      {entries.map((entry) => <li key={entry.value} className="relative flex items-center justify-between gap-3 rounded px-2 py-1 text-xs"
        title={`${numbers.format(entry.visitors)} visitors · ${numbers.format(entry.pageviews)} page views`}>
        <span aria-hidden="true" className="absolute inset-y-0 left-0 rounded bg-blue-50" style={{ width: `${(entry.visitors / top) * 100}%` }} />
        <span className="relative min-w-0 truncate text-slate-800">{entry.value === '(other)' ? 'Other' : label(entry.value)}</span>
        <span className="relative shrink-0 font-medium tabular-nums text-slate-950">{numbers.format(entry.visitors)}</span>
      </li>)}
    </ol>}
    {footer && <p className="mt-2 text-[11px] text-slate-500">{footer}</p>}
  </section>
}

function SiteRanking({ level, stats, onSelectSite }: { level: 3 | 4; stats: Stats; onSelectSite?: (siteId: string) => void }) {
  const Heading = level === 3 ? 'h3' : 'h4'
  return <section aria-label="Sites" className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">
      <Heading>Sites</Heading><span className="text-right">Views</span><span className="w-14 text-right">Visitors</span>
    </div>
    {stats.sites.length === 0 ? <p className="py-4 text-center text-xs text-slate-500">No data yet</p> : <ol className="mt-2 divide-y divide-slate-100">
      {stats.sites.map((site) => <li key={site.siteId}>
        <button type="button" disabled={!onSelectSite} onClick={() => onSelectSite?.(site.siteId)}
          className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 rounded px-1 py-1.5 text-left text-xs hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300">
          <span className="flex min-w-0 items-center gap-1 text-slate-800"><span className="truncate">{site.name}</span><ChevronRight aria-hidden="true" className="size-3 shrink-0 text-slate-300" /></span>
          <span className="text-right tabular-nums text-slate-600">{numbers.format(site.pageviews)}</span>
          <span className="w-14 text-right font-medium tabular-nums text-slate-950">{numbers.format(site.visitors)}</span>
        </button>
      </li>)}
    </ol>}
  </section>
}
