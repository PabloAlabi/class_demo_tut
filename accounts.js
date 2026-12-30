/* Sign-in, invitations and people for one school. See docs/schools.md.
   These screens are for convenience only: the school's database enforces who may do what. */
window.Accounts = (() => {
  let db, tokenKey, schoolId, schoolName = 'Class Planner', logo = '', me = null, gate;

  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const roleName = { admin: 'School admin', teacher: 'Teacher' };

  const MESSAGES = [
    [/invalid login credentials/i, 'That email and password don\'t match. Check them and try again.'],
    [/invitation_required|database error saving new user/i, 'This invitation has expired or was already used. Ask your school admin for a new link.'],
    [/already registered|already_member/i, 'That email already has an account at this school.'],
    [/last_admin/i, 'The school needs at least one active admin.'],
    [/admins_only/i, 'Only a school admin can do that.'],
    [/different from the old/i, 'Choose a password you haven\'t used here before.'],
    [/password/i, 'Use a password of at least 8 characters.'],
    [/rate limit|too many/i, 'Too many tries. Wait a few minutes and try again.'],
    [/fetch|network|load failed/i, 'Can\'t reach the school. Check your connection and try again.'],
  ];
  const explain = (e) => (MESSAGES.find(([re]) => re.test(e?.message || '')) || [0, 'Something went wrong. Please try again.'])[1];
  const must = ({ data, error }) => { if (error) throw error; return data; };

  function pickSchool() {
    const all = window.SCHOOLS || {};
    const asked = new URLSearchParams(location.search).get('school');
    const id = Object.keys(all).find((k) => (all[k].hosts || []).includes(location.hostname))
      || (Object.hasOwn(all, asked || '') ? asked : null);
    return id && { id, ...all[id] };
  }
  /* ---------- the school's look ---------- */
  const mark = () => `<span class="mark">${logo ? `<img src="${esc(logo)}" alt="">` : esc(schoolName[0].toUpperCase())}</span>`;
  const badge = () => (schoolId ? `<div class="school-badge">${mark()}<span>${esc(schoolName)}</span></div>` : '');
  function useLook(school) {
    const [, colour] = /^(#[0-9a-f]{6})$/i.exec(school.colour || '') || [];
    if (colour) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      const onWhite = 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);   // contrast, as in the WCAG rules
      const set = (name, value) => document.documentElement.style.setProperty(name, value);
      set('--brand', colour);
      if (onWhite < 4.5) set('--on-brand', 'var(--ink)');      // a light colour needs dark text on it...
      if (onWhite >= 3) set('--brand-line', colour);           // ...and is too faint for thin lines on white
    }
    if (!school.logo) return;
    logo = new URL(school.logo, location.origin + location.pathname).href;
    // kept for opening without a connection, and looked up again each time in case it changed
    if (window.caches) caches.open('logos').then((c) => c.add(new Request(logo, { cache: 'no-cache' }))).catch(() => {});
    for (const rel of ['icon', 'apple-touch-icon']) document.head.append(Object.assign(document.createElement('link'), { rel, href: logo }));
  }
  // The name, once known. It also names the app when someone adds it to their home screen.
  function useName(name) {
    schoolName = name || schoolName; document.title = schoolName;
    const manifest = {
      id: homeUrl(), start_url: homeUrl(), scope: location.origin + location.pathname, name: schoolName, short_name: schoolName,
      display: 'standalone', background_color: '#f6f6f8', theme_color: '#f6f6f8', icons: logo ? [{ src: logo, sizes: '512x512', type: 'image/png' }] : [],
    };
    document.head.querySelectorAll('[data-school]').forEach((e) => e.remove());
    document.head.append(el(`<link data-school rel="manifest" href="data:application/manifest+json,${encodeURIComponent(JSON.stringify(manifest))}">`),
      el(`<meta data-school name="apple-mobile-web-app-title" content="${esc(schoolName)}">`));
  }

  const homeUrl = () => {
    const byHost = (window.SCHOOLS[schoolId].hosts || []).includes(location.hostname);
    return location.origin + location.pathname + (byHost ? '' : `?school=${encodeURIComponent(schoolId)}`);
  };
  const loadScript = (src) => new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('network')); document.head.append(s);
  });

  /* ---------- full-page screens shown before the planner ---------- */
  function screen({ title, text = '', fields = '', button, onSubmit, link, onLink }) {
    gate.innerHTML = `<form class="gate-card" novalidate>
      ${badge()}
      <h1>${esc(title)}</h1>${text ? `<p>${esc(text)}</p>` : ''}${fields}
      <div class="form-error" role="alert"></div>
      ${button ? `<button class="btn btn-primary" type="submit">${esc(button)}</button>` : ''}
      ${link ? `<button class="gate-link" type="button">${esc(link)}</button>` : ''}</form>`;
    gate.hidden = false;
    const form = gate.firstChild;
    if (link) form.querySelector('.gate-link').onclick = onLink;
    form.onsubmit = (e) => { e.preventDefault(); if (onSubmit) busy(form, () => onSubmit(Object.fromEntries(new FormData(form)))); };
    form.querySelector('input:not([readonly])')?.focus();
  }
  async function busy(form, work) {
    const button = form.querySelector('[type=submit]'), error = form.querySelector('.form-error');
    if (button.disabled) return;
    button.disabled = true; error.textContent = '';
    try { await work(); } catch (e) { error.textContent = e.plain || explain(e); } finally { button.disabled = false; }
  }
  const plain = (message) => Object.assign(new Error(message), { plain: message });
  const field = (label, name, type, extra = '') =>
    `<div class="field"><label for="g-${name}">${label}</label><input id="g-${name}" name="${name}" type="${type}" ${extra}></div>`;
  const emailField = (extra = '') => field('Email', 'email', 'email', `autocomplete="username" autocapitalize="none" ${extra}`);
  const newPassword = field('Password (at least 8 characters)', 'password', 'password', 'autocomplete="new-password"');

  const signIn = () => new Promise((done) => {
    const show = () => screen({
      title: 'Sign in', button: 'Sign in',
      fields: emailField() + field('Password', 'password', 'password', 'autocomplete="current-password"'),
      onSubmit: async ({ email, password }) => {
        if (!email.trim() || !password) throw plain('Enter your email and password.');
        must(await db.auth.signInWithPassword({ email: email.trim(), password })); done();
      },
      link: 'Forgot your password?', onLink: forgot,
    });
    const forgot = () => screen({
      title: 'Reset your password', text: 'We\'ll email you a link to choose a new one.', fields: emailField(), button: 'Send the link',
      onSubmit: async ({ email }) => {
        if (!email.trim()) throw plain('Enter your email.');
        must(await db.auth.resetPasswordForEmail(email.trim(), { redirectTo: homeUrl() }));
        screen({ title: 'Check your email', text: 'If that address has an account here, a link is on its way.', link: 'Back to sign in', onLink: show });
      },
      link: 'Back to sign in', onLink: show,
    });
    show();
  });

  const chooseNewPassword = () => new Promise((done) => screen({
    title: 'Choose a new password', fields: newPassword, button: 'Save and continue',
    onSubmit: async ({ password }) => { must(await db.auth.updateUser({ password })); done(); },
  }));

  async function acceptInvitation(token) {
    const [invite] = must(await db.rpc('invitation_details', { p_token: token }));
    if (!invite) {
      return new Promise((done) => screen({
        title: 'This invitation no longer works', text: 'It has expired or was already used. If you have an account, sign in. If not, ask your school admin for a new link.',
        link: 'Go to sign in', onLink: done,
      }));
    }
    return new Promise((done) => screen({
      title: `Join ${schoolName}`, text: `You've been invited as: ${roleName[invite.role]}.`, button: 'Create my account',
      fields: field('Your name', 'name', 'text', 'autocomplete="name" maxlength="120"') + emailField(`readonly value="${esc(invite.email)}"`) + newPassword,
      onSubmit: async ({ name, password }) => {
        if (!name.trim()) throw plain('Enter your name.');
        if (password.length < 8) throw new Error('password');
        must(await db.auth.signUp({ email: invite.email, password, options: { data: { invite_token: token, full_name: name.trim() } } }));
        if (!(await db.auth.getSession()).data.session) must(await db.auth.signInWithPassword({ email: invite.email, password }));
        done();
      },
    }));
  }

  /* ---------- your account, and people for admins ---------- */
  function openAccount() {
    const box = el(`<div class="scrim open" role="dialog" aria-modal="true" aria-label="Your account"><div class="modal account">
      <div class="modal-head"><h2>${esc(me.full_name || me.email)}</h2><p>${roleName[me.role]} at ${esc(schoolName)}</p></div>
      <div class="modal-body">${me.role === 'admin' ? `
        <form class="invite" novalidate><h3>Invite someone</h3>
          <div class="field"><label for="i-email">Their email</label><input id="i-email" name="email" type="email" autocapitalize="none" autocomplete="off"></div>
          <div class="field"><label for="i-role">Role</label><select id="i-role" name="role"><option value="teacher">Teacher</option><option value="admin">School admin</option></select></div>
          <button class="btn btn-ghost" type="submit">Create invitation link</button><div class="form-error" role="alert"></div>
          <div class="invite-link" hidden></div></form>
        <h3>People</h3><div class="people"></div><div class="form-error people-error" role="alert"></div>` : ''}</div>
      <div class="form-error out-error" role="alert"></div>
      <div class="modal-foot"><button class="btn btn-ghost" data-do="out">Sign out</button><span class="spacer"></span><button class="btn btn-primary" data-do="close">Done</button></div>
    </div></div>`);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    document.addEventListener('keydown', onKey);
    box.onclick = (e) => { if (e.target === box) close(); };
    box.querySelector('[data-do=close]').onclick = close;
    let warned = false;
    box.querySelector('[data-do=out]').onclick = async ({ currentTarget: button }) => {
      button.disabled = true;
      // phones get shared, so signing out clears this person's lessons from the device, but only once they are all online
      if (await Lessons.finish()) { store.save = () => true; localStorage.removeItem(lessonsKey); await Pictures.clear(); }
      else if (!warned) {
        warned = true; button.disabled = false; button.textContent = 'Sign out anyway';
        box.querySelector('.out-error').textContent = `${Lessons.waiting() === 1 ? '1 change hasn\'t' : `${Lessons.waiting()} changes haven't`} been sent yet. Connect to the internet first, or sign out anyway: they stay on this device and are sent when you next sign in here.`;
        return;
      }
      await signOut(); location.replace(homeUrl());
    };
    document.body.append(box);
    if (me.role === 'admin') adminTools(box);
  }

  function adminTools(box) {
    const list = box.querySelector('.people'), error = box.querySelector('.people-error');
    const attempt = async (work) => { error.textContent = ''; try { await work(); } catch (e) { error.textContent = explain(e); } await refresh(); };
    async function refresh() {
      try {
        const members = must(await db.from('members').select('id,email,full_name,role,active').order('full_name'));
        const waiting = must(await db.from('invitations').select('id,email,role,expires_at').is('accepted_at', null).order('created_at'));
        list.replaceChildren(...members.map(memberRow), ...waiting.map(invitationRow));
      } catch (e) { error.textContent = explain(e); }
    }
    function memberRow(m) {
      const row = el(`<div class="person${m.active ? '' : ' off'}"><div><b>${esc(m.full_name || m.email)}</b><span>${esc(m.email)}${m.active ? '' : ' · switched off'}</span></div></div>`);
      if (m.id === me.id) { row.append(el('<span class="you">You</span>')); return row; }
      const role = el(`<select aria-label="Role for ${esc(m.full_name || m.email)}"><option value="teacher">Teacher</option><option value="admin">School admin</option></select>`);
      role.value = m.role;
      role.onchange = () => attempt(async () => must(await db.rpc('set_member', { p_id: m.id, p_role: role.value, p_active: m.active })));
      const power = el(`<button class="btn btn-ghost" type="button">${m.active ? 'Switch off' : 'Switch on'}</button>`);
      power.onclick = () => attempt(async () => must(await db.rpc('set_member', { p_id: m.id, p_role: m.role, p_active: !m.active })));
      row.append(role, power); return row;
    }
    function invitationRow(i) {
      const expired = new Date(i.expires_at) < new Date();
      const row = el(`<div class="person"><div><b>${esc(i.email)}</b><span>${roleName[i.role]} · ${expired ? 'invitation expired' : 'invited, not joined yet'}</span></div></div>`);
      const cancel = el('<button class="btn btn-ghost" type="button">Cancel</button>');
      cancel.onclick = () => attempt(async () => must(await db.rpc('cancel_invitation', { p_id: i.id })));
      row.append(cancel); return row;
    }
    const form = box.querySelector('.invite'), out = form.querySelector('.invite-link');
    form.onsubmit = (e) => {
      e.preventDefault(); out.hidden = true;
      busy(form, async () => {
        const { email, role } = Object.fromEntries(new FormData(form));
        if (!/^\S+@\S+$/.test(email.trim())) throw plain('Enter their email address.');
        const token = must(await db.rpc('invite', { p_email: email, p_role: role }));
        const link = `${homeUrl()}#invite=${token}`;
        out.replaceChildren(el(`<p>Send this link to ${esc(email.trim())}, for example on WhatsApp. It works once, for 14 days.</p>`), el(`<input readonly aria-label="Invitation link" value="${esc(link)}">`));
        const share = el(`<button class="btn btn-primary" type="button">${navigator.share ? 'Share link' : 'Copy link'}</button>`);
        share.onclick = async () => {
          try {
            if (navigator.share) await navigator.share({ title: `Join ${schoolName}`, url: link });
            else { await navigator.clipboard.writeText(link); share.textContent = 'Copied'; }
          } catch { out.querySelector('input').select(); }
        };
        out.append(share); out.hidden = false; form.email.value = ''; await refresh();
      });
    };
    refresh();
  }

  /* ---------- start ---------- */
  async function enter(token, recovering) {
    useName(must(await db.from('school').select('name').maybeSingle())?.name);
    if (token) { await db.auth.signOut({ scope: 'local' }); await acceptInvitation(token); }
    for (;;) {
      const { session } = must(await db.auth.getSession());
      if (!session) { recovering = false; await signIn(); continue; }
      if (recovering) { await chooseNewPassword(); recovering = false; }
      const { data, error } = await db.from('members').select('id,email,full_name,role,active').eq('id', session.user.id).maybeSingle();
      if (error && !/jwt/i.test(error.message)) throw error;
      if (data?.active) { me = data; remember(); return; }
      await signOut();
      if (data) await new Promise((done) => screen({ title: 'Your account is switched off', text: 'Ask your school admin if you think this is a mistake.', link: 'Back to sign in', onLink: done }));
    }
  }

  // Who last signed in here, so the planner opens at once, and without a connection. It only decides what is
  // shown on this device: the database still checks every request.
  const remember = () => { try { localStorage.setItem(`${tokenKey}:me`, JSON.stringify({ me, schoolName })); } catch { /* full: needs a connection next time */ } };
  const forget = () => localStorage.removeItem(`${tokenKey}:me`);
  function remembered() {
    try { return localStorage.getItem(tokenKey) && JSON.parse(localStorage.getItem(`${tokenKey}:me`)); } catch { return null; }
  }
  // works without a connection too: the sign-in is always removed from this device
  async function signOut() {
    forget();
    await db.auth.signOut({ scope: 'local' }).catch(() => {});
    localStorage.removeItem(tokenKey);
  }
  // Opened from memory: check with the school as soon as it can be reached.
  async function verify() {
    if (!navigator.onLine) return;
    try {
      const { session } = must(await db.auth.getSession());
      if (!session) { forget(); location.replace(homeUrl()); return; }
      const data = must(await db.from('members').select('id,email,full_name,role,active').eq('id', session.user.id).maybeSingle());
      if (!data?.active) { forget(); location.reload(); return; }
      schoolName = must(await db.from('school').select('name').maybeSingle())?.name || schoolName;   // shown at the next start
      me = data; remember();
      removeEventListener('online', verify); document.removeEventListener('visibilitychange', verify);
    } catch (e) { console.warn('Account not checked yet:', e.message); }   // tries again when the connection returns
  }

  async function start() {
    const school = pickSchool();
    if (!school) return;
    schoolId = school.id; tokenKey = `school-${schoolId}`;
    useLook(school);
    gate = document.body.appendChild(el('<div class="gate"></div>'));
    // read the link's secret, then take it out of the address bar and history
    const hash = new URLSearchParams(location.hash.slice(1));
    const token = hash.get('invite'), recovering = hash.get('type') === 'recovery';
    if (token) history.replaceState(null, '', location.pathname + location.search);
    for (;;) {
      try {
        if (!window.supabase) await loadScript('vendor/supabase.js');
        db ||= window.supabase.createClient(school.url, school.key, { auth: { storageKey: tokenKey, flowType: 'implicit' } });
        const known = !token && !recovering && remembered();
        if (known) {
          me = known.me; useName(known.schoolName);
          addEventListener('online', verify); document.addEventListener('visibilitychange', verify); setTimeout(verify);
        } else await enter(token, recovering);
        break;
      } catch (e) {
        console.error(e);
        await new Promise((done) => screen({ title: 'Couldn\'t open the planner', text: explain(e), link: 'Try again', onLink: done }));
      }
    }
    document.querySelector('.brand .mark').replaceWith(el(mark()));
    document.querySelector('#calPage .topbar').prepend(el(badge()));   // phones have no sidebar
    document.querySelector('.brand .name').textContent = schoolName;
    document.querySelector('.brand .sub').textContent = me.full_name || me.email;
    const nav = el('<button class="nav-item" id="navAccount"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>Account</button>');
    nav.onclick = openAccount;
    document.querySelector('.nav').append(nav);
    // signed out in another tab
    db.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') { forget(); location.replace(homeUrl()); } });
  }

  // each person's lessons stay apart, even on a shared phone
  let plainKey, lessonsKey;
  const storageKey = (base) => { plainKey = base; return (lessonsKey = me ? `${base}:${schoolId}:${me.id}` : base); };

  /* ---------- lessons, once the planner has loaded this device's copy ---------- */
  function showWaiting({ waiting, failed }) {
    const nav = document.getElementById('navAccount');
    nav.querySelector('.tag')?.remove();
    if (waiting && (failed || !navigator.onLine)) nav.append(el('<span class="tag" title="Changes are kept on this device until they can be sent">Waiting</span>'));
    if (!saveTimer) showSaved();   // not while the editor is still taking in typing
  }
  async function openLessons() {
    if (!me) return;
    Pictures.start(db, me.id, `pictures:${schoolId}:${me.id}`);
    const start = () => Lessons.start(db, showWaiting);
    if (store.db.sync?.since) { gate.remove(); start().then(() => refreshViews()); return; }
    screen({ title: 'Opening your lessons…' });
    await start();
    await offerOldLessons();
    gate.remove();
  }
  // Lessons made in this browser without signing in. Asked once per person: on a shared phone they may be someone else's.
  async function offerOldLessons() {
    const asked = `${lessonsKey}:asked`;
    let old; try { old = JSON.parse(localStorage.getItem(plainKey)); } catch { /* nothing usable */ }
    const mine = (old?.lessons || []).filter((l) => !store.lesson(l.id));
    if (!mine.length || localStorage.getItem(asked)) return;
    const count = mine.length === 1 ? '1 lesson' : `${mine.length} lessons`;
    await new Promise((done) => screen({
      title: `Add ${count} from this browser?`, text: 'Made here without signing in. Add only if this is your own work.',
      button: 'Add to my account',
      onSubmit: async () => { Lessons.add(mine.map((lesson) => ({ lesson, topics: (lesson.topicIds || []).map((id) => (old.topics || []).find((t) => t.id === id)?.title) }))); done(); },
      link: 'No, leave them', onLink: done,
    }));
    try { localStorage.setItem(asked, '1'); } catch { /* full: it asks again next time */ }
  }
  return { start, storageKey, openLessons, badge };
})();
