-- RxNexus: backup copy of Firestore data in Supabase (write-only from the app).
-- Run once in Supabase Dashboard > SQL Editor.
-- The app never reads from this table, so it costs no Firestore reads.
-- Prescription images and user passwords are NOT copied.

create table if not exists public.firestore_backup (
  collection  text        not null,
  id          text        not null,
  data        jsonb       not null default '{}'::jsonb,
  deleted     boolean     not null default false,
  updated_at  timestamptz not null default now(),
  primary key (collection, id)
);

create index if not exists firestore_backup_updated_at_idx
  on public.firestore_backup (collection, updated_at desc);

-- Nobody can read or change the table directly with the public (anon) key.
alter table public.firestore_backup enable row level security;
revoke all on public.firestore_backup from anon, authenticated;

-- One document. p_merge = true merges top-level fields (like Firestore updateDoc).
-- p_deleted = true marks the document as deleted but keeps its last data.
create or replace function public.backup_upsert(
  p_collection text,
  p_id         text,
  p_data       jsonb   default '{}'::jsonb,
  p_merge      boolean default false,
  p_deleted    boolean default false
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_collection not in ('bookings', 'drugs', 'users', 'owing_meds', 'logs') then
    raise exception 'collection not allowed: %', p_collection;
  end if;
  if p_id is null or length(p_id) = 0 or length(p_id) > 128 then
    raise exception 'bad id';
  end if;

  insert into public.firestore_backup as t (collection, id, data, deleted, updated_at)
  values (p_collection, p_id, coalesce(p_data, '{}'::jsonb), p_deleted, now())
  on conflict (collection, id) do update set
    data       = case when p_merge or p_deleted then t.data || excluded.data else excluded.data end,
    deleted    = p_deleted,
    updated_at = now();
end;
$$;

-- Many documents of one collection at once: p_rows = [{"id": "...", "data": {...}}, ...]
create or replace function public.backup_upsert_many(
  p_collection text,
  p_rows       jsonb
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r jsonb;
  n integer := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    perform public.backup_upsert(p_collection, r->>'id', coalesce(r->'data', '{}'::jsonb), false, false);
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke all on function public.backup_upsert(text, text, jsonb, boolean, boolean) from public;
revoke all on function public.backup_upsert_many(text, jsonb) from public;
grant execute on function public.backup_upsert(text, text, jsonb, boolean, boolean) to anon, authenticated;
grant execute on function public.backup_upsert_many(text, jsonb) to anon, authenticated;
