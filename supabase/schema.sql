-- RxNexus on Supabase: tables, security rules, realtime and image storage.
-- Run once in Supabase Dashboard > SQL Editor (safe to run again).
--
-- Each table keeps one app record per row as JSON (`data`), exactly the shape the app
-- uses, plus a few columns the database fills in itself for searching and syncing.
-- `updated_at` is set by the database on every change, so devices can ask only for
-- what changed since they last looked.
--
-- Before running the app, also in the Dashboard:
--   Authentication > Sign In / Providers > Email: turn OFF "Confirm email".
--   (Staff log in with a username; the app turns it into <username>@rxnexus.com,
--    which has no real mailbox.)

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- tables

create table if not exists public.bookings (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  date_of_use text generated always as (data->>'dateOfUse') stored,
  deleted     boolean generated always as (coalesce(data->>'deleted', 'false') = 'true') stored
);
create index if not exists bookings_updated_at_idx on public.bookings (updated_at);
create index if not exists bookings_date_of_use_idx on public.bookings (date_of_use);

create table if not exists public.drugs (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now()
);
create index if not exists drugs_updated_at_idx on public.drugs (updated_at);

create table if not exists public.owing_meds (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  resolved    boolean generated always as (coalesce(data->>'resolved', 'false') = 'true') stored,
  booking_id  text generated always as (data->>'bookingId') stored
);
create index if not exists owing_meds_resolved_idx on public.owing_meds (resolved);

create table if not exists public.logs (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  ts          text generated always as (data->>'timestamp') stored
);
create index if not exists logs_ts_idx on public.logs (ts desc);

-- Staff profiles. Passwords are NOT kept here: they live (hashed) in Supabase Auth.
create table if not exists public.app_users (
  id           text primary key,
  data         jsonb not null,
  updated_at   timestamptz not null default now(),
  auth_uid     uuid unique references auth.users (id) on delete set null,
  username_key text generated always as (lower(btrim(data->>'username'))) stored unique,
  approved     boolean generated always as (coalesce(data->>'approved', 'true') <> 'false') stored,
  is_admin     boolean generated always as (
                 data->>'role' = 'Admin' or coalesce(data->'roles', '[]'::jsonb) ? 'Admin'
               ) stored
);

-- ---------------------------------------------------------------- updated_at + no passwords

create or replace function public.rx_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.data := new.data - 'updatedAt';
  if tg_table_name = 'app_users' then
    new.data := new.data - 'password';
  end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['bookings', 'drugs', 'owing_meds', 'logs', 'app_users'] loop
    execute format('drop trigger if exists rx_touch on public.%I', t);
    execute format('create trigger rx_touch before insert or update on public.%I
                    for each row execute function public.rx_touch()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- who is calling

create or replace function public.rx_is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_users where auth_uid = auth.uid() and approved);
$$;

create or replace function public.rx_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_users where auth_uid = auth.uid() and approved and is_admin);
$$;

-- ---------------------------------------------------------------- row level security

alter table public.bookings   enable row level security;
alter table public.drugs      enable row level security;
alter table public.owing_meds enable row level security;
alter table public.logs       enable row level security;
alter table public.app_users  enable row level security;

-- Bookings, drugs and owing medicines: see "role rules" below.

drop policy if exists rx_logs_read on public.logs;
create policy rx_logs_read on public.logs for select to authenticated using (public.rx_is_admin());
drop policy if exists rx_logs_admin on public.logs;
create policy rx_logs_admin on public.logs for update to authenticated
  using (public.rx_is_admin()) with check (public.rx_is_admin());
drop policy if exists rx_logs_delete on public.logs;
create policy rx_logs_delete on public.logs for delete to authenticated using (public.rx_is_admin());

drop policy if exists rx_users_read on public.app_users;
create policy rx_users_read on public.app_users for select to authenticated
  using (auth_uid = auth.uid() or public.rx_is_admin());
drop policy if exists rx_users_update on public.app_users;
create policy rx_users_update on public.app_users for update to authenticated
  using (public.rx_is_admin()) with check (public.rx_is_admin());
drop policy if exists rx_users_delete on public.app_users;
create policy rx_users_delete on public.app_users for delete to authenticated using (public.rx_is_admin());

-- ---------------------------------------------------------------- role rules (2026-12)
-- The app hides buttons by role; these rules make the database enforce the same thing,
-- so a signed-in account cannot get around the screen.

