// Opening the planner with no connection.
// Run: tests/stack.sh up && node --test tests/offline.test.mjs      Needs Playwright.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { schools, serve } from './server.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const sql = (q) => execFileSync('docker', ['exec', 'school-a-db', 'psql', '-qtAU', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const home = 'http://127.0.0.1:8080/', school = `${home}?school=a`;
const when = { start: '2027-01-11T09:00:00.000Z', end: '2027-01-11T10:00:00.000Z' };
const errors = []; let server, browser, count = 0;

const teacher = async () => {
  const email = `off${++count}@a.test`;
  const r = await fetch(`${schools.a.url}/auth/v1/signup`, { method: 'POST', headers: { apikey: schools.a.key, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'correct-horse', data: { invite_token: sql(`select private.new_invitation('${email}','teacher')`), full_name: 'Tunde' } }) });
  return { email, id: (await r.json()).user.id };
};
const signIn = async (page, who) => { await page.getByLabel('Email').fill(who.email); await page.getByLabel('Password', { exact: true }).fill('correct-horse'); await page.getByRole('button', { name: 'Sign in' }).click(); await ready(page); };
const ready = async (page) => { await page.locator('#navAccount').waitFor(); await page.locator('.gate').waitFor({ state: 'detached' }); };
const open = async (url = school) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  page.on('pageerror', (e) => errors.push(e.message)); page.setDefaultTimeout(8000);
  await page.goto(url); return page;
};
const kept = (page) => page.evaluate(async () => { await navigator.serviceWorker.ready; while (!await (await caches.open('app')).match('/')) await new Promise((r) => setTimeout(r, 50)); });
const titles = (page) => page.evaluate(() => store.lessons().map((l) => l.title).sort());
const add = (page, id, title) => page.evaluate(([id, title, when]) => store.addLesson({ id, title, subjectId: 'sub_bio', ...when, doc: '', topicIds: [] }), [id, title, when]);
const finish = (page) => page.evaluate(() => Lessons.finish());
// really gone: the server is stopped, as well as the browser being told it is offline
const goOffline = async (page) => { await page.context().setOffline(true); server.closeAllConnections(); await new Promise((r) => server.close(r)); };
const goOnline = async (page) => { server = await serve(); await page.context().setOffline(false); };

before(async () => { server = await serve(); browser = await chromium.launch(); sql("truncate auth.users cascade; truncate public.invitations; delete from public.school; insert into public.school(name) values ('Greenfield College')"); });
after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });

test('a signed-in teacher can open the app, read and change lessons with no connection, and it is sent later', async () => {
  const t = await teacher(), page = await open(); await signIn(page, t); await kept(page);
  await add(page, 'l1', 'Made online'); await finish(page);
  await goOffline(page);
  await page.goto(school); await ready(page);
  assert.equal(await page.locator('.brand .name').textContent(), 'Greenfield College');
  assert.deepEqual(await titles(page), ['Made online']);
  await add(page, 'l2', 'Made offline');
  await page.locator('#navAccount .tag', { hasText: 'Waiting' }).waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/offline.png` });
  await page.reload(); await ready(page);
  assert.deepEqual(await titles(page), ['Made offline', 'Made online']);
  await goOnline(page);
  await page.waitForFunction(() => !Lessons.waiting());
  assert.equal(sql(`select string_agg(title,',' order by title) from public.lessons where owner='${t.id}'`), 'Made offline,Made online');
});
test('it still opens offline when the sign-in has run out, and catches up afterwards', async () => {
  const t = await teacher(), page = await open(); await signIn(page, t); await kept(page);
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('school-a')); s.expires_at = 1; s.expires_in = 0; localStorage.setItem('school-a', JSON.stringify(s)); });
  await goOffline(page); await page.goto(school); await ready(page); await add(page, 'l1', 'Later');
  await goOnline(page); await page.waitForFunction(() => !Lessons.waiting(), null, { timeout: 40000 });
  assert.equal(sql(`select title from public.lessons where owner='${t.id}'`), 'Later');
});
test('a connection that never answers does not hold the app up', async () => {
  const t = await teacher(), page = await open(); await signIn(page, t); await kept(page); await add(page, 'l1', 'Here'); await finish(page);
  await goOffline(page);
  const stuck = http.createServer(() => { /* no answer */ }); await new Promise((r) => stuck.listen(8080, '127.0.0.1', r));
  await page.context().setOffline(false);
  const began = Date.now(); await page.goto(school); await ready(page);
  assert.ok(Date.now() - began < 5000); assert.deepEqual(await titles(page), ['Here']);
  await page.close(); stuck.closeAllConnections(); await new Promise((r) => stuck.close(r)); server = await serve();
});
test('signing out offline really signs out, and unsent work is kept', async () => {
  const t = await teacher(), page = await open(); await signIn(page, t); await kept(page);
  await goOffline(page); await page.goto(school); await ready(page); await add(page, 'l1', 'Unsent');
  await page.locator('#navAccount').click(); await page.getByRole('button', { name: 'Sign out' }).click(); await page.getByRole('button', { name: 'Sign out anyway' }).click();
  await page.getByText("Can't reach the school").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('school-a') || localStorage.getItem('school-a:me')), null);
  await goOnline(page); await page.getByRole('button', { name: 'Try again' }).click();
  await signIn(page, t); await finish(page);
  assert.equal(sql(`select title from public.lessons where owner='${t.id}'`), 'Unsent');
});
test('someone switched off is stopped as soon as the app is online', async () => {
  const t = await teacher(), page = await open(); await signIn(page, t); await kept(page);
  await goOffline(page); await page.goto(school); await ready(page);
  sql(`update public.members set active=false where id='${t.id}'`);
  await goOnline(page); await page.getByText('Your account is switched off').waitFor();
});
test('a new version is used the next time the app opens online', async () => {
  const page = await open(home); await kept(page);
  await page.evaluate(async () => (await caches.open('app')).put('/accounts.js', new Response('window.oldVersion=true;', { headers: { 'content-type': 'text/javascript' } })));
  await page.reload(); await page.locator('#addBtn').waitFor();
  assert.equal(await page.evaluate(() => window.oldVersion), undefined);
  await goOffline(page); await page.reload(); await page.locator('#addBtn').waitFor();
  assert.equal(await page.evaluate(() => !!window.Accounts), true);
  await goOnline(page);
});
test('every file the app loads is in the offline copy and is published', async () => {
  const { readFile } = await import('node:fs/promises'); const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  const files = eval((await read('sw.js')).match(/FILES = (\[.*?\])/)[1]), published = await read('.assetsignore');
  const used = [...(await read('index.html')).matchAll(/<script src="([^"]+)"/g), ...(await read('accounts.js')).matchAll(/loadScript\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...used, './'].sort(), [...files].sort());
  for (const f of [...used, 'sw.js']) assert.ok(published.includes(`!/${f.split('/')[0]}`), f);
});
test('no page errors', () => assert.deepEqual(errors, []));
