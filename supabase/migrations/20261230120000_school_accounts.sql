-- One school = one database. This sets up who can sign in to it and what each role may do.
--
--   school       one row: the school's name (also shown on the sign-in page)
--   members      everyone with an account here: school admins and teachers
--   invitations  the only way to get an account
--
-- The app talks to the tables directly, so the rules below are the real protection, not the screens.

create type public.member_role as enum ('admin', 'teacher');

create table public.school (
  only_row boolean primary key default true check (only_row),
  name     text not null check (length(trim(name)) between 1 and 120)
);

create table public.members (
  id         uuid primary key references auth.users (id) on delete cascade,
  email      text not null,
  full_name  text not null default '' check (length(full_name) <= 120),
  role       public.member_role not null default 'teacher',
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.invitations (
  id          uuid primary key default gen_random_uuid(),
  email       text not null check (email = lower(trim(email)) and email like '%_@_%'),
  role        public.member_role not null,
  token_hash  bytea not null unique,          -- the link's secret itself is never stored
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz
);

-- Helpers live in a schema the app cannot reach.
create schema private;
grant usage on schema private to authenticated;

-- The signed-in person's role, or null if they are not an active member. Read fresh on every
-- request, so switching someone off works at once even though their sign-in has not expired.
create function private.my_role() returns public.member_role
language sql stable security definer set search_path = '' as $$
  select role from public.members where id = auth.uid() and active
$$;

create function private.new_invitation(p_email text, p_role public.member_role) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(trim(p_email));
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if exists (select 1 from public.members where email = v_email) then
    raise exception 'already_member';
  end if;
  delete from public.invitations where email = v_email and accepted_at is null;  -- old links stop working
  insert into public.invitations (email, role, token_hash)
  values (v_email, p_role, sha256(convert_to(v_token, 'UTF8')));
  return v_token;
end $$;

-- Every new account must bring a valid invitation for the same email address.
create function private.accept_invitation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role public.member_role;
begin
  update public.invitations set accepted_at = now()
   where token_hash = sha256(convert_to(coalesce(new.raw_user_meta_data ->> 'invite_token', ''), 'UTF8'))
     and email = lower(new.email) and accepted_at is null and expires_at > now()
  returning role into v_role;
  if v_role is null then
    raise exception 'invitation_required';
  end if;
  insert into public.members (id, email, full_name, role)
  values (new.id, lower(new.email), left(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 120), v_role);
  return new;
end $$;
create trigger accept_invitation after insert on auth.users
  for each row execute function private.accept_invitation();

create function private.copy_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.members set email = lower(new.email) where id = new.id;
  return new;
end $$;
create trigger copy_email after update of email on auth.users
  for each row when (new.email is distinct from old.email) execute function private.copy_email();

-- What the app may call -----------------------------------------------------------------------

create function public.invite(p_email text, p_role public.member_role) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if private.my_role() is distinct from 'admin' then raise exception 'admins_only'; end if;
  return private.new_invitation(p_email, p_role);
end $$;

create function public.cancel_invitation(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.my_role() is distinct from 'admin' then raise exception 'admins_only'; end if;
  delete from public.invitations where id = p_id and accepted_at is null;
end $$;

create function public.set_member(p_id uuid, p_role public.member_role, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- one change at a time, so two admins can't switch each other off at the same moment
  lock table public.members in share row exclusive mode;
  if private.my_role() is distinct from 'admin' then raise exception 'admins_only'; end if;
  update public.members set role = p_role, active = p_active where id = p_id;
  if not exists (select 1 from public.members where role = 'admin' and active) then
    raise exception 'last_admin';
  end if;
end $$;

-- Lets someone holding an invitation link see who it is for before they have an account.
create function public.invitation_details(p_token text)
returns table (email text, role public.member_role)
language sql stable security definer set search_path = '' as $$
  select i.email, i.role from public.invitations i
   where i.token_hash = sha256(convert_to(p_token, 'UTF8')) and i.accepted_at is null and i.expires_at > now()
$$;

-- Who may do what: start from nothing, then allow ---------------------------------------------

revoke all on public.school, public.members, public.invitations from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.invite, public.cancel_invitation, public.set_member, public.invitation_details
  from public, anon, authenticated;

alter table public.school enable row level security;
alter table public.members enable row level security;
alter table public.invitations enable row level security;

grant execute on function private.my_role to authenticated;
grant execute on function public.invite, public.cancel_invitation, public.set_member to authenticated;
grant execute on function public.invitation_details to anon, authenticated;

grant select on public.school to anon, authenticated;
create policy "anyone can see the school's name" on public.school for select to anon, authenticated using (true);

grant select on public.members to authenticated;
grant update (full_name) on public.members to authenticated;
create policy "see yourself, or everyone if admin" on public.members for select to authenticated
  using (id = (select auth.uid()) or (select private.my_role()) = 'admin');
create policy "change your own name" on public.members for update to authenticated
  using (id = (select auth.uid()) and active) with check (id = (select auth.uid()));

grant select (id, email, role, created_at, expires_at, accepted_at) on public.invitations to authenticated;
create policy "admins see invitations" on public.invitations for select to authenticated
  using ((select private.my_role()) = 'admin');
