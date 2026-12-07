import { isDomainError, logFailure, type Principal } from '../errors'
import type { Settings } from '../settings'
import type { RevisionLease, SiteModule, SiteView } from '../sites'
import { policyLanguage, renderPolicyPage } from './page'

/** Served on every site's own origin, so the same relative link works everywhere. */
export const privacyPath = '/_agent/privacy'
export const privacyFooter = `<footer><a href="${privacyPath}">Privacy</a></footer>`

export type PublishingWarning = 'privacy_link_missing'

export type PublishingRequirements = Readonly<{
  /** Null while the owner has no privacy policy: public sites then need no privacy link. */
  privacyPolicy: Readonly<{
    path: typeof privacyPath
    appliesTo: 'public sites'
    footer: string
    instructions: string
  }> | null
}>

export interface Privacy {
  /** What every site must contain, for agents to read before they publish. */
  requirements(ownerId: string): PublishingRequirements
  /** Requirements the site's active revision misses. Only public sites are checked. */
  warnings(principal: Principal, site: SiteView): Promise<readonly PublishingWarning[]>
  /** Add `warnings` to a mutation result when its site misses a requirement. */
  annotate<T extends Readonly<{ site: SiteView }>>(principal: Principal, result: T): Promise<T & { warnings?: readonly PublishingWarning[] }>
  /** The response for `/_agent/privacy` on a site whose content the visitor may read. */
  respond(request: Request, site: RevisionLease['site'], host: string): Response | null
  /** The policy as a site with statistics on shows it, for the owner to check. */
  preview(request: Request, ownerId: string, host: string): Response | null
}

const linkInstructions = `Every public site must link to the owner's privacy policy at ${privacyPath}. Agent Pages serves that page on every site; do not create a file at that path. Add this footer to the root index.html, or add a link with the same href to the site's existing footer: ${privacyFooter}. Add the link to the site's other HTML pages too. Responses for a public site whose index.html lacks the link include the warning privacy_link_missing.`

/** Whether an HTML document links to the privacy page of the site at `host`, relatively or absolutely. */
export function hasPrivacyLink(html: string, host: string): boolean {
  for (const match of html.matchAll(/(?<![\w-])href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
    const value = (match[1] ?? match[2] ?? match[3]).trim()
    try {
      const url = new URL(value, `https://${host}/`)
      if ((url.protocol === 'https:' || url.protocol === 'http:') && url.host === host && url.pathname === privacyPath) return true
    } catch { /* Not a URL: keep looking. */ }
  }
  return false
}

async function readPrefix(body: ReadableStream<Uint8Array>, maximumBytes: number): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (bytes < maximumBytes) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      text += decoder.decode(chunk.value, { stream: true })
    }
    return text + decoder.decode()
  } finally { await reader.cancel(); reader.releaseLock() }
}

const maxCheckedBytes = 2 * 1024 * 1024
const maxCachedRevisions = 1000

export function createPrivacy(settings: Settings, sites: SiteModule): Privacy {
  // Revisions are immutable, so a revision's link check never changes.
  const linked = new Map<string, boolean>()

  async function revisionLinks(principal: Principal, site: SiteView) {
    const cached = linked.get(site.revisionId)
    if (cached !== undefined) return cached
    const file = await sites.openOwnedFile(principal, { siteId: site.id, path: 'index.html', revisionId: site.revisionId })
    const result = hasPrivacyLink(await readPrefix(file.body, maxCheckedBytes), new URL(site.url).host)
    if (linked.size >= maxCachedRevisions) linked.delete(linked.keys().next().value!)
    linked.set(site.revisionId, result)
    return result
  }

  const privacy: Privacy = {
    requirements(ownerId) {
      return { privacyPolicy: settings.get(ownerId).privacyPolicy
        ? { path: privacyPath, appliesTo: 'public sites', footer: privacyFooter, instructions: linkInstructions }
        : null }
    },

    async warnings(principal, site) {
      if (site.visibility !== 'public' || !settings.get(principal.ownerId).privacyPolicy) return []
      try {
        return await revisionLinks(principal, site) ? [] : ['privacy_link_missing']
      } catch (error) {
        // A site deleted or expired meanwhile has nothing left to warn about.
        if (!isDomainError(error)) logFailure('privacy_link_check_failed', error, { siteId: site.id })
        return []
      }
    },

    async annotate(principal, result) {
      const warnings = await privacy.warnings(principal, result.site)
      return warnings.length ? { ...result, warnings } : result
    },

    respond: (request, site, host) => render(request, site.ownerId, host, site.analytics && site.visibility === 'public'),
    preview: (request, ownerId, host) => render(request, ownerId, host, true),
  }

  function render(request: Request, ownerId: string, host: string, analytics: boolean) {
    const { privacyPolicy, privacyPolicyUpdatedAt } = settings.get(ownerId)
    if (!privacyPolicy) return null
    if (privacyPolicy.kind === 'external') return new Response(null, { status: 302, headers: { location: privacyPolicy.url } })
    const language = policyLanguage(request)
    const html = renderPolicyPage(privacyPolicy, { language, host, analytics, updatedAt: privacyPolicyUpdatedAt })
    return new Response(request.method === 'HEAD' ? null : html, { headers: {
      'content-type': 'text/html; charset=utf-8', 'content-language': language, vary: 'accept-language',
    } })
  }
  return privacy
}

/** The MCP server instructions: what agents must know before publishing. */
export function agentInstructions(requirements: PublishingRequirements): string {
  const base = 'Agent Pages hosts static sites for the owner. New sites are private; make a site public only when the user asks.'
  return requirements.privacyPolicy
    ? `${base} ${requirements.privacyPolicy.instructions} Call get_publishing_requirements to read these requirements again.`
    : `${base} The owner has not configured a privacy policy, so public sites need no privacy link now. Call get_publishing_requirements before publishing to check the current requirements.`
}
