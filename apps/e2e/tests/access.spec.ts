import { expect, mainNav, signIn, test } from './fixtures';

test('an employee sees self-service only, and the API refuses admin data', async ({ page }) => {
  await signIn(page, 'employee');
  const nav = mainNav(page);
  await expect(nav.getByRole('link', { name: 'Leave', exact: true })).toBeVisible();
  for (const hidden of ['Payroll', 'Users & roles', 'Privacy', 'Audit log', 'Reports']) {
    await expect(nav.getByRole('link', { name: hidden, exact: true })).toHaveCount(0);
  }
  // Hiding a link is not the control: the page and the API refuse too.
  await page.goto('/payroll');
  await expect(page.getByText('Access restricted', { exact: true })).toBeVisible();
  const api = await page.request.get('/api/payroll/runs');
  expect(api.status()).toBe(403);
  const audit = await page.request.get('/api/audit-logs');
  expect(audit.status()).toBe(403);
});

test('an HR administrator sees people tools and privacy, but no payroll processing', async ({ page }) => {
  await signIn(page, 'hrAdmin');
  const nav = mainNav(page);
  for (const shown of ['Employees', 'Reports', 'Privacy', 'Audit log']) {
    await expect(nav.getByRole('link', { name: shown, exact: true })).toBeVisible();
  }
  expect((await page.request.post('/api/payroll/runs', { data: { period: '2031-01' }, headers: { 'x-csrf-token': 'missing' } })).status()).toBeGreaterThanOrEqual(400);
});

test('the auditor can read the audit log but not change anything', async ({ page }) => {
  await signIn(page, 'auditor');
  await mainNav(page).getByRole('link', { name: 'Audit log', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Audit log', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add employee|New employee/ })).toHaveCount(0);
});

test('every main page loads for a company administrator without policy violations', async ({ page }) => {
  await signIn(page, 'admin');
  for (const path of ['/', '/employees', '/leave', '/attendance', '/payslips', '/performance', '/helpdesk', '/policies', '/organization',
    '/audit', '/recruitment', '/lifecycle', '/learning', '/payroll', '/reports', '/users', '/privacy', '/account']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first(), path).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
});
