import { useId, useState } from 'react'
import type { SiteView } from '../../server/sites'
import { normalizeSiteSubdomain, siteSubdomainProblem } from '../../shared/site-subdomain'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Spinner } from '../ui/spinner'
import { isUnauthorized, isVersionConflict, messageFrom, requestJson } from './api'
import { ErrorMessage } from './error-message'

/** The site URL a subdomain would produce, or the rule it breaks. Empty input means no subdomain. */
export function subdomainPreview(input: string, contentOrigin: string) {
  const label = normalizeSiteSubdomain(input.trim())
  if (!label) return { subdomain: null, problem: null, url: null }
  const problem = siteSubdomainProblem(label)
  const base = new URL(contentOrigin)
  return { subdomain: label, problem, url: problem ? null : `${base.protocol}//${label}.${base.host}` }
}

export function SubdomainField({ value, onChange, contentOrigin, disabled, placeholderUrl }: {
  value: string
  onChange: (value: string) => void
  contentOrigin: string
  disabled?: boolean
  placeholderUrl: string
}) {
  const preview = subdomainPreview(value, contentOrigin)
  const previewId = useId()
  return <div className="mt-4">
    <label className="block text-sm font-medium text-slate-700">Subdomain <span className="font-normal text-slate-400">(optional)</span>
      <Input className="mt-1 font-mono" value={value} maxLength={63} disabled={disabled} spellCheck={false} autoCapitalize="none" autoComplete="off"
        aria-invalid={preview.problem ? true : undefined} aria-describedby={previewId} onChange={(event) => onChange(event.target.value)} />
    </label>
    <p id={previewId} className={`mt-1.5 break-all text-xs ${preview.problem ? 'text-red-700' : 'text-slate-500'}`}>
      {preview.problem ?? <>Address: <span className="font-mono">{preview.url ?? placeholderUrl}</span></>}
    </p>
  </div>
}

export function SubdomainDialog({ site, csrfToken, contentOrigin, onClose, onSaved, onReload, onUnauthorized }: {
  site: SiteView
  csrfToken: string
  contentOrigin: string
  onClose: () => void
  onSaved: () => Promise<void>
  onReload: () => Promise<void>
  onUnauthorized: () => void
}) {
  const [value, setValue] = useState(site.subdomain ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One command per intended change, so an ambiguous failure can be retried as a replay.
  const [operationId, setOperationId] = useState(() => crypto.randomUUID())
  const preview = subdomainPreview(value, contentOrigin)
  const unchanged = preview.subdomain === site.subdomain
  const base = new URL(contentOrigin)
  const generatedUrl = `${base.protocol}//${site.id}.${base.host}`

  async function save(subdomain: string | null) {
    if (saving) return
    setSaving(true); setError(null)
    try {
      await requestJson(`/web/sites/${encodeURIComponent(site.id)}/subdomain`, {
        method: 'POST', body: JSON.stringify({ csrfToken, operationId, expectedVersion: site.version, subdomain }),
      })
      await onSaved()
    } catch (cause) {
      if (isUnauthorized(cause)) return onUnauthorized()
      if (isVersionConflict(cause)) { setOperationId(crypto.randomUUID()); await onReload() }
      setError(messageFrom(cause))
    } finally { setSaving(false) }
  }

  return <dialog aria-label="Change subdomain" className="m-auto w-[calc(100%_-_2rem)] max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl backdrop:bg-slate-950/40"
    ref={(dialog) => { if (dialog && !dialog.open) dialog.showModal() }} onCancel={(event) => { if (saving) event.preventDefault(); else onClose() }}>
    <h2 className="text-lg font-semibold text-slate-950">Change subdomain</h2>
    <p className="mt-2 text-sm text-slate-600">Choose the address where “{site.name}” is served. Leave it empty to use the generated address.</p>
    <SubdomainField value={value} onChange={(next) => { setValue(next); setOperationId(crypto.randomUUID()); setError(null) }}
      contentOrigin={contentOrigin} disabled={saving} placeholderUrl={generatedUrl} />
    {site.subdomain && !unchanged && <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900" role="note">
      Links to <span className="break-all font-mono">{site.url}</span> will stop working, and another site can take that name. Data visitors stored in their browser for this site will not carry over.
    </p>}
    {error && <div className="mt-4"><ErrorMessage>{error}</ErrorMessage></div>}
    <div className="mt-5 flex flex-wrap gap-2">
      <Button disabled={saving || unchanged || !!preview.problem} onClick={() => void save(preview.subdomain)}>
        {saving && <Spinner />}
        {preview.subdomain ? 'Save subdomain' : 'Use generated address'}
      </Button>
      <Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
    </div>
  </dialog>
}
