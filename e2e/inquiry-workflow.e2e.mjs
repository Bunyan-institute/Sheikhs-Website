import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.BASE_URL || 'http://localhost:3018';
const username = process.env.ADMIN_USERNAME;
const password = process.env.ADMIN_PASSWORD;
if (!username || !password) throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD for the isolated inquiry test app.');

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`, args: ['--no-sandbox'] });
const context = await browser.newContext();
await context.addCookies([{ name: 'admin_locale', value: 'en', url: base }]);
const page = await context.newPage();
page.setDefaultTimeout(25000);
const suffix = Date.now().toString(36);
const question = `Private/public inquiry workflow ${suffix}: how should this be handled?`;
const slug = `inquiry-workflow-${suffix}`;
const answer = `Workflow response ${suffix}. The complete answer is recorded here.`;
const inquiryCard = (buttonName) => page.locator('div').filter({ hasText: question }).filter({ has: page.getByRole('button', { name: buttonName }) }).filter({ visible: true }).last();

try {
  await page.goto(`${base}/admin/login`);
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(`${base}/admin`);

  const submitted = await page.request.post(`${base}/api/inquiries`, {
    headers: { 'x-forwarded-for': `10.77.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` },
    data: { question, name: 'Inquiry Workflow QA', askerEmail: `qa-${suffix}@example.com`, locale: 'en' },
  });
  assert.equal(submitted.status(), 200);

  await page.goto(`${base}/admin/inquiries`);
  await inquiryCard('Reply privately or publish').getByRole('button', { name: 'Reply privately or publish' }).click();
  await page.getByRole('radio', { name: /Private email reply/ }).check();
  await page.locator('textarea').last().fill(answer);
  await page.getByRole('button', { name: 'Save private answer and email' }).click();
  await page.getByText(/Email not sent: Email delivery is not configured/).waitFor();
  await page.getByRole('button', { name: /^Replied \(/ }).click();
  let publicPage = await page.request.get(`${base}/en/fatwas/${slug}`);
  assert.equal(publicPage.status(), 404, 'private response must not be publicly reachable');

  await inquiryCard('Edit / resend reply').getByRole('button', { name: 'Edit / resend reply' }).click();
  await page.getByRole('radio', { name: /Publish as a fatwa/ }).check();
  await page.getByLabel('URL slug').fill(slug);
  await page.locator('textarea').last().fill(answer);
  await page.getByRole('button', { name: 'Publish answer and email link' }).click();
  await page.getByText(/Email not sent: Email delivery is not configured/).waitFor();
  publicPage = await page.request.get(`${base}/en/fatwas/${slug}`);
  assert.equal(publicPage.status(), 200, 'public response must have a reachable fatwa page');
  assert.ok((await publicPage.text()).includes(answer));

  await inquiryCard('Edit / resend reply').getByRole('button', { name: 'Edit / resend reply' }).click();
  await page.getByRole('radio', { name: /Private email reply/ }).check();
  await page.locator('textarea').last().fill(answer);
  await page.getByRole('button', { name: 'Save private answer and email' }).click();
  await page.getByText(/Email not sent: Email delivery is not configured/).waitFor();
  publicPage = await page.request.get(`${base}/en/fatwas/${slug}`);
  assert.equal(publicPage.status(), 404, 'switching to private must remove the public answer');
  console.log('✓ inquiry workflow: private answer remains private; public answer is reachable by slug; switching back to private removes the public page; delivery errors are visible');
} finally {
  await browser.close();
}
