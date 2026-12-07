import { expect, test } from '@playwright/test'
import { createSite, issueKey, revokeTestKey, setVisibility, signIn, testPrivacyPolicy } from './support'

test('the owner configures the privacy policy, every site serves it and the dashboard flags a missing link', async ({ browser, page }) => {
  await signIn(page)
  const keyLabel = `Privacy ${browser.browserType().name()} ${Date.now()}`
  const key = await issueKey(page, keyLabel)
  try {
    await page.getByRole('button', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
    const privacy = page.getByRole('region', { name: 'Privacy policy' })
    await privacy.getByRole('radio', { name: /^Generated/ }).check()
    await privacy.getByLabel('Controller name').fill(testPrivacyPolicy.controller)
    await privacy.getByLabel('Contact email').fill(testPrivacyPolicy.email)
    await privacy.getByLabel('Address').fill(testPrivacyPolicy.address)
    // Other specs save the same policy; it may already be stored.
    const save = privacy.getByRole('button', { name: 'Save policy' })
    if (await save.isEnabled()) await save.click()
    await expect(privacy.getByText(/^Last updated/)).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Turn on statistics for new sites' })).toBeEnabled()

    const preview = page.waitForEvent('popup')
    await privacy.getByRole('link', { name: 'Preview' }).click()
    const previewTab = await preview
    await expect(previewTab.getByRole('heading', { name: 'Privacy policy', level: 1 })).toBeVisible()
    await expect(previewTab.getByRole('heading', { name: 'Visit statistics' })).toBeVisible()
    await previewTab.close()

    const name = `Privacy ${browser.browserType().name()} ${Date.now()}`
    const created = await createSite(page.request, key, name, [{ path: 'index.html', content: '<!doctype html><title>Home</title><h1>Home</h1>' }])
    const { site } = await setVisibility(page.request, key, created.site, 'public')
    await page.getByRole('button', { name: 'Sites', exact: true }).click()
    await page.getByRole('button', { name: 'Refresh site list' }).click()
    await page.getByRole('button', { name: new RegExp(name) }).click()
    const warning = page.getByRole('note').filter({ hasText: 'does not link to your privacy policy' })
    await expect(warning).toBeVisible()

    const written = await page.request.put(`/api/sites/${site.id}/files`, { headers: { authorization: `Bearer ${key}` }, data: {
      operationId: crypto.randomUUID(), expectedVersion: site.version,
      files: [{ path: 'index.html', content: '<!doctype html><title>Home</title><h1>Home</h1><footer><a href="/_agent/privacy">Privacy</a></footer>' }],
    } })
    expect(written.status()).toBe(200)
    expect((await written.json()).warnings).toBeUndefined()
    // The selected site's detail reloads with the page.
    await page.reload()
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
    await expect(page.locator('dl > div').filter({ has: page.getByRole('term').getByText('Version', { exact: true }) })
      .getByRole('definition')).toHaveText(`v${site.version + 1}`)
    await expect(warning).toHaveCount(0)

    const visitor = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'it-IT' })
    try {
      const tab = await visitor.newPage()
      await tab.goto(site.url)
      await tab.getByRole('link', { name: 'Privacy' }).click()
      await expect(tab.getByRole('heading', { name: 'Informativa sulla privacy', level: 1 })).toBeVisible()
      await expect(tab.getByText(testPrivacyPolicy.controller)).toBeVisible()
      await tab.getByRole('link', { name: 'Read in English' }).click()
      await expect(tab.getByRole('heading', { name: 'Privacy policy', level: 1 })).toBeVisible()
      // Statistics are off for this site, so its policy does not mention them.
      await expect(tab.getByRole('heading', { name: 'Visit statistics' })).toHaveCount(0)
    } finally { await visitor.close() }
  } finally { await revokeTestKey(page, keyLabel) }
})
