// Backup copy of every app write to Supabase (see supabase/backup.sql).
// Write-only: the app never reads from Supabase, so this never touches the Firestore read quota.
// Failures never block the app; failed writes are queued in localStorage and retried later.
// Prescription images and passwords are never sent.

import supabaseConfig from '../../supabase-config.json';
import { auth } from './firebase';

const env = (import.meta as any).env || {};
const SUPABASE_URL: string = (env.VITE_SUPABASE_URL || (supabaseConfig as any).url || '').replace(/\/+$/, '');
const SUPABASE_KEY: string = env.VITE_SUPABASE_ANON_KEY || (supabaseConfig as any).anonKey || '';

export const isBackupEnabled = () => !!(SUPABASE_URL && SUPABASE_KEY);

const QUEUE_KEY = 'rxnexus_supabase_backup_queue_v1';
const QUEUE_MAX = 500;
const BACKUP_COLLECTIONS = new Set(['bookings', 'drugs', 'users', 'owing_meds', 'logs']);

interface QueuedWrite {
  collection: string;
  id: string;
  data: Record<string, unknown>;
  merge: boolean;
  deleted: boolean;
}

/** Turn Firestore values (Timestamp, serverTimestamp sentinel, ...) into plain JSON. */
const toPlain = (value: unknown): unknown => {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value !== 'object') return value;
  const v = value as any;
  if (typeof v.toDate === 'function') {
    try { return v.toDate().toISOString(); } catch { return null; }
  }
  // FieldValue sentinels such as serverTimestamp()
  if (typeof v._methodName === 'string' || v.constructor?.name?.endsWith('FieldValueImpl')) {
    return new Date().toISOString();
  }
  if (Array.isArray(v)) return v.map(toPlain);
  const out: Record<string, unknown> = {};
  Object.keys(v).forEach((k) => {
    if (v[k] !== undefined) out[k] = toPlain(v[k]);
  });
  return out;
};

const sanitize = (collection: string, data: Record<string, unknown>): Record<string, unknown> => {
  const plain = (toPlain(data) || {}) as Record<string, unknown>;
  if ('password' in plain) delete plain.password;
  if (collection === 'bookings' && typeof plain.prescriptionImage === 'string') {
    const img = plain.prescriptionImage as string;
    // Keep a short Storage URL, drop base64 image data.
    if (img.startsWith('data:') || img.length > 2000) {
      plain.prescriptionImage = '[image not backed up]';
    }
  }
  return plain;
};

const readQueue = (): QueuedWrite[] => {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeQueue = (items: QueuedWrite[]) => {
  try {
    if (items.length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-QUEUE_MAX)));
  } catch {
    // ignore
  }
};

const rpc = async (fn: string, body: unknown): Promise<boolean> => {
  try {
    const json = JSON.stringify(body);
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: json,
      // keepalive lets a write finish if the tab closes; browsers cap it at 64KB.
      keepalive: json.length < 60000,
    });
    if (!res.ok) {
      console.warn(`[Backup] Supabase ${fn} failed: ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[Backup] Supabase unreachable', err);
    return false;
  }
};

const sendOne = (w: QueuedWrite) =>
  rpc('backup_upsert', {
    p_collection: w.collection,
    p_id: w.id,
    p_data: w.data,
    p_merge: w.merge,
    p_deleted: w.deleted,
  });

let flushing = false;
export const flushBackupQueue = async () => {
  if (!isBackupEnabled() || flushing) return;
  const queue = readQueue();
  if (queue.length === 0) return;
  flushing = true;
  try {
    const remaining: QueuedWrite[] = [];
    for (let i = 0; i < queue.length; i++) {
      const ok = await sendOne(queue[i]);
      if (!ok) {
        remaining.push(...queue.slice(i));
        break;
      }
    }
    writeQueue(remaining);
  } finally {
    flushing = false;
  }
};

/** Copy one Firestore write to Supabase. Never throws. */
export const backupWrite = (
  collection: string,
  id: string,
  data: Record<string, unknown> | null,
  opts: { merge?: boolean; deleted?: boolean } = {}
) => {
  if (!isBackupEnabled() || !BACKUP_COLLECTIONS.has(collection) || !id) return;
  const w: QueuedWrite = {
    collection,
    id,
    data: data ? sanitize(collection, data) : {},
    merge: !!opts.merge,
    deleted: !!opts.deleted,
  };
  void sendOne(w).then((ok) => {
    if (!ok) writeQueue([...readQueue(), w]);
    else void flushBackupQueue();
  });
};

/** Copy many documents already loaded in the app (no Firestore reads). Returns how many were sent. */
export const backupMany = async (collection: string, items: Array<{ id: string } & Record<string, any>>): Promise<number> => {
  if (!isBackupEnabled() || !BACKUP_COLLECTIONS.has(collection)) return 0;
  let sent = 0;
  const CHUNK = 200;
  for (let i = 0; i < items.length; i += CHUNK) {
    const rows = items
      .slice(i, i + CHUNK)
      .filter((it) => it && it.id)
      .map((it) => ({ id: String(it.id), data: sanitize(collection, it) }));
    if (rows.length === 0) continue;
    const ok = await rpc('backup_upsert_many', { p_collection: collection, p_rows: rows });
    if (!ok) throw new Error('Supabase backup failed');
    sent += rows.length;
  }
  return sent;
};

/**
 * Read-only fallback for when the Firestore daily read quota is used up (supabase/backup-read.sql).
 * Needs a Firebase Auth sign-in; returns null when not possible so callers can carry on.
 */
export const readBackup = async (
  collection: 'users' | 'bookings' | 'drugs' | 'owing_meds',
  fromDate?: string
): Promise<Array<Record<string, any>> | null> => {
  if (!isBackupEnabled()) return null;
  const user = auth.currentUser;
  if (!user) return null;
  try {
    const token = await user.getIdToken();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/backup_read`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_collection: collection, p_from_date: fromDate ?? null }),
    });
    if (!res.ok) {
      console.warn(`[Backup] Supabase read of ${collection} failed: ${res.status}`);
      return null;
    }
    const rows = await res.json();
    if (!Array.isArray(rows)) return null;
    // PostgREST returns setof jsonb either as plain objects or wrapped by the function name.
    return rows.map((r: any) => (r && typeof r === 'object' && 'backup_read' in r ? r.backup_read : r));
  } catch (err) {
    console.warn('[Backup] Supabase read failed', err);
    return null;
  }
};

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void flushBackupQueue());
  setTimeout(() => void flushBackupQueue(), 5000);
}
