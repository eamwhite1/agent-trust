// @ts-check
const { test, expect } = require('@playwright/test');

const IS_LOCAL = (process.env.BASE_URL || '').includes('localhost');

const PAGES_WITH_FOOTER = [
  '/agents/',
  '/testnet/',
  '/claude-md/',
  '/how-it-works/',
  '/guides/',
];

for (const path of PAGES_WITH_FOOTER) {
  test(`${path} has /testnet/ footer link`, async ({ page }) => {
    await page.goto(path);
    const link = page.locator(`a[href*="/testnet/"]`).last();
    await expect(link).toBeVisible();
  });

  test(`${path} has /wallet-score/ footer link`, async ({ page }) => {
    await page.goto(path);
    const link = page.locator(`a[href*="/wallet-score/"]`).last();
    await expect(link).toBeVisible();
  });
}

test('/agents/ sends people to the browser demo', async ({ page }) => {
  await page.goto('/agents/');
  const link = page.locator('a[href="/try/"]').first();
  await expect(link).toBeVisible();
  await expect(link).toContainText(/try it in your browser/i);
});
