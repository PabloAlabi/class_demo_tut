// Pictures in notes: private, kept out of the notes, and there without a connection.
// Run: tests/stack.sh up && node --test tests/pictures.test.mjs      Needs Playwright.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { schools, serve } from './server.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const sql = (q) => execFileSync('docker', ['exec', 'school-a-db', 'psql', '-qtAU', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const home = 'http://127.0.0.1:8080/', school = `${home}?school=a`, soon = new Date(Date.now() + 864e5).toISOString();
const errors = []; let server, browser, count = 0;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const join = async (n, email) => {
  const invite = execFileSync('docker', ['exec', `school-${n}-db`, 'psql', '-qtAU', 'postgres', '-d', 'postgres', '-c', `select private.new_invitation('${email}','teacher')`], { encoding: 'utf8' }).trim();
  const r = await (await fetch(`${schools[n].url}/auth/v1/signup`, { method: 'POST', headers: { apikey: schools[n].key, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'correct-horse', data: { invite_token: invite, full_name: 'T' } }) })).json();
  return { email, id: r.user.id, token: r.access_token };
};
const teacher = () => join('a', `pic${++count}@a.test`);
const files = async (method, path, token, body, type = 'image/png') => (await fetch(`${schools.a.url}/storage/v1/object/${path}`, { method, headers: { apikey: schools.a.key, authorization: `Bearer ${token || schools.a.key}`, ...(body && { 'content-type': type }) }, body })).status;
const ready = async (page) => { await page.locator('#navAccount').waitFor(); await page.locator('.gate').waitFor({ state: 'detached' }); return page; };
const signIn = async (page, who) => { await page.getByLabel('Email').fill(who.email); await page.getByLabel('Password', { exact: true }).fill('correct-horse'); await page.getByRole('button', { name: 'Sign in' }).click(); return ready(page); };
const device = async (who, options) => {
  const page = await (await browser.newContext(options)).newPage(); page.on('pageerror', (e) => errors.push(e.message)); page.setDefaultTimeout(8000);
  await page.goto(school); return signIn(page, who);
};
const settle = (page) => page.evaluate(() => Lessons.finish());
const add = (page, id, doc = '') => page.evaluate(([id, doc, soon]) => store.addLesson({ id, title: id, subjectId: 'sub_bio', start: soon, end: soon, doc, topicIds: [] }), [id, doc, soon]);
const stored = (who) => sql(`select count(*) from storage.objects where bucket_id='pictures' and name like '${who.id}/%'`);
// a real picture, chosen through the file button as a person would
const choose = async (page, lesson, color) => {
  const png = await page.evaluate((c) => { const v = document.createElement('canvas'); v.width = 300; v.height = 200; const x = v.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 300, 200); return v.toDataURL('image/png').split(',')[1]; }, color);
  await page.evaluate((id) => openEditor(id), lesson);
  const had = await page.locator('#edBody img').count();
  await page.locator('#edFile').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.locator('#edBody img').nth(had).waitFor();
};
const visible = (page, where = '#edBody img') => page.waitForFunction((q) => { const i = [...document.querySelectorAll(q)]; return i.length && i.every((x) => x.complete && x.naturalWidth > 0); }, where);

before(async () => { server = await serve(); browser = await chromium.launch(); for (const n of ['a', 'b']) execFileSync('docker', ['exec', `school-${n}-db`, 'psql', '-qU', 'postgres', '-d', 'postgres', '-c', "truncate auth.users cascade; truncate public.invitations; delete from public.school; insert into public.school(name) values ('Greenfield College')"], { stdio: 'ignore' }); });
after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });

