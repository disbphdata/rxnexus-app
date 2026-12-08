// Local copy of bookings in IndexedDB, plus the time of the last change this device has seen.
// On open the app shows this copy at once and then asks Firestore only for bookings
// changed since then, instead of re-reading every booking.

import type { Booking } from '../types';

const DB_NAME = 'rxnexus_local';
const DB_VERSION = 1;
const STORE = 'bookings';
const META = 'meta';

let dbPromise: Promise<IDBDatabase> | null = null;

const openDb = (): Promise<IDBDatabase> => {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(META)) d.createObjectStore(META);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
};

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

/** Key of the sync marker; tied to the Firestore database so two databases never mix. */
const syncKey = (scope: string) => `lastSync:${scope}`;

export interface LocalBookings {
  bookings: Booking[];
  lastSyncMs: number | null;
}

export const loadLocalBookings = async (scope: string): Promise<LocalBookings> => {
  try {
    const d = await openDb();
    const tx = d.transaction([STORE, META], 'readonly');
    const all = tx.objectStore(STORE).getAll();
    const meta = tx.objectStore(META).get(syncKey(scope));
    await done(tx);
    const lastSyncMs = typeof meta.result === 'number' ? meta.result : null;
    return { bookings: (all.result as Booking[]) || [], lastSyncMs };
  } catch (err) {
    console.warn('[Bookings] Local cache unavailable', err);
    return { bookings: [], lastSyncMs: null };
  }
};

export const saveLocalBookings = async (
  scope: string,
  changes: { put?: Booking[]; remove?: string[]; lastSyncMs?: number | null }
) => {
  try {
    const d = await openDb();
    const tx = d.transaction([STORE, META], 'readwrite');
    const store = tx.objectStore(STORE);
    (changes.put || []).forEach((b) => store.put(b));
    (changes.remove || []).forEach((id) => store.delete(id));
    if (changes.lastSyncMs !== undefined) {
      if (changes.lastSyncMs === null) tx.objectStore(META).delete(syncKey(scope));
      else tx.objectStore(META).put(changes.lastSyncMs, syncKey(scope));
    }
    await done(tx);
  } catch (err) {
    console.warn('[Bookings] Could not save local cache', err);
  }
};

/** Forget everything (e.g. after a failed or inconsistent sync) so the next open re-reads the window. */
export const clearLocalBookings = async (scope: string) => {
  try {
    const d = await openDb();
    const tx = d.transaction([STORE, META], 'readwrite');
    tx.objectStore(STORE).clear();
    tx.objectStore(META).delete(syncKey(scope));
    await done(tx);
  } catch {
    // ignore
  }
};
