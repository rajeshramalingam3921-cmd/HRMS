import { test as base, expect, type Page } from '@playwright/test';

export const PASSWORD = process.env.E2E_PASSWORD ?? process.env.DEMO_PASSWORD ?? '';
const DOMAIN = '@demo.peopleos.local';

/** Demo accounts (apps/api/src/db/seed-demo.ts). */
export const USERS = {
  admin: `admin${DOMAIN}`,
  hrAdmin: `hr.admin${DOMAIN}`,
  hrExec: `hr.exec${DOMAIN}`,
  payroll: `payroll${DOMAIN}`,
  employee: `employee${DOMAIN}`,
  teamLead: `team.lead${DOMAIN}`,
  recruiter: `recruiter${DOMAIN}`,
  auditor: `auditor${DOMAIN}`,
} as const;
export type DemoUser = keyof typeof USERS;

export async function signIn(page: Page, who: DemoUser) {
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD (the DEMO_PASSWORD used when seeding the demo data).');
  await page.goto('/login');
  await page.getByLabel('Work email').fill(USERS[who]);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

export const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
export const dialog = (page: Page) => page.getByRole('dialog');
export const toast = (page: Page, text: RegExp) => page.locator('[role=status]').filter({ hasText: text }).last();

/** Unique, readable suffix for records a test creates. */
export const tag = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/**
 * Every page is watched for Content Security Policy violations and uncaught errors; a test fails if
 * any happen. Expected HTTP errors (401 before sign-in, 4xx a test provokes) are console noise, not failures.
 */
export const test = base.extend<{ problems: string[] }>({
  problems: [async ({ page }, use) => {
    const problems: string[] = [];
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
    });
    page.on('console', (m) => { if (/CSP violation|Content Security Policy/.test(m.text())) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await use(problems);
    expect(problems, 'CSP violations or page errors').toEqual([]);
  }, { auto: true }],
});
export { expect };
