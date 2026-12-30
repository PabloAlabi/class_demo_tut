/* Saves lessons to the school's database. The planner keeps working on the copy on this device
   (`store` in index.html); this file sends changes up and brings other devices' changes down.
   What still has to be sent is kept with the lessons in store.db.sync, so closing the app loses nothing. */
window.Lessons = (() => {
  const PAGE = 50;
  let db, busy = null, again = false, timer, failed = false, onStatus = () => {};

  // sync = { since: time of the newest change we have, pending: { lessonId: number that grows with each edit } }
  const sync = () => (store.db.sync ||= { since: null, pending: {} });
  const waiting = () => Object.keys(sync().pending).length;
  const must = ({ data, error }) => { if (error) throw error; return data; };

  const toRow = (l) => ({
    title: l.title || '', subject_id: l.subjectId || '', starts_at: new Date(l.start).toISOString(), ends_at: new Date(l.end).toISOString(),
    topics: (l.topicIds || []).map((id) => store.topic(id)?.title).filter(Boolean), doc: l.doc || '', deleted: false,
  });
  const fromRow = (r) => ({
    id: r.id, title: r.title, subjectId: r.subject_id, start: new Date(r.starts_at).toISOString(), end: new Date(r.ends_at).toISOString(),
    doc: r.doc, topicIds: r.topics.map((t) => store.ensureTopic(t)).filter(Boolean), rev: r.rev,
  });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const table = () => db.from('lessons');
  const readOne = async (id) => must(await table().select('*').eq('id', id).maybeSingle());

  function touch(id) { const p = sync().pending; p[id] = (p[id] || 0) + 1; soon(); status(); }
  function put(lesson) {
    const i = store.db.lessons.findIndex((l) => l.id === lesson.id);
    if (i < 0) store.db.lessons.push(lesson); else store.db.lessons[i] = lesson;
  }

  /* ---------- sending ---------- */
  async function send(id) {
    const edit = sync().pending[id], lesson = store.lesson(id);
    const done = (rev) => {
      const now = store.lesson(id);
      if (now && rev) now.rev = rev;
      if (!now && rev) (sync().gone ||= {})[id] = rev;              // deleted while it was being sent
      if (sync().pending[id] === edit) delete sync().pending[id];   // otherwise it was edited again meanwhile
    };
    if (!lesson) return remove(id, done);
    if (Pictures.hasInline(lesson.doc)) {   // from before pictures were kept apart, or pasted in with text
      const doc = lesson.doc, lighter = await Pictures.unpack(doc);
      if (lesson.doc === doc) lesson.doc = lighter;
    }
    await Pictures.send(lesson.doc);
    const row = toRow(lesson);
    if (!lesson.rev) {
      const { data, error } = await table().insert({ id, ...row }).select('rev').single();
      if (!error) return done(data.rev);
      if (error.code !== '23505') throw error;   // already there: an earlier try arrived but its answer got lost
    } else {
      const [saved] = must(await table().update(row).eq('id', id).eq('rev', lesson.rev).select('rev'));
      if (saved) return done(saved.rev);
    }
    // Another device changed it first. This newer edit is used, and the other version becomes a lesson of its own.
    const other = await readOne(id);
    await Pictures.send(row.doc, true);
    if (!other) {
      if (lesson.rev) { delete lesson.rev; return send(id); }
      throw new Error('lesson not found');
    }
    const theirs = toRow(fromRow(other));
    if (!other.deleted && same(theirs, row)) return done(other.rev);
    const [saved] = must(await table().update(row).eq('id', id).eq('rev', other.rev).select('rev'));
    if (!saved) throw new Error('changed again');   // the next round sorts it out
    if (!other.deleted) {
      const copy = { ...fromRow(other), id: uid('les'), title: `${other.title} (other version)` };
      delete copy.rev; store.db.lessons.push(copy); sync().pending[copy.id] = 1;
      flash('Changed on two devices. Both versions kept');
    }
    done(saved.rev);
  }
  // Deleting never throws away an edit from another device that this one hasn't seen: the lesson comes back instead.
  async function remove(id, done) {
    const rev = sync().gone?.[id], gone = table().update({ deleted: true }).eq('id', id);
    const [saved] = must(await (rev ? gone.eq('rev', rev) : gone).select('rev'));
    if (rev) {
      if (!saved) { const other = await readOne(id); if (other && !other.deleted && !store.lesson(id)) put(fromRow(other)); }
      delete sync().gone[id];
    }
    done();
  }

  /* ---------- receiving ---------- */
  async function receive() {
    // look back a few seconds, in case a change was still being written during the last look
    let from = sync().since && new Date(new Date(sync().since) - 10000).toISOString(), changed = false, held = false;
    for (;;) {
      let q = table().select('*').order('updated_at').limit(PAGE);
      if (from) q = q.gte('updated_at', from);
      const rows = must(await q);
      for (const r of rows) {
        const mine = store.lesson(r.id);
        if (sync().pending[r.id] || mine?.rev >= r.rev) continue;
        if (r.id === curLessonId) { held = true; continue; }   // open in the notes editor: leave it until it's closed
        if (r.deleted) { if (!mine) continue; store.db.lessons = store.db.lessons.filter((l) => l.id !== r.id); }
        else { put(fromRow(r)); if (Pictures.hasInline(r.doc)) { sync().pending[r.id] = 1; again = true; } }
        changed = true;
      }
      const last = rows.at(-1)?.updated_at;
      if (last && !held) sync().since = last;
      if (rows.length < PAGE || last === from) break;
      from = last;
    }
    return changed;
  }

  /* ---------- when ---------- */
  function run() {
    if (busy) { again = true; return busy; }
    busy = (async () => {
      let error = null, changed = false;
      try {
        if (!navigator.onLine) throw new Error('offline');
        for (const id of Object.keys(sync().pending)) {
          try { await send(id); } catch (e) { error = e; if (!e.code) break; }   // no code: no connection, so stop trying the rest
        }
        if (!error || error.code) changed = await receive();
        if (!error) afterwards();
      } catch (e) { error = e; }
      if (error) console.warn('Lessons not saved online yet:', error.message);
      failed = !!error; store.save();
      return changed;
    })().finally(() => { busy = null; status(); if (again) { again = false; soon(); } });
    return busy;
  }
  // Once everything is up to date: once a day, pictures that no lesson uses are removed. Then pictures for
  // current lessons are fetched for offline use.
  let tidying = false;
  async function afterwards() {
    if (tidying || !navigator.onLine) return;
    tidying = true;
    try {
      if (!waiting() && !curLessonId && !(Date.now() - sync().tidied < 864e5)) {
        await Pictures.tidy(store.lessons().map((l) => l.doc));
        sync().tidied = Date.now(); store.save();
      }
      const recent = Date.now() - 14 * 864e5;
      await Pictures.fetchAhead(store.lessons().filter((l) => new Date(l.start) > recent).map((l) => l.doc));
    } catch (e) { console.warn('Pictures not tidied yet:', e.message); } finally { tidying = false; }
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(async () => { if (await run() && !document.querySelector('.scrim.open')) refreshViews(); }, 1200); };
  const status = () => onStatus({ waiting: waiting(), failed });

  /* ---------- what the rest of the app uses ---------- */
  async function start(client, showStatus) {
    db = client; onStatus = showStatus;
    // lessons made here before online saving existed have never been sent
    for (const l of store.lessons()) if (!l.rev || Pictures.hasInline(l.doc)) sync().pending[l.id] ||= 1;
    store.sync = {
      // Device full: keep only what still has to be sent. The rest is online and comes back at the next start.
      saveSmall(key) {
        const { since, ...rest } = sync();
        const small = { ...store.db, lessons: store.lessons().filter((l) => rest.pending[l.id]), sync: { ...rest, since: null } };
        try { localStorage.removeItem(key); localStorage.setItem(key, JSON.stringify(small)); return true; } catch { return false; }
      },
      changed: touch,
      removed: (l) => { if (l.rev) (sync().gone ||= {})[l.id] = l.rev; touch(l.id); },
      label: () => (!waiting() ? 'Saved' : failed || !navigator.onLine ? 'Waiting to send' : 'Saving…'),
    };
    const now = () => { if (!document.hidden) soon(); };
    addEventListener('online', now); document.addEventListener('visibilitychange', () => (document.hidden ? waiting() && run() : now()));
    addEventListener('offline', status); setInterval(now, 30000);
    await run();
  }
  function add(lessons) {
    let n = 0;
    for (const { lesson, topics } of lessons) {
      if (store.lesson(lesson.id)) continue;
      const copy = { ...lesson, topicIds: topics.map((t) => store.ensureTopic(t)).filter(Boolean) }; delete copy.rev;
      store.db.lessons.push(copy); sync().pending[copy.id] = 1; n++;
    }
    store.save(); status(); soon(); return n;
  }
  // everything sent? then signing out may clear this device
  const finish = async () => { await run(); if (waiting()) await run(); return !waiting(); };
  return { start, add, finish, waiting };
})();
