// Walks through the sign-in, invitation and people screens in a real browser.
// Run: tests/stack.sh up && node --test tests/screens.test.mjs      Needs Playwright.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { schools, serve } from './server.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const sql = (n, q) => execFileSync('docker', ['exec', `school-${n}-db`, 'psql', '-qtAU', 'postgres', '-d', 'postgres', '-c', q], { encoding: 'utf8' }).trim();
const shots = process.env.SHOTS;
const home = 'http://127.0.0.1:8080/';
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
let server, browser; const errors = [];
const open = async (url, options = {}) => {
  const page = await (await browser.newContext(options)).newPage();
  page.on('pageerror', (e) => errors.push(e.message)); page.setDefaultTimeout(8000);
  await page.goto(url); return page;
};
const snap = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
const signIn = async (page, email, password) => { await page.getByLabel('Email').fill(email); await page.getByLabel('Password', { exact: true }).fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); };

before(async () => {
  server = await serve(); browser = await chromium.launch();
  for (const n of ['a', 'b']) sql(n, `truncate auth.users cascade; truncate public.invitations; delete from public.school; insert into public.school(name) values ('${n === 'a' ? 'Greenfield College' : 'Harbour High'}')`);
});
after(async () => { await browser.close(); server.close(); });

test('without a school the planner opens as before, with no sign-in', async () => {
  const page = await open(home);
  await page.locator('#addBtn').waitFor();
  assert.equal(await page.locator('#navAccount').count(), 0);
  assert.equal(await page.locator('.gate').count(), 0);
});

test('admin joins, invites a teacher, the teacher joins, and the admin switches them off', async () => {
  const token = sql('a', "select private.new_invitation('head@a.test','admin')");
  const admin = await open(`${home}?school=a#invite=${token}`);
  await admin.getByText('Join Greenfield College').waitFor();
  assert.ok(!admin.url().includes(token), 'the secret leaves the address bar');
  await admin.getByLabel('Your name').fill('Ngozi Head');
  await admin.getByLabel(/^Password/).fill('short');
  await admin.getByRole('button', { name: 'Create my account' }).click();
  await admin.getByText('Use a password of at least 8 characters.').waitFor();
  await snap(admin, 'join');
  await admin.getByLabel(/^Password/).fill('correct-horse');
  await admin.getByRole('button', { name: 'Create my account' }).click();
  await admin.locator('#navAccount').click();
  await admin.getByLabel('Their email').fill('tunde@a.test');
  await admin.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await admin.getByLabel('Invitation link').inputValue();
  await admin.getByText('invited, not joined yet').waitFor();
  await snap(admin, 'people');

  const teacher = await open(link, phone);
  await teacher.getByLabel('Your name').fill('Tunde <b>Ade</b>');
  await teacher.getByLabel(/^Password/).fill('battery-staple');
  await teacher.getByRole('button', { name: 'Create my account' }).click();
  await teacher.locator('#navAccount').waitFor();
  await snap(teacher, 'phone-planner');
  await teacher.locator('#navAccount').click();
  assert.equal(await teacher.getByText('Invite someone').count(), 0);
  await teacher.getByRole('button', { name: 'Done' }).click();
  await teacher.reload();
  await teacher.locator('#navAccount').waitFor();

  await admin.reload(); await admin.locator('#navAccount').click();
  await admin.getByText('Tunde <b>Ade</b>').waitFor();
  await admin.getByRole('button', { name: 'Switch off' }).click();
  await admin.getByText('switched off').waitFor();
  await teacher.reload();
  await teacher.getByText('Your account is switched off').waitFor();
});

test('sign in, sign out, wrong password, and lessons kept apart on one device', async () => {
  const page = await open(`${home}?school=a`, phone);
  await signIn(page, 'head@a.test', 'wrong-password');
  await page.getByText("That email and password don't match").waitFor();
  await snap(page, 'phone-signin');
  await signIn(page, 'head@a.test', 'correct-horse');
  await page.locator('#navAccount').waitFor();
  await page.evaluate(() => store.addLesson({ id: 'l1', title: 'Private', subjectId: 'sub_math', start: new Date().toISOString(), end: new Date().toISOString(), doc: '', topicIds: [] }));
  await page.locator('#navAccount').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  sql('a', "update public.members set active=true where email='tunde@a.test'");
  await signIn(page, 'tunde@a.test', 'battery-staple');
  await page.locator('#navAccount').waitFor();
  assert.equal(await page.evaluate(() => store.lessons().length), 0);
  // the same browser at the other school starts signed out, and this account doesn't work there
  await page.goto(`${home}?school=b`);
  await page.getByText('Harbour High').waitFor();
  await signIn(page, 'tunde@a.test', 'battery-staple');
  await page.getByText("That email and password don't match").waitFor();
});

test('a password reset link asks for a new password', async () => {
  const s = await (await fetch(`${schools.a.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: schools.a.key, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'tunde@a.test', password: 'battery-staple' }) })).json();
  const page = await open(`${home}?school=a#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`);
  await page.getByText('Choose a new password').waitFor();
  await page.getByLabel(/^Password/).fill('a-brand-new-one');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.locator('#navAccount').waitFor();
  const again = await open(`${home}?school=a`);
  await signIn(again, 'tunde@a.test', 'a-brand-new-one');
  await again.locator('#navAccount').waitFor();
});

test('a used invitation and a lost connection are explained', async () => {
  const page = await open(`${home}?school=a#invite=made-up`);
  await page.getByText('This invitation no longer works').waitFor();
  const offline = await (await browser.newContext()).newPage();
  await offline.route('**/school-a/**', (r) => r.abort());
  await offline.goto(`${home}?school=a`);
  await offline.getByText("Can't reach the school").waitFor();
  await offline.unroute('**/school-a/**');
  await offline.getByRole('button', { name: 'Try again' }).click();
  await offline.getByRole('heading', { name: 'Sign in' }).waitFor();
});

test('no page errors', () => assert.deepEqual(errors, []));
