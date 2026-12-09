-- RxNexus: read-only fallback from the Supabase backup when the Firestore daily read quota
-- is used up. Run once in Supabase Dashboard > SQL Editor, AFTER backup.sql.
--
-- Also required in Supabase Dashboard: Authentication > Sign In / Providers >
-- Third-Party Auth > Add provider > Firebase, Project ID: rxnexus-hospital
-- (so Supabase accepts Firebase Auth sign-ins from the app).
--
-- Only a caller signed in with Firebase Auth in project rxnexus-hospital, whose
-- account matches an approved user in the backup, can read. The table itself
-- stays unreadable with the public key.

create or replace function public.backup_read(
  p_collection text,
  p_from_date  text default null
) returns setof jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text;
  v_user  text;
begin
  if coalesce(auth.jwt()->>'iss', '') <> 'https://securetoken.google.com/rxnexus-hospital'
     or coalesce(auth.jwt()->>'aud', '') <> 'rxnexus-hospital' then
    raise exception 'sign-in required' using errcode = '28000';
  end if;

  v_email := lower(coalesce(auth.jwt()->>'email', ''));
  if v_email not like '%@rxnexus.com' then
    raise exception 'not allowed' using errcode = '28000';
  end if;
  v_user := split_part(v_email, '@', 1);

  if not exists (
    select 1 from public.firestore_backup u
    where u.collection = 'users'
      and not u.deleted
      and lower(trim(u.data->>'username')) = v_user
      and coalesce(u.data->>'approved', 'true') <> 'false'
  ) then
    raise exception 'not allowed' using errcode = '28000';
  end if;

  if p_collection = 'users' then
    -- Only the caller's own profile (passwords are never stored in the backup).
    return query
      select b.data from public.firestore_backup b
      where b.collection = 'users' and not b.deleted
        and lower(trim(b.data->>'username')) = v_user;
  elsif p_collection = 'bookings' then
    return query
      select b.data from public.firestore_backup b
      where b.collection = 'bookings' and not b.deleted
        and coalesce(b.data->>'deleted', 'false') <> 'true'
        and (p_from_date is null or b.data->>'dateOfUse' >= p_from_date);
  elsif p_collection in ('drugs', 'owing_meds') then
    return query
      select b.data from public.firestore_backup b
      where b.collection = p_collection and not b.deleted;
  else
    raise exception 'collection not allowed: %', p_collection;
  end if;
end;
$$;

revoke all on function public.backup_read(text, text) from public;
grant execute on function public.backup_read(text, text) to anon, authenticated;
