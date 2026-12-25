import { readFile } from 'node:fs/promises';
import { dialog, expect, signIn, tag, test, toast } from './fixtures';

/** A weekday about a year ahead, varied per run so repeated runs do not overlap.
 *  Unpaid leave is used because next year's paid balances are not credited yet. */
function futureWeekday() {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() + Math.floor(Math.random() * 60));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

test('an employee applies for leave, sees who approves it, and cancels it', async ({ page }) => {
  const day = futureWeekday();
  const reason = `E2E ${tag()}`;
  await signIn(page, 'employee');
  await page.goto('/leave');
  await page.getByRole('button', { name: 'Apply for leave' }).click();
  const d = dialog(page);
  await d.getByLabel('Leave type').selectOption({ label: 'Leave Without Pay (unpaid)' });
  await d.getByLabel('From').fill(day);
  await d.getByLabel('To').fill(day);
  await d.getByLabel('Reason').fill(reason);
  await expect(d.getByText(/Approval:/)).toBeVisible();
  await d.getByRole('button', { name: 'Submit request' }).click();
  await expect(toast(page, /submitted|request/i)).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: reason });
  await expect(row).toContainText(/Pending/);
  await row.getByRole('button', { name: /Cancel/ }).click();
  await dialog(page).getByRole('button', { name: 'Cancel request' }).click();
  await expect(toast(page, /cancelled/i)).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: reason })).toContainText(/Cancelled/);
});

test('an employee raises a helpdesk ticket and HR replies', async ({ page, browser }) => {
  const subject = `Employment letter ${tag()}`;
  await signIn(page, 'employee');
  await page.goto('/helpdesk');
  await page.getByRole('button', { name: 'Ask HR' }).click();
  await dialog(page).getByLabel('Topic').selectOption('DOCUMENTS');
  await dialog(page).getByLabel('Subject').fill(subject);
  await dialog(page).getByLabel('Details').fill('Please share an employment verification letter for a bank.');
  await dialog(page).getByRole('button', { name: 'Raise ticket' }).click();
  await page.waitForURL(/\/helpdesk\/.+/);
  const url = page.url();

  const hr = await (await browser.newContext()).newPage();
  await signIn(hr, 'hrExec');
  await hr.goto(url);
  await expect(hr.getByRole('heading', { name: subject })).toBeVisible();
  await hr.getByLabel(/Reply|Message|Comment/).first().fill('Shared on your registered email by the HR team.');
  await hr.getByRole('button', { name: /Send|Reply|Post/ }).first().click();
  await expect(hr.getByText('Shared on your registered email by the HR team.')).toBeVisible();

  await page.reload();
  await expect(page.getByText('Shared on your registered email by the HR team.')).toBeVisible();
  await hr.context().close();
});

test('HR builds a report and downloads it as Excel', async ({ page }) => {
  await signIn(page, 'hrAdmin');
  await page.goto('/reports');
  await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
  const preview = page.getByRole('button', { name: /Preview|Run/ }).first();
  if (await preview.isVisible()) await preview.click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Excel/ }).first().click()]);
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
});

test('an employee downloads their own personal data', async ({ page }) => {
  await signIn(page, 'employee');
  await page.goto('/account');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download my data' }).click()]);
  const data = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(data.format).toBe('peopleos.personal-data.v1');
  expect(data.profile.firstName).toBe('Isha');
  expect(JSON.stringify(data)).not.toMatch(/password_hash|account_number_enc/);
});
