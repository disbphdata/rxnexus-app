-- One-time update for an existing RxNexus database (2026-12).
-- Run in Supabase Dashboard > SQL Editor. Safe to run more than once.
-- New setups get the same rules from schema.sql.
--
-- 1) Role rules in the database (not only on screen).
-- 2) Moves two fields that older app code saved under a wrong name
--    ("staff.pharmacist" and "pharmacistVerification.resubmittedAt") into the right place.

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

-- ---------------------------------------------------------------- fix wrongly named fields

update public.bookings
   set data = jsonb_set(
                data - 'staff.pharmacist',
                '{staff}',
                coalesce(data->'staff', '{}'::jsonb) || jsonb_build_object('pharmacist', data->'staff.pharmacist')
              )
 where data ? 'staff.pharmacist';

update public.bookings
   set data = jsonb_set(
                data - 'pharmacistVerification.resubmittedAt',
                '{pharmacistVerification}',
                coalesce(data->'pharmacistVerification', '{}'::jsonb)
                  || jsonb_build_object('resubmittedAt', data->'pharmacistVerification.resubmittedAt')
              )
 where data ? 'pharmacistVerification.resubmittedAt';
