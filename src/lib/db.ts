// Data layer on Supabase. Keeps the small Firestore-like API the app was written against
// (doc / setDoc / updateDoc / deleteDoc), so screens did not have to change.
//
// Every table holds one app record per row: { id, data (the record as JSON), updated_at }.
// The database sets updated_at on every change; devices use it to fetch only what changed.

import { supabase } from './supabase';

export type TableName = 'bookings' | 'drugs' | 'owing_meds' | 'logs' | 'users';

/** App collection name -> Supabase table. */
const tableOf = (name: TableName | string): string => (name === 'users' ? 'app_users' : name);

export interface DocRef {
  table: TableName;
  id: string;
}

export interface Row {
  id: string;
  data: any;
  updated_at: string;
}

/** Same shape as Firestore's doc(db, 'bookings', id), minus the db argument. */
export const doc = (table: TableName, id: string): DocRef => ({ table, id });

// ---- Local write notifications ----
// After a successful write the saved row is handed to the app at once, so the screen updates
// without waiting for the realtime echo from the server.
export type LocalWrite = { table: TableName; row: Row | null; id: string; deleted?: boolean };
const localWriteListeners = new Set<(w: LocalWrite) => void>();
export const onLocalWrite = (fn: (w: LocalWrite) => void) => {
  localWriteListeners.add(fn);
  return () => localWriteListeners.delete(fn);
};
const emitLocalWrite = (w: LocalWrite) => localWriteListeners.forEach((fn) => {
  try { fn(w); } catch (e) { console.warn('[db] local write listener failed', e); }
});

/** Drop undefined values (like Firestore ignoreUndefinedProperties) and app-only fields. */
const clean = (data: Record<string, any>): Record<string, any> => {
  const out = JSON.parse(JSON.stringify(data ?? {}));
  delete out.updatedAt;
  return out;
};

const fail = (error: any, what: string): never => {
  const msg = error?.message || String(error);
  console.error(`[db] ${what} failed:`, msg);
  throw new Error(msg);
};

/** Write a whole record. With { merge: true } only the given fields change. */
export async function setDoc(ref: DocRef, data: Record<string, any>, options?: { merge?: boolean }): Promise<void> {
  const payload = clean({ ...data, id: data?.id ?? ref.id });
  if (ref.table === 'users') delete payload.password;
  if (options?.merge) {
    const { data: rows, error } = await supabase.rpc('rx_patch', { p_table: tableOf(ref.table), p_id: ref.id, p_patch: payload });
    if (error) fail(error, `merge ${ref.table}/${ref.id}`);
    if (rows && rows.length > 0) {
      emitLocalWrite({ table: ref.table, id: ref.id, row: rows[0] as Row });
      return;
    }
    // Record did not exist yet: create it.
  }
  if (ref.table === 'logs') {
    // Staff may add log lines but only admins may read them back, so no read-back here.
    // (Plain insert: staff cannot read logs, so an upsert is not allowed for them.)
    let { error } = await supabase.from('logs').insert({ id: ref.id, data: payload });
    if (error && (error as any).code === '23505') {
      // Two log lines in the same millisecond: keep both.
      const id2 = `${ref.id}-${Math.random().toString(36).slice(2, 6)}`;
      ({ error } = await supabase.from('logs').insert({ id: id2, data: { ...payload, id: id2 } }));
    }
    if (error) fail(error, `save logs/${ref.id}`);
    emitLocalWrite({ table: 'logs', id: ref.id, row: { id: ref.id, data: payload, updated_at: new Date().toISOString() } });
    return;
  }
  const { data: row, error } = await supabase
    .from(tableOf(ref.table))
    .upsert({ id: ref.id, data: payload }, { onConflict: 'id' })
    .select('id, data, updated_at')
    .single();
  if (error) fail(error, `save ${ref.table}/${ref.id}`);
  emitLocalWrite({ table: ref.table, id: ref.id, row: row as Row });
}

/**
 * Create a new record only if its id is still free. Returns false when another record
 * already has this id (nothing is written then), so the caller can pick the next id.
 */
export async function insertNewDoc(ref: DocRef, data: Record<string, any>): Promise<boolean> {
  const payload = clean({ ...data, id: ref.id });
  const { data: row, error } = await supabase
    .from(tableOf(ref.table))
    .insert({ id: ref.id, data: payload })
    .select('id, data, updated_at')
    .single();
  if (error) {
    if ((error as any).code === '23505') return false;
    fail(error, `create ${ref.table}/${ref.id}`);
  }
  emitLocalWrite({ table: ref.table, id: ref.id, row: row as Row });
  return true;
}

