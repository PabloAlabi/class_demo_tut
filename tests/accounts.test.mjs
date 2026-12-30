// What each kind of person can and can't do, checked against the real sign-in service and database.
// Run: tests/stack.sh up && node --test tests/accounts.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { schools, serve } from './server.mjs';

const sql = (n, q) => execFileSync('docker', ['exec', `school-${n}-db`, 'psql', '-qtAU', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const call = async (n, path, { token, method = 'POST', body } = {}) => {
  const r = await fetch(schools[n].url + path, { method, headers: { apikey: schools[n].key, authorization: `Bearer ${token || schools[n].key}`, 'content-type': 'application/json', prefer: 'return=representation' }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, ok: r.ok, data: text ? JSON.parse(text) : null };
};
const get = (n, path, token) => call(n, `/rest/v1/${path}`, { token, method: 'GET' });
const rpc = (n, fn, body, token) => call(n, `/rest/v1/rpc/${fn}`, { token, body });
const join = (n, email, invite, name = email) => call(n, '/auth/v1/signup', { body: { email, password: 'correct-horse', data: { invite_token: invite, full_name: name } } });
const ownerInvite = (n, email, role) => sql(n, `select private.new_invitation('${email}','${role}')`);

let server; const people = {};
before(async () => {
  server = await serve();
  for (const n of ['a', 'b']) {
    sql(n, `truncate auth.users cascade; truncate public.invitations; delete from public.school; insert into public.school(name) values ('School ${n.toUpperCase()}')`);
    const admin = await join(n, `admin@${n}.test`, ownerInvite(n, `admin@${n}.test`, 'admin'));
    assert.equal(admin.status, 200, JSON.stringify(admin.data));
    const teacher = await join(n, `teacher@${n}.test`, (await rpc(n, 'invite', { p_email: `Teacher@${n}.test `, p_role: 'teacher' }, admin.data.access_token)).data);
    assert.equal(teacher.status, 200, JSON.stringify(teacher.data));
    const pack = (r) => ({ id: r.data.user.id, token: r.data.access_token });
    people[n] = { admin: pack(admin), teacher: pack(teacher) };
  }
});
after(() => server.close());

test('nobody can join without an invitation', async () => {
  assert.equal((await join('a', 'stranger@a.test', undefined)).ok, false);
  assert.equal((await join('a', 'stranger@a.test', 'made-up')).ok, false);
  assert.equal(sql('a', "select count(*) from auth.users where email='stranger@a.test'"), '0');
});
test('an invitation works once, only for its own email, and not after it expires', async () => {
  const invite = ownerInvite('a', 'one@a.test', 'teacher');
  assert.equal((await join('a', 'other@a.test', invite)).ok, false);
  assert.deepEqual((await rpc('a', 'invitation_details', { p_token: invite })).data, [{ email: 'one@a.test', role: 'teacher' }]);
  assert.equal((await join('a', 'one@a.test', invite)).ok, true);
  assert.deepEqual((await rpc('a', 'invitation_details', { p_token: invite })).data, []);
  assert.equal((await join('a', 'two@a.test', invite)).ok, false);
  const late = ownerInvite('a', 'late@a.test', 'teacher');
  sql('a', "update public.invitations set expires_at=now()-interval '1 minute' where email='late@a.test'");
  assert.equal((await join('a', 'late@a.test', late)).ok, false);
});
test('a new invitation replaces the old link, and a cancelled one stops working', async () => {
  const { token } = people.a.admin;
  const invite = async () => (await rpc('a', 'invite', { p_email: 'again@a.test', p_role: 'teacher' }, token)).data;
  const first = await invite(), second = await invite();
  assert.equal((await join('a', 'again@a.test', first)).ok, false);
  const [row] = (await get('a', 'invitations?select=id&email=eq.again@a.test', token)).data;
  assert.equal((await rpc('a', 'cancel_invitation', { p_id: row.id }, token)).ok, true);
  assert.equal((await join('a', 'again@a.test', second)).ok, false);
});
test('an invited person cannot give themselves a bigger role', async () => {
  const invite = ownerInvite('a', 'sneaky@a.test', 'teacher');
  const r = await call('a', '/auth/v1/signup', { body: { email: 'sneaky@a.test', password: 'correct-horse', data: { invite_token: invite, role: 'admin' } } });
  assert.equal((await get('a', `members?select=role&id=eq.${r.data.user.id}`, r.data.access_token)).data[0].role, 'teacher');
});
test('visitors see only the school name', async () => {
  assert.deepEqual((await get('a', 'school?select=name')).data, [{ name: 'School A' }]);
  for (const path of ['members', 'invitations?select=email']) assert.equal((await get('a', path)).ok, false);
  for (const [fn, body] of [['invite', { p_email: 'x@a.test', p_role: 'admin' }], ['cancel_invitation', { p_id: people.a.admin.id }], ['set_member', { p_id: people.a.teacher.id, p_role: 'admin', p_active: true }]]) {
    assert.equal((await rpc('a', fn, body)).ok, false, fn);
  }
});
test('teachers see only themselves and cannot manage people', async () => {
  const { id, token } = people.a.teacher;
  assert.deepEqual((await get('a', 'members?select=id', token)).data, [{ id }]);
  assert.deepEqual((await get('a', 'invitations?select=email', token)).data, []);
  for (const [fn, body] of [['invite', { p_email: 'x@a.test', p_role: 'admin' }], ['cancel_invitation', { p_id: id }], ['set_member', { p_id: id, p_role: 'admin', p_active: true }]]) {
    const r = await rpc('a', fn, body, token);
    assert.match(r.data.message, /admins_only/, fn);
  }
  for (const change of [{ role: 'admin' }, { active: true }, { email: 'x@a.test' }]) {
    assert.equal((await call('a', `/rest/v1/members?id=eq.${id}`, { token, method: 'PATCH', body: change })).ok, false);
  }
  assert.equal((await call('a', '/rest/v1/members', { token, body: { id, email: 'x', role: 'admin' } })).ok, false);
  assert.equal((await call('a', '/rest/v1/school', { token, method: 'PATCH', body: { name: 'Mine' } })).ok, false);
});
test('people can change their own name but nobody else\'s', async () => {
  const { id, token } = people.a.teacher;
  const rename = (who) => call('a', `/rest/v1/members?id=eq.${who}&select=full_name`, { token, method: 'PATCH', body: { full_name: 'Ada' } });
  assert.deepEqual((await rename(id)).data, [{ full_name: 'Ada' }]);
  assert.deepEqual((await rename(people.a.admin.id)).data, []);
});
test('invitation secrets are not readable, even by admins', async () => {
  assert.equal((await get('a', 'invitations?select=token_hash', people.a.admin.token)).ok, false);
});
test('switching someone off works at once, and on again restores them', async () => {
  const { id, token } = people.a.teacher, admin = people.a.admin.token;
  sql('a', `update public.members set role='admin' where id='${id}'`);
  assert.ok((await get('a', 'members?select=id', token)).data.length > 1);
  assert.equal((await rpc('a', 'set_member', { p_id: id, p_role: 'admin', p_active: false }, admin)).ok, true);
  assert.deepEqual((await get('a', 'members?select=id', token)).data, [{ id }]);
  assert.match((await rpc('a', 'invite', { p_email: 'x@a.test', p_role: 'admin' }, token)).data.message, /admins_only/);
  assert.equal((await rpc('a', 'set_member', { p_id: id, p_role: 'teacher', p_active: true }, admin)).ok, true);
});
test('the last admin cannot be removed', async () => {
  const { id, token } = people.b.admin;
  for (const change of [{ p_role: 'teacher', p_active: true }, { p_role: 'admin', p_active: false }]) {
    assert.match((await rpc('b', 'set_member', { p_id: id, ...change }, token)).data.message, /last_admin/);
  }
  assert.equal((await get('b', `members?select=role,active&id=eq.${id}`, token)).data[0].active, true);
});
test('a sign-in or invitation for one school is refused by another', async () => {
  for (const who of ['admin', 'teacher']) {
    const { token } = people.a[who];
    assert.equal((await get('b', 'members', token)).status, 401);
    assert.equal((await get('b', 'school', token)).status, 401);
    assert.ok([401, 403].includes((await call('b', '/auth/v1/user', { token, method: 'GET' })).status));
    assert.equal((await rpc('b', 'invite', { p_email: 'x@a.test', p_role: 'admin' }, token)).status, 401);
  }
  assert.equal((await call('b', '/auth/v1/token?grant_type=password', { body: { email: 'admin@a.test', password: 'correct-horse' } })).ok, false);
  const invite = ownerInvite('a', 'mover@a.test', 'admin');
  assert.equal((await join('b', 'mover@a.test', invite)).ok, false);
});
