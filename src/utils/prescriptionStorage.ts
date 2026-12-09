// Prescription images live in the private Supabase Storage bucket `prescriptions`.
// A booking keeps only a short reference, `sbimg:<path>`; the screen asks Supabase for a
// short-lived link to show it (only signed-in staff can). Older bookings may still hold a
// Firebase Storage link or an inline base64 image; both keep working.

import { supabase } from '../lib/supabase';
import { compressImage } from './imageCompressor';

export const IMAGE_BUCKET = 'prescriptions';
const REF_PREFIX = 'sbimg:';

/** Image kept in Supabase Storage. */
export const isSupabaseImageRef = (value?: string): boolean =>
  typeof value === 'string' && value.startsWith(REF_PREFIX);

/** Image stored outside the booking record (Supabase Storage, or an older Firebase link). */
export function isStorageUrl(value?: string): boolean {
  if (!value || typeof value !== 'string') return false;
  return isSupabaseImageRef(value) || value.startsWith('https://') || value.startsWith('http://');
}

export function isBase64Image(value?: string): boolean {
  if (!value || typeof value !== 'string') return false;
  return value.startsWith('data:image/');
}

export function estimateBase64Bytes(value?: string): number {
  if (!value || !isBase64Image(value)) return 0;
  const commaIdx = value.indexOf(',');
  const payloadLength = commaIdx >= 0 ? value.length - commaIdx - 1 : value.length;
  return Math.round(payloadLength * 0.75);
}

const dataUrlToBlob = (dataUrl: string): Blob => {
  const [head, body] = dataUrl.split(',', 2);
  const mime = /data:([^;]+)/.exec(head)?.[1] || 'image/jpeg';
  const bin = atob(body || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
};

export interface StorageUploadResult {
  success: boolean;
  url?: string;
  error?: string;
}

/**
 * Upload a base64 image to Supabase Storage. Returns `url` = the `sbimg:` reference to keep
 * in the booking. `path` may be given to make repeated uploads overwrite the same file.
 */
export async function uploadBase64ToStorage(
  dataUrl: string,
  bookingId: string,
  timeoutMs = 15000,
  path?: string
): Promise<StorageUploadResult> {
  try {
    const safeId = bookingId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const month = new Date().toISOString().slice(0, 7);
    const objectPath = path || `${month}/${safeId}_${Date.now()}.jpg`;
    const blob = dataUrlToBlob(dataUrl);
    const upload = supabase.storage.from(IMAGE_BUCKET).upload(objectPath, blob, {
      contentType: blob.type || 'image/jpeg',
      cacheControl: '31536000',
      upsert: true,
    });
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Image upload timed out')), timeoutMs));
    const { error } = await Promise.race([upload, timeout]);
    if (error) return { success: false, error: error.message };
    return { success: true, url: `${REF_PREFIX}${objectPath}` };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Image upload failed' };
  }
}

/** Longest side of a stored prescription image, in pixels. */
const MAX_SIDE = 1280;

/**
 * Compress the image, then store it in Supabase Storage (keeping only the reference in the
 * booking). If the upload fails, the compressed image is kept inside the booking instead so
 * saving never fails because of the image.
 */
export async function preparePrescriptionImageForSave(
  imageInput: string,
  bookingId: string
): Promise<{ value: string; storedIn: 'none' | 'storage' | 'inline' }> {
  if (!imageInput) return { value: '', storedIn: 'none' };
  if (isStorageUrl(imageInput)) return { value: imageInput, storedIn: 'storage' };

  let safeDataUrl = imageInput;
  if (isBase64Image(safeDataUrl) && safeDataUrl.length > 250000) {
    try {
      safeDataUrl = await compressImage(safeDataUrl, MAX_SIDE, MAX_SIDE, 0.7);
    } catch (err) {
      console.error('Failed to compress image before upload:', err);
    }
  }

  const uploadRes = await uploadBase64ToStorage(safeDataUrl, bookingId);
  if (uploadRes.success && uploadRes.url) return { value: uploadRes.url, storedIn: 'storage' };

  console.warn('[PrescriptionStorage] Upload failed, keeping the image inside the booking:', uploadRes.error || 'Unknown');
  return { value: safeDataUrl, storedIn: 'inline' };
}

/** Delete a stored image. Errors are ignored so clean-up never blocks. */
export async function deletePrescriptionFromStorage(url?: string): Promise<void> {
  if (!url || !isSupabaseImageRef(url)) return; // Older Firebase files are left alone.
  try {
    await supabase.storage.from(IMAGE_BUCKET).remove([url.slice(REF_PREFIX.length)]);
  } catch (err) {
    console.warn('[PrescriptionStorage] Could not delete image:', err);
  }
}

// ---- Showing images ----

const signedCache = new Map<string, { url: string; expires: number }>();
const SIGNED_TTL_S = 60 * 60;

/** A URL an <img> can show for a stored value (signed link for Supabase images). */
export async function resolveImageSrc(value?: string): Promise<string> {
  if (!value) return '';
  if (!isSupabaseImageRef(value)) return value;
  const path = value.slice(REF_PREFIX.length);
  const hit = signedCache.get(path);
  if (hit && hit.expires > Date.now() + 60_000) return hit.url;
  const { data, error } = await supabase.storage.from(IMAGE_BUCKET).createSignedUrl(path, SIGNED_TTL_S);
  if (error || !data?.signedUrl) {
    console.warn('[PrescriptionStorage] Could not open image', error);
    return '';
  }
  signedCache.set(path, { url: data.signedUrl, expires: Date.now() + SIGNED_TTL_S * 1000 });
  return data.signedUrl;
}

/** Synchronous best guess (cached signed link or the value itself), for first render. */
export function cachedImageSrc(value?: string): string {
  if (!value) return '';
  if (!isSupabaseImageRef(value)) return value;
  const hit = signedCache.get(value.slice(REF_PREFIX.length));
  return hit && hit.expires > Date.now() + 60_000 ? hit.url : '';
}
