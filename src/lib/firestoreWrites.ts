// Drop-in replacements for Firestore setDoc / updateDoc / deleteDoc used by the app.
// Every write goes through here so that:
//  1. bookings always get a server `updatedAt` (lets devices sync only what changed),
//  2. any change to the drug catalog bumps one small version document (devices re-read
//     the catalog only when it really changed),
//  3. a copy of the write is sent to the Supabase backup (no Firestore reads).

import {
  setDoc as fsSetDoc,
  updateDoc as fsUpdateDoc,
  deleteDoc as fsDeleteDoc,
  doc,
  serverTimestamp,
  arrayUnion,
  type DocumentReference,
  type SetOptions,
} from 'firebase/firestore';
import { db } from './firebase';
import { backupWrite } from './supabaseBackup';

/** Document inside `drugs` that only carries the catalog version. Not a real drug. */
export const CATALOG_META_ID = 'catalog-meta';

// Bookings and drugs carry a server `updatedAt` so devices can ask only for what changed.
const stamp = (ref: DocumentReference<any>, data: Record<string, any>) =>
  ref.parent.id === 'bookings' || (ref.parent.id === 'drugs' && ref.id !== CATALOG_META_ID)
    ? { ...data, updatedAt: serverTimestamp() }
    : data;

let catalogBumpTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDeletedDrugIds: string[] = [];
/**
 * Mark the drug catalog as changed (debounced, so bulk edits cost one write).
 * Deleted drug ids are listed on the version document so devices can drop them
 * without re-reading the catalog.
 */
export const bumpCatalogVersion = (deletedDrugId?: string) => {
  if (deletedDrugId) pendingDeletedDrugIds.push(deletedDrugId);
  if (catalogBumpTimer) clearTimeout(catalogBumpTimer);
  catalogBumpTimer = setTimeout(() => {
    catalogBumpTimer = null;
    const deleted = pendingDeletedDrugIds;
    pendingDeletedDrugIds = [];
    fsSetDoc(
      doc(db, 'drugs', CATALOG_META_ID),
      {
        id: CATALOG_META_ID,
        name: '__catalog_meta__',
        stockCode: 'META',
        type: 'General',
        isCatalogMeta: true,
        version: serverTimestamp(),
        ...(deleted.length > 0 ? { deletedIds: arrayUnion(...deleted) } : {}),
      },
      { merge: true }
    ).catch((err) => console.warn('[Drugs] Could not update catalog version', err));
  }, 800);
};

const afterWrite = (ref: DocumentReference<any>, data: Record<string, any> | null, opts: { merge?: boolean; deleted?: boolean }) => {
  if (ref.parent.id === 'drugs' && ref.id !== CATALOG_META_ID) bumpCatalogVersion(opts.deleted ? ref.id : undefined);
  if (ref.id === CATALOG_META_ID) return;
  backupWrite(ref.parent.id, ref.id, data, opts);
};

export async function setDoc(ref: DocumentReference<any>, data: Record<string, any>, options?: SetOptions): Promise<void> {
  const stamped = stamp(ref, data);
  if (options) await fsSetDoc(ref, stamped, options);
  else await fsSetDoc(ref, stamped);
  afterWrite(ref, data, { merge: !!(options as any)?.merge || !!(options as any)?.mergeFields });
}

export async function updateDoc(ref: DocumentReference<any>, data: Record<string, any>): Promise<void> {
  await fsUpdateDoc(ref, stamp(ref, data));
  afterWrite(ref, data, { merge: true });
}

export async function deleteDoc(ref: DocumentReference<any>): Promise<void> {
  await fsDeleteDoc(ref);
  afterWrite(ref, null, { deleted: true });
}

/**
 * Bookings are never hard-deleted by the app: they are marked deleted so that every device
 * learns about it through the normal "what changed" sync. The UI hides them.
 */
export async function softDeleteBooking(
  id: string,
  deletedBy: string,
  opts: { clearImage?: boolean } = {}
): Promise<void> {
  await updateDoc(doc(db, 'bookings', id), {
    deleted: true,
    deletedAt: new Date().toISOString(),
    deletedBy: deletedBy || 'system',
    // Removing the image frees most of the space a booking takes.
    ...(opts.clearImage ? { prescriptionImage: '' } : {}),
  });
}
