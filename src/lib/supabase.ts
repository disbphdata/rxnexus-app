import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import supabaseConfig from '../../supabase-config.json';

const env = (import.meta as any).env || {};
export const SUPABASE_URL: string = (env.VITE_SUPABASE_URL || (supabaseConfig as any).url || '').replace(/\/+$/, '');
export const SUPABASE_KEY: string = env.VITE_SUPABASE_ANON_KEY || (supabaseConfig as any).anonKey || '';

/** The app's Supabase connection (keeps the signed-in session in this browser). */
export const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'rxnexus_sb_auth' },
  realtime: { params: { eventsPerSecond: 20 } },
});

/**
 * A separate connection that does not touch this browser's session. Used to create
 * another staff member's sign-in account without signing the admin out.
 */
export const createSideClient = (): SupabaseClient =>
  createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, storageKey: `rxnexus_sb_side_${Date.now()}` },
  });

// ---- Staff sign-in accounts ----
// Staff log in with a username. Supabase Auth needs an email, so the username becomes
// <username>@rxnexus.com (no real mailbox). Usernames that are not plain a-z/0-9 are
// hex-encoded so any username works.
export const usernameToEmail = (username: string): string => {
  const key = String(username || '').trim().toLowerCase();
  if (/^[a-z0-9._-]+$/.test(key) && !key.startsWith('.') && !key.endsWith('.')) return `${key}@rxnexus.com`;
  const hex = Array.from(new TextEncoder().encode(key)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `u-${hex}@rxnexus.com`;
};

// Supabase requires passwords of 6+ characters. A fixed prefix keeps existing short staff
// passwords working; Supabase still stores only a one-way hash.
export const authPassword = (password: string): string => `rxnexus::${password}`;

/** Create a sign-in account (or find the existing one) and return its Supabase user id. */
export async function ensureAuthAccount(username: string, password: string): Promise<{ uid: string | null; error?: string }> {
  const side = createSideClient();
  const email = usernameToEmail(username);
  const pw = authPassword(password);
  try {
    const { data, error } = await side.auth.signUp({ email, password: pw });
    if (!error && data.user && (data.user.identities?.length ?? 1) > 0) {
      return { uid: data.user.id };
    }
    // Already registered: the right password lets us find the account.
    const signIn = await side.auth.signInWithPassword({ email, password: pw });
    if (signIn.data.user) return { uid: signIn.data.user.id };
    return { uid: null, error: error?.message || signIn.error?.message || 'could not create sign-in account' };
  } finally {
    await side.auth.signOut().catch(() => {});
  }
}
