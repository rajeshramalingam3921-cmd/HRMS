import { expect, signIn, test, USERS } from './fixtures';

test('signed-out users are sent to sign-in', async ({ page }) => {
  await page.goto('/employees');
  await expect(page).toHaveURL(/\/login/);
});

test('wrong password shows a generic error and does not sign in', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Work email').fill(USERS.employee);
  await page.getByLabel('Password').fill('definitely-wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/Invalid email or password/)).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test('sign in and sign out', async ({ page }) => {
  await signIn(page, 'employee');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /Isha Patel/ }).click();
  await page.getByRole('region', { name: /account/i }).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/leave');
  await expect(page).toHaveURL(/\/login/);
});

test('the web app is served with a strict Content Security Policy', async ({ request }) => {
  const res = await request.get('/');
  const csp = res.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe-inline');
  expect(csp).not.toContain('unsafe-eval');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
});
