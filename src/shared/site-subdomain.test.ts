import { describe, expect, it } from 'vitest'
import { normalizeSiteSubdomain, siteSubdomainProblem } from './site-subdomain'

describe('site subdomain rules', () => {
  it.each(['a', 'portfolio', 'my-site', 'x1', '1x', 'a'.repeat(63), 'ab-cd-ef'])('accepts %s', (label) => {
    expect(siteSubdomainProblem(label)).toBeNull()
  })

  it.each([
    ['', 'empty'],
    ['a'.repeat(64), 'too long'],
    ['-site', 'leading hyphen'],
    ['site-', 'trailing hyphen'],
    ['my_site', 'underscore'],
    ['my.site', 'nested label'],
    ['My-Site', 'uppercase after normalization is skipped'],
    ['xn--80ak6aa92e', 'punycode prefix'],
    ['ab--cd', 'hyphens in positions three and four'],
    ['0123456789abcdef0123456789abcdef', 'generated identity shape'],
    ['sitè', 'non-ASCII'],
  ])('rejects %s (%s)', (label) => {
    expect(siteSubdomainProblem(label)).toEqual(expect.any(String))
  })

  it('accepts double hyphens outside positions three and four', () => {
    expect(siteSubdomainProblem('a--b')).toBeNull()
    expect(siteSubdomainProblem('abcd--e')).toBeNull()
  })

  it('normalizes letter case before validation', () => {
    expect(normalizeSiteSubdomain('My-Site')).toBe('my-site')
    expect(siteSubdomainProblem(normalizeSiteSubdomain('My-Site'))).toBeNull()
  })
})