create or replace function public.rx_has_role(p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.app_users
    where auth_uid = auth.uid() and approved
      and (data->>'role' = p_role or coalesce(data->'roles', '[]'::jsonb) ? p_role)
  );
$$;

-- Bookings: every approved member may read, create and update (each role has its own steps).
-- Deleting, including marking a booking deleted, is Admin only.
drop policy if exists rx_members on public.bookings;
drop policy if exists rx_bookings_read on public.bookings;
create policy rx_bookings_read on public.bookings for select to authenticated using (public.rx_is_member());
drop policy if exists rx_bookings_insert on public.bookings;
create policy rx_bookings_insert on public.bookings for insert to authenticated with check (public.rx_is_member());
drop policy if exists rx_bookings_update on public.bookings;
create policy rx_bookings_update on public.bookings for update to authenticated
  using (public.rx_is_member()) with check (public.rx_is_member());
drop policy if exists rx_bookings_delete on public.bookings;
create policy rx_bookings_delete on public.bookings for delete to authenticated using (public.rx_is_admin());

create or replace function public.rx_bookings_guard() returns trigger
language plpgsql as $$
begin
  if coalesce(new.data->>'deleted', 'false') is distinct from coalesce(old.data->>'deleted', 'false')
     and auth.uid() is not null and not public.rx_is_admin() then
    raise exception 'Only Admin can delete or restore a booking';
  end if;
  return new;
end;
$$;
drop trigger if exists rx_bookings_guard on public.bookings;
create trigger rx_bookings_guard before update on public.bookings
  for each row execute function public.rx_bookings_guard();

-- Drug catalog: members read; Pharmacist and Admin add or edit (Pharmacist edits go in as
-- requests the Admin approves); only Admin deletes.
drop policy if exists rx_members on public.drugs;
drop policy if exists rx_drugs_read on public.drugs;
create policy rx_drugs_read on public.drugs for select to authenticated using (public.rx_is_member());
drop policy if exists rx_drugs_insert on public.drugs;
create policy rx_drugs_insert on public.drugs for insert to authenticated
  with check (public.rx_is_admin() or public.rx_has_role('Pharmacist'));
drop policy if exists rx_drugs_update on public.drugs;
create policy rx_drugs_update on public.drugs for update to authenticated
  using (public.rx_is_admin() or public.rx_has_role('Pharmacist'))
  with check (public.rx_is_admin() or public.rx_has_role('Pharmacist'));
drop policy if exists rx_drugs_delete on public.drugs;
create policy rx_drugs_delete on public.drugs for delete to authenticated using (public.rx_is_admin());

-- Owing medicines: members read, add and update; only Admin deletes.
drop policy if exists rx_members on public.owing_meds;
drop policy if exists rx_owing_read on public.owing_meds;
create policy rx_owing_read on public.owing_meds for select to authenticated using (public.rx_is_member());
drop policy if exists rx_owing_insert on public.owing_meds;
create policy rx_owing_insert on public.owing_meds for insert to authenticated with check (public.rx_is_member());
drop policy if exists rx_owing_update on public.owing_meds;
create policy rx_owing_update on public.owing_meds for update to authenticated
  using (public.rx_is_member()) with check (public.rx_is_member());
drop policy if exists rx_owing_delete on public.owing_meds;
create policy rx_owing_delete on public.owing_meds for delete to authenticated using (public.rx_is_admin());

-- Logs: members add lines. An account that is not approved yet may add only its own
-- registration line.
drop policy if exists rx_logs_write on public.logs;
create policy rx_logs_write on public.logs for insert to authenticated
  with check (
    public.rx_is_member()
    or (
      data->>'action' = 'User Registration'
      and exists (select 1 from public.app_users where auth_uid = auth.uid() and not approved)
    )
  );

-- Registration may not ask for the Admin role; an Admin grants it in User Management.
drop policy if exists rx_users_insert on public.app_users;
create policy rx_users_insert on public.app_users for insert to authenticated
  with check (
    public.rx_is_admin()
    or (
      auth_uid = auth.uid()
      and coalesce(data->>'approved', 'true') = 'false'
      and coalesce(data->>'role', '') <> 'Admin'
      and not (coalesce(data->'roles', '[]'::jsonb) ? 'Admin')
    )
  );