/** Highest sequence number already used on the server for ids like `${prefix}NNN` (deleted ones too). */
export async function maxIdSeqOnServer(table: TableName, prefix: string): Promise<number> {
  const rows = await fetchRows(table, (q) => q.like('id', `${prefix}%`), 'id');
  return rows.reduce((m, r) => {
    const n = parseInt(String(r.id).slice(prefix.length), 10);
    return !isNaN(n) && n > m ? n : m;
  }, 0);
}

/** Read one record from the server (null if missing or not allowed). */
export async function getDocData<T = any>(ref: DocRef): Promise<T | null> {
  const rows = await fetchRows(ref.table, (q) => q.eq('id', ref.id), 'id, data, updated_at');
  return rows.length > 0 ? (rows[0].data as T) : null;
}

/** Change some fields of an existing record. */
export async function updateDoc(ref: DocRef, patch: Record<string, any>): Promise<void> {
  const payload = clean(patch);
  if (ref.table === 'users') delete payload.password;
  const { data: rows, error } = await supabase.rpc('rx_patch', { p_table: tableOf(ref.table), p_id: ref.id, p_patch: payload });
  if (error) fail(error, `update ${ref.table}/${ref.id}`);
  if (!rows || rows.length === 0) fail(new Error(`No record ${ref.table}/${ref.id} (not found or no permission)`), 'update');
  emitLocalWrite({ table: ref.table, id: ref.id, row: rows[0] as Row });
}

export async function deleteDoc(ref: DocRef): Promise<void> {
  const { error } = await supabase.from(tableOf(ref.table)).delete().eq('id', ref.id);
  if (error) fail(error, `delete ${ref.table}/${ref.id}`);
  emitLocalWrite({ table: ref.table, id: ref.id, row: null, deleted: true });
}

/**
 * Bookings are never hard-deleted by the app: they are marked deleted so every device
 * learns about it through the normal "what changed" sync. The UI hides them.
 */
export async function softDeleteBooking(
  id: string,
  deletedBy: string,
  opts: { clearImage?: boolean } = {}
): Promise<void> {
  await updateDoc(doc('bookings', id), {
    deleted: true,
    deletedAt: new Date().toISOString(),
    deletedBy: deletedBy || 'system',
    ...(opts.clearImage ? { prescriptionImage: '' } : {}),
  });
}

/** Write many whole records at once (import, data move). */
export async function upsertMany(table: TableName, records: Array<Record<string, any>>, chunkSize = 200): Promise<number> {
  let done = 0;
  for (let i = 0; i < records.length; i += chunkSize) {
    const chunk = records.slice(i, i + chunkSize).map((r) => {
      const data = clean(r);
      if (table === 'users') delete data.password;
      return { id: String(r.id), data };
    });
    const { error } = await supabase.from(tableOf(table)).upsert(chunk, { onConflict: 'id' });
    if (error) fail(error, `save ${table} (${i}-${i + chunk.length})`);
    done += chunk.length;
  }
  return done;
}

// ---- Reading ----

export type QueryBuilder = (q: any) => any;

/** Read all rows matching `build`, 1000 at a time (the server's page size). */
export async function fetchRows(table: TableName, build: QueryBuilder = (q) => q, columns = 'id, data, updated_at'): Promise<Row[]> {
  const pageSize = 1000;
  const out: Row[] = [];
  for (let from = 0; ; from += pageSize) {
    const q = build(supabase.from(tableOf(table)).select(columns)).order('id', { ascending: true }).range(from, from + pageSize - 1);
    const { data, error } = await q;
    if (error) fail(error, `read ${table}`);
    const rows = (data || []) as Row[];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

/** Record as the app uses it, with updatedAt as epoch ms. */
export const rowToRecord = <T = any>(row: Row): T => {
  const rec = { ...(row.data || {}), id: row.data?.id ?? row.id } as any;
  const ms = row.updated_at ? Date.parse(row.updated_at) : NaN;
  if (!isNaN(ms)) rec.updatedAt = ms;
  return rec as T;
};

/** Newest updated_at in a set of rows, as epoch ms (or `fallback`). */
export const maxUpdatedMs = (rows: Row[], fallback: number): number =>
  rows.reduce((m, r) => {
    const t = r.updated_at ? Date.parse(r.updated_at) : NaN;
    return !isNaN(t) && t > m ? t : m;
  }, fallback);

// ---- Errors ----

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

/** Log a data error with context and re-throw it (same contract as the old Firestore helper). */
export function handleDbError(error: unknown, operationType: OperationType, path: string | null): never {
  const msg = error instanceof Error ? error.message : String(error);
  console.error('Database Error: ', JSON.stringify({ error: msg, operationType, path }));
  throw new Error(msg);
}
