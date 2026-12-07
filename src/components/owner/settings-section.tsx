import { ArrowUpRight, Check } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Button } from '../ui/button'
import { Dialog } from '../ui/dialog'
import { Input } from '../ui/input'
import { Spinner } from '../ui/spinner'
import { isUnauthorized, messageFrom, requestJson } from './api'
import type { BrowserSettings, OwnerSettings, PrivacyPolicy } from './api'
import { ErrorMessage } from './error-message'

type PolicyKind = 'none' | PrivacyPolicy['kind']
type PolicyDraft = { kind: PolicyKind; controller: string; address: string; email: string; taxId: string; dpo: string; notes: string; url: string }

const expirationOptions = [
  { value: '86400', label: '1 day' },
  { value: '604800', label: '7 days' },
  { value: '2592000', label: '30 days' },
  { value: 'never', label: 'Never' },
]

const policyKinds: ReadonlyArray<{ value: PolicyKind; label: string; description: string }> = [
  { value: 'none', label: 'None', description: 'No privacy page. Statistics stay off.' },
  { value: 'generated', label: 'Generated', description: 'Agent Pages writes it in English and Italian from your details.' },
  { value: 'external', label: 'Your own page', description: 'Link to a policy you publish elsewhere.' },
]

function draftFrom(policy: PrivacyPolicy | null): PolicyDraft {
  const empty = { controller: '', address: '', email: '', taxId: '', dpo: '', notes: '', url: '' }
  if (!policy) return { kind: 'none', ...empty }
  if (policy.kind === 'external') return { ...empty, kind: 'external', url: policy.url }
  return { ...empty, kind: 'generated', controller: policy.controller, address: policy.address, email: policy.email,
    taxId: policy.taxId ?? '', dpo: policy.dpo ?? '', notes: policy.notes ?? '' }
}

function policyFrom(draft: PolicyDraft): PrivacyPolicy | null {
  if (draft.kind === 'none') return null
  if (draft.kind === 'external') return { kind: 'external', url: draft.url.trim() }
  return { kind: 'generated', controller: draft.controller, address: draft.address, email: draft.email.trim(),
    taxId: draft.taxId || null, dpo: draft.dpo || null, notes: draft.notes || null }
}

const formatDate = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(new Date(value))

export function SettingsSection({ csrfToken, onUnauthorized }: { csrfToken: string; onUnauthorized: () => void }) {
  const [settings, setSettings] = useState<BrowserSettings | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    requestJson<BrowserSettings>('/web/settings').then(setSettings).catch((cause: unknown) => {
      if (isUnauthorized(cause)) onUnauthorized()
      else setLoadError(messageFrom(cause))
    })
  }, [onUnauthorized])

  /** Save some fields and keep the rest of the loaded settings. */
  async function save(update: Partial<Pick<OwnerSettings, 'defaultExpiresInSeconds' | 'defaultAnalytics' | 'privacyPolicy'>>) {
    const saved = await requestJson<OwnerSettings>('/web/settings', { method: 'POST', body: JSON.stringify({ csrfToken, ...update }) })
    setSettings((current) => current ? { ...current, ...saved } : current)
  }

  return (
    <section aria-labelledby="settings-heading" className="min-w-0">
      <div className="mb-7">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Installation</p>
        <h1 id="settings-heading" className="mt-2 text-3xl font-semibold tracking-[-0.035em] text-slate-950">Settings</h1>
        <p className="mt-2 text-sm text-slate-500">Defaults for new sites and the privacy policy every public site links to.</p>
      </div>
      {loadError && <ErrorMessage>{loadError}</ErrorMessage>}
      {!settings && !loadError && <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-slate-500" role="status"><Spinner />Loading settings…</div>}
      {settings && <div className="grid gap-6">
        <SiteDefaults settings={settings} save={save} onUnauthorized={onUnauthorized} />
        <PrivacySettings settings={settings} save={save} onUnauthorized={onUnauthorized} />
        <StatisticsInfo countries={settings.countries} />
      </div>}
    </section>
  )
}

