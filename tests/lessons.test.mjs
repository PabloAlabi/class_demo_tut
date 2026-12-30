// Lessons saved online: who can reach them, and what happens between two devices.
// Run: tests/stack.sh up && node --test tests/lessons.test.mjs      Needs Playwright.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { schools, serve } from './server.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const sql = (n, q) => execFileSync('docker', ['exec', `school-${n}-db`, 'psql', '-qtAU', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const home = 'http://127.0.0.1:8080/';
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const when = { start: '2027-01-11T09:00:00.000Z', end: '2027-01-11T10:00:00.000Z' };
const errors = []; const people = {};
let server, browser;

const api = async (n, path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(schools[n].url + path, { method, headers: { apikey: schools[n].key, authorization: `Bearer ${token || schools[n].key}`, 'content-type': 'application/json', prefer: 'return=representation' }, body: body && JSON.stringify(body) });
  const text = await r.text(); return { ok: r.ok, status: r.status, data: text ? JSON.parse(text) : null };
};
const join = async (n, email, role) => {
  const { data } = await api(n, '/auth/v1/signup', { method: 'POST', body: { email, password: 'correct-horse', data: { invite_token: sql(n, `select private.new_invitation('${email}','${role}')`), full_name: email } } });
  return { email, id: data.user.id, token: data.access_token };
};
const row = (id, extra) => ({ id, title: 'Cells', starts_at: when.start, ends_at: when.end, ...extra });

// a device: its own browser storage, signed in as this person
const device = async (who, { options, prepare, n = 'a' } = {}) => {
  const context = await browser.newContext(options), page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message)); page.setDefaultTimeout(8000);
  if (prepare) { await page.goto(home); await page.locator('#addBtn').waitFor(); await page.evaluate(prepare); }
  await page.goto(`${home}?school=${n}`);
  await page.getByLabel('Email').fill(who.email); await page.getByLabel('Password', { exact: true }).fill('correct-horse');
  await page.getByRole('button', { name: 'Sign in' }).click();
  return page;
};
const ready = async (page) => { await page.locator('#navAccount').waitFor(); await page.locator('.gate').waitFor({ state: 'detached' }); return page; };
const titles = (page) => page.evaluate(() => store.lessons().map((l) => l.title).sort());
const settle = (page) => page.evaluate(() => Lessons.finish());
const addLesson = (page, id, title, topic = '') => page.evaluate(([id, title, topic, when]) => store.addLesson({ id, title, subjectId: 'sub_bio', ...when, doc: '', topicIds: [store.ensureTopic(topic)].filter(Boolean) }), [id, title, topic, when]);
const edit = (page, id, patch) => page.evaluate(([id, patch]) => { store.updateLesson(id, patch); }, [id, patch]);
const cutOff = (page) => page.route('**/rest/v1/lessons**', (r) => r.abort());
const reconnect = (page) => page.unroute('**/rest/v1/lessons**');
let count = 0;
const teacher = () => join('a', `t${++count}@a.test`, 'teacher');

before(async () => {
  server = await serve(); browser = await chromium.launch();
  for (const n of ['a', 'b']) sql(n, `truncate auth.users cascade; truncate public.invitations; delete from public.school; insert into public.school(name) values ('School ${n.toUpperCase()}')`);
  people.admin = await join('a', 'admin@a.test', 'admin'); people.one = await join('a', 'one@a.test', 'teacher'); people.two = await join('a', 'two@a.test', 'teacher');
  people.other = await join('b', 'one@b.test', 'teacher');
});
after(async () => { await browser.close(); server.close(); });

