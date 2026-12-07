import { expect, test } from '@playwright/test'
import { configurePrivacyPolicy, createSite, issueKey, revokeTestKey, setVisibility, signIn } from './support'

// Headless browsers announce themselves and are filtered as bots; visitors use an ordinary agent.
const visitorAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

test('visits to a public site appear in its statistics and the overview', async ({ browser, page }) => {
  await signIn(page)
  await configurePrivacyPolicy(page)
  const keyLabel = `Statistics ${browser.browserType().name()} ${Date.now()}`
  const key = await issueKey(page, keyLabel)
  const name = `Measured ${browser.browserType().name()} ${Date.now()}`
  const created = await createSite(page.request, key, name, [
    { path: 'index.html', content: '<!doctype html><title>Home</title><link rel="stylesheet" href="/style.css"><a href="/about/">About</a><footer><a href="/_agent/privacy">Privacy</a></footer>' },
    { path: 'about/index.html', content: '<!doctype html><title>About</title><h1>About</h1>' },
    { path: 'style.css', content: 'body{color:#123}' },
  ])
  const { site } = await setVisibility(page.request, key, created.site, 'public')

  // New sites start with statistics off; the owner turns them on from the site detail.
  await page.getByRole('button', { name: 'Sites', exact: true }).click()
  await page.getByRole('button', { name: 'Refresh site list' }).click()
  await page.getByRole('button', { name: new RegExp(name) }).click()
  const statistics = page.getByRole('region', { name: 'Statistics' })
  await expect(statistics.getByText('Statistics are off for this site.')).toBeVisible()
  await statistics.getByRole('button', { name: 'Turn on statistics' }).click()
  await expect(statistics.getByRole('button', { name: 'Turn off statistics' })).toBeVisible()
  await expect(statistics.getByText('Statistics are off for this site.')).toBeHidden()

  const visitor = await browser.newContext({ ignoreHTTPSErrors: true, userAgent: visitorAgent, locale: 'it-IT' })
  try {
    const tab = await visitor.newPage()
    await tab.goto(site.url)
    await tab.getByRole('link', { name: 'About' }).click()
    await expect(tab.getByRole('heading', { name: 'About' })).toBeVisible()
    await tab.goto(`${site.url}/missing`)
  } finally { await visitor.close() }

  // Switching the period fetches fresh statistics after the visits.
  await statistics.getByRole('button', { name: '7 days' }).click()
  const total = (label: string) => statistics.locator('dl > div').filter({ has: page.getByRole('term').getByText(label, { exact: true }) }).getByRole('definition')
  await expect(total('Page views')).toHaveText('2')
  await expect(total('Visitors')).toHaveText('1')
  await expect(total('Not found')).toHaveText('1')
  await expect(statistics.getByRole('region', { name: 'Pages' })).toContainText('/about/')
  await expect(statistics.getByRole('region', { name: 'Languages' })).toContainText('Italian')

  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  const overview = page.getByRole('region', { name: 'Statistics' })
  await overview.getByRole('region', { name: 'Sites' }).getByRole('button', { name: new RegExp(name) }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await revokeTestKey(page, keyLabel)
})