type Save = (update: Partial<Pick<OwnerSettings, 'defaultExpiresInSeconds' | 'defaultAnalytics' | 'privacyPolicy'>>) => Promise<void>

function Card({ title, description, labelledBy, children }: { title: string; description: ReactNode; labelledBy: string; children: ReactNode }) {
  return (
    <section aria-labelledby={labelledBy} className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 p-5 sm:p-6">
        <h2 id={labelledBy} className="text-base font-semibold text-slate-950">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-500">{description}</p>
      </div>
      <div className="p-5 sm:p-6">{children}</div>
    </section>
  )
}

function SiteDefaults({ settings, save, onUnauthorized }: { settings: BrowserSettings; save: Save; onUnauthorized: () => void }) {
  const [busy, setBusy] = useState<'expiration' | 'analytics' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const hintId = useId()

  async function change(field: 'expiration' | 'analytics', update: Parameters<Save>[0]) {
    setBusy(field)
    setError(null)
    try { await save(update) } catch (cause) {
      if (isUnauthorized(cause)) onUnauthorized()
      else setError(messageFrom(cause))
    } finally { setBusy(null) }
  }

  return (
    <Card labelledBy="site-defaults-heading" title="Site defaults" description="Applied to sites created after you change them. Each site can still be changed on its own.">
      <div className="grid gap-6 sm:grid-cols-2">
        <label className="block">
          <span className="block text-sm font-medium text-slate-900">New sites expire after</span>
          <span className="mt-0.5 block text-xs text-slate-500">Agents can choose another expiration when they create a site.</span>
          <span className="mt-3 flex items-center gap-2">
            <select
              className="h-10 w-full max-w-48 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 disabled:opacity-60"
              disabled={busy !== null}
              onChange={(event) => void change('expiration', { defaultExpiresInSeconds: event.target.value === 'never' ? null : Number(event.target.value) })}
              value={settings.defaultExpiresInSeconds === null ? 'never' : String(settings.defaultExpiresInSeconds)}
            >
              {expirationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            {busy === 'expiration' && <Spinner />}
          </span>
        </label>
        <div>
          <label className="flex items-start gap-3">
            <input
              aria-describedby={hintId}
              checked={settings.defaultAnalytics}
              className="mt-1 size-4 accent-slate-900 disabled:cursor-not-allowed"
              disabled={busy !== null || !settings.privacyPolicy}
              onChange={(event) => void change('analytics', { defaultAnalytics: event.target.checked })}
              type="checkbox"
            />
            <span>
              <span className="block text-sm font-medium text-slate-900">Turn on statistics for new sites</span>
              <span id={hintId} className="mt-0.5 block text-xs leading-5 text-slate-500">
                {settings.privacyPolicy
                  ? 'Visits are counted only while a site is public.'
                  : 'Configure a privacy policy first: it tells visitors about statistics.'}
              </span>
            </span>
            {busy === 'analytics' && <Spinner />}
          </label>
        </div>
      </div>
      {error && <div className="mt-4"><ErrorMessage>{error}</ErrorMessage></div>}
    </Card>
  )
}

function Field({ label, hint, optional, children }: { label: string; hint?: string; optional?: boolean; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-slate-900">{label}{optional && <span className="font-normal text-slate-500"> (optional)</span>}</span>
      {hint && <span className="mt-0.5 block text-xs leading-5 text-slate-500">{hint}</span>}
      <span className="mt-2 block">{children}</span>
    </label>
  )
}

const textareaClass = 'w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-950 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-slate-400 focus:ring-4 focus:ring-slate-100 disabled:bg-slate-50'

function PrivacySettings({ settings, save, onUnauthorized }: { settings: BrowserSettings; save: Save; onUnauthorized: () => void }) {
  const [draft, setDraft] = useState(() => draftFrom(settings.privacyPolicy))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const savedPolicy = settings.privacyPolicy
  const dirty = JSON.stringify(policyFrom(draft)) !== JSON.stringify(savedPolicy)
  // Show the policy as the server stored it, trimmed and with blank fields removed.
  const savedKey = JSON.stringify(savedPolicy)
  useEffect(() => { setDraft(draftFrom(JSON.parse(savedKey) as PrivacyPolicy | null)) }, [savedKey])
  const set = (field: keyof PolicyDraft) => (event: { target: { value: string } }) => {
    setSaved(false)
    setDraft((current) => ({ ...current, [field]: event.target.value }))
  }

  async function persist() {
    setBusy(true)
    setError(null)
    try {
      await save({ privacyPolicy: policyFrom(draft) })
      setSaved(true)
      setConfirmRemoval(false)
    } catch (cause) {
      if (isUnauthorized(cause)) onUnauthorized()
      else setError(messageFrom(cause))
    } finally { setBusy(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (draft.kind === 'none' && savedPolicy) setConfirmRemoval(true)
    else void persist()
  }

  return (
    <Card labelledBy="privacy-heading" title="Privacy policy" description={<>One policy for all your sites, served on each of them at <span className="font-mono text-xs text-slate-700">/_agent/privacy</span>. Agents are told to link it from every public site.</>}>
      {!savedPolicy && <p role="note" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        No privacy policy is configured, so statistics are paused on every site and <span className="font-mono text-xs">/_agent/privacy</span> returns 404.
      </p>}
      <form onSubmit={submit} aria-busy={busy}>
        <fieldset>
          <legend className="text-sm font-medium text-slate-900">Policy</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {policyKinds.map((option) => <label key={option.value}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3 transition-colors hover:bg-slate-50 has-[:checked]:border-slate-900 has-[:checked]:bg-slate-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-slate-300">
              <input className="mt-0.5 accent-slate-900 focus-visible:outline-none" type="radio" name="privacy-kind" value={option.value}
                checked={draft.kind === option.value} disabled={busy} onChange={() => { setSaved(false); setDraft((current) => ({ ...current, kind: option.value })) }} />
              <span>
                <span className="block text-sm font-medium text-slate-900">{option.label}</span>
                <span className="mt-0.5 block text-xs leading-5 text-slate-500">{option.description}</span>
              </span>
            </label>)}
          </div>
        </fieldset>

        {draft.kind === 'generated' && <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <Field label="Controller name" hint="The person or company responsible for the sites.">
            <Input autoComplete="organization" disabled={busy} maxLength={200} onChange={set('controller')} required value={draft.controller} />
          </Field>
          <Field label="Contact email" hint="Where visitors can exercise their rights.">
            <Input autoComplete="email" disabled={busy} maxLength={254} onChange={set('email')} required type="email" value={draft.email} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Address">
              <textarea autoComplete="street-address" className={textareaClass} disabled={busy} maxLength={500} onChange={set('address')} required rows={2} value={draft.address} />
            </Field>
          </div>
          <Field label="VAT or tax ID" optional>
            <Input disabled={busy} maxLength={50} onChange={set('taxId')} value={draft.taxId} />
          </Field>
          <Field label="Data protection officer" optional hint="Name or email, if you have appointed one.">
            <Input disabled={busy} maxLength={254} onChange={set('dpo')} value={draft.dpo} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Additional information" optional hint="Markdown, shown in both languages as written: for example the hosting provider, server logs or embedded services. Headings, lists, bold, italic and links are supported.">
              <textarea className={`${textareaClass} font-mono text-xs leading-5`} disabled={busy} maxLength={20_000} onChange={set('notes')} rows={6} value={draft.notes} />
            </Field>
          </div>
          <p className="text-xs leading-5 text-slate-500 sm:col-span-2">
            The page explains what visiting a site processes, cookies and visitors’ rights, and adds the statistics section on sites that count visits. Visitors see it in Italian or English, following their browser.
          </p>
        </div>}

        {draft.kind === 'external' && <div className="mt-6 max-w-xl">
          <Field label="Policy URL" hint="An https address. /_agent/privacy redirects there, so the policy must cover statistics if you turn them on.">
            <Input disabled={busy} inputMode="url" maxLength={2048} onChange={set('url')} pattern="https://.*" placeholder="https://example.com/privacy" required type="url" value={draft.url} />
          </Field>
        </div>}

        {error && !confirmRemoval && <div className="mt-5"><ErrorMessage>{error}</ErrorMessage></div>}
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-5">
          <Button disabled={busy || !dirty} type="submit">{busy && <Spinner />}Save policy</Button>
          {dirty && savedPolicy && <Button disabled={busy} onClick={() => { setDraft(draftFrom(savedPolicy)); setError(null) }} type="button" variant="ghost">Discard changes</Button>}
          {saved && !dirty && <span className="inline-flex items-center gap-1.5 text-sm text-emerald-700" role="status"><Check aria-hidden="true" className="size-4" />Saved</span>}
          {savedPolicy && !dirty && <a className="inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:text-blue-900"
            href="/web/settings/privacy-preview" rel="noopener noreferrer" target="_blank">Preview<ArrowUpRight aria-hidden="true" className="size-3.5" /></a>}
          {settings.privacyPolicyUpdatedAt && <span className="text-xs text-slate-500 sm:ml-auto">Last updated {formatDate(settings.privacyPolicyUpdatedAt)}</span>}
        </div>
      </form>
      {confirmRemoval && <Dialog label="Confirm privacy policy removal" title="Remove the privacy policy?" busy={busy}
        onClose={() => { setConfirmRemoval(false); setError(null) }}
        actions={<>
          <Button disabled={busy} onClick={() => void persist()} variant="danger">{busy && <Spinner />}Remove policy</Button>
          <Button data-autofocus disabled={busy} onClick={() => setConfirmRemoval(false)} variant="secondary">Cancel</Button>
        </>}>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          Every site stops counting visits, and <span className="font-mono text-xs">/_agent/privacy</span> returns 404, so existing privacy links break. Statistics already collected are kept.
        </p>
        {error && <div className="mt-4"><ErrorMessage>{error}</ErrorMessage></div>}
      </Dialog>}
    </Card>
  )
}

function StatisticsInfo({ countries }: { countries: boolean }) {
  return (
    <Card labelledBy="statistics-info-heading" title="Statistics" description="Cookieless counts of visits to public sites that have statistics turned on. Turn them on per site from its detail.">
      <dl className="grid gap-5 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-medium text-slate-900">Kept for each site and day</dt>
          <dd className="mt-1 leading-6 text-slate-600">Page views, visitors, 404s, and the top pages, referring sites, countries, browsers, operating systems, device types and languages. Kept for 25 months.</dd>
        </div>
        <div>
          <dt className="font-medium text-slate-900">Never stored</dt>
          <dd className="mt-1 leading-6 text-slate-600">IP addresses, full browser identifiers, query strings and referrer paths. Visitors are recognized for one day only, and opted-out browsers (Do Not Track, Global Privacy Control) are not counted.</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="font-medium text-slate-900">Countries</dt>
          <dd className="mt-1 leading-6 text-slate-600">
            {countries
              ? <>Located with the DB-IP Lite country database, inside this installation. <a className="text-blue-700 hover:text-blue-900" href="https://db-ip.com" rel="noopener noreferrer" target="_blank">IP Geolocation by DB-IP</a>.</>
              : 'No country database is installed, so every country is unknown. The Docker image includes one; see the operations guide to add it elsewhere.'}
          </dd>
        </div>
      </dl>
    </Card>
  )
}
