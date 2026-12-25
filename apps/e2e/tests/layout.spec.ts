import { expect, signIn, test } from './fixtures';

test.use({ viewport: { width: 390, height: 844 } });

test('main pages fit a phone screen without sideways scrolling', async ({ page }) => {
  await signIn(page, 'hrAdmin');
  for (const path of ['/', '/employees', '/leave', '/learning', '/reports', '/privacy']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('dark mode is remembered after a reload', async ({ page }) => {
  await signIn(page, 'employee');
  const before = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await page.getByRole('button', { name: /dark|light|theme/i }).first().click();
  await page.reload();
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!before);
  await page.getByRole('button', { name: /dark|light|theme/i }).first().click();
});