revoke all on public.bookings, public.drugs, public.owing_meds, public.logs, public.app_users from anon;
grant select, insert, update, delete on public.bookings, public.drugs, public.owing_meds, public.logs, public.app_users to authenticated;

-- ---------------------------------------------------------------- functions the app calls

-- Merge some fields into a record (like Firestore updateDoc). Runs with the caller's rights.
create or replace function public.rx_patch(p_table text, p_id text, p_patch jsonb)
returns table (id text, data jsonb, updated_at timestamptz)
language plpgsql security invoker set search_path = public as $$
begin
  if p_table not in ('bookings', 'drugs', 'owing_meds', 'logs', 'app_users') then
    raise exception 'table not allowed: %', p_table;
  end if;
  return query execute format(
    'update public.%I t set data = t.data || $2 where t.id = $1 returning t.id, t.data, t.updated_at',
    p_table) using p_id, p_patch;
end;
$$;
grant execute on function public.rx_patch(text, text, jsonb) to authenticated;

-- Registration form: is this username still free? (Answers only yes/no.)
create or replace function public.rx_username_available(p_username text) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.app_users where username_key = lower(btrim(p_username)));
$$;
grant execute on function public.rx_username_available(text) to anon, authenticated;

-- First setup only: the person moving the data in becomes the first Admin.
-- Refused as soon as any approved Admin exists.
create or replace function public.rx_bootstrap_admin(p_id text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'sign-in required';
  end if;
  if exists (select 1 from public.app_users where approved and is_admin) then
    raise exception 'an admin already exists';
  end if;
  insert into public.app_users (id, data, auth_uid)
  values (p_id, (p_data - 'password') || jsonb_build_object('approved', true), auth.uid())
  on conflict (id) do update set data = excluded.data, auth_uid = excluded.auth_uid;
end;
$$;
grant execute on function public.rx_bootstrap_admin(text, jsonb) to authenticated;

-- Admin: set another staff member's password (the app sends it already prepared).
create or replace function public.rx_admin_set_password(p_user_id text, p_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid;
begin
  if not public.rx_is_admin() then raise exception 'admin only'; end if;
  select auth_uid into v_uid from public.app_users where id = p_user_id;
  if v_uid is null then raise exception 'user has no sign-in account'; end if;
  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = v_uid;
end;
$$;
grant execute on function public.rx_admin_set_password(text, text) to authenticated;

-- Admin: remove a staff member and their sign-in account.
create or replace function public.rx_admin_delete_user(p_user_id text) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid;
begin
  if not public.rx_is_admin() then raise exception 'admin only'; end if;
  select auth_uid into v_uid from public.app_users where id = p_user_id;
  delete from public.app_users where id = p_user_id;
  if v_uid is not null and v_uid <> auth.uid() then
    delete from auth.users where id = v_uid;
  end if;
end;
$$;
grant execute on function public.rx_admin_delete_user(text) to authenticated;

-- Space used, for the Database Maintenance page.
create or replace function public.rx_usage() returns jsonb
language sql stable security definer set search_path = public, storage as $$
  select case when public.rx_is_member() then jsonb_build_object(
    'database_bytes', pg_database_size(current_database()),
    'image_bytes', coalesce((select sum((metadata->>'size')::bigint) from storage.objects where bucket_id = 'prescriptions'), 0),
    'image_count', (select count(*) from storage.objects where bucket_id = 'prescriptions')
  ) else null end;
$$;
grant execute on function public.rx_usage() to authenticated;

-- ---------------------------------------------------------------- realtime

do $$
declare t text;
begin
  foreach t in array array['bookings', 'drugs', 'owing_meds', 'logs', 'app_users'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- prescription images

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('prescriptions', 'prescriptions', false, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false;

drop policy if exists rx_images_read on storage.objects;
create policy rx_images_read on storage.objects for select to authenticated
  using (bucket_id = 'prescriptions' and public.rx_is_member());
drop policy if exists rx_images_insert on storage.objects;
create policy rx_images_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'prescriptions' and public.rx_is_member());
drop policy if exists rx_images_update on storage.objects;
create policy rx_images_update on storage.objects for update to authenticated
  using (bucket_id = 'prescriptions' and public.rx_is_member())
  with check (bucket_id = 'prescriptions' and public.rx_is_member());
drop policy if exists rx_images_delete on storage.objects;
create policy rx_images_delete on storage.objects for delete to authenticated
  using (bucket_id = 'prescriptions' and public.rx_is_member());