test('a folder can only be reached by its owner', async () => {
  const one = await teacher(), two = await teacher(), other = await join('b', `x${Date.now()}@b.test`), body = Buffer.from(PNG, 'base64'), mine = `pictures/${one.id}/p1`;
  assert.equal(await files('POST', mine, one.token, body), 200);
  assert.equal(await files('GET', `authenticated/${mine}`, one.token), 200);
  for (const token of [two.token, other.token, null]) {
    assert.notEqual(await files('GET', `authenticated/${mine}`, token), 200);
    assert.notEqual(await files('POST', `pictures/${one.id}/planted`, token, body), 200);
    await files('DELETE', mine, token);
  }
  assert.notEqual(await files('GET', `public/${mine}`), 200);
  assert.equal(await files('GET', `authenticated/${mine}`, one.token), 200, 'still there');
  assert.notEqual(await files('PUT', mine, one.token, body), 200, 'never overwritten');
  assert.notEqual(await files('POST', `pictures/${one.id}/page`, one.token, '<script>', 'text/html'), 200, 'pictures only');
  sql(`update public.members set active=false where id='${one.id}'`);
  assert.notEqual(await files('GET', `authenticated/${mine}`, one.token), 200, 'switched off');
});
test('a picture is kept out of the note, and appears on another device and in the slides', async () => {
  const t = await teacher(), page = await device(t); await add(page, 'l1'); await choose(page, 'l1', 'red'); await visible(page);
  await page.evaluate(() => closeEditor()); await settle(page);
  const doc = sql(`select doc from public.lessons where owner='${t.id}'`);
  assert.match(doc, /<img data-pic="[0-9a-f]{64}">/); assert.doesNotMatch(doc, /data:|blob:/); assert.equal(await stored(t), '1');
  const phone = await device(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.evaluate(() => openEditor('l1')); await visible(phone);
  if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/picture.png` });
  await phone.evaluate(async () => { await openPresent('l1'); prGo(1); }); await visible(phone, '.pr-img');
  // opening and closing a note is not a change
  await phone.evaluate(() => { closePresent(); closeEditor(); }); assert.equal(await phone.evaluate(() => Lessons.waiting()), 0);
  const [out] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportJSON())]);
  const { readFile } = await import('node:fs/promises'); assert.match(await readFile(await out.path(), 'utf8'), /data:image\/jpeg;base64/);
});
test('pictures can be added and seen offline, and are sent before their note', async () => {
  const t = await teacher(), page = await device(t); await add(page, 'l1'); await settle(page);
  await page.context().setOffline(true); await choose(page, 'l1', 'blue'); await page.evaluate(() => closeEditor());
  await page.waitForTimeout(100); assert.equal(await stored(t), '0');
  await page.context().setOffline(false);
  await page.route('**/storage/v1/object/pictures/**', (r) => r.abort()); await settle(page);
  assert.equal(sql(`select doc from public.lessons where owner='${t.id}'`), '', 'the note waits for its picture');
  await page.unroute('**/storage/v1/object/pictures/**'); await settle(page);
  assert.equal(await stored(t), '1'); assert.match(sql(`select doc from public.lessons where owner='${t.id}'`), /data-pic/);
  // another device gets the picture ahead of time, without opening the lesson
  const two = await device(t); await settle(two);
  await two.waitForFunction(async () => { const [n] = (await caches.keys()).filter((k) => k.startsWith('pictures:')); return n && (await (await caches.open(n)).keys()).length === 1; });
  await two.context().setOffline(true); await two.evaluate(() => openEditor('l1')); await visible(two);
});
test('pictures already inside notes are moved out, wherever the note came from', async () => {
  const t = await teacher(), old = `<p>Hi</p><figure><img src="data:image/png;base64,${PNG}"><figcaption>c</figcaption></figure>`;
  sql(`insert into public.lessons(owner,id,title,starts_at,ends_at,doc) values ('${t.id}','online','online',now(),now(),'${old}')`);
  const page = await device(t); await add(page, 'device', old); await settle(page); await settle(page);
  assert.equal(sql(`select count(*) from public.lessons where owner='${t.id}' and doc like '<p>Hi</p><figure><img data-pic=%<figcaption>c</figcaption></figure>'`), '2');
  assert.equal(await stored(t), '1', 'the same picture is stored once');
  assert.equal((await page.evaluate(() => store.lessons().length)), 2, 'no extra copies');
  await page.evaluate(() => openEditor('online')); await visible(page);
});
test('pictures no lesson uses are removed after a day, and used ones stay', async () => {
  const t = await teacher(), page = await device(t); await add(page, 'keep'); await choose(page, 'keep', 'green'); await page.evaluate(() => closeEditor());
  await add(page, 'drop'); await choose(page, 'drop', 'black'); await page.evaluate(() => closeEditor()); await settle(page);
  assert.equal(await stored(t), '2');
  await page.evaluate(() => store.removeLesson('drop')); await settle(page);
  const tidy = () => page.evaluate(() => Pictures.tidy(store.lessons().map((l) => l.doc)));
  await tidy(); assert.equal(await stored(t), '2', 'too soon');
  sql(`update storage.objects set created_at=now()-interval '2 days' where name like '${t.id}/%'`);
  await tidy(); assert.equal(await stored(t), '1');
  sql(`set storage.allow_delete_query='true'; delete from storage.objects where name like '${t.id}/%'`);
  await tidy(); assert.equal(await stored(t), '1', 'a picture still in use is sent again');
  const two = await device(t); await two.evaluate(() => openEditor('keep')); await visible(two);
});
test('an edit that brings back a removed picture sends it again', async () => {
  const t = await teacher(), one = await device(t); await add(one, 'l1'); await choose(one, 'l1', 'orange'); await one.evaluate(() => closeEditor()); await settle(one);
  const two = await device(t); await two.evaluate(() => openEditor('l1')); await visible(two); await two.evaluate(() => closeEditor());
  await two.context().setOffline(true); await two.evaluate(() => store.updateLesson('l1', { title: 'Edited' }));
  await one.evaluate(() => store.removeLesson('l1')); await settle(one);
  sql(`update storage.objects set created_at=now()-interval '2 days' where name like '${t.id}/%'`); await one.evaluate(() => Pictures.tidy([])); assert.equal(await stored(t), '0');
  await two.context().setOffline(false); await settle(two);
  assert.equal(sql(`select title from public.lessons where owner='${t.id}' and not deleted`), 'Edited'); assert.equal(await stored(t), '1');
});
test('signing out clears pictures from the device', async () => {
  const t = await teacher(), page = await device(t); await add(page, 'l1'); await choose(page, 'l1', 'pink'); await page.evaluate(() => closeEditor()); await settle(page);
  await page.locator('#navAccount').click(); await page.getByRole('button', { name: 'Sign out' }).click(); await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  assert.deepEqual(await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('pictures:'))), []);
});
test('without a school pictures stay inside the note as before', async () => {
  const page = await (await browser.newContext()).newPage(); page.on('pageerror', (e) => errors.push(e.message)); await page.goto(home); await page.locator('#addBtn').waitFor();
  await add(page, 'l1'); await choose(page, 'l1', 'red'); await page.evaluate(() => closeEditor());
  assert.match(await page.evaluate(() => store.lesson('l1').doc), /src="data:image\/jpeg/);
});
test('no page errors', () => assert.deepEqual(errors, []));
