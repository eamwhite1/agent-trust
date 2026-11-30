// @ts-check
const { test, expect } = require('@playwright/test');

const BANNED = ['tamper-proof', 'enterprise-grade', 'smart escrow', 'batch dvp', 'rlusd escrow', 'usdc escrow', 'spend cap'];

test('/erc-8183/ returns 200 with one H1, a canonical link and a short meta description', async ({ page, request }) => {
  const res = await request.get('/erc-8183/');
  expect(res.status()).toBe(200);
  await page.goto('/erc-8183/');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://agenttrustxrpl.com/erc-8183/');
  const desc = await page.locator('meta[name="description"]').getAttribute('content');
  expect(desc && desc.length).toBeGreaterThan(50);
  expect(desc && desc.length).toBeLessThan(155);
  const ld = JSON.parse(await page.locator('script[type="application/ld+json"]').first().textContent());
  expect(ld['@type']).toBe('TechArticle');
  expect(ld.about.map((a) => a.name)).toEqual(['ERC-8183', 'XRP Ledger escrow']);
});

test('/erc-8183/ has no em dashes and none of the banned phrases', async ({ request }) => {
  const html = (await (await request.get('/erc-8183/')).text());
  expect(html.includes('\u2014')).toBe(false);
  const lower = html.toLowerCase();
  for (const phrase of BANNED) expect(lower.includes(phrase), phrase).toBe(false);
});

test('/erc-8183/ maps all eight lifecycle steps', async ({ page }) => {
  await page.goto('/erc-8183/');
  for (const step of ['Open', 'fund()', 'submit()', 'Evaluator', 'complete(reason)', 'reject(reason)', 'Expired / claimRefund()', 'Platform fee']) {
    await expect(page.locator('td strong', { hasText: step }).first()).toBeVisible();
  }
});

test('llms.txt links the ERC-8183 page and sitemap.xml lists it', async ({ request }) => {
  const llms = await (await request.get('/llms.txt')).text();
  expect(llms).toContain('/erc-8183/');
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap).toContain('https://agenttrustxrpl.com/erc-8183/');
});
