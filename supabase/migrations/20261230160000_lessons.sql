-- Each person's lessons, saved online. Everyone sees and changes only their own.
--
-- The app keeps a copy on the device and sends changes. "rev" goes up on every change, so a device
-- can tell that another one changed the lesson first and keep both versions.

create table public.lessons (
  owner      uuid not null default auth.uid() references public.members (id) on delete cascade,
  id         text not null check (length(id) between 1 and 64),
  title      text not null default '' check (length(title) <= 1000),
  subject_id text not null default '' check (length(subject_id) <= 64),
  starts_at  timestamptz not null,
  ends_at    timestamptz not null,
  topics     text[] not null default '{}' check (cardinality(topics) <= 20),
  doc        text not null default '' check (length(doc) <= 10000000),   -- notes, with their pictures for now
  deleted    boolean not null default false,                             -- the row stays so other devices hear about it
  rev        integer not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner, id)
);
create index lessons_changes on public.lessons (owner, updated_at);

create function private.stamp_lesson() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.rev := case when tg_op = 'INSERT' then 1 else old.rev + 1 end;
  new.updated_at := clock_timestamp();
  if new.deleted then new.title := ''; new.doc := ''; new.topics := '{}'; end if;   -- deleted means gone
  return new;
end $$;
create trigger stamp_lesson before insert or update on public.lessons
  for each row execute function private.stamp_lesson();

revoke all on public.lessons from public, anon, authenticated;
revoke all on function private.stamp_lesson() from public, anon, authenticated;
alter table public.lessons enable row level security;

-- owner, rev and updated_at are left out: the database sets those itself
grant select on public.lessons to authenticated;
grant insert (id, title, subject_id, starts_at, ends_at, topics, doc, deleted) on public.lessons to authenticated;
grant update (title, subject_id, starts_at, ends_at, topics, doc, deleted) on public.lessons to authenticated;

create policy "see your own lessons" on public.lessons for select to authenticated
  using (owner = (select auth.uid()) and (select private.my_role()) is not null);
create policy "add your own lessons" on public.lessons for insert to authenticated
  with check (owner = (select auth.uid()) and (select private.my_role()) is not null);
create policy "change your own lessons" on public.lessons for update to authenticated
  using (owner = (select auth.uid()) and (select private.my_role()) is not null)
  with check (owner = (select auth.uid()));
