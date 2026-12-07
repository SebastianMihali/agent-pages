// A site subdomain is one DNS label under the content base domain, so the
// existing wildcard certificate covers it. The server and the dashboard share
// these rules; the server remains authoritative.

export const generatedSiteHostLabel = /^[a-f0-9]{32}$/

export function normalizeSiteSubdomain(input: string) {
  return input.toLowerCase()
}

export function siteSubdomainProblem(label: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
    return 'Subdomain must be 1 to 63 lowercase letters, digits or hyphens, without a leading or trailing hyphen'
  }
  // Reserved for internationalized labels (xn--), whose rendered form can imitate another name.
  if (label.slice(2, 4) === '--') return 'Subdomain cannot contain hyphens in the third and fourth positions'
  if (generatedSiteHostLabel.test(label)) return 'Subdomain cannot have the shape of a generated site address'
  return null
}
