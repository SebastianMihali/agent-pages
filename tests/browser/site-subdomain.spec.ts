import { expect, test } from '@playwright/test'
import { signIn } from './support'

const contentHost = 'sites.agent-pages.localhost:3443'

test('the owner creates a site at a subdomain, renames it and opens it there', async ({ browser, page }) => {
  const label = `${browser.browserType().name()}-${Date.now()}`
  await signIn(page)
  await page.getByRole('button', { name: 'Sites', exact: true }).click()
  await page.getByRole('button', { name: 'New site', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New site', exact: true })
  await dialog.getByLabel('Upload files', { exact: true }).setInputFiles({ name: 'index.html', mimeType: 'text/html', buffer: Buffer.from('<h1>Named site</h1>') })
  await dialog.getByLabel('Site name').fill(`Named ${label}`)
  await dialog.getByLabel('Subdomain').fill('-bad')
  await expect(dialog.getByText('without a leading or trailing hyphen')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Create site' })).toBeDisabled()
  await dialog.getByLabel('Subdomain').fill(label.toUpperCase())
  await expect(dialog.getByText(`https://${label}.${contentHost}`)).toBeVisible()
  await dialog.getByRole('button', { name: 'Create site' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(`https://${label}.${contentHost}`, { exact: true })).toBeVisible()
  const id = new URL(page.url()).searchParams.get('site')!

  const renamed = `${label}-new`
  await page.getByRole('button', { name: 'Change subdomain' }).click()
  const change = page.getByRole('dialog', { name: 'Change subdomain' })
  await change.getByLabel('Subdomain').fill(renamed)
  await expect(change.getByRole('note')).toContainText('will stop working')
  await change.getByRole('button', { name: 'Save subdomain' }).click()
  await expect(change).toHaveCount(0)
  await expect(page.getByText(`https://${renamed}.${contentHost}`, { exact: true })).toBeVisible()

  const [content] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'Open site' }).click()])
  await expect(content.getByRole('heading', { name: 'Named site' })).toBeVisible()
  expect(new URL(content.url()).host).toBe(`${renamed}.${contentHost}`)

  expect((await content.request.get(`https://${label}.${contentHost}/`, { maxRedirects: 0 })).status()).toBe(404)
  const forwarded = await content.request.get(`https://${id}.${contentHost}/?from=old`, { maxRedirects: 0 })
  expect(forwarded.status()).toBe(308)
  expect(forwarded.headers().location).toBe(`https://${renamed}.${contentHost}/?from=old`)
  await content.close()
})
