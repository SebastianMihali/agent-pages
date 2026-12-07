import type { PrivacyPolicy } from '../settings'
import { renderMarkdown } from './markdown'

export type PolicyLanguage = 'en' | 'it'
type GeneratedPolicy = Extract<PrivacyPolicy, { kind: 'generated' }>

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

/** `?lang=` wins; otherwise Italian for visitors who prefer it, English for everyone else. */
export function policyLanguage(request: Request): PolicyLanguage {
  const requested = new URL(request.url).searchParams.get('lang')
  if (requested === 'it' || requested === 'en') return requested
  for (const entry of request.headers.get('accept-language')?.split(',') ?? []) {
    const [tag, ...parameters] = entry.trim().toLowerCase().split(';')
    if (parameters.some((parameter) => /^q=0(?:\.0*)?$/.test(parameter.trim()))) continue
    const primary = tag.split('-')[0]
    if (primary === 'it') return 'it'
    if (primary === 'en') return 'en'
  }
  return 'en'
}

const text = {
  en: {
    title: 'Privacy policy',
    intro: (host: string) => `This notice explains how personal data is processed when you visit this website (${host}).`,
    controller: 'Data controller', email: 'Email', taxId: 'VAT or tax ID', dpo: 'Data protection officer',
    visitTitle: 'Data processed when you visit',
    visit: 'To deliver the pages you request, the server that hosts this site necessarily processes your IP address and the information your browser sends with each request, such as the browser type and the requested address. This information is used only to provide the site and protect it from abuse, on the basis of the controller’s legitimate interest (Art. 6(1)(f) GDPR), and is not used to identify you.',
    cookiesTitle: 'Cookies',
    cookies: 'The hosting service does not set cookies or use similar technologies for visitors of this site. If pages of this site embed content from other services, such as fonts, maps or videos, your browser connects to those services, which receive your IP address and process it under their own privacy policies.',
    statsTitle: 'Visit statistics',
    stats: [
      'To count visits, the server computes a pseudonymous identifier from your IP address, your browser’s identification and a random key that changes every day, so repeat visits on the same day are counted once. The identifiers and the key are kept only for that day and deleted after it ends (UTC). Your IP address is not stored, no cookies are set and you are not tracked across days or on other sites.',
      'Only aggregated daily counts are kept: pages visited, referring site, country (derived from your IP address with a local database), browser, operating system, device type and language. They are kept for up to 25 months and are not shared with third parties.',
      'The legal basis is the controller’s legitimate interest in understanding how this site is used (Art. 6(1)(f) GDPR). You can object by enabling Do Not Track or Global Privacy Control in your browser: such visits are not counted.',
    ],
    rightsTitle: 'Your rights',
    rights: (email: string) => `Under Articles 15 to 22 GDPR you can ask the controller for access to your personal data, its rectification or erasure, and the restriction of processing, and you can object to processing based on legitimate interest. Write to ${email}. You also have the right to lodge a complaint with a supervisory authority, in particular in the country where you live or work.`,
    notesTitle: 'Additional information',
    updated: 'Last updated', locale: 'en-GB', other: { lang: 'it', label: 'Leggi in italiano' },
  },
  it: {
    title: 'Informativa sulla privacy',
    intro: (host: string) => `Questa informativa descrive come vengono trattati i dati personali quando visiti questo sito (${host}).`,
    controller: 'Titolare del trattamento', email: 'Email', taxId: 'Partita IVA o codice fiscale', dpo: 'Responsabile della protezione dei dati',
    visitTitle: 'Dati trattati durante la visita',
    visit: 'Per inviarti le pagine richieste, il server che ospita questo sito tratta necessariamente il tuo indirizzo IP e le informazioni che il browser invia con ogni richiesta, come il tipo di browser e l’indirizzo richiesto. Questi dati servono solo a fornire il sito e a proteggerlo da abusi, sulla base del legittimo interesse del titolare (art. 6, par. 1, lett. f del GDPR), e non vengono usati per identificarti.',
    cookiesTitle: 'Cookie',
    cookies: 'Il servizio di hosting non imposta cookie né usa tecnologie simili per i visitatori di questo sito. Se le pagine incorporano contenuti di altri servizi, come font, mappe o video, il browser si collega a quei servizi, che ricevono il tuo indirizzo IP e lo trattano secondo le proprie informative.',
    statsTitle: 'Statistiche delle visite',
    stats: [
      'Per contare le visite, il server calcola un identificativo pseudonimo a partire dal tuo indirizzo IP, dall’identificazione del browser e da una chiave casuale che cambia ogni giorno, così le visite ripetute nello stesso giorno vengono contate una sola volta. Gli identificativi e la chiave vengono conservati solo per quel giorno e cancellati dopo la sua fine (UTC). L’indirizzo IP non viene memorizzato, non vengono impostati cookie e non vieni seguito tra giorni diversi o su altri siti.',
      'Si conservano solo conteggi giornalieri aggregati: pagine visitate, sito di provenienza, paese (ricavato dall’indirizzo IP con un database locale), browser, sistema operativo, tipo di dispositivo e lingua. Sono conservati per un massimo di 25 mesi e non vengono comunicati a terzi.',
      'La base giuridica è il legittimo interesse del titolare a capire come viene usato il sito (art. 6, par. 1, lett. f del GDPR). Puoi opporti attivando Do Not Track o Global Privacy Control nel browser: quelle visite non vengono contate.',
    ],
    rightsTitle: 'I tuoi diritti',
    rights: (email: string) => `In base agli articoli da 15 a 22 del GDPR puoi chiedere al titolare l’accesso ai tuoi dati personali, la loro rettifica o cancellazione e la limitazione del trattamento, e puoi opporti al trattamento basato sul legittimo interesse. Scrivi a ${email}. Hai anche il diritto di proporre reclamo a un’autorità di controllo, in particolare nel Paese in cui vivi o lavori; in Italia è il Garante per la protezione dei dati personali.`,
    notesTitle: 'Informazioni aggiuntive',
    updated: 'Ultimo aggiornamento', locale: 'it-IT', other: { lang: 'en', label: 'Read in English' },
  },
} as const