test('lessons are private to their owner', async () => {
  const { one, two, admin, other } = people;
  assert.equal((await api('a', '/rest/v1/lessons', { token: one.token, method: 'POST', body: row('x1') })).status, 201);
  assert.equal((await api('a', '/rest/v1/lessons', { token: one.token })).data.length, 1);
  for (const token of [two.token, admin.token]) {
    assert.deepEqual((await api('a', '/rest/v1/lessons', { token })).data, []);
    assert.deepEqual((await api('a', '/rest/v1/lessons?id=eq.x1', { token, method: 'PATCH', body: { title: 'Hacked' } })).data, []);
    assert.equal((await api('a', '/rest/v1/lessons?id=eq.x1', { token, method: 'DELETE' })).ok, false);
  }
  assert.equal((await api('a', '/rest/v1/lessons')).ok, false, 'not signed in');
  assert.equal((await api('a', '/rest/v1/lessons', { token: other.token })).ok, false, 'signed in at another school');
  assert.equal((await api('a', '/rest/v1/lessons', { token: two.token, method: 'POST', body: row('x2', { owner: one.id }) })).ok, false, 'in someone else’s name');
  assert.equal((await api('a', '/rest/v1/lessons?id=eq.x1', { token: one.token, method: 'PATCH', body: { rev: 99 } })).ok, false, 'rev is set by the database');
  assert.equal(sql('a', "select title from public.lessons where id='x1'"), 'Cells');
});
test('someone switched off loses access at once', async () => {
  const t = await teacher();
  await api('a', '/rest/v1/lessons', { token: t.token, method: 'POST', body: row('off1') });
  sql('a', `update public.members set active=false where id='${t.id}'`);
  assert.deepEqual((await api('a', '/rest/v1/lessons', { token: t.token })).data, []);
  assert.equal((await api('a', '/rest/v1/lessons', { token: t.token, method: 'POST', body: row('off2') })).ok, false);
  assert.deepEqual((await api('a', '/rest/v1/lessons?id=eq.off1', { token: t.token, method: 'PATCH', body: { title: 'No' } })).data, []);
});
test('a deleted lesson leaves nothing readable behind', async () => {
  const { token } = await teacher();
  await api('a', '/rest/v1/lessons', { token, method: 'POST', body: row('d1', { doc: 'secret notes', topics: ['t'] }) });
  const [r] = (await api('a', '/rest/v1/lessons?id=eq.d1', { token, method: 'PATCH', body: { deleted: true } })).data;
  assert.deepEqual([r.title, r.doc, r.topics, r.rev], ['', '', [], 2]);
});

test('a lesson made on the laptop appears on the phone, and changes and deletions travel both ways', async () => {
  const t = await teacher();
  const laptop = await ready(await device(t)), mobile = await ready(await device(t, { options: phone }));
  await addLesson(laptop, 'l1', 'Photosynthesis', 'Plants'); await settle(laptop); await settle(mobile);
  assert.deepEqual(await mobile.evaluate(() => { const l = store.lesson('l1'); return [l.title, l.start, l.subjectId, store.topic(l.topicIds[0]).title]; }), ['Photosynthesis', when.start, 'sub_bio', 'Plants']);
  await mobile.evaluate(() => openEditor('l1')); await mobile.locator('#edBody').fill('Leaves make food'); 
  await mobile.waitForFunction(() => document.getElementById('edStatus').textContent === 'Saved' && !Lessons.waiting());
  await settle(laptop);
  assert.match(await laptop.evaluate(() => store.lesson('l1').doc), /Leaves make food/);
  await laptop.evaluate(() => store.removeLesson('l1')); await settle(laptop); await mobile.evaluate(() => closeEditor()); await settle(mobile);
  assert.deepEqual(await titles(mobile), []);
});
test('without a connection changes wait on the device, survive a restart of the page, and are then sent', async () => {
  const t = await teacher(), page = await ready(await device(t));
  await addLesson(page, 'l1', 'First'); await settle(page);
  await cutOff(page);
  await edit(page, 'l1', { title: 'Edited' }); await addLesson(page, 'l2', 'Second'); await settle(page);
  await page.locator('#navAccount .tag', { hasText: 'Waiting' }).waitFor();
  await page.reload(); await ready(page);
  assert.deepEqual(await titles(page), ['Edited', 'Second']);
  assert.equal(sql('a', `select string_agg(title,',') from public.lessons where owner='${t.id}'`), 'First');
  await reconnect(page); await settle(page);
  assert.equal(sql('a', `select string_agg(title,',' order by title) from public.lessons where owner='${t.id}'`), 'Edited,Second');
  assert.equal(await page.locator('#navAccount .tag').count(), 0);
});
test('when two devices change one lesson, the newest is used and the other is kept', async () => {
  const t = await teacher(), one = await ready(await device(t)), two = await ready(await device(t));
  await addLesson(one, 'l1', 'Rivers'); await settle(one); await settle(two);
  await cutOff(two); await edit(two, 'l1', { title: 'Rivers and lakes' });
  await edit(one, 'l1', { doc: 'long notes' }); await settle(one);
  await reconnect(two); await settle(two); await settle(one);
  for (const d of [one, two]) assert.deepEqual(await titles(d), ['Rivers (other version)', 'Rivers and lakes']);
  assert.equal(await one.evaluate(() => store.lessons().find((l) => /other/.test(l.title)).doc), 'long notes');
  // a lesson open in the editor is not swapped underneath the person typing
  await one.evaluate(() => openEditor('l1')); await edit(two, 'l1', { doc: 'from two' }); await settle(two); await settle(one);
  await one.locator('#edBody').fill('from one'); await one.evaluate(() => closeEditor()); await settle(one);
  assert.equal(await one.evaluate(() => store.lesson('l1').doc), 'from one');
  assert.ok(await one.evaluate(() => store.lessons().some((l) => l.doc === 'from two')));
});
test('deleting does not throw away newer work from another device', async () => {
  const t = await teacher(), one = await ready(await device(t)), two = await ready(await device(t));
  await addLesson(one, 'l1', 'Atoms'); await settle(one); await settle(two);
  await cutOff(two); await two.evaluate(() => store.removeLesson('l1'));
  await edit(one, 'l1', { doc: 'new notes' }); await settle(one);
  await reconnect(two); await settle(two);
  assert.equal(await two.evaluate(() => store.lesson('l1')?.doc), 'new notes');
});
test('a save whose answer got lost is not doubled', async () => {
  const t = await teacher(), page = await ready(await device(t));
  await page.route('**/rest/v1/lessons**', async (r) => { if (r.request().method() === 'GET') return r.continue(); await r.fetch(); await r.abort(); });
  await addLesson(page, 'l1', 'Once'); await settle(page); await reconnect(page); await settle(page);
  assert.equal(sql('a', `select count(*)||title from public.lessons where owner='${t.id}' group by title`), '1Once');
  assert.deepEqual(await titles(page), ['Once']);
  // edited, then deleted, while an edit is on its way
  await page.evaluate(async () => { store.updateLesson('l1', { title: 'Twice' }); const sending = Lessons.finish(); store.removeLesson('l1'); await sending; await Lessons.finish(); });
  assert.equal(sql('a', `select deleted from public.lessons where owner='${t.id}'`), 't');
  assert.deepEqual(await titles(page), []);
});
test('more lessons than one page all arrive', async () => {
  const t = await teacher();
  sql('a', `insert into public.lessons(owner,id,title,starts_at,ends_at) select '${t.id}','n'||g,'n'||g,now(),now() from generate_series(1,130) g`);
  const page = await ready(await device(t));
  assert.equal((await titles(page)).length, 130);
});