const style = `:root{color-scheme:light dark;--text:#0f172a;--muted:#475569;--line:#e2e8f0;--link:#1d4ed8;--bg:#fff}
@media (prefers-color-scheme:dark){:root{--text:#e2e8f0;--muted:#94a3b8;--line:#334155;--link:#93c5fd;--bg:#0f172a}}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:42rem;margin:0 auto;padding:3rem 1rem 4rem}
h1{font-size:1.875rem;line-height:1.2;letter-spacing:-.02em;margin:0 0 1rem}
h2{font-size:1.2rem;margin:2.25rem 0 .5rem}h3{font-size:1.05rem;margin:1.5rem 0 .4rem}h4{font-size:1rem;margin:1.25rem 0 .3rem}
p,ul,ol,address{margin:0 0 .9rem}address{font-style:normal}a{color:var(--link);overflow-wrap:anywhere}
footer{margin-top:3rem;padding-top:1rem;border-top:1px solid var(--line);color:var(--muted);font-size:.875rem;display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;justify-content:space-between}`

/** The generated policy for one site. The statistics section appears only when that site counts visits. */
export function renderPolicyPage(policy: GeneratedPolicy, options: Readonly<{
  language: PolicyLanguage
  host: string
  analytics: boolean
  updatedAt: string | null
}>): string {
  const t = text[options.language]
  const email = `<a href="mailto:${escape(policy.email)}">${escape(policy.email)}</a>`
  const lines = [
    `<strong>${escape(policy.controller)}</strong>`,
    ...policy.address.split(/\r?\n/).map((line) => escape(line.trim())).filter(Boolean),
    `${t.email}: ${email}`,
    ...(policy.taxId ? [`${t.taxId}: ${escape(policy.taxId)}`] : []),
    ...(policy.dpo ? [`${t.dpo}: ${escape(policy.dpo)}`] : []),
  ]
  const updated = options.updatedAt
    ? new Intl.DateTimeFormat(t.locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(options.updatedAt))
    : null
  return `<!doctype html>
<html lang="${options.language}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t.title}</title><style>${style}</style></head>
<body><main>
<h1>${t.title}</h1>
<p>${escape(t.intro(options.host))}</p>
<h2>${t.controller}</h2>
<address>${lines.join('<br>')}</address>
<h2>${t.visitTitle}</h2>
<p>${t.visit}</p>
<h2>${t.cookiesTitle}</h2>
<p>${t.cookies}</p>
${options.analytics ? `<h2>${t.statsTitle}</h2>\n${t.stats.map((paragraph) => `<p>${paragraph}</p>`).join('\n')}\n` : ''}<h2>${t.rightsTitle}</h2>
<p>${t.rights(email)}</p>
${policy.notes ? `<h2>${t.notesTitle}</h2>\n${renderMarkdown(policy.notes)}\n` : ''}<footer>${updated ? `<span>${t.updated}: ${updated}</span>` : '<span></span>'}<a href="?lang=${t.other.lang}" hreflang="${t.other.lang}" lang="${t.other.lang}">${t.other.label}</a></footer>
</main></body>
</html>`
}