const oldLessons = () => { store.addLesson({ id: 'old1', title: 'Made before', subjectId: 'sub_math', start: '2027-01-12T09:00:00.000Z', end: '2027-01-12T10:00:00.000Z', doc: 'n', topicIds: [store.ensureTopic('Sums')] }); };
test('lessons made in this browser before signing in can be added to the account', async () => {
  const t = await teacher(), page = await device(t, { prepare: oldLessons });
  await page.getByText('Add 1 lesson from this browser?').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/add-lessons.png` });
  await page.getByRole('button', { name: 'Add to my account' }).click(); await ready(page); await settle(page);
  assert.equal(sql('a', `select title||topics[1] from public.lessons where owner='${t.id}'`), 'Made beforeSums');
  await page.reload(); await ready(page);
  assert.deepEqual(await titles(page), ['Made before']);
});
test('lessons that belong to someone else on a shared phone can be left alone', async () => {
  const t = await teacher(), page = await device(t, { prepare: oldLessons, options: phone });
  await page.getByRole('button', { name: 'No, leave them' }).click(); await ready(page);
  assert.deepEqual(await titles(page), []);
  await page.goto(home); await page.locator('#addBtn').waitFor();
  assert.deepEqual(await titles(page), ['Made before']);
});
test('signing out clears the device only once everything is online', async () => {
  const t = await teacher(), page = await ready(await device(t));
  const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('class-planner-v1:')).length);
  await cutOff(page); await addLesson(page, 'l1', 'Unsent');
  await page.locator('#navAccount').click(); await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText("1 change hasn't been sent yet").waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/unsent.png` });
  await page.getByRole('button', { name: 'Sign out anyway' }).click(); await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  assert.equal(await kept(), 1);
  await reconnect(page);
  await page.getByLabel('Email').fill(t.email); await page.getByLabel('Password', { exact: true }).fill('correct-horse'); await page.getByRole('button', { name: 'Sign in' }).click();
  await ready(page); await settle(page);
  assert.equal(sql('a', `select title from public.lessons where owner='${t.id}'`), 'Unsent');
  await page.locator('#navAccount').click(); await page.getByRole('button', { name: 'Sign out' }).click(); await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  assert.equal(await kept(), 0);
});
test('a full device still saves online and gets everything back', async () => {
  const t = await teacher(), page = await ready(await device(t));
  await page.evaluate((when) => { for (let i = 0; i < 4; i++) store.addLesson({ id: `big${i}`, title: `Big ${i}`, subjectId: 'sub_bio', ...when, doc: String(i).repeat(2e6), topicIds: [] }); }, when);
  await settle(page);
  assert.equal(sql('a', `select count(*)||'/'||min(length(doc)) from public.lessons where owner='${t.id}'`), '4/2000000');
  await page.reload(); await ready(page);
  assert.equal((await titles(page)).length, 4);
});
test('no page errors', () => assert.deepEqual(errors, []));
